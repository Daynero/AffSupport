import { createClient } from 'npm:@supabase/supabase-js@2.110.7';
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

Deno.serve(request =>
  handleSpaceCopyRequest(request, {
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
