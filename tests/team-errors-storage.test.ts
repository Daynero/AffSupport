// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import {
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
