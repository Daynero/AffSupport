/*
 * Restitch on the R2 path, end to end on this computer: N catalogs of one source video.
 *
 * What runs is the agent's own code — TeamTransferClient (SpaceR2Transfer), TeamProcessBridge
 * and the restitch delegate with the real FFmpeg pipeline. What is imitated is the network:
 * a loopback server answers `space-storage` (source trade, output start/parts/finalize) with a
 * fixed reply delay and serves / accepts the bytes through one shared bandwidth budget per
 * direction, so parallel transfers share the link as they do on a real connection.
 *
 * Run (shared built first):
 *   FFMPEG_PATH=… FFPROBE_PATH=… TMPDIR=<fast disk> AGENT_SUPPORT_DIRECTORY_NAME=SotyPerfBench \
 *   node --import tsx scripts/benchmark-restitch-r2.mjs --source video.mp4 --screens dir \
 *     --catalogs 5 --concurrency 1 --down-mbps 100 --up-mbps 50 --edge-ms 300 --work <dir>
 *
 * `--wiring` picks what the agent is built with: `current` is index.ts as released (no content
 * cache on the R2 path, 30 s between background claims), any other name is the branch as it
 * stands. The claim loop's own wait is not slept through; it is a constant per claim and is
 * reported as `claimIdleSeconds` beside the measured wall time. `--tools` lists every FFmpeg
 * and ffprobe run of the last variation with its time. `--keep-outputs <dir>` keeps every
 * uploaded file (the directory must exist), to compare the bytes of two variations.
 *
 * `--shared-samples` stores every repeated run of samples of a result once.
 * `--index-ahead <MiB>` (with `--body-first`) keeps the index in front and begins the body at
 * that many MiB into the file: plan B, the copy of the body without the index at the end.
 * `--body-first` lays every result out with the body's bytes first, and `--part-copy` makes
 * the storage offer `/process/output/copy`: a part whose bytes an earlier output holds at the
 * same place is made there instead of uploaded. The time R2 takes to copy a part is not known
 * to this stand; `--copy-ms` (400 by default, per part) stands in for it.
 */
import childProcess from 'node:child_process';
import { createServer } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readdir, rm, stat } from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  createCachedSpaceTransfer,
  TeamTransferClient
} from '../apps/agent/src/team-bridge/transfer.js';
import { TeamProcessBridge } from '../apps/agent/src/team-bridge/process.js';
import { TeamOperationEvents } from '../apps/agent/src/team-bridge/events.js';
import { TeamSourceCache } from '../apps/agent/src/team-bridge/source-cache.js';
import {
  clearRestitchInspections,
  createRestitchDelegate
} from '../apps/agent/src/team-bridge/restitch.js';
import { spaceContentOfFile } from '../apps/agent/src/team-bridge/space-content.js';
import { PreparedBodyCache } from '../apps/agent/src/stitcher/body-cache.js';
import { HevcCompatibility } from '../apps/agent/src/stitcher/hevc-normalize.js';
import { setActiveDiagnosticsLog } from '../apps/agent/src/server/diagnostics-log.js';

function args() {
  const out = {};
  const list = process.argv.slice(2);
  for (let index = 0; index < list.length; index += 1) {
    const name = list[index];
    if (!name.startsWith('--')) continue;
    const next = list[index + 1];
    if (next === undefined || next.startsWith('--')) out[name.slice(2)] = true;
    else {
      out[name.slice(2)] = next;
      index += 1;
    }
  }
  return out;
}

const options = args();
const sourcePath = options.source;
const screensDir = options.screens;
if (!sourcePath || !screensDir || !options.work) {
  console.error('usage: --source <mp4> --screens <dir> --work <dir> [--catalogs N] …');
  process.exit(2);
}
const catalogs = Number(options.catalogs ?? 5);
const concurrency = Number(options.concurrency ?? 1);
const downBytesPerSecond = (Number(options['down-mbps'] ?? 100) * 1_000_000) / 8;
const upBytesPerSecond = (Number(options['up-mbps'] ?? 50) * 1_000_000) / 8;
const edgeMs = Number(options['edge-ms'] ?? 300);
const wiring = String(options.wiring ?? 'current');
const keepOutputs = typeof options['keep-outputs'] === 'string' ? options['keep-outputs'] : null;
const PART = 16 * 1024 * 1024;
const uploadNames = new Map();
const bodyFirst = Boolean(options['body-first']);
const sharedSamples = Boolean(options['shared-samples']);
const indexAhead = options['index-ahead'] ? Number(options['index-ahead']) * 1024 * 1024 : null;
const partCopy = Boolean(options['part-copy']);
const copyMs = Number(options['copy-ms'] ?? 400);
/** Outputs the storage holds, by content id: their parts' MD5s, as R2 would have them. */
const stored = new Map();
/** Uploads in progress: what was declared, and the MD5 of every part that has arrived. */
const sessions = new Map();
const label = String(options.label ?? wiring);
const endRange = String(options['end-range'] ?? '2820,3420')
  .split(',')
  .map(Number);
