import { describe, expect, it, vi } from 'vitest';
import {
  bearerToken,
  issueHandoffTicket,
  type HandoffDependencies
} from '../supabase/functions/session-handoff/handler';

const ACTOR = 'e1690000-0000-4000-8000-000000000001';
const OTHER = 'e1690000-0000-4000-8000-000000000002';
const TOKEN = 'synthetic.access-token_value';
const TICKET = 'a'.repeat(56);

function dependencies(patch: Partial<HandoffDependencies> = {}): HandoffDependencies {
  return {
    caller: vi.fn(async () => ({ id: ACTOR, email: 'person@example.invalid' })),
    mint: vi.fn(async () => ({ ticket: TICKET, userId: ACTOR })),
    ...patch
  };
}

describe('a sign-in ticket for the Agent copy of the app', () => {
  it('mints one for the account the presented session belongs to', async () => {
    const deps = dependencies();
    await expect(issueHandoffTicket(`Bearer ${TOKEN}`, deps)).resolves.toEqual({
      status: 200,
      body: { ok: true, value: { ticket: TICKET } }
    });
    expect(deps.caller).toHaveBeenCalledExactlyOnceWith(TOKEN);
    expect(deps.mint).toHaveBeenCalledExactlyOnceWith('person@example.invalid');
  });

  it.each([null, '', 'Bearer', 'Bearer short', `Basic ${TOKEN}`, `Bearer ${TOKEN} extra`])(
    'asks nobody anything without a bearer token (%s)',
    async authorization => {
      const deps = dependencies();
      await expect(issueHandoffTicket(authorization, deps)).resolves.toMatchObject({
        status: 401,
        body: { ok: false, error: { code: 'AUTH_REQUIRED' } }
      });
      expect(deps.caller).not.toHaveBeenCalled();
      expect(deps.mint).not.toHaveBeenCalled();
    }
  );

  it('gives no ticket for a session the auth server no longer has', async () => {
    // A valid signature is not a live session: this is the session signed out elsewhere.
    const deps = dependencies({ caller: vi.fn(async () => null) });
    await expect(issueHandoffTicket(`Bearer ${TOKEN}`, deps)).resolves.toMatchObject({
      status: 401,
      body: { error: { code: 'AUTH_REQUIRED' } }
    });
    expect(deps.mint).not.toHaveBeenCalled();
  });

  it('never returns a ticket minted for somebody else', async () => {
    // The mint is keyed by email, the caller by id.
    const deps = dependencies({ mint: vi.fn(async () => ({ ticket: TICKET, userId: OTHER })) });
    await expect(issueHandoffTicket(`Bearer ${TOKEN}`, deps)).resolves.toEqual({
      status: 409,
      body: { ok: false, error: { code: 'WRONG_STATE' } }
    });
  });

  it('says so when the account has no email to mint for', async () => {
    const deps = dependencies({ caller: vi.fn(async () => ({ id: ACTOR, email: null })) });
    await expect(issueHandoffTicket(`Bearer ${TOKEN}`, deps)).resolves.toMatchObject({
      status: 409,
      body: { error: { code: 'WRONG_STATE' } }
    });
    expect(deps.mint).not.toHaveBeenCalled();
  });

  it('refuses anything that is not shaped like a ticket', async () => {
    const deps = dependencies({
      mint: vi.fn(async () => ({ ticket: 'https://evil.example/#', userId: ACTOR }))
    });
    await expect(issueHandoffTicket(`Bearer ${TOKEN}`, deps)).resolves.toMatchObject({
      status: 409
    });
  });

  it.each([
    ['the auth server cannot be asked', { caller: vi.fn().mockRejectedValue(new Error('down')) }],
    ['the mint fails', { mint: vi.fn().mockRejectedValue(new Error('down')) }],
    ['the mint returns nothing', { mint: vi.fn(async () => null) }]
  ])('is unavailable, not unauthorised, when %s', async (_name, patch) => {
    await expect(
      issueHandoffTicket(`Bearer ${TOKEN}`, dependencies(patch as Partial<HandoffDependencies>))
    ).resolves.toEqual({ status: 503, body: { ok: false, error: { code: 'UNAVAILABLE' } } });
  });

  it('reads a bearer token and nothing looser', () => {
    expect(bearerToken(`Bearer ${TOKEN}`)).toBe(TOKEN);
    expect(bearerToken(`bearer ${TOKEN}`)).toBe(null);
    expect(bearerToken(`Bearer ${TOKEN}\n`)).toBe(null);
  });
});
