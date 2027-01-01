import { useEffect } from 'react';
import { cellsCopy } from '../credits/access';
import type { StorageBackend, TeamErrorCode } from '@video-compressor/shared';
import { PROCESS_INTERRUPTED, TEAM_ERROR_CODES } from '@video-compressor/shared';
import type { TranslationKey } from '../i18n';
import type { UnavailableReason } from './materials/actions';

/**
 * The single code→copy mapper for team mode.
 *
 * Machine codes are the API contract (constitution V) and stay stable on the
 * wire; humanization happens only here, at render. The map is a total `Record`
 * over `TeamErrorCode`, so adding a code to the shared contract without giving
 * it a sentence is a type error rather than a silent fallback in production.
 */
const COPY: Record<TeamErrorCode, TranslationKey> = {
  CREATIVES_MIXED: 'launchCreativesMixed',
  CREATIVES_LIMIT: 'launchCreativesLimit',
  CREATIVE_DUPLICATE: 'launchCreativeDuplicate',
  DISTRIBUTION_INVALID: 'launchProductsBelowCreatives',
  VARIATIONS_RANGE: 'launchVariationsRange',
  CREATIVE_IMAGE_FORMAT: 'launchCreativeImageFormat',
  CREATIVE_IMAGE_TOO_LARGE: 'launchCreativeImageTooLarge',
  PUBLIC_READ_UNVERIFIED: 'launchCreativeImageUnverified',
  MULTI_CREATIVE_UNSUPPORTED: 'catalogMultiCreativeUnsupported',
  FEATURE_RETIRED: 'teamErrorWrongState',
  TRANSLATION_ALLOWANCE_EXCEEDED: 'textTranslationFailed',
  TRANSLATION_SOURCE_UNAVAILABLE: 'textTranslationFailed',
  TRANSLATION_UNAVAILABLE: 'textTranslationUnavailable',
  TRANSLATION_REFUSED: 'textTranslationRefused',
  TRANSLATION_FAILED: 'textTranslationFailed',
  TRANSLATION_TIMEOUT: 'textTranslationTimedOut',
  INSUFFICIENT_CREDITS: 'aiInsufficientCredits',
  AI_MONTH_EXHAUSTED: 'aiMonthExhausted',
  PRICE_CHANGED: 'aiPriceChanged',
  CLIENT_UPGRADE: 'aiClientUpgrade',
  ASSISTANT_DISABLED: 'assistantDisabled',
  ASSISTANT_FORBIDDEN: 'assistantForbidden',
  MESSAGE_TOO_LONG: 'assistantTooLong',
  MODEL_UNAVAILABLE: 'assistantModelUnavailable',
  MODEL_OUTPUT_REJECTED: 'assistantOutputRejected',
  PLAN_TOO_LARGE: 'assistantPlanTooLarge',
  REVIEW_CHANGED: 'assistantReviewChanged',
  EDIT_CONFLICT: 'assistantEditConflict',
  KEY_REUSED: 'assistantKeyReused',
  GLOBAL_IMAGE_POOL_UNAVAILABLE: 'catalogImagesErrorUnavailable',
  GLOBAL_IMAGE_READINESS_UNKNOWN: 'catalogImagesErrorVerification',
  GLOBAL_IMAGE_ALLOCATION_UNKNOWN: 'catalogImagesErrorUncertain',
  GLOBAL_IMAGE_SETTINGS_RETIRED: 'catalogGlobalSettingsRetired',
  GLOBAL_IMAGE_CLIENT_UPGRADE_REQUIRED: 'catalogImagesErrorUpgrade',
  GLOBAL_IMAGE_POLICY_CONFLICT: 'catalogImagesErrorConflict',
  GLOBAL_IMAGE_CLEANUP_UNKNOWN: 'catalogImagesErrorUncertain',
  CATALOG_IMAGE_UPGRADE_REQUIRED: 'catalogImagesErrorUpgrade',
  CATALOG_IMAGE_IMPORT_DISABLED: 'catalogImagesErrorDisabled',
  CATALOG_IMAGE_POOL_EMPTY: 'catalogImagesPoolEmpty',
  IMAGE_QUOTA_EXCEEDED: 'catalogImagesErrorQuota',
  IMAGE_UPLOAD_CAPACITY_BUSY: 'catalogImagesUploadCapacityBusy',
  IMAGE_MANIFEST_INCOMPLETE: 'catalogImagesErrorManifest',
  IMAGE_SOURCE_UNAVAILABLE: 'catalogImagesErrorSource',
  IMAGE_SOURCE_CHANGED: 'catalogImagesErrorSource',
  IMAGE_LOCAL_SOURCE_REQUIRED: 'catalogImagesErrorLocalSource',
  IMAGE_UNSUPPORTED_FORMAT: 'catalogImagesErrorFormat',
  IMAGE_TOO_LARGE: 'catalogImagesErrorTooLarge',
  IMAGE_DIMENSIONS_INVALID: 'catalogImagesErrorDimensions',
  IMAGE_ANIMATED_UNSUPPORTED: 'catalogImagesErrorFormat',
  IMAGE_ORIENTATION_UNSUPPORTED: 'catalogImagesErrorFormat',
  IMAGE_CONTENT_INVALID: 'catalogImagesErrorFormat',
  IMAGE_CLASSIFICATION_CONFLICT: 'catalogImagesErrorConflict',
  IMAGE_TEXT_PAIRING_CONFLICT: 'catalogImagesErrorPairingConflict',
  IMAGE_PROVIDER_UNAVAILABLE: 'catalogImagesErrorUnavailable',
  IMAGE_PROVIDER_RATE_LIMITED: 'catalogImagesErrorUnavailable',
  IMAGE_PUBLIC_VERIFICATION_FAILED: 'catalogImagesErrorVerification',
  IMAGE_WRITE_UNCERTAIN: 'catalogImagesErrorUncertain',
  IMAGE_DICTIONARY_COMMIT_FAILED: 'catalogImagesErrorUncertain',
  IMAGE_PUBLICATION_REVOKED: 'catalogImagesErrorRevoked',
  IMAGE_CLIPBOARD_UNAVAILABLE: 'catalogImagesCopyFailed',
  IDEMPOTENCY_CONFLICT: 'catalogImagesErrorConflict',
  VIDEO_R2_DISABLED: 'catalogVideoR2ErrorDisabled',
  VIDEO_R2_POLICY_PENDING: 'catalogVideoR2ErrorDisabled',
  VIDEO_R2_NOT_CONFIGURED: 'catalogVideoR2ErrorDisabled',
  VIDEO_R2_SOURCE_UNAVAILABLE: 'catalogVideoR2ErrorSource',
  VIDEO_R2_UNSUPPORTED_FORMAT: 'catalogVideoR2ErrorFormat',
  VIDEO_R2_QUOTA_EXCEEDED: 'catalogVideoR2ErrorQuota',
  VIDEO_R2_PROVIDER_UNAVAILABLE: 'catalogVideoR2ErrorUnavailable',
  VIDEO_R2_PROVIDER_RATE_LIMITED: 'catalogVideoR2ErrorUnavailable',
  VIDEO_R2_TIMEOUT: 'catalogVideoR2ErrorUnavailable',
  VIDEO_R2_UPLOAD_UNKNOWN: 'catalogVideoR2ErrorUncertain',
  VIDEO_R2_CHECKSUM_MISMATCH: 'catalogVideoR2ErrorVerification',
  VIDEO_R2_PUBLIC_UNREACHABLE: 'catalogVideoR2ErrorVerification',
  VIDEO_R2_CATALOG_WRITE_FAILED: 'catalogVideoR2ErrorCatalogWrite',
  VIDEO_R2_CANCELED: 'catalogVideoR2ErrorInterrupted',
  VIDEO_R2_INTERRUPTED: 'catalogVideoR2ErrorInterrupted',
  VIDEO_R2_CLEANUP_PARTIAL: 'catalogVideoR2ErrorCleanup',

  ACCOUNT_ORDER_CONFLICT: 'accountsOrderConflict',
  ACCOUNT_LIFECYCLE_CONFLICT: 'accountsLifecycleConflict',
  ACCOUNT_SCOPE_CHANGED: 'accountsOrderConflict',
  ACCOUNT_ARCHIVED: 'accountsArchivedError',
  PARENT_ARCHIVED: 'accountsParentArchived',
  HISTORICAL_CORRECTION_REQUIRED: 'accountsHistoricalCorrectionRequired',
  ACCOUNT_PREFERENCE_CONFLICT: 'accountsPreferenceConflict',
  REQUEST_REPLAY_MISMATCH: 'accountsRequestReplayMismatch',
  LAUNCH_VERSION_CONFLICT: 'launchesVersionConflict',
  LAUNCH_BUSY: 'launchesBusyError',
  LAUNCH_URL_INVALID: 'launchesUrlInvalid',
  LAUNCH_SUB_INVALID: 'launchesSubInvalid',
  LAUNCH_BUDGET_INVALID: 'launchesBudgetInvalid',
  LAUNCH_RESULT_UNCERTAIN: 'launchesUncertain',
  LAUNCH_INTERNAL_ERROR: 'launchesUnexpectedError',
  PROCESS_CANCELED: 'teamErrorProcessCanceled',
  PROCESS_FAILED: 'teamErrorProcessFailed',
  PROCESS_RESULT_UNCERTAIN: 'teamErrorProcessResultUncertain',
  FINANCE_CLIENT_UPGRADE_REQUIRED: 'financeError',
  FINANCE_HISTORY_PROTECTED: 'financeProtected',
  FINANCE_AMOUNT_INVALID: 'financeInvalid',
  FINANCE_CONFLICT: 'financeConflict',
  FINANCE_UNDO_ALREADY_APPLIED: 'financeError',
  FINANCE_EXPORT_FAILED: 'financeError',
  REQUEST_REUSE_CONFLICT: 'financeError',
  LEGACY_ALREADY_IMPORTED: 'financeError',
  LEGACY_TARGET_OCCUPIED: 'financeConflict',
  PLACEMENT_CONFLICT: 'financePlacementConflict',
  TRANSFER_DATE_INVALID: 'financeTransferDateInvalid',
  // The accounts' meaning (an agent ID already in the target account); it named a file before.
  // A catalog round waiting on several background executors reads `catalogCodeMessage` instead.
  AGENT_ID_CONFLICT: 'teamErrorAgentIdConflict',
  FUTURE_FINANCE_DATE: 'financeFutureDate',
  DATE_BEFORE_AGENT: 'financeBeforeAgent',
  AUTH_REQUIRED: 'teamErrorAuthRequired',
  PERMISSION_DENIED: 'teamErrorPermissionDenied',
  NOT_A_MEMBER: 'teamErrorNotAMember',
  NOT_FOUND: 'teamErrorNotFound',
  INVALID_INPUT: 'teamErrorInvalidInput',
  INVALID_RESPONSE: 'teamErrorInvalidResponse',
  WRONG_STATE: 'teamErrorWrongState',
  UPLOAD_SESSION_UNAVAILABLE: 'teamErrorUploadSessionUnavailable',
  NAME_CONFLICT: 'teamErrorNameConflict',
  ALREADY_MEMBER: 'teamErrorAlreadyMember',
  ALREADY_INVITED: 'teamErrorAlreadyInvited',
  EXPIRED: 'teamErrorExpired',
  TEAM_MEMBER_LIMIT: 'teamErrorMemberLimit',
  OWNERSHIP_TRANSFER_REQUIRED: 'teamErrorOwnerTransferRequired',
  OWNER_TRANSFER_REQUIRED: 'teamErrorOwnerTransferRequired',
  SOURCE_CHANGED: 'teamErrorSourceChanged',
  TOO_LARGE: 'teamErrorTooLarge',
  UNSUPPORTED_MEDIA: 'teamErrorUnsupportedMedia',
  CORRUPT_OR_PROTECTED: 'teamErrorCorruptOrProtected',
  RATE_LIMITED: 'teamErrorRateLimited',
  DRIVE_UNAVAILABLE: 'teamErrorDriveUnavailable',
  BACKEND_UNREACHABLE: 'teamErrorBackendUnreachable',
  DRIVE_STORAGE_FULL: 'teamErrorDriveStorageFull',
  // 072 — the computer running Soty is out of disk; background work never ran a round.
  DISK_FULL: 'teamErrorDiskFull',
  AGENT_STALLED: 'catalogWaitAgentStalled',
  NEEDS_REAUTH: 'teamErrorNeedsReauth',
  GOOGLE_ACCOUNT_NOT_APPROVED: 'teamErrorGoogleAccountNotApproved',
  DELIVERY_UNAVAILABLE: 'teamErrorDeliveryUnavailable',
  OAUTH_APPROVAL_REQUIRED: 'teamErrorOAuthApprovalRequired',
  ROOT_ESCAPE: 'teamErrorRootEscape',
  AGENT_REQUIRED: 'teamErrorAgentRequired',
  AGENT_UPDATE_REQUIRED: 'teamErrorAgentUpdateRequired',
  NO_WORK: 'teamErrorNoWork',
  LEASE_EXPIRED: 'teamErrorLeaseExpired',
  LEASE_MISMATCH: 'teamErrorLeaseMismatch',
  ALREADY_COMPLETED: 'teamErrorAlreadyCompleted',
  STALE_RESULT: 'teamErrorStaleResult',
  GROUP_RECONCILING: 'teamErrorGroupReconciling',
  SHARE_NOT_ALLOWED: 'teamErrorShareNotAllowed',
  TEAM_NOT_DRAFT: 'teamErrorTeamNotDraft',
  SELECTION_UNREACHABLE: 'teamErrorSelectionUnreachable',
  ROOT_SELECTION_REQUIRED: 'teamErrorRootSelectionRequired',
  ROOT_MISSING: 'teamErrorRootMissing',
  TREE_TOO_LARGE: 'teamErrorTreeTooLarge',
  THUMBNAIL_SESSION_EXPIRED: 'teamErrorThumbnailSessionExpired',
  RESTRICTED_SCOPE_NOT_APPROVED: 'teamErrorRestrictedScopeNotApproved',
  RESTITCH_FORBIDDEN: 'teamRestitchForbidden',
  RESTITCH_NO_SCREENS: 'teamRestitchNoScreens',
  RESTITCH_INVALID: 'launchesRestitchInvalid',
  RESTITCH_POOL_EMPTY: 'teamRestitchPoolEmpty',
  RESTITCH_SCREEN_CANDIDATES_EXHAUSTED: 'teamRestitchScreenCandidatesExhausted',
  RESTITCH_SCREEN_PREVIOUS_FAILURES: 'teamRestitchScreenPreviousFailures',
  RESTITCH_SCREEN_BYTE_LIMIT: 'teamRestitchScreenByteLimit',
  RESTITCH_SCREEN_IO_LIMIT: 'teamRestitchScreenIoLimit',
  RESTITCH_SCREEN_ACCOUNTING_UNCERTAIN: 'teamRestitchScreenAccountingUncertain',
  RESTITCH_SCREEN_SELECTION_LIMIT: 'teamRestitchScreenSelectionLimit',
  CATALOG_EXPORT_TOO_LARGE: 'catalogExportTooLarge',
  CATALOG_COMMAND_STORAGE_UNAVAILABLE: 'catalogCommandStorageUnavailable',
  CATALOG_COMMAND_UNSUPPORTED: 'catalogCommandUnsupported',
  CATALOG_STOP_TARGET_UNKNOWN: 'catalogStopTargetUnknown',
  CATALOG_PUBLICATION_PENDING: 'catalogPublicationPending',
  CATALOG_WRITE_UNSUPPORTED: 'catalogWriteUnsupported',
  TEAM_TRANSPORT_UNAVAILABLE: 'teamTransportUnavailable',
  CATALOG_LINK_UNAVAILABLE: 'materialLinkUnavailable',
  CATALOG_LINK_SHARING_UNCERTAIN: 'materialLinkPending',
  CATALOG_LINK_REQUEST_EXPIRED: 'materialLinkExpired',
  CLIPBOARD_UNAVAILABLE: 'teamShareClipboardUnavailable',
  CATALOG_LINK_UPDATE_REQUIRED: 'materialLinkUpdateRequired',
  CATALOG_ATTEMPT_STATE_INCONSISTENT: 'catalogAttemptStateInconsistent',
  CATALOG_UPDATE_RECONCILIATION_REQUIRED: 'catalogUpdaterReconciliationHold',
  RESTITCH_SOURCE_FORBIDDEN: 'teamRestitchSourceForbidden',
  RESTITCH_SOURCES_INVALID: 'teamRestitchSourcesInvalid',
  RESTITCH_SOURCES_TOO_MANY: 'teamRestitchSourcesTooMany',
  RESTITCH_CLIENT_OUTDATED: 'teamRestitchClientOutdated',
  // 034 — space tariffs.
  SEATS_FULL: 'tariffErrorSeatsFull',
  SEATS_IN_USE: 'tariffErrorSeatsInUse',
  HELPER_NOT_ADMIN: 'teamSeatHelperNotAdmin',
  HELPER_SEATS_FULL: 'teamPoolSeatsFull',
  POOL_CHANGED: 'teamPoolChanged',
  POOL_EMPTY: 'teamPoolEmpty',
  SHARE_IN_USE: 'teamPoolInUse',
  CREW_NO_ROOM: 'crewNoRoom',
  CREW_NO_SEATS: 'crewNoSeats',
  CREW_SHARE_IN_USE: 'crewInUse',
  CREW_ASKED: 'crewAsked',
  CREW_PLAN_BOUGHT: 'crewPlanBought',
  CREW_NOT_ALONE: 'crewNotAlone',
  NO_ACTIVE_PLAN: 'billingRefusedNoPlan',
  TRIAL_HAS_PAID: 'trialHasPaid',
  SPACE_BLOCKED: 'tariffErrorSpaceBlocked',
  TARIFF_BOUND: 'tariffErrorBound',
  LEGACY_SPACES_REMAIN: 'tariffErrorLegacyRemain',
  TARIFF_DATE_INVALID: 'tariffErrorDateInvalid',
  // 057 — Soty spaces on R2.
  STORAGE_BACKEND_MISMATCH: 'spaceStorageErrorBackendMismatch',
  R2_PILOT_REQUIRED: 'spaceStorageErrorPilotRequired',
  SPACE_LIMIT_REACHED: 'spaceStorageErrorSpaceLimit',
  CLIENT_UPDATE_REQUIRED: 'spaceStorageErrorClientUpdate',
  STORAGE_QUOTA_EXCEEDED: 'spaceStorageErrorQuota',
  STORAGE_OBJECT_TOO_LARGE: 'spaceStorageErrorTooLarge',
  REVISION_CONFLICT: 'spaceStorageErrorRevisionConflict',
  UPLOAD_EXPIRED: 'spaceStorageErrorUploadExpired',
  CHECKSUM_MISMATCH: 'spaceStorageErrorChecksum',
  SPACE_ARCHIVED: 'spaceStorageErrorArchived',
  SHARE_LINK_EXPIRED: 'spaceStorageErrorShareExpired',
  SHARE_LINK_LIMIT: 'spaceStorageErrorShareLimit',
  STORAGE_UNAVAILABLE: 'spaceStorageErrorUnavailable'
};

