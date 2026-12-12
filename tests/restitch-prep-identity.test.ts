import { statSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImageEmbeddingSettings } from '../packages/shared/src/types.js';
import {
  RESTITCH_DETECTOR_VERSION,
  type TeamRestitchDefaults
} from '../packages/shared/src/team/restitch.js';
import { diagnostics } from '../apps/agent/src/server/diagnostics-log.js';
import { TeamOperationEvents } from '../apps/agent/src/team-bridge/events.js';
import {
  TeamProcessBridge,
  type TeamProcessDelegate,
  type TeamProcessTransfer
} from '../apps/agent/src/team-bridge/process.js';
import {
  clearRestitchInspections,
  createRestitchDelegate,
  restitchPrepMismatch
} from '../apps/agent/src/team-bridge/restitch.js';
import { RestitchPrepareBridge } from '../apps/agent/src/team-bridge/restitch-prepare.js';
import { discoveryDescribesSource } from '../apps/agent/src/team-bridge/source-integrity.js';
import { restitchPrepReport } from '../apps/agent/src/team-bridge/transfer.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

/**
 * A preparation record is one video's, and only that video's.
 *
 * Production, 2026-12-06..09: eight records carried a neighbour's profile under their own
 * video's content id. An agent before 1.8.2 kept what a re-stitch found in one slot for all its
 * runs; two or three variations of different videos overlapped on one computer, and each
 * finalize reported whatever the slot held last. Every later background re-stitch of those
 * videos cut them by another file's shape and failed.
 *
 * Three things are held here: a run hands back only what it read from its own download (the
 * cause), a record that describes other bytes is never used (the records already stored, and
 * the agents that still write them), and a prepared record is keyed by what was downloaded.
 */

const probeSource = vi.hoisted(() => vi.fn());
const detectStitching = vi.hoisted(() => vi.fn());
const ensureSilenceBank = vi.hoisted(() => vi.fn());

vi.mock('../apps/agent/src/stitcher/probe.js', () => ({ probeSource }));
vi.mock('../apps/agent/src/stitcher/plan.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/agent/src/stitcher/plan.js')>();
  return { ...actual, detectStitching };
});
vi.mock('../apps/agent/src/stitcher/silence.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/agent/src/stitcher/silence.js')>();
  return { ...actual, ensureSilenceBank };
});

let workspace = '';

/** What a probe says of a file: its real byte count, and a shape that depends on its name. */
const profile = (input: string, sizeBytes: number) => ({
  path: input,
  sizeBytes,
  modifiedAtMs: 1_700_000_000,
  container: 'mov,mp4,m4a,3gp,3g2,mj2',
  videoCodec: 'h264',
  profile: 'High',
  level: 40,
  width: 1080,
  height: 1080,
  pixelFormat: 'yuv420p',
  colorRange: 'tv' as const,
  frameRate: 30,
  variableFrameRate: false,
  videoTimescale: 15360,
  durationSeconds: 123.7,
  hasAudio: true,
  audioCodec: 'aac',
  audioSampleRate: 48000,
  audioChannels: 2,
  audioBitrateKbps: 96,
  keyframeTimes: [0, 8.3]
});

const library: ImageEmbeddingSettings = {
  enabled: true,
  startEnabled: true,
  endEnabled: true,
  startImages: [
    {
      id: 'start-a',
      fileName: 'a.png',
      width: 1080,
      height: 1080,
      size: 10,
      mimeType: 'image/png',
      extension: '.png'
    }
  ],
  endImages: [
    {
      id: 'end-a',
      fileName: 'b.png',
      width: 1080,
      height: 1080,
      size: 10,
      mimeType: 'image/png',
      extension: '.png'
    }
  ],
  disabledImageIds: [],
  replaceExisting: true,
  finalDurationMode: 'random-30-40',
  customFinalDurationSeconds: 2700,
  startDurationMode: 'one-frame',
  customStartDurationMs: 100,
  fitMode: 'cover'
};

const defaults: TeamRestitchDefaults = {
  sourceMode: 'legacy',
  operation: 'restitch',
  startImageIds: ['start-a'],
  endImageIds: ['end-a'],
  fitMode: 'cover',
  finalDurationMode: 'random-30-40',
  customFinalDurationSeconds: 2700,
  configured: true,
  updatedAt: '2026-09-02T00:00:00.000Z',
  updatedBy: 'someone'
};

