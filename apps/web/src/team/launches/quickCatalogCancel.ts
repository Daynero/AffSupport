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
  localStorage.setItem(cancelPrefix(teamId, actorId) + attemptKey, String(Date.now()));
  window.dispatchEvent(new Event(CANCEL_WAKE));
}

/** No access is often a space not paid for: the cancel is asked again, rarely, for a month. */
const REFUSED_PAUSE_MS = 5 * 60 * 1000;
const REFUSED_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
const NO_ACCESS = new Set(['PERMISSION_DENIED', 'AUTH_REQUIRED']);

export function useQuickCatalogCancellation(teamId: string, actorId: string | null) {
  useEffect(() => {
    if (!actorId) return;
    const prefix = cancelPrefix(teamId, actorId);
    let disposed = false;
    let active = false;
    const paused = new Map<string, number>();
    const flush = async () => {
      if (active || disposed) return;
      active = true;
      try {
        const keys = Object.keys(localStorage)
          .filter(key => key.startsWith(prefix) && (paused.get(key) ?? 0) <= Date.now())
          .slice(0, 10);
        for (const key of keys) {
          if (disposed) break;
          try {
            const attemptKey = key.slice(prefix.length);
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
            localStorage.removeItem(key);
          } catch (cause) {
            if (!(cause instanceof TeamApiError) || cause.retryable) continue;
            // Forgotten at the first refusal, the batch came alive again with the access.
            const asked = Number(localStorage.getItem(key));
            if (NO_ACCESS.has(cause.code) && Date.now() - asked < REFUSED_KEPT_MS)
              paused.set(key, Date.now() + REFUSED_PAUSE_MS);
            // Any other refusal is final: repeating it every two seconds helps nobody.
            else localStorage.removeItem(key);
          }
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
