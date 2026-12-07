import { createHash } from 'node:crypto';
import path from 'node:path';
import { expect, it } from 'vitest';
import type { SourceProfile, StitchPlan } from '@video-compressor/shared';
import {
  copiedSoundFit,
  partTrackGapSeconds,
  preparedBodyNeedsRecovery,
  PreparedBodyCache
} from '../apps/agent/src/stitcher/body-cache';
import {
  compareToPlan,
  toleranceSeconds,
  type MeasuredOutput
} from '../apps/agent/src/stitcher/verify';
const profile: SourceProfile = {
  path: '/fixtures/audio-60fps.mp4',
  sizeBytes: 8236376,
  modifiedAtMs: 1700000000000,
  container: 'mov,mp4,m4a,3gp,3g2,mj2',
  videoCodec: 'h264',
  profile: 'High',
  level: 42,
  width: 1080,
  height: 1920,
  pixelFormat: 'yuv420p',
  colorRange: 'tv',
  frameRate: 60,
  variableFrameRate: false,
  videoTimescale: 15360,
  durationSeconds: 10.05,
  hasAudio: true,
  audioCodec: 'aac',
  audioSampleRate: 44100,
  audioChannels: 2,
  audioBitrateKbps: 96,
  keyframeTimes: [0]
};
const body = { bodyStartSeconds: 0.05, bodyEndSeconds: 10 };
const measured: MeasuredOutput = {
  durationSeconds: 10.006236,
  startTimeSeconds: 0,
  concatDurationSeconds: 10.055013,
  frameCount: 597,
  videoTrackSeconds: 10.055013,
  audioTrackSeconds: 10.006236,
  videoCodec: 'h264',
  audioCodec: 'aac',
  width: 1080,
  height: 1920,
  pixelFormat: 'yuv420p'
};
it('routes the actual 48.778ms 60fps/AAC body drift to existing recovery before the strict final join', () => {
  expect(toleranceSeconds(profile)).toBeCloseTo(0.0398866213, 9);
  expect(Math.abs(measured.videoTrackSeconds - measured.audioTrackSeconds)).toBeLessThan(0.25);
  expect(preparedBodyNeedsRecovery(measured, profile, body)).toBe(true);
  const final = {
    ...measured,
    durationSeconds: 10.039569,
    videoTrackSeconds: 10.088347,
    audioTrackSeconds: 10.039569,
    frameCount: 599
  };
  expect(
    compareToPlan(
      final,
      { promisedDurationSeconds: 10.088347, promisedFrameCount: 599 } as StitchPlan,
      profile
    ).mismatches
  ).toEqual(['tracks-disagree']);
});
it('retains a healthy body at the same final AAC-plus-video boundary and recovers just beyond it', () => {
  const video = 9.95,
    tolerance = toleranceSeconds(profile);
  expect(
    preparedBodyNeedsRecovery(
      { ...measured, videoTrackSeconds: video, audioTrackSeconds: video - tolerance + 0.000001 },
      profile,
      body
    )
  ).toBe(false);
  expect(
    preparedBodyNeedsRecovery(
      { ...measured, videoTrackSeconds: video, audioTrackSeconds: video - tolerance - 0.000001 },
      profile,
      body
    )
  ).toBe(true);
});
it('keeps silent media and content-loss protection separate from audio alignment recovery', () => {
  expect(preparedBodyNeedsRecovery({ ...measured, audioCodec: null }, profile, body)).toBe(true);
  expect(
    preparedBodyNeedsRecovery(
      { ...measured, audioCodec: null },
      { ...profile, hasAudio: false },
      body
    )
  ).toBe(false);
  expect(
    preparedBodyNeedsRecovery(
      { ...measured, videoTrackSeconds: 7 },
      { ...profile, hasAudio: false },
      body
    )
  ).toBe(true);
  expect(preparedBodyNeedsRecovery(null, profile, body)).toBe(true);
});
it('keeps strict final verification unchanged for the repaired actual 60fps fixture', () => {
  const fixed = {
    ...measured,
    durationSeconds: 9.997007,
    videoTrackSeconds: 10.006315,
    audioTrackSeconds: 9.997007,
    frameCount: 599
  };
  expect(
    compareToPlan(
      fixed,
      { promisedDurationSeconds: 10.006315, promisedFrameCount: 599 } as StitchPlan,
      profile
    )
  ).toMatchObject({ withinTolerance: true, mismatches: [] });
});

it('does not reuse a v8 body accepted under the old 250ms audio threshold', () => {
  // Fixed legacy cache schema, deliberately independent of the current key version.
  const legacy = createHash('sha256')
    .update(
      [
        'v8',
        path.resolve(profile.path),
        profile.sizeBytes,
        Math.round(profile.modifiedAtMs),
        profile.frameRate,
        body.bodyStartSeconds.toFixed(6),
        body.bodyEndSeconds.toFixed(6)
      ].join('|')
    )
    .digest('hex')
    .slice(0, 32);
  expect(
    new PreparedBodyCache({ root: '/cache' }).pathFor(profile, body as StitchPlan)
  ).not.toContain(legacy + '.mp4');
});
it('triggers recovery strictly but accepts a re-encoded body within the body tolerance', () => {
  // A B-frame cut leaves ~3 frames of video past the planned body; re-encoding cannot remove that.
  // Failing the recovered body there broke stitching that the final verification accepts.
  const quantised = { ...measured, videoTrackSeconds: 10.0249, audioTrackSeconds: 9.95 };
  expect(preparedBodyNeedsRecovery(quantised, profile, body)).toBe(true);
  expect(preparedBodyNeedsRecovery(quantised, profile, body, false)).toBe(false);
  const shifted = { ...measured, videoTrackSeconds: 9.95, audioTrackSeconds: 9.6 };
  expect(preparedBodyNeedsRecovery(shifted, profile, body, false)).toBe(true);
});