/** Content ids as an R2 space names a file. */
const OWN = 'a'.repeat(64);
const NEIGHBOUR = 'b'.repeat(64);
/** Stand-ins for two production videos, in megabytes: «MA 141» and the neighbour it was read as. */
const OWN_BYTES = 61;
const NEIGHBOUR_BYTES = 23;

type Staged = { workDir: string; runId: string; request: { profile: { path: string } } };

/** A pipeline that writes a believable staged file without touching a media engine. */
const staging = vi.fn(async (context: Staged) => {
  const staged = path.join(context.workDir, `${context.runId}-result.mp4`);
  await writeFile(staged, 'stitched');
  return { ok: true as const, stagedPath: staged, verification: null as never };
});

function delegate() {
  return createRestitchDelegate({
    embedding: () => library,
    imagePathFor: async () => path.join(workspace, 'photo.png'),
    pipeline: staging as never
  });
}

async function source(name: string, bytes: number): Promise<string> {
  const directory = path.join(workspace, name);
  await mkdir(directory, { recursive: true });
  // Named as a download names it: the same file name in a workspace of the run's own.
  const file = path.join(directory, 'source.bin');
  await writeFile(file, Buffer.alloc(bytes, 1));
  return file;
}

function run(
  file: string,
  bytes: number,
  version: string | null,
  prepared: unknown,
  operationId = 'op-1'
) {
  return delegate()({
    operationId,
    workspace: path.dirname(file),
    sourceFile: file,
    sourceSizeBytes: bytes,
    sourceVersion: version,
    sourceChecksum: null,
    options: { defaults, prepared },
    signal: new AbortController().signal,
    onProgress: () => {},
    pausable: () => {}
  });
}

/** A stored record, as the server hands it with a job. */
function record(input: {
  version: string;
  bytes: number;
  end?: number;
  unsupportedReason?: string | null;
}) {
  return {
    materialId: 'material-1',
    driveVersion: input.version,
    detectorVersion: RESTITCH_DETECTOR_VERSION,
    detectedStartSeconds: 0.32,
    detectedEndSeconds: input.end ?? 60,
    // The path is the preparing computer's; on production it was a Windows temp folder.
    profile: input.unsupportedReason
      ? null
      : profile(
          'C:\\Users\\A\\AppData\\Local\\Temp\\soty-team-process-hOmhp7\\source.bin',
          input.bytes
        ),
    unsupportedReason: input.unsupportedReason ?? null,
    preparedAt: '2026-12-08T19:09:18.000Z'
  };
}

beforeEach(async () => {
  clearRestitchInspections();
  workspace = await mkdtemp(path.join(os.tmpdir(), 'restitch-prep-identity-'));
  probeSource.mockReset();
  detectStitching.mockReset();
  ensureSilenceBank.mockReset();
  staging.mockClear();
  ensureSilenceBank.mockResolvedValue({ ok: true, path: path.join(workspace, 'silence.aac') });
  probeSource.mockImplementation(async (input: string) => ({
    ok: true,
    value: profile(input, statSync(input).size)
  }));
  detectStitching.mockResolvedValue({ startSeconds: 0.05, endSeconds: 12, adjustedByUser: false });
});

afterEach(async () => {
  await removeTemporaryDirectory(workspace);
  vi.restoreAllMocks();
});

describe('whether a stored record describes the downloaded file', () => {
  it('compares the byte count, and the content id where a file has one', () => {
    const own = record({ version: OWN, bytes: OWN_BYTES });
    expect(restitchPrepMismatch(own, { sizeBytes: OWN_BYTES, version: OWN })).toBeNull();
    // The production shape: this video's content id over a neighbour's profile.
    expect(
      restitchPrepMismatch(record({ version: OWN, bytes: NEIGHBOUR_BYTES }), {
        sizeBytes: OWN_BYTES,
        version: OWN
      })
    ).toBe('size');
    expect(restitchPrepMismatch(own, { sizeBytes: OWN_BYTES, version: NEIGHBOUR })).toBe('content');
    // A record keyed by a Drive version offered for a file of an R2 space, and the reverse.
    expect(
      restitchPrepMismatch(record({ version: '7', bytes: OWN_BYTES }), {
        sizeBytes: OWN_BYTES,
        version: OWN
      })
    ).toBe('content');
    expect(restitchPrepMismatch(own, { sizeBytes: OWN_BYTES, version: '7' })).toBe('content');
  });

  it('leaves a Drive version alone: it also moves when only the name did', () => {
    const drive = record({ version: '7', bytes: OWN_BYTES });
    expect(restitchPrepMismatch(drive, { sizeBytes: OWN_BYTES, version: '8' })).toBeNull();
    expect(restitchPrepMismatch(drive, { sizeBytes: OWN_BYTES, version: null })).toBeNull();
    expect(restitchPrepMismatch(drive, { sizeBytes: OWN_BYTES + 1, version: '7' })).toBe('size');
  });

  it('judges a refusal, which has no profile, by the content id alone', () => {
    const refusal = record({ version: OWN, bytes: 0, unsupportedReason: 'video-codec' });
    expect(restitchPrepMismatch(refusal, { sizeBytes: OWN_BYTES, version: OWN })).toBeNull();
    expect(restitchPrepMismatch(refusal, { sizeBytes: OWN_BYTES, version: NEIGHBOUR })).toBe(
      'content'
    );
  });
});

