// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ensureAgentEntitlement } from '../apps/web/src/api/entitlement';
import {
  ensureBackgroundRecovery,
  RECOVERY_CHANGED,
  resetRefusedBackgroundCredential
} from '../apps/web/src/api/recovery';
const ACTOR = '11111111-1111-4111-8111-111111111111';
const calls = vi.hoisted(() => ({ body: vi.fn(), request: vi.fn(), invoke: vi.fn() }));
vi.mock('../apps/web/src/api/client', () => ({
  requestBody: (...args: unknown[]) => calls.body(...args),
  request: (...args: unknown[]) => calls.request(...args)
}));
vi.mock('../apps/web/src/api/team', () => ({
  invokeTeamFunction: (...args: unknown[]) => calls.invoke(...args)
}));
vi.mock('../apps/web/src/api/entitlement', () => ({
  ensureAgentEntitlement: vi.fn(async () => {})
}));
vi.mock('../apps/web/src/api/entitlement-retirement', () => ({ agentIdentityRevision: () => 1 }));
vi.mock('../apps/web/src/lib/config', () => ({
  publicConfig: { ok: true, value: { supabaseUrl: 'https://synthetic.test' } }
}));
vi.mock('../apps/web/src/lib/supabase', () => ({
  requireSupabaseClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: { user: { id: ACTOR } } }, error: null })
    }
  })
}));
const status = {
  enabled: true,
  installationId: 'synthetic',
  automaticSetup: 'ready',
  state: 'idle',
  reason: null
};
/** New work on a parked space: the one mutation with nothing to enroll. */
const resume = () =>
  ensureBackgroundRecovery('synthetic-team', {
    actorId: ACTOR,
    isCurrent: () => true,
    resumeBlockedWork: true
  });
beforeEach(() => {
  calls.request
    .mockResolvedValueOnce({ ...status, state: 'blocked', reason: 'retry_exhausted' })
    .mockResolvedValue(status);
});
afterEach(() => {
  vi.restoreAllMocks();
  calls.body.mockReset();
  calls.request.mockReset();
  calls.invoke.mockReset();
  localStorage.clear();
});
it('publishes only an opaque change pulse for other tabs after the mutation succeeds', async () => {
  calls.body.mockResolvedValue({ retrying: true });
  const changed = vi.fn();
  window.addEventListener(RECOVERY_CHANGED, changed);
  try {
    expect(await resume()).toEqual(status);
    expect(changed).toHaveBeenCalledOnce();
    expect(localStorage.getItem(RECOVERY_CHANGED)).toMatch(/^[0-9a-f-]{36}$/u);
    expect(localStorage.getItem(RECOVERY_CHANGED)).not.toContain('synthetic');
  } finally {
    window.removeEventListener(RECOVERY_CHANGED, changed);
  }
});
it('keeps the same-page notification and authoritative read when storage is unavailable', async () => {
  calls.body.mockResolvedValue({ retrying: true });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('disabled');
  });
  const changed = vi.fn();
  window.addEventListener(RECOVERY_CHANGED, changed);
  try {
    expect(await resume()).toEqual(status);
    expect(changed).toHaveBeenCalledOnce();
    expect(calls.request).toHaveBeenCalledTimes(2);
  } finally {
    window.removeEventListener(RECOVERY_CHANGED, changed);
  }
});
it('does not announce a change when the mutation failed', async () => {
  calls.body.mockRejectedValue(new Error('unavailable'));
  const changed = vi.fn();
  window.addEventListener(RECOVERY_CHANGED, changed);
  try {
    await expect(resume()).rejects.toThrow('unavailable');
    expect(changed).not.toHaveBeenCalled();
    expect(localStorage.getItem(RECOVERY_CHANGED)).toBeNull();
    expect(calls.request).toHaveBeenCalledOnce();
  } finally {
    window.removeEventListener(RECOVERY_CHANGED, changed);
  }
});

it('drops a refused credential from the app only after the server withdrew it', async () => {
  const deleted = () => calls.request.mock.calls.filter(call => call[1] === 'DELETE').length;
  calls.invoke.mockRejectedValueOnce(new Error('NETWORK'));
  await expect(resetRefusedBackgroundCredential('synthetic-team')).rejects.toThrow('NETWORK');
  expect(deleted()).toBe(0);
  calls.invoke.mockResolvedValueOnce({ revoked: true });
  await resetRefusedBackgroundCredential('synthetic-team');
  expect(deleted()).toBe(1);
});

it('says nothing to the open pages about a space set up or repaired behind them', async () => {
  vi.mocked(ensureAgentEntitlement).mockClear();
  calls.request.mockReset();
  calls.request
    .mockResolvedValueOnce({ ...status, enabled: false, automaticSetup: 'eligible' })
    .mockResolvedValue(status);
  calls.body
    .mockResolvedValueOnce({
      enrollmentId: ACTOR,
      installationId: 'synthetic',
      ticketDigest: 'a'.repeat(64)
    })
    .mockResolvedValue({ enabled: true });
  calls.invoke.mockResolvedValueOnce({ challengeId: ACTOR }).mockResolvedValue({ revoked: true });
  const changed = vi.fn();
  window.addEventListener(RECOVERY_CHANGED, changed);
  try {
    await expect(
      ensureBackgroundRecovery('synthetic-team', {
        actorId: ACTOR,
        isCurrent: () => true,
        quiet: true
      })
    ).resolves.toEqual(status);
    // Another person may be at work in that Soty from another browser.
    expect(ensureAgentEntitlement).not.toHaveBeenCalled();
    await resetRefusedBackgroundCredential('synthetic-team', true);
    expect(changed).not.toHaveBeenCalled();
    expect(localStorage.getItem(RECOVERY_CHANGED)).toBeNull();
  } finally {
    window.removeEventListener(RECOVERY_CHANGED, changed);
  }
});