const KNOWN = new Set<string>(TEAM_ERROR_CODES);

const SYNC_COPY: Record<string, TranslationKey> = {
  MEDIA_TOOL_UNAVAILABLE: 'errorToolUnavailable',
  STITCH_PLAN_VIDEO_CODEC: 'stitcherUnsupportedVideoCodec',
  STITCH_PLAN_AUDIO_CODEC: 'stitcherUnsupportedAudioCodec',
  STITCH_PLAN_VARIABLE_FRAME_RATE: 'stitcherUnsupportedVariableFrameRate',
  STITCH_PLAN_CONTAINER: 'stitcherUnsupportedContainer',
  STITCH_PLAN_UNREADABLE: 'stitcherUnsupportedUnreadable',
  RESTITCH_IMAGE_UNAVAILABLE: 'teamRestitchImageUnavailable',
  RESTITCH_AGENT_UNAVAILABLE: 'teamRestitchImageAgentUnavailable',
  RESTITCH_LOCAL_IMAGE_MISSING: 'teamRestitchLocalImageMissing',
  RESTITCH_IMAGE_UPLOAD_FAILED: 'teamRestitchImageUploadFailed',
  // 030 — what the agent says about a picture drawn from the space.
  RESTITCH_SCREEN_UNAVAILABLE: 'teamRestitchScreenUnavailable',
  RESTITCH_SCREEN_FETCH_FAILED: 'teamRestitchScreenFetchFailed',
  RESTITCH_SCREEN_UNSUPPORTED: 'teamRestitchScreenUnsupported',
  INCOMPLETE_SCAN: 'teamErrorInvalidResponse',
  INCOMPLETE_LISTING: 'teamErrorInvalidResponse',
  RETRY_EXHAUSTED: 'teamErrorDriveUnavailable',
  CURSOR_PROVENANCE_RESET: 'teamErrorDriveUnavailable',
  SYNC_UNAVAILABLE: 'teamErrorDriveUnavailable',
  DRIVE_NOT_CONNECTED: 'teamErrorWrongState',
  // catalog-flow 2.2 — a creation whose re-stitched video failed is closed with the video's own
  // code; this is the one production met most, and it read «щось пішло не так».
  STITCH_AUDIO_MISMATCH: 'stitcherFailedAudioMismatch',
  // 072 — codes that reached people as «щось пішло не так» because nothing translated them.
  RESTITCH_DEFAULTS_INVALID: 'teamRestitchDefaultsInvalid',
  CATALOG_VIDEO_PREPARING: 'catalogErrorVideoPreparing',
  NOT_ELIGIBLE: 'catalogErrorNotEligible',
  TRANSPORT_UNKNOWN: 'teamTransportUnavailable',
  DRIVE_FILE_MISSING: 'teamErrorDriveFileMissing',
  CONNECTION_DETACHED: 'teamSyncErrorDetached',
  LEASE_LOST_EXHAUSTED: 'teamSyncErrorLeaseLost',
  // The browser could not reach R2 at all (spaceUpload.ts): not «storage is not answering».
  STORAGE_UNREACHABLE: 'spaceStorageErrorUnreachable'
};

