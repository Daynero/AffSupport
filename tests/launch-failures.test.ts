import { afterEach, expect, it, vi } from 'vitest';
import { launchFailure, launchFailureFrames } from '../supabase/functions/_shared/launch-failures';
import { quotaRefusalDetails, TeamFunctionError } from '../supabase/functions/_shared/errors';
import { CatalogPublicationValidationError } from '../packages/shared/src/team/catalog-publication';
import { launchPublicationTimePassed } from '../apps/web/src/team/launches/launchPublicationTiming';

afterEach(() => vi.restoreAllMocks());

it('retains only a bounded provider retry floor through nested catalog failures', () => {
  const original = new TeamFunctionError('RATE_LIMITED', {
    retryable: true,
    details: { retryAfterMs: 3_600_000, providerPayload: 'private catalog and token' }
  });
  expect(launchFailure(launchFailure(original)).details).toEqual({ retryAfterMs: 3_600_000 });
  for (const invalid of [-1, NaN, Infinity, '3600000', 1.5])
    expect(
      launchFailure(new TeamFunctionError('RATE_LIMITED', { details: { retryAfterMs: invalid } }))
        .details
    ).toBeUndefined();
});

it('keeps the numbers of a refusal for room, and only numbers the database wrote for it', () => {
  const detail = JSON.stringify({ needBytes: '32000000000', freeBytes: '0', share: true });
  const details = { needBytes: '32000000000', freeBytes: '0', share: true };
  expect(quotaRefusalDetails('STORAGE_QUOTA_EXCEEDED', detail)).toEqual(details);
  const refusal = new TeamFunctionError('STORAGE_QUOTA_EXCEEDED', { details });
  expect(launchFailure(refusal)).toMatchObject({ status: 409, retryable: false, details });
  expect(quotaRefusalDetails('WRONG_STATE', detail)).toBeUndefined();
  for (const other of [
    undefined,
    'Failing row contains (a@b.c)',
    '[]',
    'null',
    '{"needBytes":"-1","freeBytes":"0"}',
    '{"needBytes":5,"freeBytes":"0"}'
  ])
    expect(quotaRefusalDetails('STORAGE_QUOTA_EXCEEDED', other)).toBeUndefined();
});

it('turns a shared publication validation failure into a non-retryable INVALID_INPUT, not a 500', () => {
  // Beta 2026-11-09: a reopened launch kept a past deferred-link time; generate answered 500
  // LAUNCH_INTERNAL_ERROR and the UI claimed the operation might still be running.
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const mapped = launchFailure(new CatalogPublicationValidationError('time_in_past'));
  expect(mapped).toBeInstanceOf(TeamFunctionError);
  expect(mapped.code).toBe('INVALID_INPUT');
  expect(mapped.retryable).toBe(false);
  expect(log).not.toHaveBeenCalled();
});

it('logs only the class and code frames of an unknown failure, never its message', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const secret = new Error('refresh_token=abc123 https://drive.example/secret');
  secret.stack = [
    'Error: refresh_token=abc123',
    '    at invalid (file:///tmp/x/packages/shared/dist/team/catalog-publication.js:12:11)',
    '    at run (file:///tmp/x/supabase/functions/drive-ops/launches.ts:40:3)',
    '    at https://evil.example/?token=abc:1:1'
  ].join('\n');
  expect(launchFailure(secret).code).toBe('LAUNCH_INTERNAL_ERROR');
  const logged = JSON.stringify(log.mock.calls);
  expect(logged).not.toContain('abc123');
  expect(logged).not.toContain('evil.example');
  expect(launchFailureFrames(secret)).toEqual([
    'at invalid (file:///tmp/x/packages/shared/dist/team/catalog-publication.js:12:11)',
    'at …/drive-ops/launches.ts:40:3)'
  ]);
});

it('flags a scheduled link time that is not at least a minute ahead', () => {
  const now = Date.parse('2026-11-09T01:00:00Z');
  const at = (iso: string) => ({
    videoPublication: {
      mode: 'scheduled' as const,
      localDateTime: '2026-11-09T03:00',
      timeZone: 'Europe/Kyiv',
      resolvedOffset: '+02:00',
      dueAt: iso
    }
  });
  expect(launchPublicationTimePassed(at('2026-11-08T21:18:00.000Z'), now)).toBe(true);
  expect(launchPublicationTimePassed(at('2026-11-09T01:00:30.000Z'), now)).toBe(true);
  expect(launchPublicationTimePassed(at('2026-11-09T01:10:00.000Z'), now)).toBe(false);
  expect(launchPublicationTimePassed({ videoPublication: { mode: 'immediate' } }, now)).toBe(false);
  expect(launchPublicationTimePassed(null, now)).toBe(false);
  // A past time leaves dueAt empty in the form; it must still be reported as passed.
  const unresolved = (localDateTime: string) => ({
    videoPublication: {
      mode: 'scheduled' as const,
      localDateTime,
      timeZone: 'Europe/Kyiv',
      resolvedOffset: '',
      dueAt: ''
    }
  });
  expect(launchPublicationTimePassed(unresolved('2026-11-08T23:18'), now)).toBe(true);
  expect(launchPublicationTimePassed(unresolved('2026-11-09T05:00'), now)).toBe(false);
  expect(launchPublicationTimePassed(unresolved('not-a-time'), now)).toBe(false);
  // A reopened draft in the repeated autumn hour remains valid until the later occurrence.
  const fold = unresolved('2026-10-25T03:30');
  expect(launchPublicationTimePassed(fold, Date.parse('2026-10-25T01:00:00Z'))).toBe(false);
  expect(launchPublicationTimePassed(fold, Date.parse('2026-10-25T01:30:00Z'))).toBe(true);
});

it('keeps an unresolved repeated hour available until its later occurrence approaches', () => {
  const catalog = {
    videoPublication: {
      mode: 'scheduled' as const,
      localDateTime: '2026-10-25T03:30',
      timeZone: 'Europe/Kyiv',
      resolvedOffset: '',
      dueAt: ''
    }
  };
  expect(launchPublicationTimePassed(catalog, Date.parse('2026-10-25T00:45:00Z'))).toBe(false);
  expect(launchPublicationTimePassed(catalog, Date.parse('2026-10-25T01:29:00Z'))).toBe(true);
});
