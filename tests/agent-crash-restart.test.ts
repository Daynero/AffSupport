import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  carryOutCrashResume,
  emptyResumePlan,
  noteUnfinishedWork,
  planCrashResume,
  QUIT_MARK_NAME,
  settleCrashResume
} from '../apps/agent/src/queue/crash-resume.js';
import { JobQueue } from '../apps/agent/src/queue/queue.js';
import { loadState } from '../apps/agent/src/queue/store.js';
import { loadTranscriptionState } from '../apps/agent/src/queue/transcription-store.js';
import { loadStitcherState, stitcherStatePath } from '../apps/agent/src/stitcher/store.js';
import { customEncoding, makeJob, optimalSettings } from './helpers.js';
import { describeRequiring, requirePlatform } from './support/requires.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'soty-crash-'));
});
afterEach(async () => {
  await removeTemporaryDirectory(root);
});

const file = (name: string) => path.join(root, `${name}.json`);
const save = (name: string, jobs: unknown[]) => writeFile(file(name), JSON.stringify({ jobs }));
const plan = (restarted = true, hosted = true) =>
  planCrashResume({
    restarted,
    hosted,
    quitMark: path.join(root, QUIT_MARK_NAME),
    states: {
      compression: file('compression'),
      transcription: file('transcription'),
      stitcher: file('stitcher')
    },
    memoryFile: file('memory')
  });

