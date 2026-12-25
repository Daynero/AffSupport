import { createClient } from 'npm:@supabase/supabase-js@2.110.7';
import { authorizeCaller } from '../_shared/auth.ts';
import { corsHeadersForRequest } from '../_shared/cors.ts';
import { readBoundedBody } from '../_shared/http-body.ts';
import { connectByLink, upload, UploadError } from './handler.ts';

const LINK_ACTIONS = new Set(['begin', 'redeem']);

Deno.serve(async request => {
  const cors = corsHeadersForRequest(request);
  if (!cors) return new Response(null, { status: 403 });
  const headers = { ...cors, 'cache-control': 'no-store' };
  if (request.method === 'OPTIONS') return new Response(null, { headers });
  if (request.method !== 'POST') return new Response(null, { headers, status: 405 });
  try {
    const service = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      {
        auth: { persistSession: false, autoRefreshToken: false }
      }
    );
    const input = JSON.parse(new TextDecoder().decode(await readBoundedBody(request.body, 8192)));
    if (LINK_ACTIONS.has(input?.action)) {
      // Public IDs, not secrets (Meta shows both in its own dialog address): the SOTY app and its
      // Login for Business configuration «Soty catalogs». The environment can name others.
      const app = Deno.env.get('META_APP_ID') || '2181778765773810';
      const config = Deno.env.get('META_LOGIN_CONFIG_ID') || '3053393278386564';
      const login = /^\d+$/.test(app) && /^\d+$/.test(config) ? { app, config } : null;
      const result = await connectByLink(
        input,
        async args => {
          const { data, error } = await service.rpc('service_meta_connect', args);
          if (error) throw new UploadError(error.message === 'EXPIRED' ? 'expired' : 'unavailable');
          return data;
        },
        login
      );
      return Response.json(result, { headers });
    }
    const { userId } = await authorizeCaller(request, service);
    const result = await upload(input, async args => {
      const { data, error } = await service.rpc('service_meta_upload', {
        ...args,
        p_actor: userId
      });
      if (error)
        throw new UploadError(
          error.message === 'FORBIDDEN'
            ? 'forbidden'
            : error.message === 'NOT_READY'
              ? 'notReady'
              : error.message === 'DISCONNECTED'
                ? 'token'
                : 'unavailable'
        );
      return data;
    });
    return Response.json(result, { headers });
  } catch (error) {
    return Response.json(
      { error: error instanceof UploadError ? error.code : 'unavailable' },
      { headers }
    );
  }
});
