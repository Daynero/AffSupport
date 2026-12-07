import { mkdtemp, open, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildConcatArgs, concatListContents } from '../apps/agent/src/ffmpeg/stitch-presets.js';
import {
  topLevelLayout,
  writeBodyFirst,
  writeSharedRepeats
} from '../apps/agent/src/stitcher/body-first.js';
import { runTool } from '../apps/agent/src/stitcher/run.js';
import { describeRequiring } from './support/requires.js';
import { ffmpegBinaries } from './support/toolchain.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

/**
 * A re-stitched result whose repeated runs of samples are stored once, against a real media
 * engine.
 *
 * The claim is that nothing a reader gets has changed: every packet of every track with its
 * timestamps, size and key-frame mark, every stored and every decoded frame, the frame rates
 * and the frame count. And that the bytes at the place the index names for a sample are that
 * sample's bytes — which is all a reader that asks for a range of the file relies on.
 */

let directory = '';
let body = '';
let intro = '';
/**
 * A detailed picture held for a minute, assembled the way the pipeline assembles a held screen
 * (ffmpeg/held-picture.ts): one group of pictures encoded, then repeated by stream copy. Six
 * key frames that are one, and the same empty frames after each.
 */
let held = '';
let joined = '';

async function ffmpeg(args: string[]): Promise<void> {
  const result = await runTool('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
  expect(result.code, result.stderr).toBe(0);
}

const ENCODING = [
  '-c:v',
  'libx264',
  '-preset',
  'veryfast',
  '-pix_fmt',
  'yuv420p',
  '-c:a',
  'aac',
  '-ar',
  '48000',
  '-ac',
  '2',
  '-b:a',
  '96k'
];

async function part(
  name: string,
  picture: string,
  sound: string,
  seconds: number,
  gop: number,
  extra: string[] = []
) {
  const file = path.join(directory, name);
  await ffmpeg([
    '-f',
    'lavfi',
    '-i',
    picture,
    '-f',
    'lavfi',
    '-i',
    sound,
    '-t',
    String(seconds),
    '-g',
    String(gop),
    ...ENCODING,
    ...extra,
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

/** Where the index says every packet of one track lies, in the order the track holds them. */
async function packetPlaces(file: string, track: string): Promise<{ pos: number; size: number }[]> {
  const result = await runTool('ffprobe', [
    '-v',
    'error',
    '-select_streams',
    track,
    '-show_entries',
    'packet=pos,size,dts',
    '-of',
    'json',
    file
  ]);
  expect(result.code, result.stderr).toBe(0);
  const packets = (
    JSON.parse(result.stdout) as { packets: { pos: string; size: string; dts: number }[] }
  ).packets;
  // The demuxer hands packets out by place in the file where their times are close; a track's
  // own order is by decode time.
  return packets
    .slice()
    .sort((a, b) => a.dts - b.dts)
    .map(packet => ({ pos: Number(packet.pos), size: Number(packet.size) }));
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
    '-count_packets',
    '-show_entries',
    'stream=codec_name,r_frame_rate,avg_frame_rate,nb_frames,nb_read_packets,duration,start_time,time_base:format=duration,start_time',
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

/** The same media, by everything a reader can ask about it. */
async function expectSameMedia(output: string, original: string): Promise<void> {
  expect(await streamFacts(output)).toBe(await streamFacts(original));
  for (const track of ['v:0', 'a:0']) {
    const packets = await packetTable(original, track);
    expect(packets.split('\n').length).toBeGreaterThan(1000);
    expect(await packetTable(output, track)).toBe(packets);
    for (const decoded of [false, true])
      expect(await frameChecksums(output, track, decoded)).toBe(
        await frameChecksums(original, track, decoded)
      );
  }
}

describeRequiring(ffmpegBinaries, 'a result with its repeats stored once', () => {
  beforeAll(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'soty-shared-repeats-'));
    body = await part(
      'body.mp4',
      'testsrc2=size=320x240:rate=30:duration=6',
      'sine=frequency=440:sample_rate=48000',
      6,
      30
    );
    intro = await part(
      'intro.mp4',
      'color=c=red:size=320x240:rate=30:duration=0.2',
      'anullsrc=r=48000:cl=stereo',
      0.2,
      30
    );
    // One frame of a detailed picture, held: what an end screen is. Every frame after the
    // first is forced to an empty repeat, as `heldPictureEncoderArgs` does.
    const group = await part(
      'held-group.mp4',
      'testsrc2=size=320x240:rate=30,trim=end_frame=1,loop=loop=-1:size=1:start=0,setpts=N/(30*TB)',
      'anullsrc=r=48000:cl=stereo',
      10,
      300,
      ['-bf', '0', '-x264-params', 'zones=1,299,q=51']
    );
    held = path.join(directory, 'held.mp4');
    await ffmpeg(['-stream_loop', '5', '-i', group, '-c', 'copy', held]);
    joined = await join('joined', [intro, body, held]);
  }, 180_000);

  afterAll(async () => {
    await removeTemporaryDirectory(directory);
  });

  it('is shorter by what repeated, and is the same media', async () => {
    const output = path.join(directory, 'shared.mp4');
    const before = await readFile(joined);
    const laid = await writeSharedRepeats({ joined, output, minSharedBytes: 1024 });
    if (!laid.ok) throw new Error(laid.reason);
    // The joined file is only read.
    expect((await readFile(joined)).equals(before)).toBe(true);
    // Five of the six key frames and the frames after them are not written again.
    expect(laid.sharedBytes).toBeGreaterThan(5 * 4096);
    expect((await stat(output)).size).toBe(laid.sizeBytes);
    // The file lost what repeated and nothing else: the index is of much the same length.
    expect(Math.abs(before.length - laid.sharedBytes - laid.sizeBytes)).toBeLessThan(16 * 1024);
    // The index stays in front, where the join put it; nothing was moved behind the media.
    expect(await topLevelLayout(joined)).toEqual(['ftyp', 'moov', 'free', 'mdat']);
    expect(await topLevelLayout(output)).toEqual(['ftyp', 'moov', 'mdat']);
    expect(laid.leadingBytes).toBe(0);
    await expectSameMedia(output, joined);
  }, 180_000);

  it('holds every sample at the place its index names, shared or not', async () => {
    // What a reader that asks for a range of the file gets: the bytes at (place, size). They
    // must be the sample's own bytes whether or not another sample is read from the same place.
    const output = path.join(directory, 'places.mp4');
    const laid = await writeSharedRepeats({ joined, output, minSharedBytes: 1024 });
    if (!laid.ok) throw new Error(laid.reason);
    const original = await readFile(joined);
    const shared = await readFile(output);
    for (const track of ['v:0', 'a:0']) {
      const was = await packetPlaces(joined, track);
      const is = await packetPlaces(output, track);
      expect(is.length).toBe(was.length);
      // In the joined file no two samples lie at one place; here most of the held screen's
      // pictures do (its silence may or may not repeat, as the sound encoder left it).
      expect(new Set(was.map(packet => packet.pos)).size).toBe(was.length);
      const places = new Set(is.map(packet => packet.pos)).size;
      if (track === 'v:0') expect(places).toBeLessThan(is.length / 2);
      else expect(places).toBeLessThanOrEqual(is.length);
      let different = 0;
      for (let n = 0; n < was.length; n += 1) {
        const a = original.subarray(was[n]!.pos, was[n]!.pos + was[n]!.size);
        const b = shared.subarray(is[n]!.pos, is[n]!.pos + is[n]!.size);
        if (is[n]!.size !== was[n]!.size || !a.equals(b)) different += 1;
      }
      expect(different).toBe(0);
    }
  }, 180_000);

  it('goes together with the body first, and leaves the body as it was', async () => {
    const plain = path.join(directory, 'body-first.mp4');
    const both = path.join(directory, 'body-first-shared.mp4');
    const options = {
      joined,
      segments: [intro, body, held],
      bodyIndex: 1,
      minLeadingBytes: 64 * 1024
    };
    const first = await writeBodyFirst({ ...options, output: plain });
    const second = await writeBodyFirst({ ...options, output: both, shareRepeats: true });
    if (!first.ok) throw new Error(first.reason);
    if (!second.ok) throw new Error(second.reason);
    expect(first.sharedBytes).toBe(0);
    expect(second.sharedBytes).toBeGreaterThan(5 * 4096);
    expect(second.sizeBytes).toBeLessThan(first.sizeBytes - second.sharedBytes + 16 * 1024);
    expect(await topLevelLayout(both)).toEqual(['ftyp', 'mdat', 'mdat', 'moov']);
    // The leading bytes are the body's alone either way: what a storage copies is unchanged.
    expect(second.leadingBytes).toBe(first.leadingBytes);
    expect(
      (await leading(both, second.leadingBytes)).equals(await leading(plain, first.leadingBytes))
    ).toBe(true);
    await expectSameMedia(both, joined);
  }, 180_000);

  it('leaves alone a result in which too little repeats', async () => {
    const output = path.join(directory, 'small.mp4');
    // A whole megabyte is not saved by a minute of this small picture.
    expect(await writeSharedRepeats({ joined, output, minSharedBytes: 1024 * 1024 })).toEqual({
      ok: false,
      reason: 'small'
    });
    await expect(stat(output)).rejects.toMatchObject({ code: 'ENOENT' });
    // Nothing repeats in a moving picture with noise under it. (A steady tone will not do for
    // this: its samples come round again, and an encoder may well write the same bytes twice.)
    const noisy = await part(
      'noisy.mp4',
      'testsrc2=size=320x240:rate=30:duration=6',
      'anoisesrc=color=white:sample_rate=48000:amplitude=0.2:seed=7',
      6,
      30
    );
    const moving = await join('moving', [noisy]);
    expect(await writeSharedRepeats({ joined: moving, output, minSharedBytes: 1 })).toEqual({
      ok: false,
      reason: 'small'
    });
    await expect(stat(output)).rejects.toMatchObject({ code: 'ENOENT' });
  }, 180_000);

  it('stops when the run is cancelled, and refuses what is not a joined result', async () => {
    const output = path.join(directory, 'cancelled.mp4');
    const controller = new AbortController();
    controller.abort();
    expect(
      await writeSharedRepeats({
        joined,
        output,
        minSharedBytes: 1024,
        signal: controller.signal
      })
    ).toEqual({ ok: false, reason: 'cancelled' });
    await expect(stat(output)).rejects.toMatchObject({ code: 'ENOENT' });

    const notMedia = path.join(directory, 'not-media.mp4');
    await writeFile(notMedia, Buffer.alloc(4096, 7));
    const refused = await writeSharedRepeats({ joined: notMedia, output, minSharedBytes: 1 });
    expect(refused.ok).toBe(false);
    await expect(stat(output)).rejects.toMatchObject({ code: 'ENOENT' });
  }, 180_000);
});
