import { useCallback, useEffect, useState } from 'react';
import type { ActivityClient } from './activity-client';
import type { WidgetSnapshot } from './model';

/** CONTRACT «Сторінка віджета»: twice a second while the page is seen, never while it is not. */
export const WIDGET_POLL_MS = 500;
/** Failed readings in a row, with none before them, after which the page says so. */
export const WIDGET_UNREACHABLE_AFTER = 6;
/** A reading that has not answered by now is a failed one, not one to wait on for ever. */
export const WIDGET_READ_TIMEOUT_MS = 5_000;

/**
 * The latest snapshot of the agent's feed, read every half second while the page is visible.
 *
 * A hidden page — the native window ordered out, a background tab — reads nothing and holds no
 * timer: the widget lives for hours beside work that takes minutes, and a poll nobody sees is
 * the agent's time spent for nothing. Showing the page reads at once, then resumes the beat.
 * The next reading is scheduled only after the last one answered, so a slow agent is never
 * asked twice at the same time.
 *
 * `apply` lets an action's answer — the same snapshot shape — replace the reading at once,
 * rather than leave the old one on screen until the next beat.
 */
export function useActivityPolling(client: ActivityClient, intervalMs = WIDGET_POLL_MS) {
  const [snapshot, setSnapshot] = useState<WidgetSnapshot | null>(null);
  const [failures, setFailures] = useState(0);

  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inflight: AbortController | null = null;
    const visible = () => document.visibilityState === 'visible';

    const tick = async () => {
      timer = undefined;
      if (disposed || !visible() || inflight) return;
      const controller = new AbortController();
      inflight = controller;
      let timedOut = false;
      const limit = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, WIDGET_READ_TIMEOUT_MS);
      try {
        const next = await client.read(controller.signal);
        if (!disposed && !controller.signal.aborted) {
          setSnapshot(next);
          setFailures(0);
        }
      } catch {
        // Aborted for being hidden is nobody's failure.
        if (!disposed && (timedOut || !controller.signal.aborted)) {
          setFailures(count => Math.min(count + 1, WIDGET_UNREACHABLE_AFTER));
        }
        // The agent restarting or updating: the last reading stays on screen and the next beat asks again.
      } finally {
        clearTimeout(limit);
        if (inflight === controller) inflight = null;
      }
      if (!disposed && visible() && timer === undefined) timer = setTimeout(tick, intervalMs);
    };

    const onVisibility = () => {
      if (visible()) {
        if (timer === undefined && !inflight) void tick();
        return;
      }
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      inflight?.abort();
      inflight = null;
    };

    document.addEventListener('visibilitychange', onVisibility);
    void tick();
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (timer !== undefined) clearTimeout(timer);
      inflight?.abort();
    };
  }, [client, intervalMs]);

  const apply = useCallback((next: WidgetSnapshot | null) => {
    if (next) setSnapshot(next);
  }, []);

  // A window with nothing drawn in it is invisible and still takes clicks.
  const unreachable = snapshot === null && failures >= WIDGET_UNREACHABLE_AFTER;

  return { snapshot, apply, unreachable };
}
