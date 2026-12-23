import type { TeamTaskPatch, TeamTaskSummary } from '@video-compressor/shared';

/** What was typed into a task that was left before the server took it. */
export interface UnsentTaskEdit {
  patch: TeamTaskPatch;
  /** The task as the server last confirmed it, which the edit was made over. */
  base: TeamTaskSummary;
}

/** In memory and outside the board: another section may be on screen when the write fails. */
const unsent = new Map<string, UnsentTaskEdit>();

export function keepUnsentTaskEdit(base: TeamTaskSummary, patch: TeamTaskPatch): void {
  unsent.set(base.id, { base, patch: { ...unsent.get(base.id)?.patch, ...patch } });
}

export const unsentTaskEdit = (taskId: string): UnsentTaskEdit | undefined => unsent.get(taskId);

export const dropUnsentTaskEdit = (taskId: string): void => void unsent.delete(taskId);

/** Whether somebody else has since written one of the same fields, to something else. */
export function unsentEditIsStale({ patch, base }: UnsentTaskEdit, now: TeamTaskSummary): boolean {
  return (Object.keys(patch) as Array<keyof TeamTaskPatch & keyof TeamTaskSummary>).some(
    field => now[field] !== base[field] && now[field] !== patch[field]
  );
}
