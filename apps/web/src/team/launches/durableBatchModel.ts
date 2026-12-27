import {
  LAUNCH_POOL_WAIT_CODES,
  type DurableLaunchBatch,
  type DurableLaunchBatchItem,
  type LaunchSummary
} from '@video-compressor/shared';
import { launchCardState, type LaunchCardState } from './launchPresentation.js';

/**
 * Codes with which the server's recovery pass picks an interrupted catalog launch up again by
 * itself, thirty seconds later (service_list_launch_catalog_recovery). Such an interruption is a pause in
 * the run, not its end: 1.4.3 said "Generation stopped" while the server went on to finish it.
 */
export const RECOVERED_INTERRUPTIONS: readonly string[] = [
  'DRIVE_UNAVAILABLE',
  'RATE_LIMITED',
  'LAUNCH_INTERNAL_ERROR',
  'LAUNCH_RESULT_UNCERTAIN',
  'GROUP_RECONCILING',
  'LEASE_MISMATCH',
  'UNKNOWN',
  'PROCESS_RESULT_UNCERTAIN'
];

export function durableItemState(item: DurableLaunchBatchItem): LaunchCardState {
  if (item.admission === 'pending') return 'queued';
  if (item.admission === 'refused') return 'failed';
  if (!item.generation) return 'unknown';
  return launchCardState({
    generation: item.generation,
    generationState: item.generation.state,
    hasResult: false
  });
}
export function durableItemPending(item: DurableLaunchBatchItem): boolean {
  if (item.cancelPending) return true;
  if (item.admission === 'refused') return false;
  const g = item.generation;
  if (!g) return true;
  if (['failed', 'partial', 'canceled'].includes(g.state)) return false;
  if (g.state === 'interrupted')
    return [
      ...RECOVERED_INTERRUPTIONS,
      // Waits for the picture pool and is taken up again by the server (20261231949100).
      ...LAUNCH_POOL_WAIT_CODES
    ].includes(g.errorCode ?? 'UNKNOWN');
  if (g.state === 'succeeded')
    return Boolean(g.videoGeneration && !['ready', 'canceled'].includes(g.videoGeneration.state));
  return true;
}
export const durableBatchPending = (batch: DurableLaunchBatch) =>
  batch.items.some(durableItemPending);

/** The card has moved past what the batch knows of it: another run, or a later state or edit. */
export function durableItemBehind(value: LaunchSummary, item: DurableLaunchBatchItem): boolean {
  return Boolean(
    (value.generation && value.generation.id !== item.generationId) ||
    (!value.generation && value.version !== item.expectedVersion) ||
    (value.generation &&
      item.generation &&
      BigInt(value.generation.stateVersion) > BigInt(item.generation.stateVersion))
  );
}

export function durableCardValue<Summary extends LaunchSummary>(
  value: Summary,
  item?: DurableLaunchBatchItem
): Summary {
  if (!item?.generation || durableItemBehind(value, item)) return value;
  return { ...value, generation: item.generation, generationState: item.generation.state };
}

/** Late list/read replies cannot undo a canonical generation or cancellation receipt. */
export function mergeDurableBatch(
  old: DurableLaunchBatch | undefined,
  next: DurableLaunchBatch
): DurableLaunchBatch {
  if (!old || old.id !== next.id) return next;
  return {
    ...next,
    cancelRequestedAt: next.cancelRequestedAt ?? old.cancelRequestedAt,
    items: next.items.map(item => {
      const previous = old.items.find(
        row => row.launchId === item.launchId && row.childRequestKey === item.childRequestKey
      );
      // Admission settles once. A slower history read must not put an already
      // accepted or refused child back into source preparation.
      if (previous && previous.admission !== 'pending' && item.admission === 'pending')
        return previous;
      let generation = item.generation;
      if (
        previous?.generation &&
        generation &&
        previous.generation.id === generation.id &&
        BigInt(previous.generation.stateVersion) > BigInt(generation.stateVersion)
      )
        generation = previous.generation;
      const before = previous?.generation?.videoGeneration;
      const after = item.generation?.videoGeneration;
      if (generation && before && after && before.setId === after.setId) {
        // Video checkpoints advance independently of the parent generation.
        // Registered outputs and terminal set states cannot be undone by a late read.
        generation = {
          ...generation,
          videoGeneration: {
            ...after,
            registeredCount: Math.max(before.registeredCount, after.registeredCount),
            state: ['ready', 'canceled'].includes(before.state) ? before.state : after.state
          }
        };
      }
      return generation === item.generation ? item : { ...item, generation };
    })
  };
}
