import { useEffect } from 'react';
import { requestBody } from '../api/client';
import { publicConfig } from './config';
import { getSupabaseClient } from './supabase';

/**
 * 086: the agent reads the space's shared tail pool with the member's own session, so the page
 * hands it the access token (kept in the agent's memory only) whenever Supabase issues one and
 * clears it on sign-out. Only an agent that advertises `compressor-end-video-v1` is spoken to.
 */
export async function sendEndVideoPoolSession(accessToken: string | null): Promise<void> {
  const apikey = publicConfig.ok ? publicConfig.value.supabasePublishableKey : undefined;
  await requestBody<unknown>(
    '/api/end-videos/pool-session',
    accessToken ? { accessToken, ...(apikey ? { apikey } : {}) } : { accessToken: null },
    'POST'
  );
}

export function useEndVideoPoolSession(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    const supabase = getSupabaseClient();
    if (!supabase) return;
    let active = true;
    const push = (token: string | null) => {
      if (active) void sendEndVideoPoolSession(token).catch(() => undefined);
    };
    void supabase.auth.getSession().then(({ data }) => push(data.session?.access_token ?? null));
    const {
      data: { subscription }
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (
        event === 'SIGNED_IN' ||
        event === 'TOKEN_REFRESHED' ||
        event === 'INITIAL_SESSION' ||
        event === 'SIGNED_OUT'
      )
        push(session?.access_token ?? null);
    });
    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [enabled]);
}
