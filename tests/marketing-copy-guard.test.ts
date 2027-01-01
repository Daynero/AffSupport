import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { en } from '../apps/web/src/locales/en';
import { uk } from '../apps/web/src/locales/uk';
import { knowledgeWords } from '../apps/web/src/knowledge/knowledge-words';
import { knowledgeVideosWords } from '../apps/web/src/pages/admin/knowledge-videos-words';
import { closeLinksWords } from '../apps/web/src/team/materials/close-links-words';
import { folderCopy } from '../apps/web/src/team/space-folder/folder-copy';
import { HIVE_CAPS } from '../apps/web/src/hive/caps';
import { homeWords } from '../apps/web/src/hive/home-words';
import { showWords } from '../apps/web/src/hive/show/show-words';
import { updateWords } from '../apps/web/src/updates/update-words';

/**
 * 093, FR-007 — what the interface may say about price, Google and the server.
 *
 * Soty sells a plan for a space, so a line that promises "free" or "no subscriptions" is
 * untrue, except for the six tools on the start page (the owner's words of 2026-12-23,
 * TOOLS_ARE_FREE); a new person has no Google Drive, so a line about it is noise. The lists below are
 * the lines that are allowed to differ: keep them short, and add to them only on purpose.
 */

const LOCALES = {
  uk: {
    ...uk,
    ...updateWords.uk,
    ...closeLinksWords.uk,
    ...folderCopy('uk'),
    ...knowledgeWords.uk,
    ...knowledgeVideosWords.uk,
    ...startPage('uk')
  },
  en: {
    ...en,
    ...updateWords.en,
    ...closeLinksWords.en,
    ...folderCopy('en'),
    ...knowledgeWords.en,
    ...knowledgeVideosWords.en,
    ...startPage('en')
  }
} as const;

/** The start page keeps its words in its own chunks; here their keys carry the file's name. */
function startPage(language: 'uk' | 'en'): Record<string, string> {
  const caps = Object.fromEntries(HIVE_CAPS.map(cap => [cap.id, cap[language]]));
  const files = {
    home: homeWords,
    show: showWords,
    cap: { [language]: caps } as Record<'uk' | 'en', typeof caps>
  };
  return Object.fromEntries(
    Object.entries(files).flatMap(([file, words]) =>
      Object.entries(words[language]).map(([key, value]) => [`${file}.${key}`, value])
    )
  );
}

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
  'catalogPublicationBlockedDrive',
  'catalogPublicationBlockedTarget',
  'catalogVideoR2ErrorFormat',
  'catalogVideoR2ErrorQuota',
  'catalogVideoR2ErrorSource',
  'catalogVideoR2ErrorUnavailable',
  'catalogVideoR2ErrorVerification',
  'catalogVideoR2Explain',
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
  'oauthCancelled',
  'oauthError',
  'oauthLoading',
  'productCatalogErrorShare',
  'productCatalogPreflightDrive',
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
  'teamTextEditorStale',
  'teamToastDriveDetached'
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
  'catalogImagesLibraryDeleting',
  'catalogImagesRemoveHint',
  'catalogImagesWaitingCapacity',
  'catalogVideoR2ErrorQuota',
  'crewFree',
  'crewNoRoom',
  'crewNoSeats',
  'crewRoom',
  'errorDiskFull',
  'insertsErrorDiskFull',
  'landingEditorFree',
  'referralCopyFree',
  'referralFreeUntil',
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
  'teamSpaceFolderFreeHere',
  'teamSpaceFolderFreeUp',
  'teamSpaceFolderNoFit',
  'teamSpaceFolderWhoFrees',
  'teamSeatHelperNotAdmin',
  'teamStorageBodyQuota',
  'teamTaskAgentIsFree',
  'updateWindowNoSpace'
]);

/** The start page's lines about the tools, which cost nothing. Never about the space. */
const TOOLS_ARE_FREE: ReadonlySet<string> = new Set([
  'home.faqPayA',
  'home.kindOpen',
  'home.listOpen',
  'home.openFew',
  'home.openMany',
  'home.openOne',
  'pageTitleHome',
  'publicHomeSignIn',
  'publicHomeTitle',
  'show.toolsHead'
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
  it('never promises free or subscription-less use, but for the tools on the start page', () => {
    const offenders = entries().filter(
      ({ key, value }) => PRICE_WORDS.test(value) && !TOOLS_ARE_FREE.has(key)
    );
    expect(offenders.map(item => `${item.locale}:${item.key}`)).toEqual([]);
  });

  it('uses the word "free" only where it is not about price', () => {
    const offenders = entries().filter(
      ({ key, value }) =>
        FREE_WORD.test(value) && !FREE_ALLOWED.has(key) && !TOOLS_ARE_FREE.has(key)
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
    const stale = [...GOOGLE_ALLOWED, ...FREE_ALLOWED, ...TOOLS_ARE_FREE].filter(
      key => !known.has(key)
    );
    expect(stale).toEqual([]);
  });

  it.each(['apps/web/src/PublicHomePage.tsx', 'apps/web/src/static-public-pages.ts'])(
    '%s says nothing about Google, Drive or free',
    file => {
      expect(readFileSync(file, 'utf8')).not.toMatch(/google|\bdrive\b|\bfree\b/iu);
    }
  );
});