/** Every code the mapper knows, for the guard that keeps Drive out of a Soty-storage space. */
export function mappedErrorCodes(): readonly string[] {
  return [...new Set([...TEAM_ERROR_CODES, ...Object.keys(SYNC_COPY)])];
}

function syncErrorCopy(code: string): TranslationKey | undefined {
  return Object.entries(SYNC_COPY).find(([candidate]) => candidate === code)?.[1];
}

function isTeamErrorCode(value: string): value is TeamErrorCode {
  return KNOWN.has(value);
}

/**
 * The codes whose sentence names Google Drive, and what a space on Soty storage (R2) is told
 * instead: such a space never mentions Drive, it has none (owner, 2026-12-04).
 */
const R2_COPY: Partial<Record<string, TranslationKey>> = {
  RESTITCH_SOURCES_INVALID: 'teamRestitchSourcesInvalidR2',
  VIDEO_R2_UNSUPPORTED_FORMAT: 'catalogVideoR2ErrorFormatR2',
  DRIVE_UNAVAILABLE: 'teamErrorStorageUnavailable',
  RETRY_EXHAUSTED: 'teamErrorStorageUnavailable',
  CURSOR_PROVENANCE_RESET: 'teamErrorStorageUnavailable',
  SYNC_UNAVAILABLE: 'teamErrorStorageUnavailable',
  // The catalog video copy also runs inside a space on Soty storage (its source is the space's own
  // bucket), so its failures are told without Drive. A full space is STORAGE_QUOTA_EXCEEDED there.
  VIDEO_R2_SOURCE_UNAVAILABLE: 'catalogVideoR2ErrorSourceR2',
  VIDEO_R2_PROVIDER_UNAVAILABLE: 'catalogVideoR2ErrorUnavailableR2',
  VIDEO_R2_PROVIDER_RATE_LIMITED: 'catalogVideoR2ErrorUnavailableR2',
  VIDEO_R2_TIMEOUT: 'catalogVideoR2ErrorUnavailableR2',
  VIDEO_R2_CHECKSUM_MISMATCH: 'catalogVideoR2ErrorVerificationR2',
  VIDEO_R2_PUBLIC_UNREACHABLE: 'catalogVideoR2ErrorVerificationR2',
  // No producer in the space paths; a missing file there is "no longer here", not a Drive file.
  DRIVE_FILE_MISSING: 'teamErrorNotFound'
};

