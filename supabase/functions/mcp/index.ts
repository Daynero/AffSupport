/** Soty for a person's own agent: one address that speaks MCP and answers to an access key. */
import { createClient } from 'npm:@supabase/supabase-js@2';
import { AwsClient } from 'npm:aws4fetch@1.0.20';
import { BUILD_ID, PRODUCT_VERSION } from '../../../packages/shared/dist/release.js';
import { allowedBrowserOrigins } from '../_shared/cors.ts';
import type { ServiceRpcClient } from '../_shared/credentials.ts';
import { readSpaceR2Config, SpaceR2 } from '../_shared/r2-space.ts';
import { writeSpaceStorageJournal } from '../_shared/space-storage-journal.ts';
import { readSpaceReadGrantConfig, type SpaceReadGrantConfig } from '../space-storage/read.ts';
import { handleMcp } from './protocol.ts';
import { admitKey } from './server.ts';
import type { ToolServices } from './services.ts';

function serviceClient() {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) throw new Error('MCP function is not configured');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function spaceBucket(): SpaceR2 | null {
  const config = readSpaceR2Config(key => Deno.env.get(key));
  if (!config) return null;
  return new SpaceR2(
    config,
    new AwsClient({
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      service: 's3',
      region: 'auto'
    }),
    fetch
  );
}

let grantConfig: Promise<SpaceReadGrantConfig | null> | undefined;

Deno.serve(request =>
  handleMcp(request, {
    allowedOrigins: allowedBrowserOrigins(),
    admit: incoming => {
      const service = serviceClient();
      const services: ToolServices = {
        bucket: spaceBucket,
        links: () => (grantConfig ??= readSpaceReadGrantConfig(key => Deno.env.get(key))),
        journal: entry => writeSpaceStorageJournal(service, entry),
        build: BUILD_ID
      };
      return admitKey(incoming, {
        service: service as unknown as ServiceRpcClient,
        services,
        version: PRODUCT_VERSION
      });
    }
  })
);
