import { createClient } from 'npm:@supabase/supabase-js@2.110.7';
import { billingProviders } from '../_shared/billing-providers.ts';
import { handleBillingWebhook } from './handler.ts';

/** 099 — called by the payment provider, never by a browser: no CORS headers here on purpose. */
Deno.serve(request =>
  handleBillingWebhook(request, {
    rpc: async (name, args) => {
      const service = createClient(
        Deno.env.get('SUPABASE_URL')!,
        Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
        { auth: { persistSession: false, autoRefreshToken: false } }
      );
      return await service.rpc(name, args);
    },
    providers: billingProviders(name => Deno.env.get(name)),
    now: () => Date.now(),
    log: (message, detail) => console.error(message, JSON.stringify(detail))
  })
);