/**
 * The space on screen, so the many callers that never pass `storage` still speak of the right
 * storage. The workspace shell sets it while a space is open and clears it when it leaves.
 */
let ambientStorage: StorageBackend | undefined;
export function setAmbientStorage(storage: StorageBackend | undefined): void {
  ambientStorage = storage;
}

/**
 * The room this person has in the space on screen is a share of the team's pool, so a refusal for
 * room is about the share. Set by what the storage scale was last read as.
 */
let ambientShare = false;
export function setAmbientShare(share: boolean): void {
  ambientShare = share;
}

/** Holds the ambient storage while a space is open; leaving or changing the space clears it. */
export function useAmbientStorage(onSoty: boolean): void {
  useEffect(() => {
    setAmbientStorage(onSoty ? 'r2' : undefined);
    return () => {
      setAmbientStorage(undefined);
      setAmbientShare(false);
    };
  }, [onSoty]);
}

/**
 * Turn whatever came back from the boundary into a sentence.
 *
 * The parameter is a plain `string` on purpose: `throwRpc` extracts the code
 * from a Postgres error message, so at runtime it can be any uppercase token a
 * future migration raises. Anything unrecognized gets the generic fallback —
 * never the raw code, which must not reach the DOM (FR-014).
 */
export function teamErrorMessage(
  code: string | null | undefined,
  t: (key: TranslationKey) => string,
  /** Where the space keeps its files, when the caller knows it (see R2_COPY). */
  storage?: StorageBackend
): string {
  if (code === 'STORAGE_QUOTA_EXCEEDED' && ambientShare) return t('shareErrorQuota');
  const r2Copy = code && (storage ?? ambientStorage) === 'r2' ? R2_COPY[code] : undefined;
  if (r2Copy && (syncErrorCopy(code!) || isTeamErrorCode(code!))) return t(r2Copy);
  const syncCopy = code ? syncErrorCopy(code) : undefined;
  if (syncCopy) return t(syncCopy);
  if (code === PROCESS_INTERRUPTED) return t('teamErrorProcessInterrupted');
  if (!code || !isTeamErrorCode(code)) return t('teamErrorUnknown');
  return t(cellsCopy(COPY[code]));
}

