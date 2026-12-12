import type { NativeActivityItem } from '@video-compressor/shared';

/**
 * An activity item as a source describes it, before the feed adds its estimate.
 *
 * `startedAt` is when the measured stretch began — the run, or the model download — and is
 * what the remaining time is extrapolated from. It stays inside the agent.
 */
export type TrackedItem = Omit<NativeActivityItem, 'etaSec'> & { startedAt: number | null };
