import { describe, expect, it } from 'vitest';
import { clipVolume } from '@video-compressor/shared';
import { barPeaks, reducePeaks } from '../apps/web/src/studio/media/peaks';

describe('waveform peaks', () => {
  it('keeps the loudest sample of each slice, from any channel', () => {
    const left = Float32Array.from([0, 0.5, 0, 0]);
    const right = Float32Array.from([0, 0, 0, -1]);
    expect([...reducePeaks([left, right], 2)]).toEqual([128, 255]);
  });

  it('draws a window of the file as bars and wraps a looped track', () => {
    const peaks = { values: Uint8Array.from([0, 255, 0, 255]), perSecond: 1 };
    expect(barPeaks(peaks, 1000, 2000, 2)).toEqual([1, 0]);
    expect(barPeaks(peaks, 0, 8000, 2, 4000)).toEqual([1, 1]);
  });

  it('reads a missing or wild volume as unchanged or clamped', () => {
    expect(clipVolume(undefined)).toBe(1);
    expect(clipVolume(5)).toBe(2);
    expect(clipVolume(Number.NaN)).toBe(1);
  });
});