/**
 * Same mapping for a thrown value, so call sites do not each re-sniff shapes.
 *
 * A code may arrive either way. The boundary attaches one as `code`; the
 * resumable uploader raises `new Error('DRIVE_UNAVAILABLE')`, putting it in
 * `message` — and reading only `code` meant every failed upload said "something
 * went wrong, try again in a moment" while the reason was right there in the
 * error. Only a registered code is read out of a message: anything else is
 * still the generic sentence, so no raw text can reach the DOM (FR-014).
 */
export function teamErrorMessageFor(
  error: unknown,
  t: (key: TranslationKey) => string,
  storage?: StorageBackend
): string {
  if (error && typeof error === 'object' && 'code' in error) {
    const { code } = error;
    const { details } = error as { details?: { share?: unknown } };
    if (code === 'STORAGE_QUOTA_EXCEEDED' && details?.share === true) return t('shareErrorQuota');
    if (isOutOfTime(error)) return t('spaceStorageErrorOutOfTime');
    if (typeof code === 'string' && (isTeamErrorCode(code) || syncErrorCopy(code)))
      return teamErrorMessage(code, t, storage);
    if (typeof code === 'string' && code in LOCAL_RUN) return t(LOCAL_RUN[code]!);
  }
  if (error instanceof Error) {
    if (isTeamErrorCode(error.message) || syncErrorCopy(error.message))
      return teamErrorMessage(error.message, t, storage);
    if (error.message in LOCAL_RUN) return t(LOCAL_RUN[error.message]!);
  }
  return t('teamErrorUnknown');
}

