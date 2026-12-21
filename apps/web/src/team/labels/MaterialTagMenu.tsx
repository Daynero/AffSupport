/**
 * The tags of one file or of a whole selection (081): the space's material tags, the ones
 * carried marked, one press each way, and a new one made from the word typed.
 */

import { useEffect, useState } from 'react';
import { nextTeamTaskLabelColor, type TeamTaskLabelRef } from '@video-compressor/shared';
import { teamApi } from '../../api/team';
import { useOptionalToasts } from '../../components/toast';
import { useI18n, type TranslationKey } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
import { TaskLabelMenu } from './TaskLabelMenu';
import {
  refreshMaterialTagDictionary,
  setMaterialTags,
  useMaterialTagDictionary,
  useTargetTagIds,
  type TagTarget
} from './materialTagStore';

/** What making a tag can be refused for, in the tags' own words. */
const CREATE_REFUSALS: Record<string, TranslationKey> = {
  NAME_CONFLICT: 'teamTaskTagNameConflict',
  INVALID_INPUT: 'teamTaskTagNameInvalid',
  WRONG_STATE: 'teamTaskTagsFull'
};

export function MaterialTagMenu({
  teamId,
  targets
}: {
  teamId: string;
  targets: readonly TagTarget[];
}) {
  const { t } = useI18n();
  /* A preview with no toast host still tags; it only has nowhere to say a refusal. */
  const toasts = useOptionalToasts();
  const dictionary = useMaterialTagDictionary(teamId);
  const carried = useTargetTagIds(teamId, targets);
  // Another member may have made a tag since the chips were first drawn.
  useEffect(() => {
    void refreshMaterialTagDictionary(teamId);
  }, [teamId]);

  const selected = new Set<string>();
  const partial = new Set<string>();
  for (const label of dictionary) {
    const on = carried.filter(ids => ids.includes(label.id)).length;
    if (on > 0) (on === carried.length ? selected : partial).add(label.id);
  }

  const apply = (change: { add?: string[]; remove?: string[] }) =>
    setMaterialTags(teamId, targets, change).catch((cause: unknown) => {
      toasts?.push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    });

  const [createError, setCreateError] = useState<string | null>(null);
  const create = async (name: string): Promise<TeamTaskLabelRef | null> => {
    setCreateError(null);
    try {
      const made = await teamApi.createTaskLabel({
        teamId,
        name,
        color: nextTeamTaskLabelColor(dictionary),
        scope: 'material'
      });
      // The tag exists from here on: a failed re-read must not be told as a failed creation.
      await refreshMaterialTagDictionary(teamId).catch(() => undefined);
      await apply({ add: [made.id] });
      return made;
    } catch (cause) {
      const code = (cause as { code?: string } | null)?.code ?? '';
      const refusal = CREATE_REFUSALS[code];
      // The refusal is told in the tag field itself, where the word was typed (FR-027).
      setCreateError(refusal ? t(refusal) : null);
      return null;
    }
  };

  return (
    <TaskLabelMenu
      labels={dictionary}
      selectedIds={selected}
      partialIds={partial}
      onToggle={(label, on) => void apply(on ? { add: [label.id] } : { remove: [label.id] })}
      ariaLabel={t('teamTaskTagsLabel')}
      searchLabel={t('materialTagName')}
      emptyText={t('teamTaskTagSearchEmpty')}
      onCreate={create}
      createError={createError}
    />
  );
}