/*
 * Two creatives of the owner's own space, measured 2026-12-07 on the copied tail of each. The
 * picture's end is a presentation time, counted from the file's origin; the sound's length is
 * not. Read raw, each copy was charged its own B-frame delay as drift and its whole picture
 * was re-encoded (18 s and 73 s on an M1) for a gap the joined body never had.
 */
const tr36 = { ...profile, frameRate: 60, audioSampleRate: 48000 };
const tr36Tail: MeasuredOutput = {
  ...measured,
  durationSeconds: 97.938,
  startTimeSeconds: 0.012,
  concatDurationSeconds: 97.983008,
  frameCount: 5875,
  videoTrackSeconds: 97.983008,
  audioTrackSeconds: 97.938
};
const tr36Range = { bodyStartSeconds: 3.23737, bodyEndSeconds: 101.154037 };
const es1 = { ...profile, frameRate: 30, audioSampleRate: 48000 };
const es1Tail: MeasuredOutput = {
  ...measured,
  durationSeconds: 552.621333,
  startTimeSeconds: 0.045,
  concatDurationSeconds: 552.699349,
  frameCount: 16578,
  videoTrackSeconds: 552.699349,
  audioTrackSeconds: 552.621333
};
const es1Range = { bodyStartSeconds: 1.299674, bodyEndSeconds: 553.899675 };

it('reads a copied part from its own origin, as the join does, before calling it drift', () => {
  // Raw, both are over their tolerance (38 ms and 54.7 ms)…
  expect(tr36Tail.videoTrackSeconds - tr36Tail.audioTrackSeconds).toBeCloseTo(0.045, 3);
  expect(es1Tail.videoTrackSeconds - es1Tail.audioTrackSeconds).toBeCloseTo(0.078, 3);
  // …and from the origin the join removes, both are the 33 ms they really are.
  expect(partTrackGapSeconds(tr36Tail)).toBeCloseTo(0.033, 3);
  expect(partTrackGapSeconds(es1Tail)).toBeCloseTo(0.033, 3);
  expect(preparedBodyNeedsRecovery(tr36Tail, tr36, tr36Range)).toBe(false);
  expect(preparedBodyNeedsRecovery(es1Tail, es1, es1Range)).toBe(false);
  expect(copiedSoundFit(tr36Tail, tr36, tr36Range)).toBeNull();
});

it('keeps the strict boundary where it was once the origin is taken off', () => {
  const tolerance = toleranceSeconds(tr36);
  const at = (gap: number): MeasuredOutput => ({
    ...tr36Tail,
    audioTrackSeconds: tr36Tail.videoTrackSeconds - tr36Tail.startTimeSeconds - gap
  });
  expect(preparedBodyNeedsRecovery(at(tolerance - 0.000001), tr36, tr36Range)).toBe(false);
  expect(preparedBodyNeedsRecovery(at(tolerance + 0.000001), tr36, tr36Range)).toBe(true);
  expect(preparedBodyNeedsRecovery(at(-tolerance - 0.000001), tr36, tr36Range)).toBe(true);
});

it('fits the sound only in the band between the join tolerance and the body tolerance', () => {
  const at = (gap: number): MeasuredOutput => ({
    ...tr36Tail,
    audioTrackSeconds: tr36Tail.videoTrackSeconds - tr36Tail.startTimeSeconds - gap
  });
  // Three pictures past the cut at 60 fps: over the join's 38 ms, well inside a quarter second.
  expect(copiedSoundFit(at(0.05), tr36, tr36Range)).toBeCloseTo(0.05, 6);
  // The sound is the longer one: the fit is a cut, by the same number.
  expect(copiedSoundFit(at(-0.1), tr36, tr36Range)).toBeCloseTo(-0.1, 6);
  // Within the join's tolerance there is nothing to fit.
  expect(copiedSoundFit(at(0.03), tr36, tr36Range)).toBeNull();
  // A sound seconds away from its picture is a broken copy, not a short one.
  expect(copiedSoundFit(at(0.3), tr36, tr36Range)).toBeNull();
  expect(copiedSoundFit(at(-3), tr36, tr36Range)).toBeNull();
  // A picture of the wrong length is never mended through its sound.
  expect(
    copiedSoundFit(
      { ...at(0.05), videoTrackSeconds: 90, audioTrackSeconds: 89.95 },
      tr36,
      tr36Range
    )
  ).toBeNull();
  // No sound, nothing measured, or a sound track that went missing: not a fit either.
  expect(copiedSoundFit(at(0.05), { ...tr36, hasAudio: false }, tr36Range)).toBeNull();
  expect(copiedSoundFit(null, tr36, tr36Range)).toBeNull();
  expect(copiedSoundFit({ ...at(0.05), audioCodec: null }, tr36, tr36Range)).toBeNull();
});
