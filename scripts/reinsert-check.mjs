#!/usr/bin/env node
// Finds the places of old inserts in a finished video with the built `packages/shared` code, and
// prints them with the burned-in caption style. It is the check of the 088 core against the
// spike's results (`spike/out/<name>.slots.json`, `.profile.json`), and a way to try a new video.
//
// usage: node scripts/reinsert-check.mjs <video> <labels.json> [--card-as-insert] [--grid-fps]
//   labels.json: {"labels":[{"i":<shot number>,"ai":"main"|"insert"|"card"}, ...]} (the spike's
//   `<name>.haiku.json`). The spike called every card an insert; `--card-as-insert` does the same,
//   to prove the numbers are the same. Without it a card is left alone, as the product does.
// Needs `ffmpeg` and `ffprobe` on PATH and `npm run build -w @video-compressor/shared` done.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const shared = await import(new URL('../packages/shared/dist/index.js', import.meta.url).href);
const {
  CUT_FRAME_BYTES,
  createCutFinder,
  refineSlots,
  persistenceCuts,
  createBandFinder,
  createStyleLearner,
  inkSampleFrames,
  shadowSampleFrames,
  captionCutFrames,
  createCaptionLayerer,
  doubtfulSlots,
  joinZoomJumps,
  keepPresenterLead
} = shared;

const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
const cardAsInsert = process.argv.includes('--card-as-insert');
const [video, labelsFile] = args;
if (!video || !labelsFile) {
  console.error(
    'usage: node scripts/reinsert-check.mjs <video> <labels.json> [--card-as-insert] [--grid-fps]'
  );
  process.exit(2);
}

const probe = JSON.parse(
  execFileSync('ffprobe', [
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=width,height,r_frame_rate',
    '-of',
    'json',
    video
  ]).toString()
).streams[0];
const { width: W, height: H, r_frame_rate: rate } = probe;
const [fn, fd] = rate.split('/').map(Number);
const fps = fn / fd;
// The product reads `fps=<exact rate>`; for a file whose timestamps wobble that adds or drops a few
// frames, so by default the file's own frames are read, as the spike did. `--grid-fps` reads like the product.
const gridFps = process.argv.includes('--grid-fps');
const lead = gridFps ? `fps=${rate},` : '';

/** Runs ffmpeg and hands every frame of `size` bytes to `each` (a copy). */
function read(filter, size, each) {
  return new Promise((resolve, reject) => {
    const ff = spawn(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        video,
        '-an',
        '-vf',
        filter,
        '-fps_mode',
        'passthrough',
        '-pix_fmt',
        'rgb24',
        '-f',
        'rawvideo',
        '-'
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] }
    );
    let pending = Buffer.alloc(0);
    let i = 0;
    ff.stdout.on('data', chunk => {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length >= size) {
        each(Uint8Array.from(pending.subarray(0, size)), i++);
        pending = pending.subarray(size);
      }
    });
    ff.on('close', code => (code === 0 ? resolve(i) : reject(new Error(`ffmpeg ${code}`))));
  });
}
const select = ns => {
  const groups = [];
  for (let i = 0; i < ns.length; i += 40)
    groups.push(
      '(' +
        ns
          .slice(i, i + 40)
          .map(n => `eq(n\\,${n})`)
          .join('+') +
        ')'
    );
  return `select='${groups.join('+')}'`;
};

// 1. shots from tiny frames
const tiny = [];
const finder = createCutFinder(fps);
await read(`${lead}scale=64:64:flags=area`, CUT_FRAME_BYTES, f => {
  tiny.push(f);
  finder.push(f);
});
const cut = finder.finish();

// 2. labels -> places
const raw = JSON.parse(readFileSync(labelsFile, 'utf8')).labels;
const labels = new Map();
for (const l of raw) {
  const kind = l.ai ?? l.kind;
  if (kind === 'main' || kind === 'insert') labels.set(l.i, kind);
  else if (kind === 'card') labels.set(l.i, cardAsInsert ? 'insert' : 'card');
}
const refined = refineSlots({
  fps,
  frames: cut.frames,
  segments: cut.segments,
  labels,
  frameAt: n => tiny[n]
});
// One clip with a zoom move jumps every second and the finder cuts it there: put it back together.
const led = keepPresenterLead(
  refined.slots,
  cut.segments[0]?.end ?? 0,
  n => tiny[n],
  cut.frames,
  fps
);
const joined = joinZoomJumps(led, n => tiny[n], fps);
const slots = joined.slots;

// 3. caption band from the cuts where the picture changes completely
let main = null;
let band = null;
const fullSize = W * H * 3;
const cuts = persistenceCuts(slots, cut.segments, cut.frames);
if (cuts.length) {
  const want = [...new Set(cuts.flatMap(n => [n - 1, n]))].sort((a, b) => a - b);
  const bf = createBandFinder(W, H);
  let prev = null;
  let prevN = -9;
  const wanted = new Set(cuts);
  await read(`${lead}${select(want)}`, fullSize, (f, i) => {
    const n = want[i];
    if (prev && n === prevN + 1 && wanted.has(n)) bf.push(prev, f);
    prev = f;
    prevN = n;
  });
  band = bf.finish();
  main = band.main;
}

