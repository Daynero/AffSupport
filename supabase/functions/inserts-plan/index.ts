import { createClient } from 'npm:@supabase/supabase-js@2';
import type { Rpc } from '../_shared/ai-allowance.ts';
import { authorizeCaller } from '../_shared/auth.ts';
import { createClaudeClient } from '../_shared/claude-sdk.ts';
import { corsHeadersForRequest, corsPreflight } from '../_shared/cors.ts';
import {
  errorResponse,
  mapUnknownError,
  successResponse,
  TeamFunctionError
} from '../_shared/errors.ts';
import { parseJsonBody } from '../_shared/validation.ts';
import { parseInsertsPlanRequest, planInsertsJob } from './handler.ts';

/** 400 slots of 400 Cyrillic characters each fit; anything larger is not ours. */
const MAX_BODY_BYTES = 512 * 1024;

interface RpcCapable {
  rpc: Rpc;
}

Deno.serve(async request => {
  const preflight = corsPreflight(request);
  if (preflight) return preflight;
  const cors = corsHeadersForRequest(request);
  if (!cors) return new Response(null, { status: 403 });
  if (request.method !== 'POST') return errorResponse(new TeamFunctionError('INVALID_INPUT'), cors);

  try {
    const url = Deno.env.get('SUPABASE_URL');
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !serviceKey) throw new TeamFunctionError('MODEL_UNAVAILABLE', { retryable: true });
    const service = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const identity = await authorizeCaller(request, service);
    // Same gate as the agent token: a blocked account stops spending on the shared key.
    const { data: profile, error: profileError } = await service
      .from('profiles')
      .select('account_status')
      .eq('id', identity.userId)
      .maybeSingle();
    if (profileError) throw new TeamFunctionError('MODEL_UNAVAILABLE', { retryable: true });
    if (!profile || profile.account_status !== 'active')
      throw new TeamFunctionError('PERMISSION_DENIED', { retryable: false });

    const body = await parseJsonBody(request, MAX_BODY_BYTES);
    if (!body.ok) throw new TeamFunctionError(body.error, { retryable: false });
    const job = parseInsertsPlanRequest(body.value);
    // The key is the project's ANTHROPIC_API_KEY secret; no build of the app ever carries it.
    // maxRetries 0: every billed call is one recorded attempt, as for the assistant.
    const apiKey = Deno.env.get('ANTHROPIC_API_KEY') ?? '';
    const result = await planInsertsJob(job, {
      userId: identity.userId,
      serviceRpc: (service as unknown as RpcCapable).rpc.bind(service),
      client: apiKey ? createClaudeClient(apiKey, { maxRetries: 0 }) : null,
      signal: request.signal
    });
    return successResponse(result, cors);
  } catch (error) {
    return errorResponse(mapUnknownError(error), cors);
  }
});
