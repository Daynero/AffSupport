import {
  normalizeTeamTaskNote,
  type TeamTaskPatch,
  type TeamTaskSummary
} from '@video-compressor/shared';
import { privateCacheActor } from '../private-cache-scope';
import { tabDrafts } from '../tabDrafts';

/** What was typed into a task that was left before the server took it. */
export interface UnsentTaskEdit {
  patch: TeamTaskPatch;
  /** The task as the server last confirmed it, which the edit was made over. */
  base: TeamTaskSummary;
}

/** Outside the board: another section may be on screen when the write fails. */
const unsent = tabDrafts<UnsentTaskEdit>('task-edits');
/** One person's words are never given to the next one signed in here. */
const keyOf = (taskId: string) => `${privateCacheActor()}:${taskId}`;

export function keepUnsentTaskEdit(edit: UnsentTaskEdit): void {
  const key = keyOf(edit.base.id);
  const held = unsentTaskEdit(edit.base.id);
  let { base } = edit;
  if (held) {
    // Each field stays over what it was typed over, and the version is the older of the two.
    base = { ...base, updatedAt: held.base.updatedAt };
    for (const field of Object.keys(held.patch))
      if (!(field in edit.patch)) Object.assign(base, { [field]: held.base[field as 'title'] });
  }
  unsent.set(key, { ...edit, base, patch: { ...held?.patch, ...edit.patch } });
}

export function unsentTaskEdit(taskId: string): UnsentTaskEdit | undefined {
  const edit = unsent.get(keyOf(taskId));
  // Kept by an earlier build over a newer task than its version says: what the words were typed
  // over is not known, so it is nothing a task can say, and the two are put side by side.
  if (!edit || !('behind' in edit)) return edit;
  const unknown = Object.fromEntries(Object.keys(edit.patch).map(field => [field, '\0']));
  return { patch: edit.patch, base: { ...edit.base, ...unknown } };
}

export const dropUnsentTaskEdit = (taskId: string): void => void unsent.delete(keyOf(taskId));

/** The same to the server, which keeps no trailing line and no double space. */
export function sameTaskField(one: unknown, other: unknown): boolean {
  const kept = (value: unknown) =>
    typeof value === 'string' ? (normalizeTeamTaskNote(value) ?? value.trim()) : (value ?? '');
  return kept(one) === kept(other);
}

/** Whether somebody else has since written one of the same fields, to something else. */
export function unsentEditIsStale({ patch, base }: UnsentTaskEdit, now: TeamTaskSummary): boolean {
  return (Object.keys(patch) as Array<keyof TeamTaskPatch & keyof TeamTaskSummary>).some(
    field => !sameTaskField(now[field], base[field]) && !sameTaskField(now[field], patch[field])
  );
}
