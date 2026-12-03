import type { Session } from '@supabase/supabase-js';
import { expect, it, vi } from 'vitest';
import {
  captureAuthSessionOwner,
  signOutExpectedSession
} from '../apps/web/src/auth/session-mutations';
import { createTestAuthLocks, createTestAuthMutationStorage } from './support/auth-mutation-locks';

const SCOPE = 'http://127.0.0.1:1';

it('signs out this browser only, leaving the account signed in everywhere else', async () => {
  // The session library's default ends every session the account has. One
  // sign-out then signed the person out on every other computer, and each of
  // those withdrew its own background work as it noticed (incident 2026-12-03).
  const session = {
    access_token: 'access',
    refresh_token: 'refresh',
    user: { id: 'e1690000-0000-4000-8000-000000000001' }
  } as Session;
  const locks = createTestAuthLocks();
  const storage = createTestAuthMutationStorage();
  const auth = {
    getSession: vi.fn().mockResolvedValue({ data: { session }, error: null }),
    signOut: vi.fn().mockResolvedValue({ error: null })
  };

  const result = await signOutExpectedSession(
    SCOPE,
    auth as unknown as Parameters<typeof signOutExpectedSession>[1],
    captureAuthSessionOwner(SCOPE, session, storage),
    locks,
    storage
  );

  expect(result).toMatchObject({ error: null, superseded: false });
  expect(auth.signOut).toHaveBeenCalledExactlyOnceWith({ scope: 'local' });
});
