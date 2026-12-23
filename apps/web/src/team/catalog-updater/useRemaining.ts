import { useEffect, useState } from 'react';

/**
 * `stepMs` is how fine the reader shows the time. A reader that prints minutes passes a minute:
 * the value is then rounded up to whole steps, so the state — and with it the reader — changes
 * only when the printed text would (the space header's chip committed four times a second for
 * a text that moves once a minute). Zero and below stay exact to the step: «due» comes on time.
 */
export function useRemaining(
  targetIso: string | null,
  offsetMs: number,
  stepMs = 0
): number | null {
  const read = () => {
    if (!targetIso) return null;
    const left = Date.parse(targetIso) - (Date.now() + offsetMs);
    // `|| 0`: a rounded -0 would be a new state after 0.
    return stepMs > 0 && Number.isFinite(left) ? Math.ceil(left / stepMs) * stepMs || 0 : left;
  };
  const [remaining, setRemaining] = useState<number | null>(read);

  useEffect(() => {
    const tick = () => setRemaining(read());
    tick();
    if (!targetIso) return;
    const timer = window.setInterval(tick, stepMs >= 1000 ? 1000 : 250);
    const wake = () => {
      if (!document.hidden) tick();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
    };
    // `read` closes over these three only.
  }, [targetIso, offsetMs, stepMs]);

  return remaining;
}
