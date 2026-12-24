import { useEffect } from 'react';
import { quickCatalogApi } from '../../api/quick-catalogs';
import { TeamApiError } from '../../api/team';
import { releaseSentTable, type QuickCatalogDraftRow } from './quickCatalogDraft';

/**
 * A cancelled batch is told to the server from the launches page itself, so closing the dialog
 * (or losing the network) cannot lose it. Apart from the dialog, which is loaded on demand. It
 * stops only what is not made yet: the catalogs already made stay in the batch.
 */
export const CANCEL_WAKE = 'soty:quick-catalog-cancel';
export const cancelPrefix = (teamId: string, actorId: string) =>
  `soty.quick-catalog-cancel.${teamId}.${actorId}.`;

/** Cancels this browser would not write down (no room): they live as long as the page does. */
const unwritten = new Map<string, number>();
const askedAt = (key: string) => Number(localStorage.getItem(key) ?? unwritten.get(key));
const forget = (key: string) => {
  localStorage.removeItem(key);
  unwritten.delete(key);
};
/** A cancel of this batch is on its way to the server. */
export const cancellationAsked = (teamId: string, actorId: string, attemptKey: string) => {
  const key = cancelPrefix(teamId, actorId) + attemptKey;
  return localStorage.getItem(key) !== null || unwritten.has(key);
};

/** Tables the form took back at the click, by batch: a row may be ready before the cancel lands. */
const takenBack = new Map<string, QuickCatalogDraftRow[]>();

/** Have the server fence the key; what it had not made comes back beside the form. */
export function askCancellation(
  teamId: string,
  actorId: string,
  attemptKey: string,
  rows?: QuickCatalogDraftRow[]
): void {
  if (rows) takenBack.set(attemptKey, rows);
  const key = cancelPrefix(teamId, actorId) + attemptKey;
  try {
    localStorage.setItem(key, String(Date.now()));
  } catch {
    unwritten.set(key, Date.now());
  }
  window.dispatchEvent(new Event(CANCEL_WAKE));
}

/** No access is often a space not paid for: the cancel is asked again, rarely, for a month. */
const REFUSED_PAUSE_MS = 5 * 60 * 1000;
const REFUSED_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
const SETTLE_MAX_MS = 5_000;
const NO_ACCESS = new Set(['PERMISSION_DENIED', 'AUTH_REQUIRED']);

const outstanding = (teamId: string, actorId: string) => {
  const prefix = cancelPrefix(teamId, actorId);
  return [...new Set([...Object.keys(localStorage), ...unwritten.keys()])].filter(key =>
    key.startsWith(prefix)
  );
};

/** Tell the server one cancel. False: refused for want of access, to be asked again later. */
async function tellCancellation(teamId: string, actorId: string, key: string): Promise<boolean> {
  const attemptKey = key.slice(cancelPrefix(teamId, actorId).length);
  try {
    const answer = await quickCatalogApi.cancelUnfinished(teamId, actorId, attemptKey);
    // The batch lives on with its ready catalogs, but nothing else of it will be made.
    releaseSentTable(
      teamId,
      actorId,
      attemptKey,
      { canceled: true, rows: answer.rows },
      takenBack.get(attemptKey)
    );
    takenBack.delete(attemptKey);
    forget(key);
  } catch (cause) {
    if (!(cause instanceof TeamApiError) || cause.retryable) return true;
    // Forgotten at the first refusal, the batch came alive again with the access.
    if (NO_ACCESS.has(cause.code) && Date.now() - askedAt(key) < REFUSED_KEPT_MS) return false;
    // Any other refusal is final: repeating it every two seconds helps nobody.
    forget(key);
  }
  return true;
}

/**
 * Before a table goes out: the batches canceled here are canceled there first. One refused while
 * the space was closed came alive with the payment, and its rows, sent once more, were made twice.
 */
export function settleCancellations(teamId: string, actorId: string): Promise<unknown> | null {
  const keys = outstanding(teamId, actorId);
  if (!keys.length) return null;
  // Not for ever: with no answer to these the table goes out as it did, and they are asked again.
  return Promise.race([
    Promise.all(keys.map(key => tellCancellation(teamId, actorId, key))),
    new Promise(resolve => window.setTimeout(resolve, SETTLE_MAX_MS))
  ]);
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
          .slice(0, 10);
        for (const key of keys) {
          if (disposed) break;
          if (!(await tellCancellation(teamId, actorId, key)))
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
