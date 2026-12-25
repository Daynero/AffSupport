import { memo, type RefObject } from 'react';
import type { DurableLaunchBatchItem } from '@video-compressor/shared';
import type { LaunchCardSummary } from '../../api/launch-card-creatives';
import { durableCardValue, durableItemBehind, durableItemState } from './durableBatchModel.js';
import { LaunchCard } from './LaunchCard';

/** What a card on the board can ask of the board — read through a ref, so it never changes. */
export type LaunchGridActions = {
  open(id: string): void;
  select(id: string, selected: boolean, shiftKey?: boolean): void;
  copyLink(id: string): void;
  createTask(value: LaunchCardSummary): void;
  openTask(id: string): void;
  showInFolder(value: LaunchCardSummary): void;
  remove(value: LaunchCardSummary): void;
};

/**
 * One card of the board, drawn again only when what it shows changed (096). The list is read
 * every ten seconds while a launch runs; each read used to draw all fifty cards again, and on a
 * slow machine that was the board's jerk every ten seconds.
 */
export const LaunchGridCard = memo(function LaunchGridCard({
  teamId,
  value,
  batchItem,
  selected,
  recent = false,
  actions,
  canEdit,
  canDelete,
  archiveBusy,
  deleteLocked,
  deleteNote,
  taskTitle
}: {
  teamId: string;
  value: LaunchCardSummary;
  batchItem: DurableLaunchBatchItem | undefined;
  selected: boolean;
  /** The card whose window was closed last (096). */
  recent?: boolean;
  actions: RefObject<LaunchGridActions | null>;
  canEdit: boolean;
  canDelete: boolean;
  archiveBusy: boolean;
  deleteLocked: boolean;
  deleteNote: string | undefined;
  taskTitle: string | undefined;
}) {
  const item = batchItem;
  const queueState = !item || durableItemBehind(value, item) ? undefined : durableItemState(item);
  return (
    <LaunchCard
      teamId={teamId}
      value={durableCardValue(value, item)}
      onOpen={() => actions.current?.open(value.id)}
      selected={selected}
      recent={recent}
      onSelectedChange={(next, modifiers) =>
        actions.current?.select(value.id, next, modifiers?.shiftKey)
      }
      queueState={queueState}
      onCopyLink={() => actions.current?.copyLink(value.id)}
      onCreateTask={canEdit ? () => actions.current?.createTask(value) : undefined}
      taskTitle={taskTitle}
      onOpenTask={taskTitle ? () => actions.current?.openTask(value.id) : undefined}
      onShowInFolder={
        value.creativeMaterialIds?.length === 1
          ? () => actions.current?.showInFolder(value)
          : undefined
      }
      onDelete={canDelete ? () => actions.current?.remove(value) : undefined}
      actionsDisabled={archiveBusy || deleteLocked}
      deleteNote={deleteLocked ? deleteNote : undefined}
    />
  );
});

/**
 * The list as read, with every launch that did not change kept as the very object already on
 * screen — so its card is not drawn again (096). Fifty small objects compared as text is far
 * cheaper than fifty cards drawn.
 */
export function keepUnchangedLaunches<T extends { id: string }>(
  old: readonly T[],
  next: readonly T[]
): T[] {
  if (!old.length) return [...next];
  const known = new Map(old.map(item => [item.id, item]));
  let same = old.length === next.length;
  const kept = next.map((item, index) => {
    const previous = known.get(item.id);
    const keep = previous && JSON.stringify(previous) === JSON.stringify(item) ? previous : item;
    if (keep !== old[index]) same = false;
    return keep;
  });
  return same ? (old as T[]) : kept;
}
