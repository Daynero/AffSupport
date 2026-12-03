/**
 * The website asking for a ticket the Agent's copy of the app can exchange for
 * a session of its own (see session-handoff, and the `session-handoff` Edge
 * Function for why the website no longer lends its own).
 *
 * Any failure is "no ticket": the caller then hands over its own session, as
 * it always did, so a sign-in never depends on this request succeeding.
 */
import { getSupabaseClient } from '../lib/supabase';

const TICKET_TIMEOUT_MS = 5_000;
const TICKET = /^[A-Za-z0-9_-]{16,256}$/u;

export async function requestHandoffTicket(): Promise<string | null> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), TICKET_TIMEOUT_MS);
  try {
    const supabase = getSupabaseClient();
    if (!supabase) return null;
    const { data, error } = await supabase.functions.invoke<{
      ok?: boolean;
      value?: { ticket?: unknown };
    }>('session-handoff', { method: 'POST', body: {}, signal: timeout.signal });
    if (error || !data?.ok) return null;
    const ticket = data.value?.ticket;
    return typeof ticket === 'string' && TICKET.test(ticket) ? ticket : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
