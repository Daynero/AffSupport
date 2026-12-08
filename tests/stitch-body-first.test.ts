import { mkdtemp, open, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildConcatArgs, concatListContents } from '../apps/agent/src/ffmpeg/stitch-presets.js';
import { topLevelLayout, writeBodyFirst } from '../apps/agent/src/stitcher/body-first.js';
import { runTool } from '../apps/agent/src/stitcher/run.js';
import { describeRequiring } from './support/requires.js';
import { ffmpegBinaries } from './support/toolchain.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

/**
 * A re-stitched result rearranged with the body's bytes first, against a real media engine.
 *
 * Two things are claimed and both are checked on real files: that the rearranged file is the
 * same media — every packet of every track, and every decoded frame — and that two variations
 * of one body begin with the same bytes, which is the whole reason to rearrange.
 */

let directory = '';
let body = '';
/** Two variations of one body: other pictures, and screens of other lengths. */
const variations: { intro: string; outro: string; joined: string }[] = [];

async function ffmpeg(args: string[]): Promise<void> {
  const result = await runTool('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
  expect(result.code, result.stderr).toBe(0);
}

/** A part as the pipeline makes its own: H.264 and stereo AAC at one size and rate. */
async function part(name: string, picture: string, sound: string, seconds: number) {
  const file = path.join(directory, name);
  await ffmpeg([
    '-f',
    'lavfi',
    '-i',
    `${picture}${picture.includes('=') ? ':' : '='}size=320x240:rate=30:duration=${seconds}`,
    '-f',
    'lavfi',
    '-i',
    sound,
    '-t',
    String(seconds),
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-pix_fmt',
    'yuv420p',
    '-g',
    '30',
    '-c:a',
    'aac',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-b:a',
    '96k',
    file
  ]);
  return file;
}

async function join(name: string, segments: string[]): Promise<string> {
  const listPath = path.join(directory, `${name}.txt`);
  const output = path.join(directory, `${name}.mp4`);
  await writeFile(listPath, concatListContents(segments), 'utf8');
  const result = await runTool('ffmpeg', buildConcatArgs({ listPath, output, groupSamples: true }));
  expect(result.code, result.stderr).toBe(0);
  return output;
}

/** Every packet of one track as the demuxer reads it: timestamps, length, size, flags. */
async function packetTable(file: string, track: string): Promise<string> {
  const result = await runTool('ffprobe', [
    '-v',
    'error',
    '-select_streams',
    track,
    '-show_entries',
    'packet=pts,dts,duration,size,flags',
    '-of',
    'csv',
    file
  ]);
  expect(result.code, result.stderr).toBe(0);
  return result.stdout.trim();
}

/** A checksum of every frame of one track: the stored bytes (`copy`) or the decoded ones. */
async function frameChecksums(file: string, track: string, decoded: boolean): Promise<string> {
  const result = await runTool('ffmpeg', [
    '-v',
    'error',
    '-i',
    file,
    '-map',
    `0:${track}`,
    ...(decoded ? [] : ['-c', 'copy']),
    '-f',
    'framecrc',
    '-'
  ]);
  expect(result.code, result.stderr).toBe(0);
  return result.stdout
    .split('\n')
    .filter(line => line && !line.startsWith('#'))
    .join('\n');
}

async function streamFacts(file: string): Promise<string> {
  const result = await runTool('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'stream=codec_name,r_frame_rate,avg_frame_rate,nb_frames,duration,start_time,time_base:format=duration,start_time',
    '-of',
    'compact',
    file
  ]);
  expect(result.code, result.stderr).toBe(0);
  return result.stdout.trim();
}