/**
 * What a run on this computer says when it goes wrong (024).
 *
 * These are not the server's codes — they are raised by the local app and travel in the error's
 * message. They used to fall through to "something went wrong, try again in a moment", which for
 * a video the transcriber could not read is both wrong and useless: there is nothing to try.
 */
const LOCAL_RUN: Record<string, TranslationKey> = {
  PROCESS_FAILED: 'teamErrorProcessFailed',
  PROCESS_CANCELED: 'teamErrorProcessCanceled',
  // Soty ended with the file in its hands, and a repeat (where there is one) ended the same way.
  [PROCESS_INTERRUPTED]: 'teamErrorProcessInterrupted',
  // The app took the download and then said nothing (a folder picker unseen, an app that hung).
  DOWNLOAD_STALLED: 'teamErrorDownloadStalled',
  // The local app refuses new work while an installed update waits for its restart
  // (production 2026-11-12, Windows): «something went wrong» told nobody to restart it.
  UPDATE_PENDING: 'teamErrorAgentUpdatePending',
  // Stitching was asked for and the compressor's library has no pictures (013 B5).
  EMBED_IMAGES_REQUIRED: 'embeddingNeedsImage',
  // 073: the app would not save a picture or video it could not clean.
  METADATA_STRIP_FAILED: 'teamErrorMetadataStripFailed'
};

