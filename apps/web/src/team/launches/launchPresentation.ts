import { pluralRules } from '../../lib/plural-rules';
import {
  LAUNCH_POOL_WAIT_CODES,
  launchInputsLocked,
  type LaunchGeneration,
  type LaunchGenerationState,
  type LaunchSummary
} from '@video-compressor/shared';
import type { TranslationKey } from '../../i18n.js';
import { launchStageLabels } from './progress.js';
export type LaunchCardState =
  'draft' | 'queued' | 'running' | 'ready' | 'failed' | 'partial' | 'canceled' | 'unknown';
export function launchCardState(
  value: Pick<LaunchSummary, 'generation' | 'generationState' | 'hasResult'>
): LaunchCardState {
  const state = value.generation?.state ?? value.generationState;
  const video = value.generation?.videoGeneration;
  // Waiting for the picture pool: the server takes it up again by itself (20261231949100).
  const code = value.generation?.errorCode;
  if (state === 'interrupted' && code && LAUNCH_POOL_WAIT_CODES.includes(code)) return 'running';
  if (state === 'failed' || state === 'interrupted') return 'failed';
  if (state === 'partial') return 'partial';
  if (state === 'canceled') return 'canceled';
  if (video && video.state !== 'ready') {
    if (video.state === 'canceled') return 'partial';
    if (video.state === 'unknown' || video.backgroundStalled) return 'partial';
    return 'running';
  }
  if (state === 'succeeded') return 'ready';
  if (state === 'accepted' && !launchGenerationStarted(value.generation)) return 'queued';
  if (state) return 'running';
  return value.hasResult === true ? 'ready' : value.hasResult === false ? 'draft' : 'unknown';
}
/**
 * Whether the work has already moved past admission. Between its tries the server hands a
 * generation back as accepted (production 2026-12-17: R2 copies under way, state_version 30+),
 * and the card read «У черзі» for minutes of work that was going on.
 */
export function launchGenerationStarted(
  generation:
    | Pick<LaunchGeneration, 'steps' | 'progress' | 'videoGeneration' | 'attemptNo'>
    | null
    | undefined
): boolean {
  if (!generation) return false;
  if ((generation.progress?.completed ?? 0) > 0) return true;
  if ((generation.videoGeneration?.registeredCount ?? 0) > 0) return true;
  // The first step is the admission's own plan; any later one is work taken up. A retried
  // generation keeps its earlier tries' steps: only the current try's count.
  const attempt = generation.attemptNo;
  const steps = (generation.steps ?? []).filter(
    step => attempt === undefined || step.attemptNo === attempt
  );
  return steps.length > 1;
}
/** The stage a running card names, when the server said which one is under way. */
export function launchCardStageLabel(
  value: Pick<LaunchSummary, 'generation' | 'generationState' | 'hasResult'>
): TranslationKey | undefined {
  const generation = value.generation;
  if (!generation || !['accepted', 'running'].includes(generation.state)) return undefined;
  if (launchCardState(value) !== 'running') return undefined;
  if (generation.videoGeneration && generation.videoGeneration.state !== 'ready') return undefined;
  return launchStageLabels[generation.stage];
}
export const launchCardLabels: Record<LaunchCardState, TranslationKey> = {
  draft: 'launchesDraft',
  queued: 'launchesBulkQueued',
  running: 'launchesBusy',
  ready: 'launchesReady',
  failed: 'launchesBulkFailed',
  partial: 'launchesBulkPartial',
  canceled: 'launchesProgressStopped',
  unknown: 'launchesProgressUnconfirmed'
};
export function launchCardProgress(value: LaunchSummary): number | undefined {
  const video = value.generation?.videoGeneration;
  if (video) return (video.registeredCount / video.requestedCount) * 100;
  const progress = value.generation?.progress;
  return progress && progress.total > 0 ? (progress.completed / progress.total) * 100 : undefined;
}
/** What holds a launch back from being deleted. A cancelled launch that is only removing what it
 * left behind does not: that cleanup carries on without the launch being listed (archive_launch,
 * 20261224390000). It used to sit there with neither Cancel nor a Delete that worked. */
export function launchDeleteLocked(state: LaunchGenerationState | null): boolean {
  return launchInputsLocked(state) && state !== 'canceled_with_cleanup_pending';
}

/** «campaign(s)» after a count, in the reader's language. */
export function campaignCountLabel(language: string, count: number): string {
  if (language !== 'uk') return count === 1 ? 'campaign' : 'campaigns';
  const category = pluralRules('uk').select(count);
  return category === 'one' ? 'кампанія' : category === 'few' ? 'кампанії' : 'кампаній';
}
