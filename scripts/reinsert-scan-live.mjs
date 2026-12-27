#!/usr/bin/env node
// Runs the agent's real "find the old inserts" job (`apps/agent/src/reinsert/scan.ts`) on a local
// video, with the real FFmpeg, and compares the places with the spike's (`<name>.slots.json`).
// The paid step is played by a labels file: the spike's `<name>.haiku.json`.
//
// usage: npx tsx scripts/reinsert-scan-live.mjs <video> <labels.json> [--card-as-insert]
//   labels.json: {"labels":[{"i":<shot number>,"ai":"main"|"insert"|"card"}, ...]}
//   (or {"n","kind"}). The spike called every card an insert; `--card-as-insert` does the same.
// Needs `ffmpeg`/`ffprobe` on PATH (or FFMPEG_PATH/FFPROBE_PATH) and `npm run build -w @video-compressor/shared`.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const { ReinsertScanner } = await import(
  new URL('../apps/agent/src/reinsert/scan.ts', import.meta.url).href
);

const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
const cardAsInsert = process.argv.includes('--card-as-insert');
const [video, labelsFile] = args;
if (!video || !labelsFile) {
  console.error(
    'usage: npx tsx scripts/reinsert-scan-live.mjs <video> <labels.json> [--card-as-insert]'
  );
  process.exit(2);
}

const timings = {};
const scanner = new ReinsertScanner({
  // The video is already on disk; there is nothing to download.
  transfer: {
    downloadSource: async () => ({
      workspace: path.dirname(path.resolve(video)),
      file: path.resolve(video),
      sizeBytes: 0,
      sourceVersion: null,
      sourceChecksum: null,
      cleanup: async () => undefined
    })
  },
  onStage: (stage, ms) => (timings[stage] = ms)
});

const started = Date.now();
const { id } = scanner.start({ contentKey: 'live', transferUrl: 'https://x.test/a', grant: {} });
const wait = async accept => {
  for (;;) {
    const state = scanner.status(id);
    if (accept(state)) return state;
    if (state.state === 'failed') throw new Error(`scan failed: ${state.errorCode}`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
};

const asking = await wait(s => s.state === 'asking');
const raw = JSON.parse(readFileSync(labelsFile, 'utf8')).labels;
const said = new Map();
for (const l of raw) {
  const kind = l.ai ?? l.kind;
  said.set(l.i ?? l.n, kind === 'card' && cardAsInsert ? 'insert' : kind);
}
// Only the shots that were asked about get a label; the spike labelled a few more or fewer.
const labels = asking.frames.map(({ n }) => ({ n, kind: said.get(n) ?? 'main' }));
const missing = asking.frames.filter(({ n }) => !said.has(n)).map(f => f.n);
const outcome = scanner.labels(id, { labels });
if (outcome !== 'accepted') throw new Error(`labels refused: ${outcome}`);
const done = await wait(s => s.state === 'done');
const totalMs = Date.now() - started;
const { found } = done;

const name = path.basename(labelsFile).replace(/\.haiku\.json$|\.json$/, '');
const dir = path.dirname(labelsFile);
const compare = { name };
const spikeSlots = path.join(dir, `${name}.slots.json`);
if (existsSync(spikeSlots)) {
  const ref = JSON.parse(readFileSync(spikeSlots, 'utf8'));
  const mine = found.slots.map(s => [s.start, s.end]);
  const same = (p, q) => p[0] === q[0] && p[1] === q[1];
  const edges = ref.slots.flat();
  const shifts = mine
    .flat()
    .map(n => edges.reduce((best, e) => (Math.abs(e - n) < Math.abs(best) ? e - n : best), 1e9));
  compare.slots = {
    found: mine.length,
    spike: ref.slots.length,
    identical: mine.filter(p => ref.slots.some(q => same(p, q))).length,
    edgesOff: shifts.filter(d => d !== 0).length,
    edgesOffOver2: shifts.filter(d => Math.abs(d) > 2).length,
    maxShift: shifts.reduce((m, d) => Math.max(m, Math.abs(d)), 0),
    framesFound: found.grid.frames,
    framesSpike: ref.frames,

    mineList: mine.map(p => p.join('-')).join(' ')
  };
}
console.log(
  JSON.stringify(
    {
      video: path.basename(video),
      grid: found.grid,
      askedShots: asking.frames.length,
      labelsMissing: missing,
      timingsMs: { ...timings, total: totalMs },
      slots: found.slots.length,
      captions: found.captions,
      doubtful: found.doubtful,
      compare
    },
    null,
    1
  )
);
