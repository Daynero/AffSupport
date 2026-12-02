import { describe, expect, it } from 'vitest';
import type { SourceProfile, StitchPlan } from '@video-compressor/shared';
import { verificationFailureProps } from '../apps/agent/src/stitcher/pipeline';
import {
  compareToPlan,
  toleranceSeconds,
  type MeasuredOutput
} from '../apps/agent/src/stitcher/verify';
import { isSafeDiagnosticValue } from '../apps/agent/src/server/diagnostics-log';

/**
 * Production 2026-11-26..12-03: STITCH_VERIFICATION_FAILED seventeen times for one person and
 * the journal held the code alone. The reason must reach the journal, and must pass its fence.
 */
const profile = {
  width: 1080,
  height: 1920,
  frameRate: 30,
  videoCodec: 'h264',
  audioCodec: 'aac',
  pixelFormat: 'yuv420p',
  hasAudio: true,
  audioSampleRate: 48000
} as unknown as SourceProfile;
const plan = { promisedDurationSeconds: 20, promisedFrameCount: 600 } as unknown as StitchPlan;
const measured = (over: Partial<MeasuredOutput> = {}): MeasuredOutput => ({
  durationSeconds: 20,
  startTimeSeconds: 0,
  concatDurationSeconds: 20,
  frameCount: 600,
  videoTrackSeconds: 20,
  audioTrackSeconds: 20,
  videoCodec: 'h264',
  audioCodec: 'aac',
  width: 1080,
  height: 1920,
  pixelFormat: 'yuv420p',
  ...over
});
const reason = (over: Partial<MeasuredOutput>) =>
  verificationFailureProps('output', {
    verification: compareToPlan(measured(over), plan, profile),
    expected: plan,
    tolerance: toleranceSeconds(profile)
  });
const fenced = (props: Record<string, unknown>) =>
  Object.keys(props).length <= 16 &&
  Object.entries(props).every(
    ([key, value]) => /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/u.test(key) && isSafeDiagnosticValue(value)
  );

describe('why a stitched file was refused', () => {
  it('names a file whose sound track is shorter than its picture', () => {
    const props = reason({ audioTrackSeconds: 18.5 });
    expect(props).toMatchObject({ at: 'output', check: 'tracks', mismatches: 'tracks' });
    expect(props.trackGapMs).toBe(1500);
    expect(props.videoDeltaMs).toBe(0);
    expect(fenced(props)).toBe(true);
  });

  it('names a result that lost a screen: length and frames together, first one first', () => {
    const props = reason({
      videoTrackSeconds: 17,
      durationSeconds: 17,
      audioTrackSeconds: 17,
      frameCount: 510
    });
    expect(props).toMatchObject({
      check: 'duration',
      mismatches: 'duration+container+frames',
      videoDeltaMs: -3000,
      containerDeltaMs: -3000,
      frameDelta: -90
    });
    expect(fenced(props)).toBe(true);
  });

  it('keeps every mismatch at once inside the journal fence', () => {
    const props = reason({
      videoTrackSeconds: 40,
      durationSeconds: 90,
      audioTrackSeconds: 10,
      frameCount: 3,
      videoCodec: 'hevc',
      audioCodec: 'mp3',
      width: 720,
      pixelFormat: 'yuv420p10le'
    });
    expect(props.mismatches).toBe('duration+container+tracks+frames+vcodec+acodec+size+pixfmt');
    expect(String(props.mismatches).length).toBeLessThanOrEqual(64);
    expect(fenced(props)).toBe(true);
  });

  it('never writes what the probe read as text: no codec string, no dimensions', () => {
    const props = reason({ videoCodec: 'holiday.mov', pixelFormat: '/Users/someone/clip' });
    expect(JSON.stringify(props)).not.toMatch(/holiday|someone/u);
    expect(fenced(props)).toBe(true);
  });

  it('bounds a difference a broken probe invented', () => {
    const props = reason({ videoTrackSeconds: 9e12, audioTrackSeconds: Number.NaN });
    expect(props.videoDeltaMs).toBe(600_000);
    expect(props.trackGapMs).toBe(0);
    expect(fenced(props)).toBe(true);
  });

  it('tells an unreadable file from a wrong one, for the body and for the result', () => {
    expect(verificationFailureProps('output', { check: 'unmeasured' })).toEqual({
      at: 'output',
      check: 'unmeasured'
    });
    expect(verificationFailureProps('body', { check: 'no_packet_times' })).toEqual({
      at: 'body',
      check: 'no_packet_times'
    });
    const body = verificationFailureProps('body', {
      check: 'body_length',
      measuredSeconds: 12.4,
      plannedSeconds: 20,
      tolerance: 0.25
    });
    expect(body).toEqual({
      at: 'body',
      check: 'body_length',
      videoDeltaMs: -7600,
      toleranceMs: 250
    });
    expect(fenced(body)).toBe(true);
  });
});
