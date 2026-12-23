import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TeamDownloadBridge } from '../apps/agent/src/team-bridge/download.js';
import { TeamOperationEvents } from '../apps/agent/src/team-bridge/events.js';
import { CreativeLibraryProcessBridge } from '../apps/agent/src/team-bridge/library.js';
import {
  TeamProcessBridge,
  type TeamProcessDelegate
} from '../apps/agent/src/team-bridge/process.js';
import { RunJournal } from '../apps/agent/src/team-bridge/run-journal.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

const roots: string[] = [];
async function temporaryRoot() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'soty-run-journal-test-'));
  roots.push(root);
  return root;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => removeTemporaryDirectory(root)));
});
const exists = (file: string) =>
  stat(file).then(
    () => true,
    () => false
  );
const grant = (purpose: 'process_input' | 'finalize' | 'download_range') => ({
  ticket: `opaque-${purpose}-ticket-with-enough-entropy`,
  purpose,
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  maxRangeBytes: 10,
  maxUses: 1
});
const processRequest = (operationId = 'run-1') => ({
  operationId,
  toolId: 'compressor',
  options: {},
  sourceGrant: grant('process_input'),
  finalizeGrant: grant('finalize'),
  transferUrl: 'https://project.supabase.co/functions/v1/drive-transfer/range',
  cloudBaseUrl: 'https://project.supabase.co/functions/v1/drive-ops'
});

describe('a Soty that was killed', () => {
  /** Starts a real process, waits until it is where `at` says, and kills it. */
  async function kill(at: 'encoding' | 'cleaning' | 'saved') {
    const root = await temporaryRoot();
    const destination = path.join(root, 'folder');
    await mkdir(destination);
    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        fileURLToPath(new URL('./support/killed-soty.ts', import.meta.url)),
        at,
        path.join(root, 'journal'),
        destination
      ],
      {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        env: {
          ...process.env,
          TSX_TSCONFIG_PATH: fileURLToPath(
            new URL('./support/killed-soty.tsconfig.json', import.meta.url)
          )
        },
        stdio: ['ignore', 'pipe', 'pipe']
      }
    );
    let problem = '';
    child.stderr.on('data', chunk => (problem += String(chunk)));
    const closed = once(child, 'close');
    const workspace = await Promise.race([
      once(child.stdout, 'data').then(([chunk]) => String(chunk).trim()),
      closed.then(() => Promise.reject(new Error(problem)))
    ]);
    expect(await exists(workspace)).toBe(true);
    child.kill('SIGKILL');
    await closed;
    roots.push(workspace);
    return { workspace, destination, journal: await RunJournal.open(path.join(root, 'journal')) };
  }

  it('is told of by the next one, and its half-made file is gone', async () => {
    const { workspace, journal } = await kill('encoding');
    expect(journal.recent('interrupted')).toEqual(['run-1']);
    expect(await exists(workspace)).toBe(false);
    const events = new TeamOperationEvents();
    events.restoreRuns({ done: [], interrupted: journal.recent('interrupted') });
    expect(events.snapshot().operations).toMatchObject([
      { operationId: 'run-1', state: 'failed', errorCode: 'PROCESS_INTERRUPTED' }
    ]);
  }, 60_000);

  it('leaves nothing in the person’s folder that it had not finished', async () => {
    const { destination, journal } = await kill('cleaning');
    expect(journal.recent('interrupted')).toEqual(['run-1']);
    expect(await readdir(destination)).toEqual([]);
  }, 60_000);

  it('keeps a file it had finished, and says so, so that it is not made twice', async () => {
    const { destination, journal } = await kill('saved');
    expect(journal.recent('done')).toEqual(['run-1']);
    expect(journal.recent('interrupted')).toEqual([]);
    expect(await readdir(destination)).toEqual(['clip.mp4']);
  }, 60_000);
});

describe('the journal of runs', () => {
  it('takes one repeat of a run, across restarts, and no repeat of a repeat', async () => {
    const root = await temporaryRoot();
    const first = await RunJournal.open(root);
    await first.begin('run-1', null);
    const second = await RunJournal.open(root);
    await second.begin('run-2', 'run-1');
    const third = await RunJournal.open(root);
    expect(third.recent('interrupted')).toEqual(['run-1', 'run-2']);
    await expect(third.begin('run-3', 'run-2')).rejects.toThrow('PROCESS_INTERRUPTED');
    await expect(third.begin('run-3', 'run-1')).rejects.toThrow('PROCESS_INTERRUPTED');
    // The file itself is not banned: the person may start it again.
    await expect(third.begin('run-4', null)).resolves.toBeUndefined();
  });

  it('never removes a file of the person’s that took the name meanwhile', async () => {
    const root = await temporaryRoot();
    const target = path.join(root, 'clip.mp4');
    await writeFile(target, 'mine');
    const journal = await RunJournal.open(root);
    await journal.begin('run-1', null);
    await journal.note('run-1', {
      workspace: root,
      saving: { partial: path.join(root, 'notes.txt'), target, identity: '1:2:3' }
    });
    await writeFile(path.join(root, 'notes.txt'), 'mine too');
    await RunJournal.open(root);
    // Nor a folder or a hidden file that is not named like Soty's own.
    expect(await readFile(target, 'utf8')).toBe('mine');
    expect(await readFile(path.join(root, 'notes.txt'), 'utf8')).toBe('mine too');
  });

  it('starts over from a file it cannot read', async () => {
    const root = await temporaryRoot();
    await writeFile(path.join(root, 'team-runs.json'), '{"runs":[{"operationId":');
    const journal = await RunJournal.open(root);
    expect(journal.recent('interrupted')).toEqual([]);
    await journal.begin('run-1', null);
    expect((await RunJournal.open(root)).recent('interrupted')).toEqual(['run-1']);
  });

  it('refuses a repeat it cannot write down, and lets a first run go on', async () => {
    const root = await temporaryRoot();
    const blocked = path.join(root, 'journal');
    await writeFile(blocked, 'a file where the folder should be');
    const journal = await RunJournal.open(blocked);
    await expect(journal.begin('run-1', null)).resolves.toBeUndefined();
    await expect(journal.begin('run-2', 'run-0')).rejects.toThrow('PROCESS_INTERRUPTED');
  });
});

