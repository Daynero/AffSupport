import { useCallback, useEffect, useState } from 'react';
import type { ActivityClient } from './activity-client';
import type { WidgetSnapshot } from './model';

/** CONTRACT «Сторінка віджета»: twice a second while the page is seen, never while it is not. */
export const WIDGET_POLL_MS = 500;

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
      try {
        const next = await client.read(controller.signal);
        if (!disposed && !controller.signal.aborted) setSnapshot(next);
      } catch {
        // The agent restarting or updating: the last reading stays on screen and the next beat asks again.
      } finally {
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

  return { snapshot, apply };
}