/**
 * Why an action that applies cannot run right now (024).
 *
 * Kept beside the error map rather than beside the menu that renders it, for
 * the same reason the error map is one place: a code becomes a sentence in one
 * file, or it becomes three slightly different sentences in three.
 *
 * These are not errors — nothing failed. They are the reason an offer is
 * standing but not takeable, and the reader is owed one.
 */
const UNAVAILABLE: Record<UnavailableReason, TranslationKey> = {
  NO_PERMISSION: 'materialReasonNoPermission',
  // Said as what it is, not as what is wrong (077): Soty on a computer does this.
  AGENT_REQUIRED: 'agentLockNote',
  AGENT_UPDATE_REQUIRED: 'teamErrorAgentUpdateRequired',
  AGENT_REQUIRED_FOR_SIZE: 'agentLockSizeNote',
  AGENT_REQUIRED_TO_CLEAN: 'agentLockCleanNote',
  STORAGE_DISCONNECTED: 'materialReasonStorageDisconnected',
  CATALOG_SETTINGS_MISSING: 'materialReasonCatalogSettings',
  RESTITCH_UNCONFIGURED: 'materialReasonRestitchUnconfigured',
  NO_LINK_FOR_FORMAT: 'materialReasonNoLinkForFormat',
  NO_LINK_FOR_SIZE: 'materialReasonNoLinkForSize',
  NOT_READY: 'materialReasonNotReady',
  TRASHED: 'materialReasonTrashed',
  MISSING: 'materialReasonMissing'
};

export function materialUnavailableMessage(
  reason: UnavailableReason,
  t: (key: TranslationKey) => string
): string {
  return t(UNAVAILABLE[reason]);
}

/** A folder with more files than one call to the trash, or back, has time for: nothing was done. */
export function isOutOfTime(error: unknown): boolean {
  const { code, details } = (error ?? {}) as { code?: unknown; details?: { outOfTime?: unknown } };
  return code === 'STORAGE_UNAVAILABLE' && details?.outOfTime === true;
}

/**
 * The machine code behind a thrown value, when it is one this product knows.
 *
 * Copy is one thing and control flow is another: an autosave that has to
 * behave differently for `SOURCE_CHANGED` than for a dropped connection needs
 * the code, and sniffing the shape at every call site is how three slightly
 * different sniffers appear. Nothing here reaches the DOM — that is still
 * `teamErrorMessage`'s job.
 */
export function teamErrorCodeOf(error: unknown): TeamErrorCode | null {
  if (error && typeof error === 'object' && 'code' in error) {
    const { code } = error as { code: unknown };
    if (typeof code === 'string' && isTeamErrorCode(code)) return code;
  }
  if (error instanceof Error && isTeamErrorCode(error.message)) return error.message;
  return null;
}
