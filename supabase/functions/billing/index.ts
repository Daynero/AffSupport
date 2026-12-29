import { createClient } from 'npm:@supabase/supabase-js@2.110.7';
import { authorizeCaller } from '../_shared/auth.ts';
import { fields } from '../_shared/billing-provider.ts';
import { billingProviders } from '../_shared/billing-providers.ts';
import { corsHeadersForRequest } from '../_shared/cors.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import { readBoundedBody } from '../_shared/http-body.ts';
import { BillingInputError, startPayment } from './handler.ts';
import { playTrialEvent } from './trial.ts';

/** 099 — opens a payment for the signed-in person. Off until `billing_settings.enabled`. */
Deno.serve(async request => {
  const cors = corsHeadersForRequest(request);
  if (!cors) return new Response(null, { status: 403 });
  const headers = { ...cors, 'cache-control': 'no-store' };
  if (request.method === 'OPTIONS') return new Response(null, { headers });
  if (request.method !== 'POST') return new Response(null, { headers, status: 405 });
  const refuse = (code: string, status: number) =>
    Response.json({ ok: false, code }, { headers, status });
  try {
    const service = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      { auth: { persistSession: false, autoRefreshToken: false } }
    );
    const { userId } = await authorizeCaller(request, service);
    let input: unknown;
    try {
      input = JSON.parse(new TextDecoder().decode(await readBoundedBody(request.body, 4096)));
    } catch {
      return refuse('INVALID_INPUT', 400);
    }
    const log = (message: string, detail: Record<string, unknown>) =>
      console.error(message, JSON.stringify(detail));
    const trial = fields(fields(input)?.trial);
    if (trial)
      return Response.json(
        await playTrialEvent(trial, userId, {
          rpc: async (name, args) => await service.rpc(name, args),
          log
        }),
        { headers }
      );
    return Response.json(
      await startPayment(input, userId, {
        rpc: async (name, args) => {
          const { data, error } = await service.rpc(name, args);
          if (error) throw new Error(error.message);
          return data;
        },
        providers: billingProviders(name => Deno.env.get(name)),
        log
      }),
      { headers }
    );
  } catch (error) {
    if (error instanceof BillingInputError) return refuse('INVALID_INPUT', 400);
    if (error instanceof TeamFunctionError) return refuse(error.code, 401);
    console.error('BILLING_FAILED', error instanceof Error ? error.message.slice(0, 120) : '');
    return refuse('UNAVAILABLE', 503);
  }
});
