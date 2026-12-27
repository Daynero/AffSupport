import { RESTITCH_RECOVERY_ERROR_CODES } from './team/restitch-recovery-errors.js';

/**
 * Why a stitch failed (033 FR-007). The stitcher's `error` was already a code, but an open
 * one (`STITCH_PLAN_VIDEO-CODEC`); this is the closed list it is normalised into.
 */
export const STITCH_ERROR_CODES = [
  ...RESTITCH_RECOVERY_ERROR_CODES,
  'RESTITCH_SCREEN_UNAVAILABLE',
  'RESTITCH_SCREEN_FETCH_FAILED',
  'RESTITCH_SCREEN_UNSUPPORTED',
  'STITCH_INTERRUPTED',
  'STITCH_TOOL_FAILED',
  'STITCH_PATH_INVALID',
  'STITCH_PLAN_VIDEO_CODEC',
  'STITCH_PLAN_AUDIO_CODEC',
  'STITCH_PLAN_VARIABLE_FRAME_RATE',
  'STITCH_PLAN_CONTAINER',
  'STITCH_PLAN_UNREADABLE',
  'STITCH_PLAN_NOTHING_TO_REMOVE',
  'STITCH_PLAN_NO_SCREENS',
  'STITCH_OUTPUT_UNWRITABLE',
  'STITCH_VERIFICATION_FAILED',
  'STITCH_IMAGE_UNAVAILABLE',
  'STITCH_JOIN_FAILED',
  'STITCH_AUDIO_MISMATCH',
  'MEDIA_TOOL_UNAVAILABLE',
  'SILENCE_BANK_FAILED',
  'SCREEN_ENCODE_FAILED',
  'SCREEN_SILENCE_FAILED',
  'SCREEN_MUX_FAILED',
  'BODY_PREPARE_FAILED',
  'BODY_REMUX_FAILED',
  'BODY_HEAD_FAILED',
  'BODY_TAIL_FAILED',
  'BODY_AUDIO_MISMATCH',
  'BODY_RECOVERY_FAILED',
  'BODY_RECOVERY_VERIFICATION_FAILED',
  'BODY_TIMING_UNREADABLE',
  'BODY_JOIN_FAILED'
] as const;
export type StitchErrorCode = (typeof STITCH_ERROR_CODES)[number];

/**
 * What only the local stitcher's choice of a final part can answer with.
 *
 * A list of its own because `STITCH_ERROR_CODES` is also the vocabulary of the team's runs: the
 * database, the background work and the launches each hold a copy of it, and none of them can
 * ever meet one of these.
 */
export const STITCH_FINAL_ERROR_CODES = [
  /** A chosen id is not a video of the library. */
  'STITCH_VIDEO_UNKNOWN',
  /** A range that is not two whole minutes from 1 to 60, in order. */
  'STITCH_DURATION_INVALID',
  /** No video could be used, the shared pool included, and there is no final picture instead. */
  'STITCH_VIDEO_UNAVAILABLE'
] as const;
export type StitchFinalErrorCode = (typeof STITCH_FINAL_ERROR_CODES)[number];
