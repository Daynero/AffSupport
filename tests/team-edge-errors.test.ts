import { FunctionsFetchError } from '@supabase/supabase-js';
import { afterEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();

vi.mock('../apps/web/src/lib/supabase', () => ({
  withFreshSession: <T>(run: () => PromiseLike<T>) => run(),
  requireSupabaseClient: () => ({ functions: { invoke } }),
  getSupabaseClient: () => ({ functions: { invoke } })
}));

const { invokeTeamFunction, TeamApiError } = await import('../apps/web/src/api/team');

const anything = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

afterEach(() => {
  invoke.mockReset();
});

/**
 * Mirrors what supabase-js hands back for a non-2xx edge response: the parsed
 * body is dropped, and the untouched Response is attached to the error.
 */
function httpFailure(status: number, body: unknown) {
  const response = new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  });
  const error = Object.assign(new Error('Edge Function returned a non-2xx status code'), {
    name: 'FunctionsHttpError',
    context: response
  });
  return { data: null, error };
}

describe('team edge error transport', () => {
  it('keeps the error code a refused call answered with', async () => {
    // Every team refusal arrives as a real status plus an envelope. Reading only
    // `data` collapsed all of them into DRIVE_UNAVAILABLE, which named the wrong
    // cause and left the UI unable to say anything useful.
    invoke.mockResolvedValue(
      httpFailure(409, { ok: false, error: { code: 'ALREADY_INVITED', retryable: false } })
    );

    await expect(invokeTeamFunction('team-invitations', {}, anything)).rejects.toMatchObject({
      code: 'ALREADY_INVITED',
      retryable: false
    });
  });

  it.each([502, 503, 504])(
    'takes the own words of the gateway (%i) for a lost link, not for an answer',
    async status => {
      invoke.mockResolvedValue(
        httpFailure(status, {
          message: 'An invalid response was received from the upstream server'
        })
      );
      await expect(invokeTeamFunction('space-storage', {}, anything)).rejects.toMatchObject({
        code: 'TEAM_TRANSPORT_UNAVAILABLE',
        retryable: true
      });
    }
  );

  it('keeps what Soty itself says under the same status', async () => {
    invoke.mockResolvedValue(
      httpFailure(503, { ok: false, error: { code: 'STORAGE_UNAVAILABLE', retryable: false } })
    );
    await expect(invokeTeamFunction('space-storage', {}, anything)).rejects.toMatchObject({
      code: 'STORAGE_UNAVAILABLE',
      retryable: false
    });
  });

  it('preserves a permission refusal rather than reporting storage trouble', async () => {
    invoke.mockResolvedValue(
      httpFailure(403, { ok: false, error: { code: 'PERMISSION_DENIED', retryable: false } })
    );

    await expect(invokeTeamFunction('drive-ops', {}, anything)).rejects.toMatchObject({
      code: 'PERMISSION_DENIED'
    });
  });

  it('still reports a retryable failure when there is no envelope to read', async () => {
    const error = Object.assign(new Error('Failed to send a request'), {
      name: 'FunctionsFetchError',
      context: new TypeError('network down')
    });
    invoke.mockResolvedValue({ data: null, error });

    const caught = await invokeTeamFunction('drive-connect', {}, anything).catch(value => value);
    expect(caught).toBeInstanceOf(TeamApiError);
    expect(caught).toMatchObject({ code: 'DRIVE_UNAVAILABLE', retryable: true });
  });

  it('reports a non-JSON error body as a retryable failure, not a bogus code', async () => {
    const response = new Response('<html>gateway timeout</html>', {
      status: 504,
      headers: { 'content-type': 'text/html' }
    });
    invoke.mockResolvedValue({
      data: null,
      error: Object.assign(new Error('non-2xx'), { name: 'FunctionsHttpError', context: response })
    });

    await expect(invokeTeamFunction('catalog-sync', {}, anything)).rejects.toMatchObject({
      code: 'TEAM_TRANSPORT_UNAVAILABLE',
      retryable: true
    });
  });

  it('returns the value of a successful call unchanged', async () => {
    invoke.mockResolvedValue({ data: { ok: true, value: { state: 'connected' } }, error: null });

    await expect(invokeTeamFunction('drive-connect', {}, anything)).resolves.toEqual({
      state: 'connected'
    });
  });
});

describe('re-stitch source edge statuses', () => {
  it.each([
    ['RESTITCH_POOL_EMPTY', 409],
    ['RESTITCH_SOURCE_FORBIDDEN', 403],
    ['RESTITCH_SOURCES_INVALID', 422],
    ['RESTITCH_SOURCES_TOO_MANY', 413],
    ['RESTITCH_CLIENT_OUTDATED', 409]
  ] as const)('returns the status for %s', async (code, status) => {
    const { TeamFunctionError, errorResponse } =
      await import('../supabase/functions/_shared/errors');
    const response = errorResponse(new TeamFunctionError(code));
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ ok: false, error: { code, retryable: false } });
  });
});

it('classifies an actual SDK fetch failure separately from a provider refusal', async () => {
  invoke.mockResolvedValue({
    data: null,
    error: new FunctionsFetchError(new TypeError('Failed to fetch'))
  });
  await expect(invokeTeamFunction('library-ops/share/copy', {}, anything)).rejects.toMatchObject({
    code: 'TEAM_TRANSPORT_UNAVAILABLE',
    retryable: true
  });
});
it('passes an explicit finite caller signal without changing other function request shapes', async () => {
  invoke.mockResolvedValue({ data: { ok: true, value: {} }, error: null });
  const controller = new AbortController();
  await invokeTeamFunction('library-ops/share/copy', {}, anything, { signal: controller.signal });
  expect(invoke).toHaveBeenCalledWith('library-ops/share/copy', {
    body: {},
    signal: controller.signal
  });
});