const work = path.resolve(String(options.work));

// Every child the agent starts, timed: which FFmpeg run a variation's seconds go to.
const toolCalls = [];
if (options.tools) {
  const spawn = childProcess.spawn;
  /** @param {string} command @param {string[]} [argv] @param {unknown[]} rest */
  const timed = (command, argv = [], ...rest) => {
    const at = performance.now();
    const child = /** @type {(...call: unknown[]) => import('node:child_process').ChildProcess} */ (
      spawn
    )(command, argv, ...rest);
    child.once('close', () =>
      toolCalls.push({
        at,
        ms: performance.now() - at,
        tool: path.basename(String(command)),
        target: path.basename(String(argv.at(-1) ?? ''))
      })
    );
    return child;
  };
  childProcess.spawn = /** @type {typeof childProcess.spawn} */ (/** @type {unknown} */ (timed));
  syncBuiltinESMExports();
}

/** One link, shared: each chunk waits for its turn on the direction's clock. */
function budget(bytesPerSecond) {
  let free = 0;
  return async bytes => {
    if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return;
    const now = performance.now();
    const start = Math.max(now, free);
    free = start + (bytes / bytesPerSecond) * 1000;
    const wait = free - now;
    if (wait > 1) await sleep(wait);
  };
}
const down = budget(downBytesPerSecond);
const up = budget(upBytesPerSecond);

const sourceBytes = (await stat(sourcePath)).size;
const sourceFacts = await spaceContentOfFile(sourcePath, sourceBytes, new AbortController().signal);
const pictures = (await readdir(screensDir))
  .filter(name => /\.(png|jpe?g|webp)$/iu.test(name))
  .sort()
  .map(name => path.join(screensDir, name));
if (pictures.length === 0) throw new Error('no pictures in --screens');

const counters = {
  edgeCalls: 0,
  sourceBytesServed: 0,
  outputBytesReceived: 0,
  outputBytesCopied: 0,
  partsCopied: 0,
  uploads: 0
};
const uploads = new Map();

function json(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body)
  });
  response.end(body);
}