async function leading(file: string, bytes: number): Promise<Buffer> {
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

describeRequiring(ffmpegBinaries, 'a result with the body first', () => {
  beforeAll(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'soty-body-first-'));
    body = await part('body.mp4', 'testsrc2', 'sine=frequency=440:sample_rate=48000', 6);
    for (const [index, [colour, introSeconds, outroSeconds]] of (
      [
        ['red', 0.2, 3],
        ['green', 0.5, 4.3]
      ] as const
    ).entries()) {
      const intro = await part(
        `intro-${index}.mp4`,
        `color=c=${colour}`,
        'anullsrc=r=48000:cl=stereo',
        introSeconds
      );
      const outro = await part(
        `outro-${index}.mp4`,
        `color=c=${colour}`,
        'anullsrc=r=48000:cl=stereo',
        outroSeconds
      );
      variations.push({
        intro,
        outro,
        joined: await join(`joined-${index}`, [intro, body, outro])
      });
    }
  }, 120_000);

  afterAll(async () => {
    await removeTemporaryDirectory(directory);
  });

  it('holds the same media: every packet and every decoded frame of both tracks', async () => {
    const { intro, outro, joined } = variations[0]!;
    const output = path.join(directory, 'same-media.mp4');
    const before = await readFile(joined);
    const laid = await writeBodyFirst({
      joined,
      output,
      segments: [intro, body, outro],
      bodyIndex: 1,
      minLeadingBytes: 64 * 1024
    });
    if (!laid.ok) throw new Error(laid.reason);
    // The joined file is only read.
    expect((await readFile(joined)).equals(before)).toBe(true);
    // The body's samples, then the screens', then the index — which the join had put first.
    expect(await topLevelLayout(joined)).toEqual(['ftyp', 'moov', 'free', 'mdat']);
    expect(await topLevelLayout(output)).toEqual(['ftyp', 'mdat', 'mdat', 'moov']);
    expect((await stat(output)).size).toBe(laid.sizeBytes);
    // The same samples and an index of much the same length: nothing was added or dropped.
    expect(Math.abs(laid.sizeBytes - before.length)).toBeLessThan(4096);

    expect(await streamFacts(output)).toBe(await streamFacts(joined));
    for (const track of ['v:0', 'a:0']) {
      const packets = await packetTable(joined, track);
      expect(packets.split('\n').length).toBeGreaterThan(100);
      expect(await packetTable(output, track)).toBe(packets);
      for (const decoded of [false, true]) {
        const frames = await frameChecksums(joined, track, decoded);
        expect(frames.split('\n').length).toBeGreaterThan(100);
        expect(await frameChecksums(output, track, decoded)).toBe(frames);
      }
    }
  }, 120_000);

  it('begins two variations of one body with the same bytes', async () => {
    const laid = [];
    for (const [index, { intro, outro, joined }] of variations.entries()) {
      const output = path.join(directory, `variation-${index}.mp4`);
      const result = await writeBodyFirst({
        joined,
        output,
        segments: [intro, body, outro],
        bodyIndex: 1,
        minLeadingBytes: 64 * 1024
      });
      if (!result.ok) throw new Error(result.reason);
      laid.push({ output, ...result });
    }
    const [first, second] = laid as [(typeof laid)[number], (typeof laid)[number]];
    // The leading bytes are the body's and nothing else's: the same length for both, and
    // nearly the whole body file (which also carries its own index).
    expect(second.leadingBytes).toBe(first.leadingBytes);
    expect(first.bodyBytes).toBeGreaterThan((await stat(body)).size * 0.9);
    expect(first.leadingBytes).toBeGreaterThan(first.bodyBytes);
    const a = await leading(first.output, first.leadingBytes);
    const b = await leading(second.output, second.leadingBytes);
    expect(a.length).toBe(first.leadingBytes);
    expect(a.equals(b)).toBe(true);
    // And they stop being the same right there: what follows is each variation's own screens.
    expect(
      (await leading(first.output, first.leadingBytes + 4096)).equals(
        await leading(second.output, second.leadingBytes + 4096)
      )
    ).toBe(false);
    // As the join wrote them, the same two files differ from their first kilobytes on: the
    // body lies behind an index and an intro of another length in each.
    const joinedA = await readFile(variations[0]!.joined);
    const joinedB = await readFile(variations[1]!.joined);
    expect(joinedA.subarray(0, 65_536).equals(joinedB.subarray(0, 65_536))).toBe(false);
  }, 120_000);

  it('keeps the index in front with the body at a place of its own, the same in every variation', async () => {
    // A part of 64 KiB and the body at 32 KiB: the shape of 16 MiB and 2 MiB, in small.
    const part = 64 * 1024;
    const bodyAt = 32 * 1024;
    const laid = [];
    for (const [index, { intro, outro, joined }] of variations.entries()) {
      const output = path.join(directory, `index-ahead-${index}.mp4`);
      const result = await writeBodyFirst({
        joined,
        output,
        segments: [intro, body, outro],
        bodyIndex: 1,
        minLeadingBytes: part,
        bodyAtBytes: bodyAt
      });
      if (!result.ok) throw new Error(result.reason);
      laid.push({ output, joined, ...result });
    }
    const [first, second] = laid as [(typeof laid)[number], (typeof laid)[number]];
    for (const { output, joined, sizeBytes } of laid) {
      // The shape a muxer gives a file: the index, padding, then the samples.
      expect(await topLevelLayout(output)).toEqual(['ftyp', 'moov', 'free', 'mdat', 'mdat']);
      expect((await stat(output)).size).toBe(sizeBytes);
      // Longer than the joined file by the padding at most.
      expect(sizeBytes - (await stat(joined)).size).toBeLessThan(bodyAt);
      expect(await streamFacts(output)).toBe(await streamFacts(joined));
      for (const track of ['v:0', 'a:0']) {
        expect(await packetTable(output, track)).toBe(await packetTable(joined, track));
        for (const decoded of [false, true])
          expect(await frameChecksums(output, track, decoded)).toBe(
            await frameChecksums(joined, track, decoded)
          );
      }
    }
    // The body is the same bytes at the same place in both files…
    expect(second.leadingBytes).toBe(first.leadingBytes);
    const a = await readFile(first.output);
    const b = await readFile(second.output);
    const end = bodyAt + first.leadingBytes;
    expect(a.subarray(bodyAt, end).equals(b.subarray(bodyAt, end))).toBe(true);
    expect(a.subarray(bodyAt + 4, bodyAt + 8).toString('latin1')).toBe('mdat');
    // …so every whole part inside it is equal, and only the first part, which holds each
    // variation's own index, is not.
    expect(a.subarray(0, part).equals(b.subarray(0, part))).toBe(false);
    const wholeParts = Math.floor(end / part) - 1;
    expect(wholeParts).toBeGreaterThan(1);
    for (let n = 1; n <= wholeParts; n += 1)
      expect(
        a.subarray(n * part, (n + 1) * part).equals(b.subarray(n * part, (n + 1) * part))
      ).toBe(true);
  }, 120_000);

  it('refuses a place for the body that the index does not fit before, or that leaves no whole part', async () => {
    const { intro, outro, joined } = variations[0]!;
    const output = path.join(directory, 'index-ahead-refused.mp4');
    const ask = (bodyAtBytes: number, part: number) =>
      writeBodyFirst({
        joined,
        output,
        segments: [intro, body, outro],
        bodyIndex: 1,
        minLeadingBytes: part,
        bodyAtBytes
      });
    // 64 bytes into the file is inside the index.
    expect(await ask(64, 4 * 1024)).toEqual({ ok: false, reason: 'layout' });
    // No whole part of 64 MiB lies inside a body of a few hundred kilobytes.
    expect(await ask(32 * 1024, 64 * 1024 * 1024)).toEqual({ ok: false, reason: 'small' });
    await expect(stat(output)).rejects.toMatchObject({ code: 'ENOENT' });
  }, 120_000);

  it('is the body alone when the screens were removed', async () => {
    const joined = await join('body-only', [body]);
    const output = path.join(directory, 'body-only-laid.mp4');
    const laid = await writeBodyFirst({
      joined,
      output,
      segments: [body],
      bodyIndex: 0,
      minLeadingBytes: 64 * 1024
    });
    if (!laid.ok) throw new Error(laid.reason);
    expect(await topLevelLayout(output)).toEqual(['ftyp', 'mdat', 'moov']);
    for (const track of ['v:0', 'a:0'])
      expect(await frameChecksums(output, track, false)).toBe(
        await frameChecksums(joined, track, false)
      );
  }, 120_000);

  it('refuses, and leaves nothing behind, when the parts do not add up to the result', async () => {
    const { outro, joined } = variations[0]!;
    const output = path.join(directory, 'refused.mp4');
    // The intro is not named: the body's samples cannot be told from the screens'.
    const laid = await writeBodyFirst({
      joined,
      output,
      segments: [body, outro],
      bodyIndex: 0,
      minLeadingBytes: 64 * 1024
    });
    expect(laid).toEqual({ ok: false, reason: 'sample_count' });
    await expect(stat(output)).rejects.toMatchObject({ code: 'ENOENT' });
  }, 120_000);

  it('refuses a body too small to fill a part, and a file that is not a joined result', async () => {
    const { intro, outro, joined } = variations[0]!;
    const output = path.join(directory, 'small.mp4');
    expect(
      await writeBodyFirst({
        joined,
        output,
        segments: [intro, body, outro],
        bodyIndex: 1,
        minLeadingBytes: 16 * 1024 * 1024
      })
    ).toEqual({ ok: false, reason: 'small' });
    await expect(stat(output)).rejects.toMatchObject({ code: 'ENOENT' });

    const notMedia = path.join(directory, 'not-media.mp4');
    await writeFile(notMedia, Buffer.alloc(4096, 7));
    const refused = await writeBodyFirst({
      joined: notMedia,
      output,
      segments: [intro, body, outro],
      bodyIndex: 1,
      minLeadingBytes: 1
    });
    expect(refused.ok).toBe(false);
    await expect(stat(output)).rejects.toMatchObject({ code: 'ENOENT' });

    // A rearranged file is not rearranged again: it is no longer what the join writes.
    const once = path.join(directory, 'once.mp4');
    const first = await writeBodyFirst({
      joined,
      output: once,
      segments: [intro, body, outro],
      bodyIndex: 1,
      minLeadingBytes: 64 * 1024
    });
    expect(first.ok).toBe(true);
    expect(
      await writeBodyFirst({
        joined: once,
        output,
        segments: [intro, body, outro],
        bodyIndex: 1,
        minLeadingBytes: 64 * 1024
      })
    ).toEqual({ ok: false, reason: 'layout' });
  }, 120_000);

  it('stops when the run is cancelled', async () => {
    const { intro, outro, joined } = variations[0]!;
    const output = path.join(directory, 'cancelled.mp4');
    const controller = new AbortController();
    controller.abort();
    expect(
      await writeBodyFirst({
        joined,
        output,
        segments: [intro, body, outro],
        bodyIndex: 1,
        minLeadingBytes: 64 * 1024,
        signal: controller.signal
      })
    ).toEqual({ ok: false, reason: 'cancelled' });
    await expect(stat(output)).rejects.toMatchObject({ code: 'ENOENT' });
  }, 120_000);
});
