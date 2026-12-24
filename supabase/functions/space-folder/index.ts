import { createClient } from 'npm:@supabase/supabase-js@2';
import { AwsClient } from 'npm:aws4fetch@1.0.20';
import { authorizeCaller } from '../_shared/auth.ts';
import { corsHeadersForRequest } from '../_shared/cors.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import { readSpaceR2Config, SpaceR2 } from '../_shared/r2-space.ts';
import { readSpaceReadGrantConfig } from '../space-storage/read.ts';
import { handleSpaceFolder } from './handler.ts';
import { SpaceFolderDatabaseError } from './request.ts';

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

const env = (name: string) => Deno.env.get(name);

function spaceBucket(): SpaceR2 | null {
  const config = readSpaceR2Config(env);
  if (!config) return null;
  const { accessKeyId, secretAccessKey } = config;
  const signer = new AwsClient({ accessKeyId, secretAccessKey, service: 's3', region: 'auto' });
  return new SpaceR2(config, signer, (input, init) => fetch(input, init));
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
    bucket: spaceBucket,
    grants: () => readSpaceReadGrantConfig(env),
    pause: ms => new Promise(resolve => setTimeout(resolve, ms)),
    log: entry => console.log(JSON.stringify({ function: 'space-folder', ...entry }))
  })
);
