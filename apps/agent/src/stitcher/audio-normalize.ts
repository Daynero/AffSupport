/**
 * Parts that disagree about their sound, made to agree instead of being refused.
 *
 * `audio-shape.ts` is the guard: a join whose parts declare different sound is a file CoreAudio
 * stops reading at the seam, so such a run ended with STITCH_AUDIO_MISMATCH. That is the right
 * answer to "is this join safe" and the wrong one for the person waiting for a video:
 * production refused 77 re-stitches this way in the thirty days to 2026-12-10, 49 of them
 * since 12-09, most in one space. The journal held the code alone, so which field differed
 * there is not known; these are the ways that were found.
 *
 * The screens' silence is cut to what the source's description says its sound is. The body is
 * what the decoder actually handed the encoder. The two differ whenever the description is not
 * the whole truth about the sound:
 *
 * - a 5.1 source: the body keeps six channels and our silence is mono or stereo (reproduced);
 * - a description that did not come from this file as it is now — a team re-stitch is given
 *   the one stored when the material was prepared, by whichever computer prepared it, and one
 *   without a rate or a channel count is read as 48 kHz stereo;
 * - a body from the cache, or a codec path added later, that is not what this build makes.
 *
 * None of that is a reason to give the video back. The parts are given one shape, chosen by
 * `agreedAudioShape`:
 *
 * - a body that is plain AAC-LC, mono or stereo, is left byte for byte as it is, and the
 *   screens' silence is cut again at the body's own rate and channel count — milliseconds of
 *   work, and no sound is encoded a second time;
 * - a body that is anything else has its sound rebuilt as AAC-LC with its picture copied;
 * - a body with no sound between screens that have some becomes silence for its whole length.
 *
 * The guard then reads the parts again and still has the last word: parts that do not agree
 * after this are refused exactly as before. Nothing here runs for a join whose parts already
 * agree — that run asks FFmpeg for the same things, in the same order, as it always did.
 */

import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import {
  AAC_FRAME_SAMPLES,
  snapToAacFrames,
  type SourceProfile,
  type StitchScreenSegmentPlan
} from '@video-compressor/shared';
import { buildBodySilenceArgs, buildBodySoundArgs } from '../ffmpeg/stitch-presets.js';
import { ffmpegPath } from '../ffmpeg/tools.js';
import {
  agreedAudioShape,
  audioDisagreementKinds,
  audioShapeDisagreements,
  readAudioShape,
  sameAudioShape,
  type AudioShape
} from './audio-shape.js';
import { runTool, toolSucceeded } from './run.js';
import { refitScreenSound } from './segments.js';
import { ensureSilenceBank } from './silence.js';

export interface AgreeOnSoundOptions {
  /** The built screens, as `buildScreenSegment` named them (`intro`, `outro`); null when absent. */
  intro: string | null;
  outro: string | null;
  startScreen: StitchScreenSegmentPlan | null;
  endScreen: StitchScreenSegmentPlan | null;
  /** The prepared body. It is only ever read: a rebuilt body is a new file beside it. */
  body: string;
  /** How long the body's picture lasts, for a body that has to become silence. */
  bodyPictureSeconds: number;
  profile: SourceProfile;
  workDir: string;
  signal: AbortSignal;
  onChild?: (child: ChildProcess) => void;
}

/** What was found and done, in closed words and plain numbers: this goes to the journal. */
export interface SoundAgreementReport {
  /** Which fields differed: `presence`, `codec`, `profile`, `rate`, `channels`, joined by `+`. */
  disagreed: string;
  /** `kept`: untouched. `encoded`: its sound rebuilt. `silence`: it had none and was given it. */
  body: 'kept' | 'encoded' | 'silence';
  /** How many screens had their silence cut again. */
  screens: number;
  sampleRate: number | null;
  channels: number | null;
  /** Why the parts were refused after all; absent when they were made to agree. */
  reason?: 'unreadable' | 'no_shape' | 'body' | 'still_differs';
}

export type SoundAgreement =
  /** The parts agreed as they were: nothing was run but the probes the guard always ran. */
  | { ok: true; changed: false }
  | {
      ok: true;
      changed: true;
      intro: string | null;
      body: string;
      outro: string | null;
      /** The shape every part now has. */
      shape: AudioShape;
      report: SoundAgreementReport;
    }
  | { ok: false; error: string; report?: SoundAgreementReport };

const CANCELLED: SoundAgreement = { ok: false, error: 'STITCH_CANCELLED' };