// 4. style
let captions = null;
let learned = false;
let shadowFrames = 0;
if (main) {
  const learner = createStyleLearner({ width: W, height: H, main, palette: band.palette });
  const crop = `crop=${W}:${learner.bandBottom - learner.bandTop}:0:${learner.bandTop}`;
  const bandSize = W * (learner.bandBottom - learner.bandTop) * 3;
  if (learner.kind === 'over') {
    const ink = inkSampleFrames(slots);
    if (ink.length)
      await read(`${lead}${select(ink)},${crop}`, bandSize, b => learner.pushInkSample(b));
    learner.finishInks();
    const sh = shadowSampleFrames(slots);
    await read(`${lead}${select(sh)},${crop}`, bandSize, b => learner.pushShadowSample(b));
    const cutFrames = captionCutFrames(cut.segments, cut.frames);
    if (cutFrames.length) {
      const want = [...new Set(cutFrames.flatMap(n => [n - 1, n]))].sort((a, b) => a - b);
      const got = new Map();
      await read(`${lead}${select(want)},${crop}`, bandSize, (b, i) => got.set(want[i], b));
      for (const n of cutFrames)
        if (got.has(n - 1) && got.has(n)) learner.pushCutPair(got.get(n - 1), got.get(n));
    }
  }
  captions = learner.finish();
  learned = learner.learned;
  shadowFrames = learner.shadowFrames;
}

// 5. doubtful places: a few frames of each, through the same layer the preview draws
let doubtful = [];
let letterStats = [];
if (captions && captions.kind === 'over' && slots.length) {
  const picks = slots.map(s => {
    const out = [];
    const step = Math.max(1, Math.floor((s.end - s.start) / 6));
    for (let n = s.start + 1; n < s.end - 1 && out.length < 6; n += step) out.push(n);
    return out;
  });
  const flat = picks.flat();
  const layerer = createCaptionLayerer(W, captions);
  const out = new Uint8ClampedArray(W * layerer.height * 4);
  const stats = slots.map(() => ({ kept: 0, unsure: 0, dropped: 0 }));
  const owner = picks.flatMap((p, i) => p.map(() => i));
  const crop = `crop=${W}:${layerer.height}:0:${captions.top}`;
  if (flat.length) {
    await read(`${lead}${select(flat)},${crop}`, W * layerer.height * 3, (b, i) => {
      const r = layerer.layer(b, 3, out);
      stats[owner[i]].kept += r.kept;
      stats[owner[i]].unsure += r.unsure;
      stats[owner[i]].dropped += r.dropped;
    });
  }
  doubtful = doubtfulSlots(stats, learned);
  letterStats = stats;
}

// 6. against the spike
const name = path.basename(labelsFile).replace(/\.haiku\.json$|\.json$/, '');
const dir = path.dirname(labelsFile);
const compare = { name };
const spikeSlots = path.join(dir, `${name}.slots.json`);
if (existsSync(spikeSlots)) {
  const ref = JSON.parse(readFileSync(spikeSlots, 'utf8'));
  const mine = slots.map(s => [s.start, s.end]);
  const same = (p, q) => p[0] === q[0] && p[1] === q[1];
  const exact = mine.filter(p => ref.slots.some(q => same(p, q))).length;
  // Edge shift: each edge of a found place against the nearest edge of the spike's places.
  const edges = ref.slots.flat();
  const shifts = mine
    .flat()
    .map(n => edges.reduce((best, e) => (Math.abs(e - n) < Math.abs(best) ? e - n : best), 1e9));
  const maxShift = shifts.reduce((m, d) => Math.max(m, Math.abs(d)), 0);
  compare.slots = {
    found: mine.length,
    spike: ref.slots.length,
    identical: exact,
    edgesOff: shifts.filter(d => d !== 0).length,
    edgesOffOver2: shifts.filter(d => Math.abs(d) > 2).length,
    maxShift,
    framesFound: cut.frames,
    framesSpike: ref.frames
  };
}
const spikeProfile = path.join(dir, `${name}.profile.json`);
if (existsSync(spikeProfile) && captions) {
  const ref = JSON.parse(readFileSync(spikeProfile, 'utf8'));
  compare.style = {
    inks: captions.inks,
    spikeInks: ref.inks,
    shadow: captions.shadow,
    spikeShadow: ref.alpha.slice(1),
    band: [captions.top, captions.bottom],
    spikeBand: ref.band,
    shadowFrames,
    spikeShadowFrames: ref.frames
  };
}
console.log(
  JSON.stringify(
    {
      video: path.basename(video),
      grid: { fps, frames: cut.frames, width: W, height: H },
      slots,
      captions,
      doubtful,
      letterStats,
      band: main,
      joins: joined.joins.map(j => ({
        at: j.at,
        diff: +j.match.diff.toFixed(2),
        zoom: +j.match.zoom.toFixed(3),
        color: +j.match.color.toFixed(2)
      })),
      keptSeams: joined.kept.map(j => ({
        at: j.at,
        why: j.why,
        cutAt: j.cutAt,
        diff: +j.match.diff.toFixed(2),
        color: +j.match.color.toFixed(2)
      })),
      slotsBeforeJoin: refined.slots.length,
      compare
    },
    null,
    1
  )
);
