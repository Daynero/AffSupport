import { useLayoutEffect } from 'react';
import { useAgentLock } from '../../agent-lock/AgentLockProvider';
import { useI18n } from '../../i18n';
import { materialMenuEntries } from '../materials/MaterialActionMenu';
import type { MaterialActionList } from '../materials/useMaterialActionList';
import { useExplorerPane, type PaneMenu } from './detailsPane';

/**
 * Apart from `detailsPane`: the list's gestures read that one from `space-core`, the menu reads the
 * key labels of the same chunk, and together they closed a circle of static imports.
 */

/** Hands the file's own actions to the pane's «More». */
export function usePaneMenu(list: MaterialActionList): void {
  const { t } = useI18n();
  const agentLock = useAgentLock();
  const slot = useExplorerPane()?.menu;
  useLayoutEffect(() => {
    if (!slot) return;
    const menu: PaneMenu = shown => {
      const groups = list.groups
        .map(group => ({
          ...group,
          actions: group.actions.filter(entry => !shown.has(entry.action.id))
        }))
        .filter(group => group.actions.length > 0);
      return materialMenuEntries({ ...list, groups }, t, subject => agentLock.explain({ subject }));
    };
    slot.current = menu;
    return () => {
      if (slot.current === menu) slot.current = null;
    };
  }, [agentLock, list, slot, t]);
}
