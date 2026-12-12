import { createClient } from 'npm:@supabase/supabase-js@2.110.7';
import { AwsClient } from 'npm:aws4fetch@1.0.20';
import { readSpaceR2Config } from '../_shared/r2-space.ts';
import { readDriveCredential, refreshGoogleAccessToken } from '../_shared/credentials.ts';
import {
  databaseFailure,
  handleSpaceCopyRequest,
  parseCredentialRef,
  SpaceCopyError
} from './handler.ts';

/**
 * 080: POST /space-copy/drive-token {runId} with the service-role key as the bearer → a
 * short-lived Drive access token for the old space of that copy run. Operator-only; see
 * handler.ts for why the database grant is the authorization.
 */
const env = (key: string) => Deno.env.get(key);

function database(callerKey: string) {
  const url = env('SUPABASE_URL');
  if (!url) throw new SpaceCopyError('DRIVE_UNAVAILABLE');
  return createClient(url, callerKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(15_000) })
    }
  });
}

const r2Config = readSpaceR2Config(key => Deno.env.get(key));
const r2Signer = r2Config
  ? new AwsClient({
      accessKeyId: r2Config.accessKeyId,
      secretAccessKey: r2Config.secretAccessKey,
      service: 's3',
      region: 'auto'
    })
  : null;

/** Path segments encoded the way S3 canonicalises them. */
const encodeKey = (key: string) =>
  key
    .split('/')
    .map(part =>
      encodeURIComponent(part).replace(
        /[!'()*]/gu,
        c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
      )
    )
    .join('/');

Deno.serve(request =>
  handleSpaceCopyRequest(request, {
    targetTeamOf: async (callerKey, runId) => {
      const { data, error } = await database(callerKey).rpc('service_space_copy_status', {
        p_run: runId
      });
      if (error) throw databaseFailure(error);
      const target = (data as { targetTeamId?: unknown } | null)?.targetTeamId;
      if (typeof target !== 'string') throw new SpaceCopyError('NOT_FOUND');
      return target;
    },
    presign: async command => {
      if (!r2Config || !r2Signer) throw new SpaceCopyError('DRIVE_UNAVAILABLE');
      const url = new URL(
        `https://${r2Config.accountId}.r2.cloudflarestorage.com/${r2Config.bucket}/${encodeKey(command.key)}`
      );
      for (const [name, value] of Object.entries(command.query)) url.searchParams.set(name, value);
      url.searchParams.set('X-Amz-Expires', '900');
      const signed = await r2Signer.sign(new Request(url, { method: command.method }), {
        aws: { signQuery: true }
      });
      return signed.url;
    },
    credentialFor: async (callerKey, runId) => {
      const { data, error } = await database(callerKey).rpc('service_space_copy_drive_credential', {
        p_run: runId
      });
      if (error) throw databaseFailure(error);
      const ref = parseCredentialRef(data);
      if (!ref) throw new SpaceCopyError('DRIVE_UNAVAILABLE');
      return ref;
    },
    accessToken: async (callerKey, credentialId) => {
      const client = database(callerKey);
      const credential = await readDriveCredential(
        { rpc: (name, parameters) => client.rpc(name, parameters) },
        credentialId
      );
      return refreshGoogleAccessToken({
        credential,
        clientId: env('GOOGLE_CLIENT_ID') ?? '',
        clientSecret: env('GOOGLE_CLIENT_SECRET') ?? '',
        oauthMode: env('DRIVE_OAUTH_MODE'),
        productionSignals: { siteUrl: env('WISHLY_SITE_URL') }
      });
    }
  })
);
