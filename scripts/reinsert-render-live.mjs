#!/usr/bin/env node
// Live proof of the 088 render: replaces the old inserts of a finished video with clips of another,
// through the agent's own `renderInsertsVariation`, then checks the file frame by frame.
//
// usage: npx tsx scripts/reinsert-render-live.mjs [--seconds 20 | --full] [--style style.json]
//          [--no-bitrate] [--crf 18] [--x264] [--video <main.mp4>] [--slots <slots.json>] [--clips <clip.mp4>] [--out <dir>]
//   style.json: what `scripts/reinsert-check.mjs` prints (its `captions`), or just that object.
//   Without it the style is learned by running reinsert-check on the video (slow, once).
// --no-bitrate renders at the old fixed quality, for the before-and-after of the file size.
// Needs `npm run build -w @video-compressor/shared` and `ffmpeg`/`ffprobe` on PATH.
// Prints one JSON report; the frames it looked at are written to ~/Downloads/reinsert-render-check-*.png.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SPIKE = '/Volumes/LaCie/DevData/Soty/fleur/reinsert/spike';
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const full = process.argv.includes('--full');
const seconds = Number(arg('--seconds', '20'));
const video = arg('--video', `${SPIKE}/src/v04_fr_ignis.mp4`);
const slotsFile = arg('--slots', `${SPIKE}/out/v04_fr_ignis.slots.json`);
const clipFile = arg('--clips', `${SPIKE}/src/v02_tr_vidos1.mp4`);
const outDir = arg('--out', path.join(os.tmpdir(), 'reinsert-render-live'));
const downloads = path.join(os.homedir(), 'Downloads');
mkdirSync(outDir, { recursive: true });

// --x264: the agent picks VideoToolbox on arm64 only; say x64 so it takes the software encoder.
if (process.argv.includes('--x264')) Object.defineProperty(process, 'arch', { value: 'x64' });

const { frameMs } = await import(new URL('../packages/shared/dist/index.js', import.meta.url).href);
const { renderInsertsVariation } = await import(
  new URL('../apps/agent/src/inserts/render.ts', import.meta.url).href
);

const { sourceVideoBitrate } = await import(
  new URL('../apps/agent/src/inserts/delegate.ts', import.meta.url).href
);
const { probeMedia } = await import(
  new URL('../apps/agent/src/ffmpeg/tools.ts', import.meta.url).href
);
const { statSync } = await import('node:fs');

const run = (cmd, args) => execFileSync(cmd, args, { maxBuffer: 1 << 28 });
const probe = (file, entries, select) =>
  JSON.parse(
    run('ffprobe', [
      '-v',
      'error',
      ...(select ? ['-select_streams', select] : []),
      '-show_entries',
      entries,
      '-of',
      'json',
      file
    ]).toString()
  );

// 1. the finished video (its first `seconds` when not --full) and what is known of it
const v = probe(video, 'stream=width,height,r_frame_rate', 'v:0').streams[0];
const [fn, fd] = v.r_frame_rate.split('/').map(Number);
const fps = fn / fd;
const W = v.width;
const H = v.height;
let mainPath = video;
if (!full) {
  mainPath = path.join(outDir, `main-${seconds}s.mp4`);
  // Stream copy: the sound of the cut is then exactly the input's, packet for packet.
  run('ffmpeg', ['-v', 'error', '-y', '-i', video, '-t', String(seconds), '-c', 'copy', mainPath]);
}
const countFrames = file =>
  Number(
    execFileSync('ffprobe', [
      '-v',
      'error',
      '-count_frames',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=nb_read_frames',
      '-of',
      'csv=p=0',
      file
    ])
      .toString()
      .trim()
  );
const mainFrames = countFrames(mainPath);
// The bitrate the delegate would hand the render: the source's own, read the way the agent reads it.
const sourceBitrate = process.argv.includes('--no-bitrate')
  ? null
  : await sourceVideoBitrate(await probeMedia(mainPath), mainPath);

// 2. the caption style
let captions;
const styleFile = arg('--style', null);
if (styleFile) {
  const parsed = JSON.parse(readFileSync(styleFile, 'utf8'));
  captions = 'captions' in parsed ? parsed.captions : parsed;
} else {
  const labels = slotsFile.replace(/\.slots\.json$/, '.haiku.json');
  const printed = execFileSync('node', ['scripts/reinsert-check.mjs', video, labels], {
    maxBuffer: 1 << 28
  });
  captions = JSON.parse(printed.toString()).captions;
  writeFileSync(path.join(outDir, 'style.json'), JSON.stringify(captions, null, 1));
}