describe('a re-stitch handed a stored record', () => {
  it('uses the record when it is about the downloaded bytes', async () => {
    const file = await source('own', OWN_BYTES);
    const result = await run(file, OWN_BYTES, OWN, record({ version: OWN, bytes: OWN_BYTES }));
    expect(probeSource).not.toHaveBeenCalled();
    expect(detectStitching).not.toHaveBeenCalled();
    expect(staging.mock.calls[0]?.[0]).toMatchObject({
      request: { profile: { path: file, sizeBytes: OWN_BYTES } }
    });
    // It looked at nothing, so it has nothing to hand back.
    expect(result.discovered).toBeUndefined();
  });

  it('drops a neighbour’s profile, looks for itself and says so in the journal', async () => {
    const journal = vi.spyOn(diagnostics, 'record');
    const file = await source('own', OWN_BYTES);
    const result = await run(
      file,
      OWN_BYTES,
      OWN,
      record({ version: OWN, bytes: NEIGHBOUR_BYTES })
    );

    // The direct path: the file in hand is read, and the cut is planned from what it says.
    expect(probeSource).toHaveBeenCalledTimes(1);
    expect(probeSource.mock.calls[0]?.[0]).toBe(file);
    expect(detectStitching).toHaveBeenCalledTimes(1);
    expect(staging.mock.calls[0]?.[0]).toMatchObject({
      request: { profile: { path: file, sizeBytes: OWN_BYTES } }
    });
    // Not the neighbour's edges (60 s), and handed back so the record can be put right.
    expect(result.discovered).toMatchObject({
      detectedEndSeconds: 12,
      profile: { path: file, sizeBytes: OWN_BYTES }
    });
    expect(journal).toHaveBeenCalledWith('stitcher', 'restitch_prep_rejected', {
      runId: 'op-1',
      reason: 'size',
      preparedBytes: NEIGHBOUR_BYTES,
      sourceBytes: OWN_BYTES,
      preparedVersion: OWN,
      sourceVersion: OWN
    });
  });

  it('drops a record of other content even when the size is the same', async () => {
    const journal = vi.spyOn(diagnostics, 'record');
    const file = await source('own', OWN_BYTES);
    await run(file, OWN_BYTES, OWN, record({ version: NEIGHBOUR, bytes: OWN_BYTES }));
    expect(probeSource).toHaveBeenCalledTimes(1);
    expect(journal).toHaveBeenCalledWith(
      'stitcher',
      'restitch_prep_rejected',
      expect.objectContaining({
        reason: 'content',
        preparedVersion: NEIGHBOUR,
        sourceVersion: OWN
      })
    );
  });

  it('does not refuse a video on a refusal recorded for other content', async () => {
    const file = await source('own', OWN_BYTES);
    const result = await run(
      file,
      OWN_BYTES,
      OWN,
      record({ version: NEIGHBOUR, bytes: 0, unsupportedReason: 'video-codec' })
    );
    expect(probeSource).toHaveBeenCalledTimes(1);
    expect(result.sizeBytes).toBeGreaterThan(0);
  });

  it('writes a journal line the journal keeps', async () => {
    // The fence refuses a whole record for one unsafe value; a content id is 64 characters,
    // the longest it takes.
    const { isSafeDiagnosticValue } = await import('../apps/agent/src/server/diagnostics-log.js');
    expect(isSafeDiagnosticValue(OWN)).toBe(true);
    const journal = vi.spyOn(diagnostics, 'record');
    const file = await source('own', OWN_BYTES);
    await run(file, OWN_BYTES, null, record({ version: 'a name.mp4', bytes: NEIGHBOUR_BYTES }));
    const props = journal.mock.calls.find(call => call[1] === 'restitch_prep_rejected')?.[2] ?? {};
    expect(props).toMatchObject({ preparedVersion: 'unknown', sourceVersion: 'unknown' });
    for (const value of Object.values(props)) expect(isSafeDiagnosticValue(value)).toBe(true);
  });
});

