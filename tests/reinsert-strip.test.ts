import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { ffmpegPath } from '../apps/agent/src/ffmpeg/tools.js';
import { cropRows } from '../apps/agent/src/reinsert/strip.js';

describe('the caption strip read from a video', () => {
  it.each([
    [9, 20],
    [9, 21],
    [10, 21]
  ])('is %i rows from row %i, whole, in every frame', (rows, top) => {
    const read = spawnSync(
      ffmpegPath,
      [
        ...['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x64:rate=10,format=yuv420p'],
        ...['-vf', cropRows(64, rows, top), '-frames:v', '3', '-pix_fmt', 'rgb24'],
        ...['-f', 'rawvideo', 'pipe:1']
      ],
      { maxBuffer: 1 << 24 }
    );
    expect(read.status).toBe(0);
    expect(read.stdout.length).toBe(64 * rows * 3 * 3);
  });
});