describe('work goes on after the agent stopped by itself', () => {
  it('starts the running job first, then the waiting ones, and nothing else', async () => {
    await save('compression', [
      { id: 'done', status: 'completed' },
      { id: 'waits', status: 'queued' },
      { id: 'ran', status: 'processing' },
      { id: 'not-started', status: 'ready' }
    ]);
    await save('stitcher', [{ id: 'stitch', status: 'running' }]);
    expect(await plan()).toEqual({
      compression: ['ran', 'waits'],
      transcription: [],
      stitcher: ['stitch']
    });
  });

  it('starts nothing after an agent too old to leave the quit mark', async () => {
    await save('compression', [{ id: 'ran', status: 'processing' }]);
    expect((await plan(false)).compression).toEqual([]);
  });

  it('goes on after a power cut, and not after a person quit', async () => {
    await plan(false);
    await save('compression', [{ id: 'ran', status: 'processing' }]);
    expect((await plan(false)).compression).toEqual(['ran']);
    await writeFile(path.join(root, QUIT_MARK_NAME), '');
    expect((await plan(false)).compression).toEqual([]);
    // The mark speaks for one quit only.
    await save('compression', [{ id: 'next', status: 'queued' }]);
    expect((await plan(false)).compression).toEqual(['next']);
  });

  it('starts nothing where no host leaves the mark', async () => {
    await plan(false);
    await save('compression', [{ id: 'ran', status: 'processing' }]);
    expect((await plan(false, false)).compression).toEqual([]);
  });

  it('remembers what an agent that leaves by itself was doing', async () => {
    await noteUnfinishedWork({
      memoryFile: file('memory'),
      jobs: {
        compression: [],
        transcription: [{ id: 'speech', status: 'processing' }],
        stitcher: []
      },
      released: [
        { id: 'cut', running: true },
        { id: 'waits', running: false }
      ]
    });
    await save('transcription', [{ id: 'speech', status: 'cancelled' }]);
    expect(await plan()).toEqual({
      compression: ['cut', 'waits'],
      transcription: ['speech'],
      stitcher: []
    });
  });

  it('goes on after every sign-out, not only the first one', async () => {
    const jobs = [{ id: 'speech', status: 'processing' }];
    for (let signOut = 0; signOut < 3; signOut += 1) {
      await noteUnfinishedWork({
        memoryFile: file('memory'),
        jobs: { compression: [], transcription: jobs, stitcher: [] }
      });
      await save('transcription', [{ id: 'speech', status: 'cancelled' }]);
      expect((await plan(false)).transcription).toEqual(['speech']);
      await settleCrashResume(file('memory'), 'transcription');
    }
    // A crash still gives it one more try only.
    await save('transcription', jobs);
    expect((await plan()).transcription).toEqual(['speech']);
    await settleCrashResume(file('memory'), 'transcription');
    expect((await plan()).transcription).toEqual([]);
  });

  it('keeps a file whose drive is not back yet, and only such a file', async () => {
    const away = (id: string) => ({ inputPath: path.join(root, 'drive', `${id}.mov`) });
    const jobs = [
      makeJob('ran', 'interrupted', away('ran')),
      makeJob('not-started', 'ready', away('not-started'))
    ];
    await writeFile(file('list'), JSON.stringify({ jobs, settings: optimalSettings, batch: null }));
    expect((await loadState(file('list'))).jobs).toEqual([]);
    expect((await loadState(file('list'), ['ran'])).jobs.map(job => job.id)).toEqual(['ran']);

    const speech = { id: 'speech', fileName: 'speech.mov', status: 'queued', ...away('speech') };
    await writeFile(file('speech'), JSON.stringify({ jobs: [speech], settings: {} }));
    const kept = async (awaited: string[]) =>
      (await loadTranscriptionState(file('speech'), { awaited })).jobs.map(job => job.id);
    expect(await kept([])).toEqual([]);
    expect(await kept(['speech'])).toEqual(['speech']);
  });

  it('waits until work is accepted, and one refused file does not hold back the rest', async () => {
    let asked = 0;
    const started: string[] = [];
    const nothing = async () => 0;
    const outcome = await carryOutCrashResume({
      plan: { ...emptyResumePlan(), compression: ['bad', 'good'] },
      memoryFile: file('memory'),
      ready: () => ++asked > 3,
      leaving: () => false,
      sources: () => [],
      start: {
        compression: async ids => {
          if (ids.includes('bad')) throw new Error('refused');
          started.push(...ids);
          return ids.length;
        },
        transcription: nothing,
        stitcher: nothing
      },
      onError: () => {},
      everyMs: 1
    });
    expect(asked).toBe(4);
    expect(started).toEqual(['good']);
    expect(outcome).toEqual({ refused: 1 });
  });

  it('keeps the plan on disk when the agent leaves before it could start', async () => {
    await save('compression', [{ id: 'ran', status: 'processing' }]);
    const start = async () => {
      throw new Error('must not start');
    };
    const outcome = await carryOutCrashResume({
      plan: await plan(),
      memoryFile: file('memory'),
      ready: () => false,
      leaving: () => true,
      sources: () => [],
      start: { compression: start, transcription: start, stitcher: start },
      onError: () => {}
    });
    expect(outcome).toBeNull();
    await save('compression', []);
    expect((await plan()).compression).toEqual(['ran']);
  });

  it('gives a file that was running when the agent died one more try, not a loop', async () => {
    const jobs = [
      { id: 'poison', status: 'processing' },
      { id: 'waits', status: 'queued' }
    ];
    await save('compression', jobs);
    expect((await plan()).compression).toEqual(['poison', 'waits']);
    await settleCrashResume(file('memory'), 'compression');
    expect((await plan()).compression).toEqual(['waits']);
  });

  it('keeps the plan when the agent dies again before carrying it out', async () => {
    await save('compression', [{ id: 'ran', status: 'processing' }]);
    await plan();
    await save('compression', [{ id: 'ran', status: 'interrupted' }]);
    expect((await plan()).compression).toEqual(['ran']);
  });

  it('compresses with the settings the file was started with, not the ones chosen since', async () => {
    const inputPath = path.join(root, 'ran.mov');
    const outputPath = path.join(root, 'ran_chosen-then.mp4');
    await writeFile(inputPath, '');
    const ran = makeJob('ran', 'interrupted', {
      inputPath,
      outputPath,
      encoding: { ...customEncoding }
    });
    const queue = new JobQueue({ ffmpeg: true, ffprobe: true }, () => {}, [ran], {
      ...optimalSettings,
      // An ordinary start would refuse: no folder is chosen.
      outputMode: 'chosen-folder',
      outputFolder: null
    });
    // Only the start is examined; no encoder runs.
    (queue as unknown as { pump: () => Promise<void> }).pump = async () => {};
    expect(await queue.resume(['ran', 'left-the-list'])).toBe(1);
    expect(queue.state().jobs[0]).toMatchObject({
      status: 'queued',
      outputPath,
      encoding: customEncoding
    });
    await queue.shutdown();
  });

  it('forgets only finished stitches, never one that still waits', async () => {
    const row = (id: string, status: string) => ({ id, sourcePath: `/tmp/${id}.mp4`, status });
    const target = stitcherStatePath(root);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(
      target,
      JSON.stringify({
        settings: {},
        jobs: [
          ...Array.from({ length: 60 }, (_, index) => row(`waits-${index}`, 'queued')),
          ...Array.from({ length: 60 }, (_, index) => row(`done-${index}`, 'done'))
        ]
      })
    );
    const { jobs } = await loadStitcherState(root);
    expect(jobs.filter(job => job.id.startsWith('waits-'))).toHaveLength(60);
    expect(jobs.filter(job => job.id.startsWith('done-'))).toHaveLength(50);
    expect(jobs.at(-1)?.id).toBe('done-59');
  });

  it('leaves a queue the person paused where it stands', async () => {
    await save('transcription', [
      { id: 'ran', status: 'processing', paused: true },
      { id: 'waits', status: 'queued' }
    ]);
    expect((await plan()).transcription).toEqual([]);
  });

  it('survives missing and damaged files', async () => {
    await writeFile(file('compression'), '{"jobs":[');
    await writeFile(file('memory'), 'nonsense');
    expect(await plan()).toEqual({ compression: [], transcription: [], stitcher: [] });
  });
});

