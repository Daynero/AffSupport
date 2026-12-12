import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  databaseFailure,
  handleSpaceCopyRequest,
  parseCredentialRef,
  SpaceCopyError,
  type SpaceCopyDeps
} from '../supabase/functions/space-copy/handler';

/**
 * 080: the space-copy edge function hands an operator a Drive access token for the old space of
 * a copy run. The database grant is the authorization (the caller's key calls a service_role-only
 * function), the database refuses an R2 source, and the token is never cached by anything.
 */
const RUN = '08000000-0000-4000-8000-000000000099';
const REF = {
  credentialId: '08000000-0000-4000-8000-000000000020',
  connectionId: '08000000-0000-4000-8000-000000000030',
  sourceTeamId: '08000000-0000-4000-8000-000000000010'
};
const KEY = 'service-role-key-for-tests';

const request = (
  body: unknown,
  init: { method?: string; path?: string; key?: string | null } = {}
) =>
  new Request(`https://project.test/functions/v1/space-copy${init.path ?? '/drive-token'}`, {
    method: init.method ?? 'POST',
    headers: {
      'content-type': 'application/json',
      ...(init.key === null ? {} : { authorization: `Bearer ${init.key ?? KEY}` })
    },
    body: init.method === 'GET' ? undefined : JSON.stringify(body)
  });

function deps(overrides: Partial<SpaceCopyDeps> = {}): SpaceCopyDeps {
  return {
    credentialFor: vi.fn(async () => REF),
    accessToken: vi.fn(async () => ({ accessToken: 'ya29.token', expiresIn: 3599 })),
    ...overrides
  };
}

describe('space-copy drive-token', () => {
  it('answers a token for the run, uncached, calling the database with the caller key', async () => {
    const injected = deps();
    const response = await handleSpaceCopyRequest(request({ runId: RUN }), injected);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({
      ok: true,
      value: {
        accessToken: 'ya29.token',
        expiresIn: 3599,
        connectionId: REF.connectionId,
        sourceTeamId: REF.sourceTeamId
      }
    });
    expect(injected.credentialFor).toHaveBeenCalledWith(KEY, RUN);
    expect(injected.accessToken).toHaveBeenCalledWith(KEY, REF.credentialId);
  });

  it('refuses a caller without a key before touching the database', async () => {
    const injected = deps();
    const response = await handleSpaceCopyRequest(request({ runId: RUN }, { key: null }), injected);
    expect(response.status).toBe(401);
    expect((await response.json()).error.code).toBe('AUTH_REQUIRED');
    expect(injected.credentialFor).not.toHaveBeenCalled();
  });

  it('refuses a key the database will not let execute the function', async () => {
    const response = await handleSpaceCopyRequest(
      request({ runId: RUN }),
      deps({
        credentialFor: async () =>
          Promise.reject(
            databaseFailure({ code: '42501', message: 'permission denied for function' })
          )
      })
    );
    expect(response.status).toBe(401);
    expect((await response.json()).error.code).toBe('AUTH_REQUIRED');
  });

  it('passes on the refusal of an R2 source and of an unknown run', async () => {
    const r2 = await handleSpaceCopyRequest(
      request({ runId: RUN }),
      deps({
        credentialFor: async () =>
          Promise.reject(databaseFailure({ code: '55000', message: 'STORAGE_BACKEND_MISMATCH' }))
      })
    );
    expect(r2.status).toBe(409);
    expect((await r2.json()).error.code).toBe('STORAGE_BACKEND_MISMATCH');
    const missing = await handleSpaceCopyRequest(
      request({ runId: RUN }),
      deps({
        credentialFor: async () =>
          Promise.reject(databaseFailure({ code: 'P0002', message: 'NOT_FOUND' }))
      })
    );
    expect(missing.status).toBe(404);
  });

  it('refuses a malformed run id, another method or another path', async () => {
    expect((await handleSpaceCopyRequest(request({ runId: 'x' }), deps())).status).toBe(400);
    expect((await handleSpaceCopyRequest(request(null, { method: 'GET' }), deps())).status).toBe(
      404
    );
    expect(
      (await handleSpaceCopyRequest(request({ runId: RUN }, { path: '/other' }), deps())).status
    ).toBe(404);
  });

  it('says a lost Drive grant plainly and keeps an outage retryable', async () => {
    const reauth = await handleSpaceCopyRequest(
      request({ runId: RUN }),
      deps({
        accessToken: async () =>
          Promise.reject(Object.assign(new Error('x'), { code: 'NEEDS_REAUTH' }))
      })
    );
    expect(await reauth.json()).toEqual({
      ok: false,
      error: { code: 'NEEDS_REAUTH', retryable: false }
    });
    const outage = await handleSpaceCopyRequest(
      request({ runId: RUN }),
      deps({
        accessToken: async () =>
          Promise.reject(new Error('socket hang up https://oauth2.googleapis.com'))
      })
    );
    const body = await outage.json();
    expect(outage.status).toBe(503);
    expect(body).toEqual({ ok: false, error: { code: 'DRIVE_UNAVAILABLE', retryable: true } });
  });

  it('reads the credential reference strictly', () => {
    expect(parseCredentialRef(REF)).toEqual(REF);
    expect(parseCredentialRef([REF])).toEqual(REF);
    expect(parseCredentialRef({ ...REF, credentialId: 'nope' })).toBeNull();
    expect(databaseFailure(null)).toBeInstanceOf(SpaceCopyError);
    expect(databaseFailure({ code: 'XX000', message: 'boom' }).code).toBe('DRIVE_UNAVAILABLE');
  });
});

