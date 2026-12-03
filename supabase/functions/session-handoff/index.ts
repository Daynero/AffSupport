import { corsHeadersForRequest } from '../_shared/cors.ts';
import { issueHandoffTicket, type HandoffDependencies } from './handler.ts';

const AUTH_TIMEOUT_MS = 5_000;

function dependencies(): HandoffDependencies | null {
  const supabaseUrl = Deno.env.get('SUPABASE_URL')?.replace(/\/$/u, '');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) return null;
  return {
    caller: async accessToken => {
      // The auth server looks the session up, not just the signature: a session
      // signed out elsewhere gets no ticket.
      const response = await fetch(`${supabaseUrl}/auth/v1/user`, {
        headers: { apikey: serviceRoleKey, authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(AUTH_TIMEOUT_MS)
      });
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        await response.body?.cancel();
        return null;
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('AUTH_UNAVAILABLE');
      }
      const user = (await response.json()) as { id?: unknown; email?: unknown } | null;
      if (typeof user?.id !== 'string') return null;
      return { id: user.id, email: typeof user.email === 'string' ? user.email : null };
    },
    mint: async email => {
      const response = await fetch(`${supabaseUrl}/auth/v1/admin/generate_link`, {
        method: 'POST',
        headers: {
          apikey: serviceRoleKey,
          authorization: `Bearer ${serviceRoleKey}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify({ type: 'magiclink', email }),
        signal: AbortSignal.timeout(AUTH_TIMEOUT_MS)
      });
      if (!response.ok) {
        await response.body?.cancel();
        return null;
      }
      const link = (await response.json()) as {
        id?: unknown;
        hashed_token?: unknown;
        user?: { id?: unknown };
        properties?: { hashed_token?: unknown };
      } | null;
      const ticket = link?.hashed_token ?? link?.properties?.hashed_token;
      const userId = link?.id ?? link?.user?.id;
      if (typeof ticket !== 'string' || typeof userId !== 'string') return null;
      return { ticket, userId };
    }
  };
}

function json(status: number, body: unknown, headers: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, 'content-type': 'application/json', 'cache-control': 'no-store' }
  });
}

Deno.serve(async request => {
  const cors = corsHeadersForRequest(request);
  if (!cors) return new Response(null, { status: 403 });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method !== 'POST')
    return json(405, { ok: false, error: { code: 'INVALID_INPUT' } }, cors);
  await request.body?.cancel();
  const configured = dependencies();
  if (!configured) return json(503, { ok: false, error: { code: 'UNAVAILABLE' } }, cors);
  const answer = await issueHandoffTicket(request.headers.get('authorization'), configured);
  return json(answer.status, answer.body, cors);
});
