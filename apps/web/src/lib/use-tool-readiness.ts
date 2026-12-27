import { useEffect, useRef } from 'react';
import { safeErrorCode } from '../analytics/errors';
import type { AnalyticsTool } from '../analytics/events';
import { trackToolReady } from '../analytics/readiness';
import { useToolActive } from '../tools/tool-active-context';

type Outcome = 'success' | 'failure';

/**
 * 031 FR-051 — one `tool_ready` for each time a tool is on screen with its source at hand.
 *
 * It pairs with `tool_opened`, which is counted each time the tool comes on screen: a tool
 * kept behind another tab reports nothing, and one that is returned to answers with what its
 * last read said. Returns the function a finished read calls; it never changes.
 */
export function useToolReadiness(tool: AnalyticsTool | undefined, connected: boolean) {
  const onScreen = useToolActive();
  const period = useRef<{ since: number; reported: boolean } | null>(null);
  const verdict = useRef<{ outcome: Outcome; error?: unknown } | null>(null);
  if (!connected) verdict.current = null;
  if (!connected || !onScreen) period.current = null;
  else period.current ??= { since: Date.now(), reported: false };

  const latest = useRef(tool);
  latest.current = tool;
  const report = useRef((outcome: Outcome, error?: unknown) => {
    verdict.current = { outcome, error };
    const current = period.current;
    if (!latest.current || !current || current.reported) return;
    current.reported = true;
    trackToolReady({
      tool: latest.current,
      outcome,
      durationMs: Date.now() - current.since,
      ...(outcome === 'failure'
        ? { stage: 'initial_read' as const, errorCode: safeErrorCode(error) }
        : {})
    });
  }).current;

  useEffect(() => {
    if (onScreen && verdict.current) report(verdict.current.outcome, verdict.current.error);
  }, [onScreen, report]);
  return report;
}
