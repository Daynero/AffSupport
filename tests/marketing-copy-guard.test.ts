import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { en } from '../apps/web/src/locales/en';
import { uk } from '../apps/web/src/locales/uk';

/**
 * 093, FR-007 — what the interface may say about price, Google and the server.
 *
 * Soty sells a plan for a space, so a line that promises "free" or "no subscriptions" is
 * untrue; a new person has no Google Drive, so a line about it is noise. The lists below are
 * the lines that are allowed to differ: keep them short, and add to them only on purpose.
 */

const LOCALES = { uk, en } as const;

/** Lines that name Google, Drive, Sheets or Gmail on purpose: Google sign-in, spaces that still live on Drive, and the errors that Drive spaces get. */
const GOOGLE_ALLOWED: ReadonlySet<string> = new Set([
  'accountEmailFromGoogle',
  'adminTariffGoogleAccount',
  'adminTariffGoogleAccountHint',
  'adminTariffGoogleConfirm',
  'adminTariffGoogleScope',
  'adminTariffSaveGoogle',
  'agentLockSizeNote',
  'assistantToolRemoveNote',
  'assistantToolTrashNote',
  'betaExternalStorageUnavailableHint',
  'catalogDeleteDetachedNote',
  'catalogDriveReconnectBody',
  'catalogDriveReconnectTitle',
  'catalogDriveRestoredBody',
  'catalogDriveRestoredTitle',
  'catalogExportTooLarge',
  'catalogFixChooseDriveFolder',
  'catalogFixOpenGoogleStorage',
  'catalogFixReconnectDrive',
  'catalogImageR2Explain',
  'catalogImagesChooseDrive',
  'catalogImagesGalleryEmptyWithDrive',
  'catalogImagesLegacySources',
  'catalogImagesMigrateHint',
  'catalogOtherFolderAttemptReason',
  'catalogOtherFolderBody',
  'catalogOtherFolderBodyNoSpace',
  'catalogOtherFolderTitle',
  'catalogPublicationBlockedDrive',
  'catalogPublicationBlockedTarget',
  'catalogVideoR2ErrorFormat',
  'catalogVideoR2ErrorQuota',
  'catalogVideoR2ErrorSource',
  'catalogVideoR2ErrorUnavailable',
  'catalogVideoR2ErrorVerification',
  'catalogVideoR2Explain',
  'catalogVideoR2PanelCopied',
  'catalogVideoR2PanelPending',
  'catalogVideoR2StatusCopied',
  'catalogVideoR2StatusDrive',
  'catalogVideoR2StatusFallback',
  'catalogVideoR2StatusReturning',
  'catalogWaitNeedsReauth',
  'continueGoogle',
  'creativeLibraryCopyLinkFor',
  'creativeLibraryOpenDrive',
  'creativeLibraryShareSettingsTitle',
  'creativeLibraryShareTitle',
  'creativeLibraryShareUnavailable',
  'driveSpaceNotMoved',
  'googleDataUseLink',
  'loginDescription',
  'materialLinkUnavailable',
  'materialReasonMissing',
  'oauthCancelled',
  'oauthError',
  'oauthLoading',
  'productCatalogErrorShare',
  'productCatalogPreflightDrive',
  'publicStep1',
  'searchIndexNotReady',
  'spaceCardReconnect',
  'spaceCardReconnectHint',
  'spaceRemovalSettingsBody',
  'spaceRemovalStaysDrive',
  'spaceRemovalStaysDriveNoFolder',
  'tariffBlockedOpenDrive',
  'tariffRecoveryDrive',
  'teamCatalogFreshnessReplaying',
  'teamCatalogFreshnessScanning',
  'teamConnectChooseFolder',
  'teamConnectChooserUnavailable',
  'teamConnectPickerFailed',
  'teamCreateStepFolderHint',
  'teamCreateStepFolderTitle',
  'teamDriveApprovalRequired',
  'teamDriveAuthorize',
  'teamDriveConnect',
  'teamDriveDataUse',
  'teamDriveDetachConfirmBody',
  'teamDriveDetachConfirmTitle',
  'teamDriveIndependentAcl',
  'teamDriveRootMissingBody',
  'teamDriveTitle',
  'teamDriveUnavailable',
  'teamErrorDriveFileMissing',
  'teamErrorDriveStorageFull',
  'teamErrorDriveUnavailable',
  'teamErrorGoogleAccountNotApproved',
  'teamErrorNeedsReauth',
  'teamErrorOAuthApprovalRequired',
  'teamErrorRestrictedScopeNotApproved',
  'teamErrorRootMissing',
  'teamErrorSelectionUnreachable',
  'teamErrorTeamNotDraft',
  'teamExplorerKindDocument',
  'teamExplorerMenuSyncFolder',
  'teamExplorerMenuSyncRunning',
  'teamExplorerMenuSyncSpace',
  'teamExplorerReasonDocument',
  'teamExplorerThumbnail_protected',
  'teamExplorerThumbnail_provider_missing',
  'teamLeaveDone',
  'teamMemberExternalDriveWarning',
  'teamMemberScope',
  'teamProcessSaveFailedFile',
  'teamRestitchPrepareNoDrive',
  'teamRestitchSourceDisconnected',
  'teamRestitchSourcesExplain',
  'teamRestitchSourcesInvalid',
  'teamSpaceDetachedBody',
  'teamSpaceReauthTitle',
  'teamSpaceRootMissingBody',
  'teamSpaceStorageDrive',
  'teamSpaceStorageUnavailableTitle',
  'teamStorageBodyNeedsReauth',
  'teamStorageBodyPermissionLost',
  'teamStorageBodyQuota',
  'teamStorageBodyRootMissing',
  'teamStorageBodyWaiting',
  'teamStorageChipNeedsReauth',
  'teamStorageChipQuota',
  'teamStorageChipWaiting',
  'teamStorageResyncConfirm',
  'teamSyncActionGrant',
  'teamSyncBlockedNeedsReauth',
  'teamSyncErrorDriveUnavailable',
  'teamSyncErrorNeedsReauth',
  'teamSyncErrorPermission',
  'teamSyncErrorRateLimited',
  'teamTaskBulkDeleteBody',
  'teamTextEditorStale',
  'teamToastDriveDetached',
  'teamTrashRetentionNote'
]);

