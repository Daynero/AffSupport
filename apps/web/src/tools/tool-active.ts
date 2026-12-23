import { useEffect } from 'react';
import { analytics } from '../analytics/service';
import type { AnalyticsTool } from '../analytics/events';
import { useToolActive } from './tool-active-context';

export { ToolActiveContext, useToolActive } from './tool-active-context';

/** Names the window after the tool and counts the opening, each time it comes on screen. */
export function useToolOpened(tool: AnalyticsTool, title: string) {
  const active = useToolActive();
  useEffect(() => {
    if (active) document.title = title;
  }, [active, title]);
  useEffect(() => {
    if (active) analytics.track('tool_opened', { tool_identifier: tool });
  }, [active, tool]);
}
