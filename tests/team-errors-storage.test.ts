// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { en } from '../apps/web/src/locales/en';
import { uk } from '../apps/web/src/locales/uk';
import { UNAVAILABLE_REASONS } from '../apps/web/src/team/materials/actions';
import {
  mappedErrorCodes,
  materialUnavailableMessage,
  setAmbientStorage,
  teamErrorMessage,
  teamErrorMessageFor,
  useAmbientStorage
} from '../apps/web/src/team/errors';

const key = (k: string) => k;
const CODES = [
  'DRIVE_UNAVAILABLE',
  'RETRY_EXHAUSTED',
  'SYNC_UNAVAILABLE',
  'CURSOR_PROVENANCE_RESET'
];

describe('an unreachable storage is named after the space it is in', () => {
  afterEach(() => setAmbientStorage(undefined));

  it('tells a Drive space about Google Drive, as before', () => {
    for (const code of CODES) {
      expect(teamErrorMessage(code, key, 'drive')).toBe('teamErrorDriveUnavailable');
      expect(teamErrorMessage(code, key)).toBe('teamErrorDriveUnavailable');
    }
  });

  it('tells a space on Soty storage about the storage, never Drive', () => {
    for (const code of CODES)
      expect(teamErrorMessage(code, key, 'r2')).toBe('teamErrorStorageUnavailable');
  });

  it('follows the space on screen for callers that pass no storage', () => {
    setAmbientStorage('r2');
    expect(teamErrorMessage('RETRY_EXHAUSTED', key)).toBe('teamErrorStorageUnavailable');
    expect(teamErrorMessageFor({ code: 'DRIVE_UNAVAILABLE' }, key)).toBe(
      'teamErrorStorageUnavailable'
    );
    expect(teamErrorMessage('RATE_LIMITED', key)).toBe('teamErrorRateLimited');
    expect(teamErrorMessage('private provider text', key)).toBe('teamErrorUnknown');
    expect(teamErrorMessage('RETRY_EXHAUSTED', key, 'drive')).toBe('teamErrorDriveUnavailable');
  });

  it('is dropped when the space changes type or is left, so Drive never inherits «Storage» (092, W5)', () => {
    const hook = renderHook(({ onSoty }) => useAmbientStorage(onSoty), {
      initialProps: { onSoty: true }
    });
    expect(teamErrorMessage('RETRY_EXHAUSTED', key)).toBe('teamErrorStorageUnavailable');
    hook.rerender({ onSoty: false });
    expect(teamErrorMessage('RETRY_EXHAUSTED', key)).toBe('teamErrorDriveUnavailable');
    hook.rerender({ onSoty: true });
    expect(teamErrorMessage('RETRY_EXHAUSTED', key)).toBe('teamErrorStorageUnavailable');
    hook.unmount();
    expect(teamErrorMessage('RETRY_EXHAUSTED', key)).toBe('teamErrorDriveUnavailable');
  });
});

/**
 * A space on Soty storage has no Google Drive (owner, 2026-12-04): no sentence it can be told may
 * name one. Every code the mapper knows is read through the real dictionaries; a new code whose
 * sentence says Drive must either get an R2 sentence or be listed here with the reason.
 */
const NAMES_DRIVE = /Google|Drive|Диск[уа]?\b|Диску/u;
const MAPPED_ERROR_CODES = mappedErrorCodes();

const DRIVE_ONLY: Record<string, string> = {
  DRIVE_STORAGE_FULL:
    'Google upload refusal (agent transfer.ts); an R2 space has its own quota code',
  NEEDS_REAUTH: 'Google credential expired; an R2 space has no credential',
  GOOGLE_ACCOUNT_NOT_APPROVED: 'raised only when a Google credential is stored',
  OAUTH_APPROVAL_REQUIRED: 'Google OAuth consent; an R2 space is never connected through it',
  RESTRICTED_SCOPE_NOT_APPROVED: 'Google OAuth scope check of the Drive connect flow',
  TEAM_NOT_DRAFT: 'raised only when a Drive connection exists (draft delete)',
  SELECTION_UNREACHABLE: 'picking the Drive root folder at connect time',
  ROOT_MISSING: 'the connected Drive root folder was deleted',
  CATALOG_EXPORT_TOO_LARGE: 'Google Sheets export limit; drive-transfer refuses R2 spaces',
  CATALOG_LINK_UNAVAILABLE: 'Drive sharing links; an R2 space offers no file links',
  AGENT_REQUIRED_FOR_SIZE: 'the 32 MB browser limit applies to Drive downloads only',
  VIDEO_R2_QUOTA_EXCEEDED: 'an R2 space answers STORAGE_QUOTA_EXCEEDED from its own ledger'
};

/** The computer's disk, not Drive: the word «диск» matches by accident. */
const FALSE_MATCH = new Set(['DISK_FULL']);

describe('no sentence for a space on Soty storage names Google Drive', () => {
  afterEach(() => setAmbientStorage(undefined));

  for (const [name, dictionary] of [
    ['uk', uk],
    ['en', en]
  ] as const) {
    it(`reads clean in ${name}, or the code is a decided exception`, () => {
      const t = (k: string) => (dictionary as Record<string, string>)[k] ?? '';
      const leaks = MAPPED_ERROR_CODES.filter(
        code =>
          NAMES_DRIVE.test(teamErrorMessage(code, t as never, 'r2')) &&
          !(code in DRIVE_ONLY) &&
          !FALSE_MATCH.has(code)
      );
      expect(leaks).toEqual([]);
    });

    it(`reads clean in ${name} for every reason an action is unavailable, or is decided`, () => {
      const t = (k: string) => (dictionary as Record<string, string>)[k] ?? '';
      const leaks = UNAVAILABLE_REASONS.filter(
        reason =>
          NAMES_DRIVE.test(materialUnavailableMessage(reason, t as never)) &&
          !(reason in DRIVE_ONLY) &&
          !FALSE_MATCH.has(reason)
      );
      expect(leaks).toEqual([]);
    });
  }

  it('keeps the exception list honest: each listed code still names Drive, and is a known code', () => {
    for (const code of Object.keys(DRIVE_ONLY)) {
      expect([...MAPPED_ERROR_CODES, ...UNAVAILABLE_REASONS]).toContain(code);
      const sentence = (UNAVAILABLE_REASONS as readonly string[]).includes(code)
        ? materialUnavailableMessage(code as never, k => (uk as Record<string, string>)[k]!)
        : teamErrorMessage(code, k => (uk as Record<string, string>)[k]!, 'r2');
      expect(NAMES_DRIVE.test(sentence)).toBe(true);
    }
  });
});

describe('a folder with too many files for one call', () => {
  const refused = { code: 'STORAGE_UNAVAILABLE', details: { outOfTime: true } };

  it('says nothing has changed and what to do, not that the storage is silent', () => {
    expect(teamErrorMessageFor(refused, key)).toBe('spaceStorageErrorOutOfTime');
    expect(teamErrorMessageFor({ code: 'STORAGE_UNAVAILABLE' }, key)).toBe(
      'spaceStorageErrorUnavailable'
    );
    expect(uk.spaceStorageErrorOutOfTime).toContain('нічого не змінилося');
    expect(en.spaceStorageErrorOutOfTime).toContain('nothing has changed');
  });
});
