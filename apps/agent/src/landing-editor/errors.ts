import type { LandingEditorError } from '@video-compressor/shared';

/** A failure with an answer for the person; everything else is a mistake of ours. */
export class LandingFailure extends Error {
  constructor(readonly code: LandingEditorError) {
    super(code);
  }
}

const errno = (error: unknown) =>
  error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;

export const isNotWritable = (error: unknown) =>
  ['EACCES', 'EPERM', 'EROFS'].includes(String(errno(error)));

/** The project's own file could not be written: a full disk is told apart from all the rest. */
export const saveFailure = (error: unknown) =>
  new LandingFailure(landingErrorCodeOf(error, 'LANDING_SAVE_FAILED'));

/** The code a person is told: our own, a full disk, or the one named by the step that failed. */
export function landingErrorCodeOf(error: unknown, otherwise: LandingEditorError) {
  if (error instanceof LandingFailure) return error.code;
  return errno(error) === 'ENOSPC' || errno(error) === 'EDQUOT' ? 'LANDING_NO_SPACE' : otherwise;
}