describe('what a run hands back to be stored', () => {
  const grant = (purpose: 'process_input' | 'finalize') =>
    ({
      ticket: `opaque-${purpose}-ticket-with-enough-entropy`,
      purpose,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      maxRangeBytes: 4,
      maxUses: 8
    }) as const;
  const request = (operationId: string) => ({
    operationId,
    toolId: 'restitch',
    options: { defaults, prepared: null },
    sourceGrant: grant('process_input'),
    finalizeGrant: grant('finalize'),
    transferUrl: 'https://project.supabase.co/functions/v1/space-storage/agent/source',
    cloudBaseUrl: 'https://project.supabase.co/functions/v1/space-storage'
  });

  /** A space with two videos; every upload is remembered with the finding it carried. */
  async function space() {
    const files = new Map([
      ['op-own', { file: await source('own', OWN_BYTES), bytes: OWN_BYTES, version: OWN }],
      [
        'op-neighbour',
        {
          file: await source('neighbour', NEIGHBOUR_BYTES),
          bytes: NEIGHBOUR_BYTES,
          version: NEIGHBOUR
        }
      ]
    ]);
    const uploads = new Map<string, unknown>();
    const transfer: TeamProcessTransfer = {
      downloadSource: vi.fn(async (asked: { operationId: string }) => {
        const held = files.get(asked.operationId)!;
        return {
          workspace: path.dirname(held.file),
          file: held.file,
          sizeBytes: held.bytes,
          sourceVersion: held.version,
          sourceChecksum: null,
          cleanup: async () => {}
        };
      }),
      uploadResult: vi.fn(async (upload: { operationId: string; restitchPrep?: unknown }) => {
        uploads.set(upload.operationId, upload.restitchPrep);
        return {
          operationId: upload.operationId,
          state: 'succeeded' as const,
          materialId: 'result',
          reused: false
        } as never;
      })
    };
    return { files, uploads, transfer };
  }

  it('stores each of two overlapping runs under its own video, never the neighbour’s', async () => {
    // What production did on 2026-12-08 19:07–19:12: «MA 141» is still joining when «MA 124»
    // is downloaded and read. Before 1.8.2 the first run then finalized with the second's
    // profile, under its own content id.
    const { uploads, transfer } = await space();
    let release = () => {};
    const held = new Promise<void>(resolve => (release = resolve));
    let entered = () => {};
    const joining = new Promise<void>(resolve => (entered = resolve));
    staging.mockImplementationOnce(async (context: Staged) => {
      entered();
      await held;
      const staged = path.join(context.workDir, 'own-result.mp4');
      await writeFile(staged, 'stitched');
      return { ok: true as const, stagedPath: staged, verification: null as never };
    });
    const bridge = new TeamProcessBridge({
      transfer,
      // One delegate for every run, as the agent has.
      delegates: { restitch: delegate() },
      events: new TeamOperationEvents()
    });

    const slow = bridge.process(request('op-own'));
    await joining;
    await bridge.process(request('op-neighbour'));
    release();
    await slow;

    expect(uploads.get('op-own')).toMatchObject({
      driveVersion: OWN,
      profile: { sizeBytes: OWN_BYTES }
    });
    expect(uploads.get('op-neighbour')).toMatchObject({
      driveVersion: NEIGHBOUR,
      profile: { sizeBytes: NEIGHBOUR_BYTES }
    });
  });

  it('does not report a finding read from another file, whatever handed it back', async () => {
    // The fence on the channel itself: a delegate that keeps one slot for all its runs, as
    // 1.8.1 did, finalizes without a finding instead of with the neighbour's.
    const journal = vi.spyOn(diagnostics, 'record');
    const { uploads, transfer } = await space();
    let shared: unknown = null;
    const leaky: TeamProcessDelegate = async input => {
      const staged = path.join(input.workspace, 'result.mp4');
      await writeFile(staged, 'stitched');
      shared ??= {
        detectorVersion: RESTITCH_DETECTOR_VERSION,
        detectedStartSeconds: 0.32,
        detectedEndSeconds: 1613.04,
        profile: profile(input.sourceFile, input.sourceSizeBytes)
      };
      return { file: staged, mimeType: 'video/mp4', sizeBytes: 8, discovered: shared };
    };
    const bridge = new TeamProcessBridge({
      transfer,
      delegates: { restitch: leaky },
      events: new TeamOperationEvents()
    });

    await bridge.process(request('op-neighbour'));
    await bridge.process(request('op-own'));

    expect(uploads.get('op-neighbour')).toMatchObject({ profile: { sizeBytes: NEIGHBOUR_BYTES } });
    expect(uploads.has('op-own')).toBe(true);
    expect(uploads.get('op-own')).toBeUndefined();
    expect(journal).toHaveBeenCalledWith('team', 'restitch_finding_dropped', {
      operationId: 'op-own',
      sourceBytes: OWN_BYTES
    });
  });

  it('narrows a finding by the size of the download it is reported for', () => {
    const finding = {
      detectorVersion: RESTITCH_DETECTOR_VERSION,
      detectedStartSeconds: 0.05,
      detectedEndSeconds: 12,
      profile: profile('/tmp/source.bin', OWN_BYTES)
    };
    expect(restitchPrepReport(finding, OWN, OWN_BYTES)).toEqual({ ...finding, driveVersion: OWN });
    expect(restitchPrepReport(finding, OWN, NEIGHBOUR_BYTES)).toBeUndefined();
    expect(discoveryDescribesSource(finding, OWN_BYTES)).toBe(true);
    expect(discoveryDescribesSource(finding, NEIGHBOUR_BYTES)).toBe(false);
    expect(discoveryDescribesSource({ ...finding, profile: null }, OWN_BYTES)).toBe(false);
    expect(discoveryDescribesSource(null, OWN_BYTES)).toBe(false);
  });
});

