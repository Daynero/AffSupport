import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hasAudibleGap } from '../apps/agent/src/whisper/silence-tail.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

let directory = '';
afterEach(async () => {
  if (directory) await removeTemporaryDirectory(directory);
  directory = '';
});

/** A 16 kHz mono PCM WAV whose seconds are loud or quiet as listed. */
async function wav(seconds: readonly boolean[]) {
  directory = await mkdtemp(path.join(os.tmpdir(), 'soty-audible-gap-'));
  const data = Buffer.alloc(seconds.length * 32_000);
  seconds.forEach((loud, second) => {
    if (loud) for (let i = 0; i < 16_000; i += 1) data.writeInt16LE(8000, second * 32_000 + i * 2);
  });
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16_000, 24);
  header.writeUInt32LE(32_000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  const file = path.join(directory, 'audio.wav');
  await writeFile(file, Buffer.concat([header, data]));
  return file;
}

const word = (second: number, seconds = 1) => ({
  startMs: second * 1000,
  endMs: (second + seconds) * 1000 - 100
});

describe('sound left without words', () => {
  const loud = Array<boolean>(12).fill(true);
  const words = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, index) => word(from + index));

  it('accepts words that cover the sound, and a quiet pause', async () => {
    expect(await hasAudibleGap(await wav(loud), words(0, 12), 12)).toBe(false);
    const paused = loud.map((_, second) => second < 3 || second >= 9);
    const file = await wav(paused);
    expect(await hasAudibleGap(file, [...words(0, 3), ...words(9, 12)], 12)).toBe(false);
  });

  it('reports sound that was skipped, even under a stretched word', async () => {
    const file = await wav(loud);
    expect(await hasAudibleGap(file, [...words(0, 3), ...words(9, 12)], 12)).toBe(true);
    expect(await hasAudibleGap(file, [word(0, 12)], 12)).toBe(true);
    expect(await hasAudibleGap(file, [], 12)).toBe(true);
  });
});
