import { useCallback } from 'react';
import { teamApi } from '../../api/team';
import { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
import { useTeam } from '../TeamContext';
import { trackTaskCreated } from './taskAnalytics';
import { announceTaskAttachmentsChanged } from './taskAttachmentEvents';
import { useAnnounceCreatedTask } from './useCreateTaskForThing';

/** The task is named after its file, as the shell names it: «Db3_2», not «Db3_2.mp4». */
function titleOf(first: string): string {
  const dot = first.lastIndexOf('.');
  const stem = dot > 0 ? first.slice(0, dot) : first;
  return stem.length < 4 || /^\d+$/u.test(stem) ? first : stem;
}

/**
 * «New task» for one file, made where the file is shown (090): the task is created and the file
 * attached without leaving the viewer, and the toast offers the way to it — what the folder's
 * row does through the workspace shell, for the places that are mounted outside the explorer.
 */
export function useCreateTaskFromMaterial(teamId: string) {
  const { t } = useI18n();
  const { push } = useToasts();
  const { can } = useTeam();
  const announceCreatedTask = useAnnounceCreatedTask(teamId);
  return useCallback(
    async (asset: { id: string; name: string }) => {
      if (!can('edit')) return;
      try {
        const created = await teamApi.createTask({
          teamId,
          title: titleOf(asset.name).slice(0, 160),
          note: null,
          initialMaterialId: asset.id
        });
        announceTaskAttachmentsChanged(created.id);
        trackTaskCreated('material');
        announceCreatedTask(created);
      } catch (cause) {
        push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
      }
    },
    [announceCreatedTask, can, push, t, teamId]
  );
}
