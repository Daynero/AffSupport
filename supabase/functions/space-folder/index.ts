import { createClient } from 'npm:@supabase/supabase-js@2';
import { authorizeCaller } from '../_shared/auth.ts';
import { corsHeadersForRequest } from '../_shared/cors.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import { handleSpaceFolder, SpaceFolderDatabaseError } from './handler.ts';

/** The entry only: the routes and their rules are in `handler.ts`. */

interface RpcCapable {
  rpc: (
    name: string,
    args: Record<string, unknown>
  ) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;
}

function serviceClient() {
  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceKey) throw new Error('SPACE_FOLDER_NOT_CONFIGURED');
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
}

Deno.serve(request =>
  handleSpaceFolder(request, {
    rpc: async (name, args) => {
      const { data, error } = await (serviceClient() as unknown as RpcCapable).rpc(name, args);
      if (error) throw new SpaceFolderDatabaseError(error.code);
      return data;
    },
    person: async asked => {
      try {
        return (await authorizeCaller(asked, serviceClient())).userId;
      } catch (error) {
        if (error instanceof TeamFunctionError && error.code === 'AUTH_REQUIRED') return null;
        throw error;
      }
    },
    cors: asked => corsHeadersForRequest(asked),
    pause: ms => new Promise(resolve => setTimeout(resolve, ms)),
    log: entry => console.log(JSON.stringify({ function: 'space-folder', ...entry }))
  })
);