async function readJson(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

/** @param {import('node:http').Server} listening */
function portOf(listening) {
  const address = listening.address();
  if (!address || typeof address === 'string') throw new Error('the bench server is not listening');
  return address.port;
}

const server = createServer((request, response) => {
  void (async () => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const base = `http://127.0.0.1:${portOf(server)}`;
    if (request.method === 'GET' && url.pathname === '/files/source') {
      const match = /^bytes=(\d+)-(\d+)$/u.exec(request.headers.range ?? '');
      const start = match ? Number(match[1]) : 0;
      const end = match ? Math.min(Number(match[2]), sourceBytes - 1) : sourceBytes - 1;
      response.writeHead(206, {
        'content-range': `bytes ${start}-${end}/${sourceBytes}`,
        'content-length': end - start + 1,
        'content-type': 'video/mp4'
      });
      for await (const chunk of createReadStream(sourcePath, {
        start,
        end,
        highWaterMark: 64 * 1024
      })) {
        await down(chunk.byteLength);
        counters.sourceBytesServed += chunk.byteLength;
        if (!response.write(chunk)) await new Promise(resolve => response.once('drain', resolve));
      }
      response.end();
      return;
    }
    if (request.method === 'PUT' && url.pathname.startsWith('/put/')) {
      const hash = createHash('md5');
      const kept = [];
      for await (const chunk of request) {
        await up(chunk.byteLength);
        counters.outputBytesReceived += chunk.byteLength;
        hash.update(chunk);
        if (keepOutputs) kept.push(chunk);
      }
      const [, , uploadId, partNumber] = url.pathname.split('/');
      if (keepOutputs) {
        // `--keep-outputs`: the uploaded file, put back together, to compare variations.
        const file = path.join(keepOutputs, `${uploadNames.get(uploadId) ?? uploadId}.mp4`);
        const handle = await open(file, existsSync(file) ? 'r+' : 'w+');
        try {
          await handle.write(Buffer.concat(kept), 0, undefined, (Number(partNumber) - 1) * PART);
        } finally {
          await handle.close();
        }
      }
      const etag = hash.digest('hex');
      sessions.get(uploadId)?.parts.set(Number(partNumber), etag);
      response.writeHead(200, { etag: `"${etag}"`, 'content-length': 0 });
      response.end();
      return;
    }
    if (request.method !== 'POST') return json(response, 404, { ok: false });
    const body = await readJson(request);
    counters.edgeCalls += 1;
    await sleep(edgeMs);
    const route = url.pathname.replace('/functions/v1/space-storage', '');
    if (route === '/agent/source')
      return json(response, 200, {
        ok: true,
        value: {
          url: `${base}/files/source`,
          bytes: sourceBytes,
          contentId: sourceFacts.contentId
        }
      });
    if (route === '/process/output/start') {
      const uploadId = randomUUID();
      const partBytes = PART;
      uploads.set(uploadId, body.bytes);
      uploadNames.set(uploadId, `output-${counters.uploads}`);
      sessions.set(uploadId, { bytes: body.bytes, contentId: body.contentId, parts: new Map() });
      counters.uploads += 1;
      return json(response, 200, {
        ok: true,
        value: {
          kind: 'session',
          uploadId,
          partCount: Math.max(1, Math.ceil(body.bytes / partBytes)),
          ...(partCopy ? { partCopy: { version: 1, batch: 16 } } : {})
        }
      });
    }
    if (route === '/process/output/copy') {
      const session = sessions.get(body.uploadId);
      const parts = [];
      for (const part of body.parts) {
        // As R2 would answer: the part is the declared bytes only if the source holds them
        // there. The stand knows its objects by their parts, so only whole parts can match.
        const source = stored.get(part.source.contentId);
        const bytes = Math.min(PART, session.bytes - (part.partNumber - 1) * PART);
        const index = part.source.offset / PART;
        const copied =
          Boolean(source) &&
          Number.isInteger(index) &&
          source.partMd5s[index] === part.md5 &&
          Math.min(PART, source.bytes - index * PART) === bytes;
        if (copied) {
          await sleep(copyMs);
          session.parts.set(part.partNumber, part.md5);
          counters.partsCopied += 1;
          counters.outputBytesCopied += bytes;
          if (keepOutputs) {
            const from = await open(path.join(keepOutputs, `${source.name}.mp4`), 'r');
            const file = path.join(keepOutputs, `${uploadNames.get(body.uploadId)}.mp4`);
            const to = await open(file, existsSync(file) ? 'r+' : 'w+');
            try {
              const buffer = Buffer.alloc(bytes);
              await from.read(buffer, 0, bytes, part.source.offset);
              await to.write(buffer, 0, bytes, (part.partNumber - 1) * PART);
            } finally {
              await from.close();
              await to.close();
            }
          }
        }
        parts.push({ partNumber: part.partNumber, copied });
      }
      return json(response, 200, { ok: true, value: { parts } });
    }
    if (route === '/process/output/parts')
      return json(response, 200, {
        ok: true,
        value: {
          parts: body.parts.map(part => ({
            partNumber: part.partNumber,
            url: `${base}/put/${body.uploadId}/${part.partNumber}`
          }))
        }
      });
    if (route === '/process/output/finalize') {
      const session = sessions.get(body.uploadId);
      if (session)
        stored.set(session.contentId, {
          bytes: session.bytes,
          name: uploadNames.get(body.uploadId),
          partMd5s: [...session.parts.entries()].sort((a, b) => a[0] - b[0]).map(part => part[1])
        });
      return json(response, 200, {
        ok: true,
        value: {
          operationId: body.operationId,
          state: 'succeeded',
          materialId: randomUUID(),
          reused: false
        }
      });
    }
    return json(response, 404, { ok: false, error: { code: 'NOT_FOUND' } });
  })().catch(error => {
    response.destroy(error instanceof Error ? error : new Error(String(error)));
  });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
const base = `http://127.0.0.1:${portOf(server)}`;

await rm(work, { recursive: true, force: true });
await mkdir(path.join(work, 'tmp'), { recursive: true });

// The agent as index.ts builds it, with every cache under the bench directory.
const sourceCache = new TeamSourceCache({ root: work });
const transferOptions = { temporaryRoot: path.join(work, 'tmp') };
const transfer =
  wiring === 'current'
    ? new TeamTransferClient(transferOptions)
    : createCachedSpaceTransfer({ ...transferOptions, sourceCache });

const pictureOf = new Map();
const screenCache = {
  resolve: async (_teamId, screens) =>
    screens.map(screen => ({
      slot: screen.slot,
      id: screen.materialId,
      path: pictureOf.get(screen.materialId)
    })),
  pathFor: id => pictureOf.get(id) ?? null,
  evict: async () => undefined
};
const restitch = createRestitchDelegate({
  embedding: () => {
    throw new Error('library screens are not part of this benchmark');
  },
  imagePathFor: async id => pictureOf.get(id) ?? null,
  // Three methods of the cache are all a run touches; the pictures are local files here.
  screenCache: /** @type {any} */ (screenCache),
  bodies: new PreparedBodyCache({ root: work }),
  compatibility: new HevcCompatibility({ root: work }),
  threads: () => null,
  bodyFirst: () => bodyFirst,
  bodyAt: () => indexAhead,
  sharedRepeats: () => sharedSamples
});

const timings = new Map();
const mark = (operationId, name, ms) => {
  const row = timings.get(operationId) ?? {};
  row[name] = (row[name] ?? 0) + ms;
  timings.set(operationId, row);
};
// The pipeline's own stage records, read here by the clock rather than by their buckets.
const stageStarted = new Map();
const pipelineStarted = new Map();
const recoveries = [];
const soundFits = [];
setActiveDiagnosticsLog(
  /** @type {any} */ ({
    record(category, code, props = {}) {
      const run = props.runId;
      if (category !== 'stitcher' || typeof run !== 'string') return true;
      const now = performance.now();
      if (code === 'pipeline_stage_started') {
        stageStarted.set(`${run}|${props.stage}`, now);
        if (!pipelineStarted.has(run)) pipelineStarted.set(run, now);
      } else if (code === 'pipeline_stage_completed') {
        const started = stageStarted.get(`${run}|${props.stage}`);
        if (started !== undefined) mark(run, `stage:${props.stage}`, now - started);
        if (props.stage === 'body') mark(run, 'bodyFromCache', props.fromCache ? 1 : 0);
      } else if (code === 'body_recovery_started') recoveries.push(`${run}:${props.reason}`);
      else if (code === 'body_sound_fitted') soundFits.push(`${run}:${props.at}:${props.gapMs}ms`);
      return true;
    }
  })
);
const timedTransfer = {
  downloadSource: async (request, signal) => {
    const started = performance.now();
    try {
      return await transfer.downloadSource(request, signal);
    } finally {
      mark(request.operationId, 'download', performance.now() - started);
    }
  },
  uploadResult: async (request, signal) => {
    const started = performance.now();
    try {
      mark(request.operationId, 'outputBytes', request.sizeBytes);
      return await transfer.uploadResult(request, signal);
    } finally {
      mark(request.operationId, 'upload', performance.now() - started);
    }
  }
};
const timedDelegate = async input => {
  const started = performance.now();
  try {
    return await restitch(input);
  } finally {
    mark(input.operationId, 'media', performance.now() - started);
    // Everything before the pipeline: reading the source's index and finding its screens.
    const pipeline = pipelineStarted.get(input.operationId);
    if (pipeline !== undefined) mark(input.operationId, 'inspect', pipeline - started);
  }
};
const bridge = new TeamProcessBridge({
  transfer: timedTransfer,
  delegates: { restitch: timedDelegate },
  events: new TeamOperationEvents()
});

const grant = purpose => ({
  ticket: randomUUID().repeat(2),
  purpose,
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  maxRangeBytes: 32 * 1024 * 1024,
  maxUses: 10_000
});
const defaults = {
  builtin: { end: false, start: false, version: 1 },
  configured: true,
  customFinalDurationSeconds: 3120,
  customStartDurationMs: 100,
  endEnabled: true,
  endImageIds: [],
  finalDurationMode: 'random-centered',
  finalDurationRangeSeconds: endRange,
  fitMode: 'cover',
  operation: 'restitch',
  sourceMode: 'drive',
  startDurationMode: 'one-frame',
  startEnabled: true,
  startImageIds: [],
  updatedAt: '2026-10-11T22:08:05.831162+00:00',
  updatedBy: 'f563468c-406d-47de-aab6-f7fcfec4518b'
};

async function variation(index) {
  const operationId = `bench-${label}-${index}`.replace(/[^A-Za-z0-9._:-]/gu, '-');
  const screens = [];
  for (const slot of ['start', 'end']) {
    const picture = pictures[(index * 2 + (slot === 'end' ? 1 : 0)) % pictures.length];
    const id = `${slot}-${index}-${path.basename(picture)}`;
    pictureOf.set(id, picture);
    screens.push({
      slot,
      materialId: id,
      checksum: 'b'.repeat(32),
      mimeType: /\.png$/iu.test(picture) ? 'image/png' : 'image/jpeg',
      fileName: path.basename(picture),
      sizeBytes: (await stat(picture)).size,
      transfer: null
    });
  }
  const started = performance.now();
  const result = await bridge.process({
    operationId,
    toolId: 'restitch',
    options: { defaults, prepared: null, screens, teamId: 'bench-team' },
    sourceGrant: grant('process_input'),
    finalizeGrant: grant('finalize'),
    transferUrl: `${base}/functions/v1/space-storage/agent/source`,
    cloudBaseUrl: `${base}/functions/v1/space-storage`
  });
  if (result.state !== 'succeeded') throw new Error(`variation ${index}: ${result.state}`);
  mark(operationId, 'total', performance.now() - started);
  mark(operationId, 'startedAt', started);
  return operationId;
}

clearRestitchInspections();
const wallStarted = performance.now();
const queue = Array.from({ length: catalogs }, (_, index) => index);
const order = [];
await Promise.all(
  Array.from({ length: Math.min(concurrency, catalogs) }, async () => {
    while (queue.length > 0) order.push(await variation(queue.shift()));
  })
);
const wallSeconds = (performance.now() - wallStarted) / 1000;
server.close();

const seconds = value => Math.round((value ?? 0) / 100) / 10;
const rows = order.map(id => {
  const row = timings.get(id);
  return {
    id,
    download: seconds(row.download),
    media: seconds(row.media),
    upload: seconds(row.upload),
    total: seconds(row.total),
    outputMB: Math.round((row.outputBytes ?? 0) / 1e5) / 10,
    inspect: seconds(row.inspect),
    body: seconds(row['stage:body']),
    bodyFromCache: row.bodyFromCache === 1,
    screens: seconds(row['stage:screens']),
    join: seconds(row['stage:joining']),
    verify: seconds(row['stage:verification']),
    otherStages: seconds((row['stage:silence'] ?? 0) + (row['stage:measurement'] ?? 0))
  };
});
const sum = name => Math.round(rows.reduce((total, row) => total + row[name], 0) * 10) / 10;
// The background worker's wait after every settled variation before it claims again: the idle
// pace as released, half a second on this branch (CLAIM_AFTER_WORK_MS).
const CLAIM_IDLE_SECONDS = wiring === 'current' ? 30 : 0.5;
const summary = {
  label,
  wiring,
  source: path.basename(sourcePath),
  sourceMB: Math.round(sourceBytes / 1e5) / 10,
  catalogs,
  concurrency,
  network: {
    downMbps: Number(options['down-mbps'] ?? 100),
    upMbps: Number(options['up-mbps'] ?? 50),
    edgeMs
  },
  wallSeconds: Math.round(wallSeconds * 10) / 10,
  perVariationSeconds: Math.round((wallSeconds / catalogs) * 10) / 10,
  sums: { download: sum('download'), media: sum('media'), upload: sum('upload') },
  edgeCalls: counters.edgeCalls,
  sourceMBDownloaded: Math.round(counters.sourceBytesServed / 1e5) / 10,
  outputMBUploaded: Math.round(counters.outputBytesReceived / 1e5) / 10,
  outputMBCopied: Math.round(counters.outputBytesCopied / 1e5) / 10,
  partsCopied: counters.partsCopied,
  bodyFirst,
  indexAheadMiB: indexAhead === null ? null : indexAhead / (1024 * 1024),
  sharedSamples,
  claimIdleSeconds: (catalogs - 1) * CLAIM_IDLE_SECONDS,
  bodyRecoveries: recoveries,
  bodySoundFits: soundFits,
  rows
};
console.log(JSON.stringify({ ...summary, rows: undefined }));
console.table(rows);
if (options.tools && order.length > 0) {
  const last = timings.get(order.at(-1));
  console.table(
    toolCalls
      .filter(call => call.at >= last.startedAt && call.at <= last.startedAt + last.total)
      .sort((a, b) => a.at - b.at)
      .map(call => ({
        at: seconds(call.at - last.startedAt),
        seconds: seconds(call.ms),
        tool: call.tool,
        target: call.target
      }))
  );
}
if (options.out) {
  const { appendFile } = await import('node:fs/promises');
  await appendFile(String(options.out), `${JSON.stringify(summary)}\n`);
}
await rm(work, { recursive: true, force: true });
process.exit(0);
