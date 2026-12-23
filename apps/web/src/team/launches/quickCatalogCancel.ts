import { useEffect } from 'react';
import { quickCatalogApi } from '../../api/quick-catalogs';
import { TeamApiError } from '../../api/team';

/**
 * A cancelled batch is told to the server from the launches page itself, so closing the dialog
 * (or losing the network) cannot lose it. Apart from the dialog, which is loaded on demand. It
 * stops only what is not made yet: the catalogs already made stay in the batch.
 */
export const CANCEL_WAKE = 'soty:quick-catalog-cancel';
export const cancelPrefix = (teamId: string, actorId: string) =>
  `soty.quick-catalog-cancel.${teamId}.${actorId}.`;

export function useQuickCatalogCancellation(teamId: string, actorId: string | null) {
  useEffect(() => {
    if (!actorId) return;
    const prefix = cancelPrefix(teamId, actorId);
    let disposed = false;
    let active = false;
    const flush = async () => {
      if (active || disposed) return;
      active = true;
      try {
        const keys = Object.keys(localStorage)
          .filter(key => key.startsWith(prefix))
          .slice(0, 10);
        for (const key of keys) {
          if (disposed) break;
          try {
            await quickCatalogApi.cancelUnfinished(teamId, actorId, key.slice(prefix.length));
            localStorage.removeItem(key);
          } catch (cause) {
            // A refusal (no permission, a finished attempt) is final: retrying it every two
            // seconds forever helps nobody. Anything else is retried after reconnect.
            if (cause instanceof TeamApiError && !cause.retryable) localStorage.removeItem(key);
          }
        }
      } finally {
        active = false;
      }
    };
    void flush();
    const wake = () => void flush();
    window.addEventListener(CANCEL_WAKE, wake);
    window.addEventListener('online', wake);
    const interval = window.setInterval(wake, 2000);
    return () => {
      disposed = true;
      window.removeEventListener(CANCEL_WAKE, wake);
      window.removeEventListener('online', wake);
      window.clearInterval(interval);
    };
  }, [teamId, actorId]);
}
