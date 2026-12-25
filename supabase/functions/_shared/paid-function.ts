import { createClient } from 'npm:@supabase/supabase-js@2';
import type { Rpc } from './ai-allowance.ts';
import { authorizeCaller } from './auth.ts';
import type { ClaudeClient } from './claude.ts';
import { createClaudeClient } from './claude-sdk.ts';
import { corsHeadersForRequest, corsPreflight } from './cors.ts';
import { errorResponse, mapUnknownError, successResponse, TeamFunctionError } from './errors.ts';
import type { PaidStepDeps } from './paid-step.ts';
import { parseJsonBody } from './validation.ts';

interface RpcCapable {
  rpc: Rpc;
}

/**
 * The door of a paid AI function (see paid-step.ts), the same for every one: who is calling,
 * whether the account may spend, how large a body may be, and the model's client. The function
 * itself is given the body and gives back what the page reads.
 */
export function servePaidStep(options: {
  maxBodyBytes: number;
  run: (body: unknown, deps: PaidStepDeps) => Promise<object>;
  /**
   * A stand-in for the model. Asked for only on the beta stack and only without a key, so
   * production can never answer with it; a function that names none answers MODEL_UNAVAILABLE.
   */
  standIn?: () => ClaudeClient | null;
}): void {
  Deno.serve(async request => {
    const preflight = corsPreflight(request);
    if (preflight) return preflight;
    const cors = corsHeadersForRequest(request);
    if (!cors) return new Response(null, { status: 403 });
    if (request.method !== 'POST')
      return errorResponse(new TeamFunctionError('INVALID_INPUT'), cors);

    try {
      const url = Deno.env.get('SUPABASE_URL');
      const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
      if (!url || !serviceKey)
        throw new TeamFunctionError('MODEL_UNAVAILABLE', { retryable: true });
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

      const body = await parseJsonBody(request, options.maxBodyBytes);
      if (!body.ok) throw new TeamFunctionError(body.error, { retryable: false });
      // The key is the project's ANTHROPIC_API_KEY secret; no build of the app ever carries it.
      // maxRetries 0: every billed call is one recorded attempt, as for the assistant.
      const apiKey = Deno.env.get('ANTHROPIC_API_KEY') ?? '';
      const beta = Deno.env.get('SOTY_ENVIRONMENT') === 'beta';
      const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
      const caller = anonKey
        ? createClient(url, anonKey, {
            global: { headers: { authorization: `Bearer ${identity.jwt}` } },
            auth: { persistSession: false, autoRefreshToken: false }
          })
        : null;
      const result = await options.run(body.value, {
        userId: identity.userId,
        serviceRpc: (service as unknown as RpcCapable).rpc.bind(service),
        ...(caller ? { callerRpc: (caller as unknown as RpcCapable).rpc.bind(caller) } : {}),
        client: apiKey
          ? createClaudeClient(apiKey, { maxRetries: 0 })
          : beta
            ? (options.standIn?.() ?? null)
            : null,
        signal: request.signal
      });
      return successResponse(result, cors);
    } catch (error) {
      return errorResponse(mapUnknownError(error), cors);
    }
  });
}
