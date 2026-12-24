import type { TeamTaskPatch, TeamTaskSummary } from '@video-compressor/shared';
import { privateCacheActor } from '../private-cache-scope';
import { tabDrafts } from '../tabDrafts';

/** What was typed into a task that was left before the server took it. */
export interface UnsentTaskEdit {
  patch: TeamTaskPatch;
  /** The task as the server last confirmed it, which the edit was made over. */
  base: TeamTaskSummary;
  /** A newer task had been read by then, so `base` cannot tell what was changed in between. */
  behind?: boolean;
}

/** Outside the board: another section may be on screen when the write fails. */
const unsent = tabDrafts<UnsentTaskEdit>('task-edits');
/** One person's words are never given to the next one signed in here. */
const keyOf = (taskId: string) => `${privateCacheActor()}:${taskId}`;

export function keepUnsentTaskEdit(edit: UnsentTaskEdit): void {
  const key = keyOf(edit.base.id);
  unsent.set(key, { ...edit, patch: { ...unsent.get(key)?.patch, ...edit.patch } });
}

export const unsentTaskEdit = (taskId: string): UnsentTaskEdit | undefined =>
  unsent.get(keyOf(taskId));

export const dropUnsentTaskEdit = (taskId: string): void => void unsent.delete(keyOf(taskId));

/** Whether somebody else has since written one of the same fields, to something else. */
export function unsentEditIsStale(
  { patch, base, behind }: UnsentTaskEdit,
  now: TeamTaskSummary
): boolean {
  if (behind) return now.updatedAt !== base.updatedAt;
  return (Object.keys(patch) as Array<keyof TeamTaskPatch & keyof TeamTaskSummary>).some(
    field => now[field] !== base[field] && now[field] !== patch[field]
  );
}
