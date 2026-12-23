// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
const fake = vi.hoisted(() => ({
  request: vi.fn(),
  body: vi.fn(),
  entitlement: vi.fn(),
  invoke: vi.fn()
}));
const ACTOR = '11111111-1111-4111-8111-111111111111';
vi.mock('../apps/web/src/api/client', () => ({
  request: (...args: unknown[]) => fake.request(...args),
  requestBody: (...args: unknown[]) => fake.body(...args)
}));
vi.mock('../apps/web/src/api/entitlement', () => ({
  ensureAgentEntitlement: () => fake.entitlement()
}));
vi.mock('../apps/web/src/api/entitlement-retirement', () => ({ agentIdentityRevision: () => 1 }));
vi.mock('../apps/web/src/api/team', () => ({
  invokeTeamFunction: (...args: unknown[]) => fake.invoke(...args)
}));
vi.mock('../apps/web/src/lib/config', () => ({
  publicConfig: { ok: true, value: { supabaseUrl: 'http://127.0.0.1:54321' } }
}));
vi.mock('../apps/web/src/lib/supabase', () => ({
  requireSupabaseClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: { user: { id: ACTOR } } }, error: null })
    }
  })
}));
import { ensureBackgroundRecovery } from '../apps/web/src/api/recovery';
const id = '34000000-0000-4000-8000-000000000001';
const setUp = () => ensureBackgroundRecovery(id, { actorId: ACTOR, isCurrent: () => true });
afterEach(() => {
  fake.request.mockReset();
  fake.body.mockReset();
  fake.entitlement.mockReset();
  fake.invoke.mockReset();
  localStorage.clear();
});
it.each([
  { enabled: false, installationId: id, state: 'idle', reason: null },
  { enabled: true, installationId: id, state: 'idle', reason: null }
])(
  'an app that cannot share one setup between tabs is asked for an update, not enrolled',
  async status => {
    fake.request.mockResolvedValue(status);
    await expect(setUp()).rejects.toThrow('AGENT_UPDATE_REQUIRED');
    expect(fake.request).toHaveBeenCalledOnce();
    expect(fake.body).not.toHaveBeenCalled();
    expect(fake.invoke).not.toHaveBeenCalled();
  }
);

it('sets up in identity, ownership, enrollment, delegation and confirmation order', async () => {
  const order: string[] = [];
  const ready = {
    enabled: true,
    installationId: id,
    automaticSetup: 'ready',
    state: 'idle',
    reason: null
  };
  fake.request.mockImplementation(async () => {
    order.push('status');
    return order.length > 2 ? ready : { ...ready, enabled: false, automaticSetup: 'eligible' };
  });
  fake.entitlement.mockImplementation(async () => {
    order.push('identity');
  });
  fake.body.mockImplementation(async (path: string) => {
    if (path.endsWith('/enroll')) {
      order.push('enroll');
      return { enrollmentId: id, installationId: id, ticketDigest: 'a'.repeat(64) };
    }
    order.push('confirm');
    return { enabled: true };
  });
  fake.invoke.mockImplementation(async () => {
    order.push('delegate');
    return { challengeId: id };
  });
  expect(await setUp()).toEqual(ready);
  expect(order).toEqual(['identity', 'status', 'enroll', 'delegate', 'confirm', 'status']);
});