describe('space-copy r2-sign', () => {
  const TARGET = '08000000-0000-4000-8000-0000000000aa';
  const KEY_OF = (team: string) => `t/${team}/o/${'a'.repeat(64)}`;
  const signDeps = () =>
    deps({
      targetTeamOf: vi.fn(async () => TARGET),
      presign: vi.fn(async () => 'https://r2.test/signed?X-Amz-Signature=x')
    });

  it("presigns one multipart call on an object of the run's target space", async () => {
    const injected = signDeps();
    const response = await handleSpaceCopyRequest(
      request(
        {
          runId: RUN,
          method: 'PUT',
          key: KEY_OF(TARGET),
          query: { partNumber: '1', uploadId: 'u' }
        },
        { path: '/r2-sign' }
      ),
      injected
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect((await response.json()).value.url).toMatch(/^https:\/\/r2\.test\//u);
    expect(injected.targetTeamOf).toHaveBeenCalledWith(KEY, RUN);
  });

  it('refuses another space, other calls and an anonymous caller', async () => {
    const injected = signDeps();
    const other = await handleSpaceCopyRequest(
      request(
        { runId: RUN, method: 'GET', key: KEY_OF('08000000-0000-4000-8000-0000000000bb') },
        { path: '/r2-sign' }
      ),
      injected
    );
    expect(other.status).toBe(400);
    const wrongQuery = await handleSpaceCopyRequest(
      request(
        { runId: RUN, method: 'GET', key: KEY_OF(TARGET), query: { 'list-type': '2' } },
        { path: '/r2-sign' }
      ),
      injected
    );
    expect(wrongQuery.status).toBe(400);
    const wrongKey = await handleSpaceCopyRequest(
      request({ runId: RUN, method: 'GET', key: `t/${TARGET}/u/x` }, { path: '/r2-sign' }),
      injected
    );
    expect(wrongKey.status).toBe(400);
    const anonymous = await handleSpaceCopyRequest(
      request({ runId: RUN, method: 'PUT', key: KEY_OF(TARGET) }, { path: '/r2-sign', key: null }),
      injected
    );
    expect(anonymous.status).toBe(401);
    expect(injected.presign).not.toHaveBeenCalled();
  });

  it('passes a database refusal of the run through as AUTH_REQUIRED', async () => {
    const response = await handleSpaceCopyRequest(
      request({ runId: RUN, method: 'HEAD', key: KEY_OF(TARGET) }, { path: '/r2-sign' }),
      deps({
        targetTeamOf: vi.fn(async () => {
          throw databaseFailure({ code: '42501', message: 'permission denied' });
        }),
        presign: vi.fn(async () => 'x')
      })
    );
    expect(response.status).toBe(401);
  });
});

describe('space-copy database surface', () => {
  const sql = readFileSync('supabase/migrations/20261226860000_space_copy_r2.sql', 'utf8');
  const services = [
    ...sql.matchAll(/create function public\.(service_space_copy_[a-z_]+)\(([^)]*)\)/gu)
  ].map(match => match[1]!);

  it('is service_role only, every function of it', () => {
    expect(services.length).toBeGreaterThanOrEqual(10);
    for (const name of services) {
      expect(sql).toMatch(
        new RegExp(
          `revoke all on function public\\.${name}\\([^)]*\\) from public, anon, authenticated;`,
          'u'
        )
      );
      expect(sql).toMatch(
        new RegExp(`grant execute on function public\\.${name}\\([^)]*\\) to service_role;`, 'u')
      );
    }
    expect(sql).not.toMatch(/to authenticated|to anon/u);
  });

  it('fences both new tables for the attachment cleanup and never turns triggers off', () => {
    expect(sql).toMatch(
      /create trigger task_cleanup_reference_fence before insert or update on private\.space_copy_runs/u
    );
    expect(sql).toMatch(
      /create trigger task_cleanup_reference_fence before insert or update on private\.space_copy_map/u
    );
    expect(sql).not.toMatch(/set\s+(?:local\s+)?session_replication_role|disable\s+trigger/iu);
  });

  it('is configured as a function that checks its caller itself', () => {
    expect(readFileSync('supabase/config.toml', 'utf8')).toMatch(
      /\[functions\.space-copy\]\nverify_jwt = false/u
    );
  });
});