describe('both hosts bring the agent back by the same rules', () => {
  it('leaves the quit mark the agent looks for', async () => {
    for (const host of [
      'packaging/Launcher.swift',
      'packaging/windows/SotyAgentHost/TrayApplication.cs'
    ])
      expect(await readFile(host, 'utf8')).toContain(`"${QUIT_MARK_NAME}"`);
  });

  it('names the same pauses', async () => {
    const swift = await readFile('packaging/MenuBar/AgentRestart.swift', 'utf8');
    const windows = await readFile('packaging/windows/SotyAgentHost/AgentRestart.cs', 'utf8');
    const numbers = (text: string) => [...text.matchAll(/\d+/gu)].map(match => Number(match[0]));
    const swiftPauses = /pauses[^=\n]*=\s*\[([^\]]+)\]/u.exec(swift)?.[1] ?? '';
    expect(numbers(swiftPauses)).toEqual([1, 5, 30, 120, 300]);
    const windowsPauses = /Pauses\s*=[^[{]*[[{]([^\]}]+)[\]}]/u.exec(windows)?.[1] ?? '';
    expect(numbers(windowsPauses)).toEqual([1, 5, 30, 120, 300]);
  });
});

describeRequiring(requirePlatform('darwin'), 'the macOS restart rules, with a real kill -9', () => {
  it('paces the restarts and sweeps what a killed agent left running', () => {
    const binary = path.join(root, 'restart');
    execFileSync('nice', [
      ...['-n', '15', 'swiftc', '-j', '1'],
      'packaging/MenuBar/AgentRestart.swift',
      'packaging/MenuBar/Tests/AgentRestart/main.swift',
      ...['-o', binary]
    ]);
    expect(execFileSync(binary, { encoding: 'utf8', timeout: 60_000 }).trim()).toBe('ok');
  }, 240_000);
});
