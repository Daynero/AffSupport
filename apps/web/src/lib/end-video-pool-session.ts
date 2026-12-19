import { useEffect } from 'react';
import { requestBody } from '../api/client';
import { publicConfig } from './config';
import { getSupabaseClient } from './supabase';

/**
 * 086: the agent reads the space's shared tail pool with the member's own session, so the page
 * hands it the access token (kept in the agent's memory only) whenever Supabase issues one and
 * clears it on sign-out. Only an agent that advertises `compressor-end-video-v1` is spoken to.
 */
/** How often a page checks that the agent holds a live token. */
export const END_VIDEO_SESSION_CHECK_MS = 60_000;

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
    let last: string | null | undefined;
    const push = (token: string | null) => {
      if (!active) return;
      last = token;
      void sendEndVideoPoolSession(token).catch(() => undefined);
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
    // Supabase stops refreshing on its own while the tab is hidden, and the agent works on in
    // the background: a run of copies outlived the token in a tab left behind (beta 19.12,
    // AUTH_REQUIRED after an hour). getSession() refreshes a token near its end; a changed token
    // goes to the agent.
    const keepFresh = setInterval(() => {
      void supabase.auth.getSession().then(({ data }) => {
        const token = data.session?.access_token ?? null;
        if (token && token !== last) push(token);
      });
    }, END_VIDEO_SESSION_CHECK_MS);
    return () => {
      active = false;
      clearInterval(keepFresh);
      subscription.unsubscribe();
    };
  }, [enabled]);
}
