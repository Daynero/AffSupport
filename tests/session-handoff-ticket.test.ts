import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
const client = vi.hoisted(() => ({ present: true }));
vi.mock('../apps/web/src/lib/supabase', () => ({
  getSupabaseClient: () => (client.present ? { functions: { invoke } } : null)
}));

const { requestHandoffTicket } = await import('../apps/web/src/auth/session-handoff-ticket');
const TICKET = 'b'.repeat(56);

beforeEach(() => {
  client.present = true;
  invoke.mockReset();
});

describe('the website asking for a ticket', () => {
  it('returns the ticket the function minted', async () => {
    invoke.mockResolvedValue({ data: { ok: true, value: { ticket: TICKET } }, error: null });
    await expect(requestHandoffTicket()).resolves.toBe(TICKET);
    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      'session-handoff',
      expect.objectContaining({ method: 'POST', signal: expect.any(AbortSignal) })
    );
  });

  it.each([
    ['the function refuses', { data: null, error: new Error('401') }],
    ['the function is not deployed', { data: null, error: new Error('404') }],
    ['the answer is not a success', { data: { ok: false }, error: null }],
    ['the answer carries no ticket', { data: { ok: true, value: {} }, error: null }],
    [
      'the ticket is not shaped like one',
      { data: { ok: true, value: { ticket: 'x y' } }, error: null }
    ]
  ])('has no ticket when %s', async (_name, answer) => {
    invoke.mockResolvedValue(answer);
    await expect(requestHandoffTicket()).resolves.toBe(null);
  });

  it('has no ticket when the request fails or there is no client, and never throws', async () => {
    invoke.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(requestHandoffTicket()).resolves.toBe(null);
    client.present = false;
    await expect(requestHandoffTicket()).resolves.toBe(null);
  });
});