export async function agreeOnSound(options: AgreeOnSoundOptions): Promise<SoundAgreement> {
  const { signal, workDir, profile } = options;
  const run = { signal, onChild: options.onChild };
  const screens = [
    { name: 'intro', file: options.intro, plan: options.startScreen },
    { name: 'outro', file: options.outro, plan: options.endScreen }
  ].flatMap(screen => (screen.file ? [{ ...screen, file: screen.file }] : []));

  const [bodyReading, ...screenReadings] = await Promise.all(
    [options.body, ...screens.map(screen => screen.file)].map(file =>
      readAudioShape(file, { signal })
    )
  );
  if (!bodyReading) return { ok: false, error: 'STITCH_AUDIO_MISMATCH' };
  const bodyShape = bodyReading.read ? bodyReading.shape : null;
  const screenShapes = screenReadings.map(reading => (reading.read ? reading.shape : null));
  // In the order of the join, which is the order the guard has always compared them in.
  const inJoinOrder = (body: AudioShape | null, others: readonly (AudioShape | null)[]) =>
    options.intro ? [others[0] ?? null, body, ...others.slice(1)] : [body, ...others];
  const found = inJoinOrder(bodyShape, screenShapes);
  if (audioShapeDisagreements(found).length === 0) return { ok: true, changed: false };
  if (signal.aborted) return CANCELLED;

  const report: SoundAgreementReport = {
    disagreed: audioDisagreementKinds(found),
    body: 'kept',
    screens: 0,
    sampleRate: null,
    channels: null
  };
  const refuse = (reason: NonNullable<SoundAgreementReport['reason']>): SoundAgreement => ({
    ok: false,
    error: 'STITCH_AUDIO_MISMATCH',
    report: { ...report, reason }
  });
  // A part that could not be read is not a part without sound: there is nothing safe to do.
  if (!bodyReading.read || screenReadings.some(reading => !reading.read))
    return refuse('unreadable');

  const shape = agreedAudioShape(bodyShape, screenShapes);
  if (!shape || shape.sampleRate === null || shape.channels === null) return refuse('no_shape');
  report.sampleRate = shape.sampleRate;
  report.channels = shape.channels;
  const sound = {
    sampleRate: shape.sampleRate,
    channels: shape.channels,
    audioBitrateKbps: profile.audioBitrateKbps,
    videoTimescale: profile.videoTimescale
  };

  let body = options.body;
  if (!sameAudioShape(bodyShape, shape)) {
    const output = path.join(workDir, 'prepared-body-sound.mp4');
    const rebuilt = await runTool(
      ffmpegPath,
      bodyShape === null
        ? buildBodySilenceArgs({
            ...sound,
            input: options.body,
            output,
            seconds: options.bodyPictureSeconds
          })
        : buildBodySoundArgs({
            ...sound,
            input: options.body,
            output,
            // Our own encoder's sound opens with its one frame of delay; anything else does not.
            skipSamples:
              bodyShape.codec === 'aac' && bodyShape.profile === 'LC' ? AAC_FRAME_SAMPLES : 0
          }),
      run
    );
    if (rebuilt.cancelled || signal.aborted) return CANCELLED;
    if (rebuilt.spawnErrorCode) return { ok: false, error: 'MEDIA_TOOL_UNAVAILABLE', report };
    if (!toolSucceeded(rebuilt)) return refuse('body');
    body = output;
    report.body = bodyShape === null ? 'silence' : 'encoded';
  }

  const refitted = screens.map((screen, index) => ({
    ...screen,
    refit: screen.plan !== null && !sameAudioShape(screenShapes[index] ?? null, shape)
  }));
  const files = new Map(screens.map(screen => [screen.name, screen.file]));
  if (refitted.some(screen => screen.refit)) {
    const bank = await ensureSilenceBank({
      sampleRate: sound.sampleRate,
      channels: sound.channels,
      bitrateKbps: profile.audioBitrateKbps ?? 96,
      neededSeconds: Math.max(
        ...refitted.map(screen => (screen.refit ? (screen.plan?.durationSeconds ?? 0) : 0))
      ),
      signal
    });
    if (signal.aborted) return CANCELLED;
    if (!bank.ok) return { ok: false, error: bank.error, report };
    const results = await Promise.all(
      refitted.map(async screen => {
        if (!screen.refit || !screen.plan) return null;
        const fitted = await refitScreenSound({
          workDir,
          name: screen.name,
          silenceBankPath: bank.path,
          // Whole frames at the rate the silence now has, not the one the plan assumed.
          aacFrames: snapToAacFrames(screen.plan.durationSeconds, sound.sampleRate).aacFrames,
          videoTimescale: profile.videoTimescale,
          ...run
        });
        return { name: screen.name, fitted };
      })
    );
    for (const result of results) {
      if (!result) continue;
      if (!result.fitted.ok) return { ok: false, error: result.fitted.error, report };
      files.set(result.name, result.fitted.path);
      report.screens += 1;
    }
  }

  // The guard again, on the parts as they now are. It decides; this only tried.
  const intro = options.intro ? (files.get('intro') ?? options.intro) : null;
  const outro = options.outro ? (files.get('outro') ?? options.outro) : null;
  const after = await Promise.all(
    [intro, body, outro]
      .filter((file): file is string => file !== null)
      .map(file => readAudioShape(file, { signal }))
  );
  if (signal.aborted) return CANCELLED;
  if (!after.every(reading => reading.read && sameAudioShape(reading.shape, shape)))
    return refuse('still_differs');
  return { ok: true, changed: true, intro, body, outro, shape, report };
}
