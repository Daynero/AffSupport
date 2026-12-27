import type { LandingEditorError } from '@video-compressor/shared';
import type { TranslationKey } from '../i18n';
import { errorCode, isEditorError } from './api';

const COPY: Record<LandingEditorError, TranslationKey> = {
  LANDING_NOT_FOUND: 'landingEditorNotFound',
  LANDING_NO_HTML: 'landingEditorNoHtml',
  LANDING_UNSAFE_ARCHIVE: 'landingEditorUnreadable',
  LANDING_TOO_LARGE: 'landingEditorTooLarge',
  LANDING_UNREADABLE: 'landingEditorUnreadable',
  LANDING_PROJECT_VERSION: 'landingEditorNewerProject',
  REVISION_CONFLICT: 'landingEditorConflict',
  LANDING_STATE_INVALID: 'landingEditorNotSaved',
  LANDING_MEDIA_TYPE: 'landingEditorMediaType',
  LANDING_MEDIA_FAILED: 'landingEditorMediaFailed',
  LANDING_EXPORT_FAILED: 'landingEditorExportFailed',
  LANDING_EXPORT_RUNNING: 'landingEditorExportRunning',
  LANDING_NO_SPACE: 'landingEditorNoSpace',
  LANDING_SAVE_FAILED: 'landingEditorNotSaved'
};

/** What went wrong, for a person; `fallback` names the step that did not work out. */
export function failureKey(error: unknown, fallback: TranslationKey): TranslationKey {
  const code = typeof error === 'string' ? error : errorCode(error);
  if (isEditorError(code)) return COPY[code];
  if (code === 'CONNECTION_FAILED' || code === 'PAIRING_REQUIRED') return 'linkConnectSoty';
  return fallback;
}