// 3. the places (frames of the video's grid) that fit in what is rendered, and the clips for them
const places = JSON.parse(readFileSync(slotsFile, 'utf8')).slots.filter(
  ([, end]) => end <= mainFrames
);
const clipSeconds = Number(probe(clipFile, 'format=duration').format.duration);
const clipOffsets = [8, 12, 63, 90, 120, 30];
const grid = { fps };
const inserts = places.map(([start, end], i) => {
  const startMs = frameMs(grid, start);
  const endMs = frameMs(grid, end);
  // The last place takes a clip that ends before the place does: it must stand on its last frame.
  const short = i === places.length - 1;
  const offsetMs = short
    ? Math.floor((clipSeconds - (endMs - startMs) / 1000 / 2) * 1000)
    : clipOffsets[i % clipOffsets.length] * 1000;
  return {
    slotIndex: i,
    startMs,
    endMs,
    folder: 'live',
    kind: 'fill',
    clipKey: `live/${i}`,
    clipOffsetMs: offsetMs,
    loop: false,
    reused: false,
    zoom: 'none',
    clipPath: clipFile,
    hasAudio: true
  };
});

// 4. the render
const output = path.join(outDir, full ? 'reinsert-full.mp4' : `reinsert-${seconds}s.mp4`);
const started = Date.now();
const rendered = await renderInsertsVariation({
  mainPath,
  outputPath: output,
  width: W,
  height: H,
  frameRate: fps,
  hasAudio: true,
  inserts,
  hook: null,
  music: null,
  voiceVolume: 1,
  crf: Number(arg('--crf', '18')),
  totalMs: Math.round((mainFrames / fps) * 1000),
  reinsert: { fps, captions, ...(sourceBitrate ? { sourceBitrate } : {}) },
  onProgress: f => process.stderr.write(`\r${Math.round(f * 100)}%`)
});
const renderMs = Date.now() - started;
process.stderr.write('\n');
if (!rendered.ok) {
  console.error(rendered.result.stderr);
  process.exit(1);
}

// 5. the file against the input: frames, duration, sound
const count = file => {
  const s = probe(file, 'stream=duration,r_frame_rate', 'v:0');
  return {
    frames: countFrames(file),
    duration: s.streams[0].duration,
    rate: s.streams[0].r_frame_rate
  };
};
const audio = file => {
  const s = probe(file, 'stream=codec_name,sample_rate,channels,duration,bit_rate', 'a:0')
    .streams[0];
  const packets = execFileSync('ffprobe', [
    '-v',
    'error',
    '-select_streams',
    'a:0',
    '-show_entries',
    'packet=pts,size',
    '-of',
    'csv=p=0',
    file
  ])
    .toString()
    .trim()
    .split('\n').length;
  return { ...s, packets };
};
const inCount = count(mainPath);
const outCount = count(output);

// 6. frames at the edges of every place: new clip inside, the video outside
const frameRaw = (file, filter, seek) => {
  const r = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      ...(seek === undefined ? [] : ['-ss', String(seek)]),
      '-i',
      file,
      '-vf',
      filter,
      '-frames:v',
      '1',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      '-'
    ],
    { maxBuffer: 1 << 28 }
  );
  return r.stdout;
};
const nth = n => `select=eq(n\\,${n})`;
const rows = captions ? captions.top : H;
// Above the caption strip only: there the new clip and the old video are the whole picture.
const above = `crop=${W}:${rows}:0:0`;
const psnr = (a, b) => {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += (a[i] - b[i]) ** 2;
  const mse = sum / a.length;
  return mse === 0 ? 99 : 10 * Math.log10((255 * 255) / mse);
};
const png = (file, n, name) => {
  const target = path.join(downloads, `reinsert-render-check-${name}.png`);
  run('ffmpeg', ['-v', 'error', '-y', '-i', file, '-vf', nth(n), '-frames:v', '1', target]);
  return target;
};
// A clip that ends early stands on its last frame, so a time past its end asks for that frame.
const clipDuration = clipSeconds;
const clipFrame = (placement, n, first) =>
  frameRaw(
    clipFile,
    `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},${above}`,
    Math.min(placement.clipOffsetMs / 1000 + (n - first) / fps, clipDuration - 0.1)
  );
