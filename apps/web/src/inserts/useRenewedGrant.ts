import { useEffect, useRef, useState } from 'react';
import { GRANT_RENEW_MARGIN_MS, GRANT_RENEW_RETRY_MS, renewDelay } from './grant';

export interface RenewedGrant {
  grant: string;
  expiresAt: string;
}

/**
 * Keeps the read grant of what was read at `reading` alive (see grant.ts): renews it before it
 * runs out, and at once when the person comes back to a window that slept past it. Answers the
 * renewed grant, or null while the one in the addresses is still the one in use; a new
 * `reading` starts over from the grant its addresses came with (`expiresAt`).
 */
export function useRenewedGrant(input: {
  reading: object | null;
  expiresAt: string | null;
  renew: () => Promise<RenewedGrant>;
}): string | null {
  const { reading, expiresAt } = input;
  const [renewed, setRenewed] = useState<{ reading: object; grant: string } | null>(null);
  const renewRef = useRef(input.renew);
  renewRef.current = input.renew;

  useEffect(() => {
    if (!reading || !expiresAt) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let runsOutAt = Date.parse(expiresAt);
    let running = false;
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void renew(), renewDelay(runsOutAt, Date.now()));
    };
    const renew = async () => {
      if (running || !alive) return;
      running = true;
      try {
        const next = await renewRef.current();
        if (!alive) return;
        runsOutAt = Date.parse(next.expiresAt);
        setRenewed({ reading, grant: next.grant });
        schedule();
      } catch {
        if (!alive) return;
        clearTimeout(timer);
        timer = setTimeout(() => void renew(), GRANT_RENEW_RETRY_MS);
      } finally {
        running = false;
      }
    };
    // A sleeping computer or a hidden tab does not run timers on time: look again on return.
    const wake = () => {
      if (document.visibilityState === 'hidden') return;
      if (runsOutAt - Date.now() <= GRANT_RENEW_MARGIN_MS) void renew();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    schedule();
    return () => {
      alive = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
    };
  }, [reading, expiresAt]);

  return renewed && renewed.reading === reading ? renewed.grant : null;
}