describe('a record made by the preparation button', () => {
  const grant = {
    ticket: 'ticket',
    purpose: 'download_range' as const,
    expiresAt: '2099-01-01T00:00:00.000Z',
    maxRangeBytes: 1_000_000,
    maxUses: 8
  };

  /** A download that names the version of the bytes it wrote. */
  function transfer(sourceVersion: string | null) {
    return {
      downloadSource: vi.fn(async (asked: { operationId: string }) => {
        const file = await source(asked.operationId.replaceAll(':', '_'), OWN_BYTES);
        return {
          workspace: path.dirname(file),
          file,
          sizeBytes: OWN_BYTES,
          sourceVersion,
          sourceChecksum: null,
          cleanup: async () => {}
        };
      })
    };
  }

  async function prepare(asked: string, downloaded: string | null) {
    const bridge = new RestitchPrepareBridge({ transfer: transfer(downloaded) });
    bridge.start({
      operationId: 'prepare-1',
      teamId: 'team-1',
      transferUrl: 'https://project.supabase.co/functions/v1/space-storage/agent/source',
      materials: [
        { materialId: 'material-1', driveVersion: asked, fileName: 'own.mp4', transferGrant: grant }
      ]
    });
    await vi.waitFor(() => expect(bridge.report('prepare-1')?.state).toBe('finished'));
    return bridge.report('prepare-1')!.findings[0]!;
  }

  it('is keyed by the version the download named', async () => {
    expect((await prepare(OWN, OWN)).prep).toMatchObject({
      driveVersion: OWN,
      profile: { sizeBytes: OWN_BYTES }
    });
    // A page that knew no version takes the download's; a transfer that names none leaves
    // the page's.
    expect((await prepare('', OWN)).prep?.driveVersion).toBe(OWN);
    expect((await prepare('7', null)).prep?.driveVersion).toBe('7');
  });

  it('records nothing when the file is no longer the one the page asked for', async () => {
    const journal = vi.spyOn(diagnostics, 'record');
    const finding = await prepare(OWN, NEIGHBOUR);
    expect(finding).toMatchObject({ state: 'failed', prep: null, reason: 'SOURCE_CHANGED' });
    expect(probeSource).not.toHaveBeenCalled();
    expect(journal).toHaveBeenCalledWith('stitcher', 'restitch_prepare_source_changed', {
      askedVersion: OWN,
      readVersion: NEIGHBOUR,
      readBytes: OWN_BYTES
    });
  });

  it('keys a refusal the same way', async () => {
    probeSource.mockResolvedValue({ ok: false, error: 'PROBE_FAILED' });
    expect(await prepare('', OWN)).toMatchObject({
      state: 'unsupported',
      prep: { driveVersion: OWN, profile: null, unsupportedReason: 'unreadable' }
    });
  });
});
