import { useCallback } from 'react';
import { TEAM_TASK_NOTE_MAX } from '@video-compressor/shared';
import { teamApi } from '../../api/team';
import { useOptionalToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { navigateTo } from '../../lib/navigation';
import { teamErrorMessageFor } from '../errors';
import { rememberRecent } from '../palette/recent';
import { buildTeamRoute } from '../routes';
import { useTeam } from '../TeamContext';
import { trackTaskCreated, type TaskCreatedSource } from './taskAnalytics';

/*
 * «Створити завдання» where the work is (089, US6): from a launch, a Studio project, a file. One
 * way of telling the person it happened: «Завдання «…» створено» with «Відкрити», so the task is
 * one press away and the place they were in is not left.
 */

/** The longest title a task has. */
const TITLE_MAX = 160;

/** The title a task made from a thing gets: the thing's name, cut to what a title holds. */
export const taskTitleOf = (name: string): string => [...name.trim()].slice(0, TITLE_MAX).join('');

/** The brief of a task made from several things: their addresses, one a line, as many as it holds. */
export function briefOf(addresses: readonly string[]): { note: string; fitted: number } {
  let note = '';
  let fitted = 0;
  for (const address of addresses) {
    const next = `${note && `${note}\n`}${address}`;
    if (next.length > TEAM_TASK_NOTE_MAX) break;
    note = next;
    fitted += 1;
  }
  return { note, fitted };
}

/** Tells that a task was made, with the way to it; remembered for the palette. */
export function useAnnounceCreatedTask(teamId: string) {
  const { t } = useI18n();
  const toasts = useOptionalToasts();
  const { notifyStateChanged } = useTeam();
  return useCallback(
    (created: { id: string; title: string }) => {
      rememberRecent(teamId, { kind: 'task', id: created.id, name: created.title });
      notifyStateChanged();
      toasts?.push({
        tone: 'success',
        text: t('teamTaskCreatedHere', { name: created.title }),
        action: {
          label: t('teamTaskOpenCreated'),
          run: () =>
            navigateTo(
              buildTeamRoute({ spaceId: teamId, section: 'tasks', query: { taskId: created.id } })
            )
        }
      });
    },
    [notifyStateChanged, toasts, t, teamId]
  );
}

/**
 * Makes a task named after a thing, its brief the thing's address (so the brief opens with a Soty
 * chip); an agent's task carries the agent's tag instead. Resolves true once it is made.
 * `canCreate` is whether the person may: the menu item is shown only to them.
 */
export function useCreateTaskForThing(teamId: string, source: TaskCreatedSource) {
  const { can } = useTeam();
  const toasts = useOptionalToasts();
  const { t } = useI18n();
  const announce = useAnnounceCreatedTask(teamId);
  const canCreate = can('edit');
  const create = useCallback(
    async (thing: { name: string; address?: string; agentRowId?: string }) => {
      if (!canCreate) return false;
      try {
        const created = await teamApi.createTask({
          teamId,
          title: taskTitleOf(thing.name),
          note: thing.address
        });
        trackTaskCreated(source);
        // A task made from an agent carries its tag; the task exists either way.
        if (thing.agentRowId)
          await teamApi
            .attachTaskAgent({ teamId, taskId: created.id, agentRowId: thing.agentRowId })
            .catch(() => undefined);
        announce(created);
        return true;
      } catch (cause) {
        toasts?.push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
        return false;
      }
    },
    [announce, canCreate, toasts, source, t, teamId]
  );
  return { canCreate, create };
}
