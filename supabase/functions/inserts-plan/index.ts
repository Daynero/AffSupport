import Anthropic from 'npm:@anthropic-ai/sdk@1.20.0';
import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeadersForRequest } from '../_shared/cors.ts';
import {
  InsertsPlanError,
  parseInsertsPlanRequest,
  planInserts,
  type InsertsMessagesClient
} from './handler.ts';

/** 400 slots of 400 characters each is well under this; anything larger is not ours. */
const MAX_BODY_BYTES = 256 * 1024;

const jsonHeaders = { 'content-type': 'application/json; charset=utf-8' };

function reply(status: number, body: Record<string, unknown>, cors: Record<string, string>) {
  return new Response(JSON.stringify(body), { status, headers: { ...jsonHeaders, ...cors } });
}

function failure(error: InsertsPlanError, cors: Record<string, string>) {
  return reply(error.status, { error: { code: error.code } }, cors);
}

Deno.serve(async request => {
  const cors = corsHeadersForRequest(request);
  if (!cors) return new Response(null, { status: 403 });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method !== 'POST') return reply(405, { error: { code: 'METHOD_NOT_ALLOWED' } }, cors);

  const authorization = request.headers.get('authorization');
  if (!authorization?.startsWith('Bearer ')) {
    return reply(401, { error: { code: 'AUTH_REQUIRED' } }, cors);
  }
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  // The key lives only here, as a project secret; no build of the app ever carries it.
  const anthropicKey = Deno.env.get('ANTHROPIC_API_KEY');
  if (!supabaseUrl || !serviceRoleKey || !anthropicKey) {
    return failure(new InsertsPlanError('INSERTS_AI_NOT_CONFIGURED', 503), cors);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
  const {
    data: { user },
    error: userError
  } = await admin.auth.getUser(authorization.slice('Bearer '.length));
  if (userError || !user) return reply(401, { error: { code: 'AUTH_REQUIRED' } }, cors);

  // Same gate as the agent token: a blocked account stops spending on the team's key.
  const { data: profile, error: profileError } = await admin
    .from('profiles')
    .select('account_status')
    .eq('id', user.id)
    .maybeSingle();
  if (profileError) return reply(503, { error: { code: 'PROFILE_UNAVAILABLE' } }, cors);
  if (!profile || profile.account_status !== 'active') {
    return reply(403, { error: { code: 'ACCOUNT_NOT_ENTITLED' } }, cors);
  }

  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) throw new InsertsPlanError('INSERTS_INVALID_INPUT', 413);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      throw new InsertsPlanError('INSERTS_INVALID_INPUT', 400);
    }
    const planRequest = parseInsertsPlanRequest(body);
    const client = new Anthropic({ apiKey: anthropicKey, maxRetries: 2 });
    const plan = await planInserts(planRequest, client as unknown as InsertsMessagesClient);
    return reply(200, { plan }, cors);
  } catch (error) {
    if (error instanceof InsertsPlanError) return failure(error, cors);
    return failure(new InsertsPlanError('INSERTS_AI_UNAVAILABLE', 503), cors);
  }
});
