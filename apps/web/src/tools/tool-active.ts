import { createContext, useContext, useEffect } from 'react';
import { analytics } from '../analytics/service';
import type { AnalyticsTool } from '../analytics/events';

/**
 * Whether the tool a component belongs to is the one on screen.
 *
 * The tabs keep every opened tool mounted, so a tool can no longer read "I am
 * mounted" as "I am being looked at". Anything that speaks for the whole window
 * — its title, a document-wide key, a file dropped anywhere — asks here first.
 * Outside the tabs there is one tool and it is always the one on screen.
 */
export const ToolActiveContext = createContext(true);

export const useToolActive = () => useContext(ToolActiveContext);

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