/** "free" meaning room on a disk, an unoccupied ad account or a free agent — never the price. */
const FREE_ALLOWED: ReadonlySet<string> = new Set([
  'appUpdateDiskFull',
  'assistantNoFreeAccounts',
  'assistantNotReady',
  'assistantRelease',
  'assistantReleaseFailed',
  'assistantReleaseNone',
  'assistantReleaseTitle',
  'assistantStateFree',
  'catalogFixOpenGoogleStorage',
  'catalogImagesCapacityFull',
  'catalogImagesFree',
  'catalogImagesLibraryDeleting',
  'catalogImagesOwnerAside',
  'catalogImagesRemoveHint',
  'catalogImagesStorageMeter',
  'catalogImagesWaitingCapacity',
  'catalogVideoR2ErrorQuota',
  'errorDiskFull',
  'spaceStorageErrorQuota',
  'spaceStorageFree',
  'spaceStorageFreeUp',
  'spaceStorageWarnFree',
  'spaceStorageWarnFull',
  'spaceStorageWarnTakes',
  'spaceStorageWarnWontFit',
  'teamAccountFreeFew',
  'teamAccountFreeMany',
  'teamAccountFreeOne',
  'teamAccountsEmptyFree',
  'teamAccountsFilterFree',
  'teamAccountsToastReleased',
  'teamAgentFree',
  'teamAgentRelease',
  'teamErrorDiskFull',
  'teamErrorDriveStorageFull',
  'teamRestitchScreenFetchFailed',
  'teamStorageBodyQuota',
  'teamTaskAgentIsFree'
]);

const PRICE_WORDS = /безкоштовн|безоплатн|без підписок|no subscriptions|subscription required/iu;
const GOOGLE_WORDS = /google|гугл|\bdrive\b|sheets|gmail|(?<![\p{L}])Диск/u;
const FREE_WORD = /\bfree\b/iu;

function entries(): Array<{ locale: string; key: string; value: string }> {
  return Object.entries(LOCALES).flatMap(([locale, dictionary]) =>
    Object.entries(dictionary as Record<string, string>).map(([key, value]) => ({
      locale,
      key,
      value
    }))
  );
}

describe('marketing copy guard', () => {
  it('never promises free or subscription-less use', () => {
    const offenders = entries().filter(({ value }) => PRICE_WORDS.test(value));
    expect(offenders.map(item => `${item.locale}:${item.key}`)).toEqual([]);
  });

  it('uses the word "free" only where it is not about price', () => {
    const offenders = entries().filter(
      ({ key, value }) => FREE_WORD.test(value) && !FREE_ALLOWED.has(key)
    );
    expect(
      offenders.map(item => `${item.locale}:${item.key}`),
      'a price is never "free"; if the word is about space or an unoccupied item, add the key to FREE_ALLOWED'
    ).toEqual([]);
  });

  it('shows Google, Drive, Sheets and Gmail only in the allowed lines', () => {
    const offenders = entries().filter(
      ({ key, value }) => GOOGLE_WORDS.test(value) && !GOOGLE_ALLOWED.has(key)
    );
    expect(
      offenders.map(item => `${item.locale}:${item.key}`),
      'новій людині Google не показуємо; якщо це лише для старих просторів на Drive — додай ключ до списку'
    ).toEqual([]);
  });

  it('never names the database vendor', () => {
    const offenders = entries().filter(({ value }) => /supabase/iu.test(value));
    expect(offenders.map(item => `${item.locale}:${item.key}`)).toEqual([]);
  });

  it('keeps the allowed lists honest: every key in them still exists', () => {
    const known = new Set(entries().map(item => item.key));
    const stale = [...GOOGLE_ALLOWED, ...FREE_ALLOWED].filter(key => !known.has(key));
    expect(stale).toEqual([]);
  });

  it.each(['apps/web/src/PublicHomePage.tsx', 'apps/web/src/static-public-pages.ts'])(
    '%s says nothing about Google, Drive or free',
    file => {
      expect(readFileSync(file, 'utf8')).not.toMatch(/google|\bdrive\b|\bfree\b/iu);
    }
  );
});