// Which place a frame stands in, if any: a frame next to another place belongs to that one.
const ownerOf = n => places.findIndex(([start, end]) => n >= start && n < end);

const checks = [];
const pngs = [];
for (const [i, [start, end]] of places.entries()) {
  const probes = [start - 1, start, end - 1, end]
    .filter(n => n >= 0 && n < mainFrames)
    .map(n => ({ n, owner: ownerOf(n) }));
  for (const p of probes) {
    const got = frameRaw(output, `${nth(p.n)},${above}`);
    const old = frameRaw(mainPath, `${nth(p.n)},${above}`);
    const clip = p.owner >= 0 ? clipFrame(inserts[p.owner], p.n, places[p.owner][0]) : null;
    const toMain = psnr(got, old);
    const toClip = clip ? psnr(got, clip) : null;
    // An output frame is what it should be when it is far closer to that source than to the other.
    const ok = toClip === null ? toMain > 30 : toClip > toMain + 6;
    checks.push({
      place: i,
      frame: p.n,
      expect: p.owner >= 0 ? `clip of place ${p.owner}` : 'main',
      psnrMain: +toMain.toFixed(1),
      psnrClip: toClip === null ? null : +toClip.toFixed(1),
      ok
    });
    // The two edges of the first place are kept as pictures to look at: the whole frame.
    if (i < 2 || i === places.length - 1)
      pngs.push(png(output, p.n, `place${i}-frame${p.n}-${p.owner >= 0 ? 'clip' : 'main'}`));
  }
}
// The same frame of the old video, for the eye: where the captions stood.
if (places[0]) pngs.push(png(mainPath, places[0][0] + 20, 'old-video-inside-place0'));
if (places[0]) pngs.push(png(output, places[0][0] + 20, 'new-video-inside-place0'));

// 7. the quality of every frame outside the places (three frames of margin), against the input's,
// from ffmpeg's own psnr filter: the whole frame, captions included.
const statsFile = path.join(outDir, 'psnr.log');
run('ffmpeg', [
  '-v',
  'error',
  '-y',
  '-i',
  output,
  '-i',
  mainPath,
  '-lavfi',
  `psnr=stats_file=${statsFile}`,
  '-f',
  'null',
  '-'
]);
const outsidePsnr = readFileSync(statsFile, 'utf8')
  .trim()
  .split('\n')
  .map(line => Object.fromEntries(line.split(' ').map(part => part.split(':'))))
  .filter(row => {
    const n = Number(row.n) - 1;
    return places.every(([start, end]) => n < start - 3 || n > end + 3);
  })
  .map(row => (row.psnr_avg === 'inf' ? 99 : Number(row.psnr_avg)))
  .sort((a, b) => a - b);
const videoBitrate = file =>
  Number(probe(file, 'stream=bit_rate', 'v:0').streams[0].bit_rate) ||
  Math.round(
    ((statSync(file).size * 8) / Number(probe(file, 'format=duration').format.duration)) * 0.95
  );
const sizes = {
  inputBytes: statSync(mainPath).size,
  outputBytes: statSync(output).size,
  ratio: +(statSync(output).size / statSync(mainPath).size).toFixed(3),
  sourceBitrateUsed: sourceBitrate,
  inputVideoBitrate: videoBitrate(mainPath),
  outputVideoBitrate: videoBitrate(output)
};
const quality = {
  framesLooked: outsidePsnr.length,
  psnrOutsidePlacesMin: +outsidePsnr[0].toFixed(1),
  psnrOutsidePlacesP5: +outsidePsnr[Math.floor(outsidePsnr.length / 20)].toFixed(1),
  psnrOutsidePlacesMean: +(outsidePsnr.reduce((a, b) => a + b, 0) / outsidePsnr.length).toFixed(1)
};

console.log(
  JSON.stringify(
    {
      fps,
      sizes,
      quality,
      places: places.length,
      renderSeconds: +(renderMs / 1000).toFixed(1),
      videoSeconds: +(inCount.frames / fps).toFixed(2),
      input: { ...inCount, audio: audio(mainPath) },
      output: { ...outCount, audio: audio(output), file: output },
      framesEqual: inCount.frames === outCount.frames,
      edges: checks,
      allEdgesOk: checks.every(c => c.ok),
      pngs
    },
    null,
    1
  )
);
if (!existsSync(output)) process.exit(1);