describe('a Soty that quits', () => {
  /** The encoder is a tool of its own and is ended before the bridge that waits for it. */
  function encoder() {
    let die!: (cause: Error) => void;
    const delegate = vi.fn<TeamProcessDelegate>(
      input =>
        new Promise((_resolve, reject) => {
          die = reject;
          input.signal.addEventListener('abort', () => reject(input.signal.reason), { once: true });
        })
    );
    return { delegate, die: (cause: Error) => die(cause) };
  }
  async function processBridge(ending: () => boolean, delegate: TeamProcessDelegate) {
    const root = await temporaryRoot();
    const journal = await RunJournal.open(root);
    const events = new TeamOperationEvents();
    const bridge = new TeamProcessBridge({
      transfer: {
        downloadSource: async () => ({
          workspace: root,
          file: path.join(root, 'source.mp4'),
          sizeBytes: 6,
          sourceVersion: '1',
          sourceChecksum: 'check',
          cleanup: async () => undefined
        }),
        uploadResult: vi.fn()
      },
      delegates: { compressor: delegate, transcription: delegate },
      events,
      ending,
      journal
    });
    return { bridge, events, journal };
  }

  it('says the work was cut off, whichever part of it ended first', async () => {
    let quitting = false;
    const { delegate, die } = encoder();
    const { bridge, events, journal } = await processBridge(() => quitting, delegate);
    const run = expect(
      bridge.process({ ...processRequest(), retryOf: null }, { page: true })
    ).rejects.toThrow('PROCESS_INTERRUPTED');
    await vi.waitFor(() => expect(delegate).toHaveBeenCalledOnce());
    quitting = true;
    die(new Error('PROCESS_FAILED'));
    await run;
    expect(events.snapshot().operations).toMatchObject([
      { state: 'failed', errorCode: 'PROCESS_INTERRUPTED' }
    ]);
    expect(journal.recent('interrupted')).toEqual(['run-1']);
    // What is asked for now belongs to the next Soty.
    await expect(bridge.process(processRequest('run-2'), { page: true })).rejects.toThrow(
      'UPDATE_PENDING'
    );
  });

  it('says it for a file of the library too, which is ended through its own door', async () => {
    const { delegate } = encoder();
    const { bridge } = await processBridge(() => false, delegate);
    const library = new CreativeLibraryProcessBridge({ process: bridge });
    const run = expect(
      library.process({
        ...processRequest(),
        teamId: 'team',
        requirementId: 'requirement',
        attemptId: 'attempt',
        agentInstanceId: 'agent',
        kind: 'transcription',
        variant: 'default',
        sourceVersion: '1',
        leaseToken: 'lease'
      })
    ).rejects.toThrow('PROCESS_INTERRUPTED');
    await vi.waitFor(() => expect(delegate).toHaveBeenCalledOnce());
    await library.shutdown();
    await run;
  });

  it('still calls "stopped" what the person stopped, and what no page waits for', async () => {
    let quitting = false;
    const { delegate } = encoder();
    const { bridge, journal } = await processBridge(() => quitting, delegate);
    const stopped = expect(
      bridge.process({ ...processRequest(), retryOf: null }, { page: true })
    ).rejects.toThrow('PROCESS_CANCELED');
    await vi.waitFor(() => expect(delegate).toHaveBeenCalledOnce());
    bridge.cancel('run-1');
    quitting = true;
    await stopped;
    expect(journal.recent('interrupted')).toEqual([]);

    const background = expect(bridge.process(processRequest('run-2'))).rejects.toThrow(
      'PROCESS_CANCELED'
    );
    await vi.waitFor(() => expect(delegate).toHaveBeenCalledTimes(2));
    await bridge.shutdown();
    await background;
  });

  it('takes back a saved copy it had not cleaned yet', async () => {
    const root = await temporaryRoot();
    const file = path.join(root, 'source.mp4');
    const destination = path.join(root, 'folder');
    await mkdir(destination);
    await writeFile(file, 'downloaded');
    const cleaning = vi.fn(
      (_file: string, signal: AbortSignal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true })
        )
    );
    const bridge = new TeamDownloadBridge({
      transfer: {
        downloadSource: async () => ({
          workspace: root,
          file,
          sizeBytes: 10,
          sourceVersion: '1',
          sourceChecksum: null,
          cleanup: async () => undefined
        })
      },
      reveal: () => undefined,
      stripMetadata: cleaning,
      journal: await RunJournal.open(path.join(root, 'journal'))
    });
    const run = expect(
      bridge.download({
        operationId: 'run-1',
        transferUrl: 'https://project.supabase.co/functions/v1/drive-transfer/range',
        transferGrant: grant('download_range'),
        fileName: 'clip.mp4',
        destination,
        retryOf: null
      })
    ).rejects.toThrow('PROCESS_INTERRUPTED');
    await vi.waitFor(() => expect(cleaning).toHaveBeenCalledOnce());
    await bridge.shutdown();
    await run;
    expect(await readdir(destination)).toEqual([]);
  });
});
