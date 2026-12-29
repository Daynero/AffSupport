// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BILLING_CATALOG } from './fixtures/billing';

type Tell = (event: string, session: { user: { id: string } } | null) => void;
const server = vi.hoisted(() => ({
  rpc: vi.fn(),
  tell: null as null | ((event: string, session: { user: { id: string } } | null) => void)
}));
vi.mock('../apps/web/src/lib/supabase', () => ({
  getSupabaseClient: () => ({
    rpc: server.rpc,
    auth: {
      onAuthStateChange: (tell: Tell) => {
        server.tell = tell;
      }
    }
  })
}));

const OPEN = { enabled: true, catalog: BILLING_CATALOG };
const SESSION = 'sb-soty-auth-token';
const sign = (id: string | null) =>
  id
    ? localStorage.setItem(SESSION, JSON.stringify({ user: { id } }))
    : localStorage.removeItem(SESSION);
const fresh = async () => {
  vi.resetModules();
  return import('../apps/web/src/lib/billing-open');
};

beforeEach(() => {
  localStorage.clear();
  server.rpc.mockReset();
  server.tell = null;
});

describe('whether paying is open', () => {
  it('is kept for the person it was said to and nobody else', async () => {
    sign('head');
    server.rpc.mockResolvedValue({ data: OPEN, error: null });
    const first = await fresh();
    const { result } = renderHook(() => first.useBillingOpen());
    await waitFor(() => expect(result.current).toBe(true));

    expect((await fresh()).billingOpen()).toBe(true);
    sign('buyer');
    expect((await fresh()).billingOpen()).toBe(false);
    sign(null);
    expect((await fresh()).billingOpen()).toBe(false);
  });

  it('is asked anew when somebody else signs in on the same page', async () => {
    sign('head');
    server.rpc.mockResolvedValue({ data: OPEN, error: null });
    const store = await fresh();
    const { result } = renderHook(() => store.useBillingOpen());
    await waitFor(() => expect(result.current).toBe(true));
    server.tell!('TOKEN_REFRESHED', { user: { id: 'head' } });
    server.rpc.mockResolvedValue({ data: { enabled: false }, error: null });
    server.tell!('SIGNED_IN', { user: { id: 'buyer' } });
    await waitFor(() => expect(result.current).toBe(false));
    await waitFor(() => expect(server.rpc).toHaveBeenCalledTimes(2));
    server.rpc.mockResolvedValue({ data: OPEN, error: null });
    server.tell!('SIGNED_IN', { user: { id: 'head' } });
    await waitFor(() => expect(result.current).toBe(true));
  });
});
