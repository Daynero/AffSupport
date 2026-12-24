import { useEffect } from 'react';
import { quickCatalogApi } from '../../api/quick-catalogs';
import { TeamApiError } from '../../api/team';
import { releaseSentTable } from './quickCatalogDraft';

/**
 * A cancelled batch is told to the server from the launches page itself, so closing the dialog
 * (or losing the network) cannot lose it. Apart from the dialog, which is loaded on demand. It
 * stops only what is not made yet: the catalogs already made stay in the batch.
 */
export const CANCEL_WAKE = 'soty:quick-catalog-cancel';
export const cancelPrefix = (teamId: string, actorId: string) =>
  `soty.quick-catalog-cancel.${teamId}.${actorId}.`;

/** Cancels this browser would not write down (no room): they live as long as the page does. */
const unwritten = new Map<string, string>();
/**
 * When a cancel was asked, and the marks of the rows the form took back at the click: a row may
 * be ready before the cancel lands. Kept with the cancel itself — the page may be gone by the
 * time of the answer, and a row nobody knew to be made was made twice. An older build wrote the
 * time alone.
 */
function askedOf(key: string): { at: number; rows: string[] } {
  try {
    const value: unknown = JSON.parse(unwritten.get(key) ?? localStorage.getItem(key) ?? 'null');
    if (typeof value === 'number') return { at: value, rows: [] };
    const { at, rows } = value as { at?: unknown; rows?: unknown };
    return {
      at: Number(at),
      rows: Array.isArray(rows) ? rows.filter(mark => typeof mark === 'string') : []
    };
  } catch {
    return { at: 0, rows: [] };
  }
}
const forget = (key: string) => {
  localStorage.removeItem(key);
  unwritten.delete(key);
};
/** A cancel of this batch is on its way to the server. */
export const cancellationAsked = (teamId: string, actorId: string, attemptKey: string) => {
  const key = cancelPrefix(teamId, actorId) + attemptKey;
  return localStorage.getItem(key) !== null || unwritten.has(key);
};

/** Have the server fence the key; what it had not made comes back beside the form. */
export function askCancellation(
  teamId: string,
  actorId: string,
  attemptKey: string,
  /** What the batch's rows are known by (`marksOf`), by ordinal. */
  rows: readonly string[] = []
): void {
  const key = cancelPrefix(teamId, actorId) + attemptKey;
  const asked = JSON.stringify({ at: Date.now(), rows });
  try {
    localStorage.setItem(key, asked);
  } catch {
    unwritten.set(key, asked);
    try {
      // Without the rows it may fit: the server must hear of it even with this page gone.
      localStorage.setItem(key, String(Date.now()));
    } catch {
      // Only this page remembers.
    }
  }
  window.dispatchEvent(new Event(CANCEL_WAKE));
}

/** No access is often a space not paid for: the cancel is asked again, rarely, for a month. */
const REFUSED_PAUSE_MS = 5 * 60 * 1000;
const REFUSED_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
const SETTLE_MAX_MS = 5_000;
const SETTLE_AGAIN_MS = 1_000;
/** How many cancels are asked in one go. */
const ROUND = 10;
const NO_ACCESS = new Set(['PERMISSION_DENIED', 'AUTH_REQUIRED']);

const outstanding = (teamId: string, actorId: string) => {
  const prefix = cancelPrefix(teamId, actorId);
  let written: string[] = [];
  try {
    written = Object.keys(localStorage);
  } catch {
    // Storage is closed: only what this page remembers.
  }
  return [...new Set([...written, ...unwritten.keys()])].filter(key => key.startsWith(prefix));
};

/** `refused`: for want of access, to be asked again later. `unheard`: no answer yet. */
type Told = 'told' | 'refused' | 'unheard';
/** Cancels on their way: the page's own round and a table going out ask the same one once. */
const telling = new Map<string, Promise<Told>>();

/** Tell the server one cancel. */
function tellCancellation(teamId: string, actorId: string, key: string): Promise<Told> {
  const known = telling.get(key);
  if (known) return known;
  const answer = tell(teamId, actorId, key).finally(() => telling.delete(key));
  telling.set(key, answer);
  return answer;
}

async function tell(teamId: string, actorId: string, key: string): Promise<Told> {
  const attemptKey = key.slice(cancelPrefix(teamId, actorId).length);
  try {
    const answer = await quickCatalogApi.cancelUnfinished(teamId, actorId, attemptKey);
    // The batch lives on with its ready catalogs, but nothing else of it will be made.
    releaseSentTable(
      teamId,
      actorId,
      attemptKey,
      { canceled: true, rows: answer.rows },
      askedOf(key).rows
    );
    forget(key);
  } catch (cause) {
    if (!(cause instanceof TeamApiError) || cause.retryable) return 'unheard';
    // Forgotten at the first refusal, the batch came alive again with the access.
    if (NO_ACCESS.has(cause.code) && Date.now() - askedOf(key).at < REFUSED_KEPT_MS)
      return 'refused';
    // Any other refusal is final: repeating it every two seconds helps nobody.
    forget(key);
  }
  return 'told';
}

/**
 * Before a table goes out: the batches canceled here are canceled there first. One refused while
 * the space was closed came alive with the payment, and its rows, sent once more, were made twice.
 */
export function settleCancellations(teamId: string, actorId: string): Promise<unknown> | null {
  const keys = outstanding(teamId, actorId)
    .sort((one, other) => askedOf(other).at - askedOf(one).at)
    .slice(0, ROUND);
  if (!keys.length) return null;
  // Not for ever: with no answer to these the table goes out as it did, and they are asked again.
  const until = Date.now() + SETTLE_MAX_MS;
  const pause = (ms: number) => new Promise(resolve => window.setTimeout(resolve, ms));
  const heard = async (key: string) => {
    while ((await tellCancellation(teamId, actorId, key)) === 'unheard' && Date.now() < until)
      await pause(SETTLE_AGAIN_MS);
  };
  return Promise.race([Promise.all(keys.map(heard)), pause(SETTLE_MAX_MS)]);
}

export function useQuickCatalogCancellation(teamId: string, actorId: string | null) {
  useEffect(() => {
    if (!actorId) return;
    let disposed = false;
    let active = false;
    const paused = new Map<string, number>();
    const flush = async () => {
      if (active || disposed) return;
      active = true;
      try {
        const keys = outstanding(teamId, actorId)
          .filter(key => (paused.get(key) ?? 0) <= Date.now())
          .slice(0, ROUND);
        for (const key of keys) {
          if (disposed) break;
          if ((await tellCancellation(teamId, actorId, key)) === 'refused')
            paused.set(key, Date.now() + REFUSED_PAUSE_MS);
        }
      } finally {
        active = false;
      }
    };
    void flush();
    const wake = () => void flush();
    const online = () => {
      paused.clear();
      wake();
    };
    window.addEventListener(CANCEL_WAKE, wake);
    window.addEventListener('online', online);
    const interval = window.setInterval(wake, 2000);
    return () => {
      disposed = true;
      window.removeEventListener(CANCEL_WAKE, wake);
      window.removeEventListener('online', online);
      window.clearInterval(interval);
    };
  }, [teamId, actorId]);
}
