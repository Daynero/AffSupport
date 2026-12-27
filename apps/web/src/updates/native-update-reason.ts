import type { TranslationKey } from '../i18n';

/** What the person can do about a closed reason of the native updater; null when it names none. */
export function nativeUpdateReason(code: string | null | undefined): TranslationKey | null {
  switch (code) {
    case 'APP_UPDATE_DISK_FULL':
      return 'appUpdateDiskFull';
    case 'APP_UPDATE_DOWNLOAD_FAILED':
    case 'APP_UPDATE_DOWNLOAD_TIMEOUT':
      return 'appUpdateDownloadFailed';
    case 'APP_UPDATE_UNSAFE_INSTALLATION':
      return 'appUpdateMoveToApplications';
    case 'APP_UPDATE_PERMISSION_DENIED':
      return 'appUpdatePermissionDenied';
    case 'APP_UPDATE_FLUSH_FAILED':
      return 'appUpdateSaveFailed';
    case 'APP_UPDATE_BUSY':
      return 'appUpdateBusy';
    case 'APP_UPDATE_MANIFEST_INVALID':
    case 'APP_UPDATE_DIGEST_MISMATCH':
    case 'APP_UPDATE_IDENTITY_MISMATCH':
    case 'APP_UPDATE_WRONG_TARGET':
      return 'appUpdateVerificationFailed';
    case 'APP_UPDATE_CANDIDATE_CHANGED':
      return 'appUpdateCandidateChanged';
    case 'APP_UPDATE_READINESS_TIMEOUT':
    case 'APP_UPDATE_UI_UNCONFIRMED':
      return 'appUpdateReadiness';
    default:
      return null;
  }
}
