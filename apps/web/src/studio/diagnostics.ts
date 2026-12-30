import { analytics } from '../analytics/service';
import { captureAnalyticsActor } from '../analytics/actorScope';
/** What was attempted: one step of the Studio's work, as the journal of attempts names it (031). */
export type StudioAction =
  | 'analysis'
  | 'restore'
  | 'plan'
  | 'find'
  | 'looks'
  | 'translate'
  | 'space'
  | 'local'
  | 'stitch'
  | 'draft'
  | 'edit'
  | 'project';
type Step =
  | 'choose'
  | 'listen'
  | 'replace'
  | 'repeat'
  | 'compare'
  | 'results'
  | 'requested'
  | 'clips'
  | 'transcript'
  | 'analysis_ready'
  | 'source_changed'
  | 'failed'
  | 'cancelled'
  | 'reused'
  | 'charged'
  | 'refunded'
  | 'uncertain'
  | 'restored'
  | 'accepted'
  | 'picker'
  | 'processing'
  | 'downloading'
  | 'uploading'
  | 'finalizing'
  | 'saved'
  | 'visible'
  | 'stale'
  | 'interrupted'
  | 'exists'
  | 'destination'
  | 'render'
  | 'created'
  | 'duplicated'
  | 'deleted'
  | 'removed'
  | 'applied';
export function studioAttempt(
  action: StudioAction,
  parent: string,
  id = crypto.randomUUID() as string
) {
  const owns = captureAnalyticsActor(analytics);
  const start = Date.now();
  let ended = false;
  const seen = new Set<Step>();
  const log = (step: Step, terminal?: 'success' | 'failed' | 'cancelled', run?: string) => {
    if (ended || !owns() || (!terminal && seen.has(step))) return;
    seen.add(step);
    ended = !!terminal;
    try {
      analytics.track(
        terminal === 'success'
          ? 'operation_completed'
          : terminal === 'cancelled'
            ? 'operation_cancelled'
            : terminal === 'failed'
              ? 'operation_failed'
              : step === 'requested'
                ? 'operation_started'
                : 'operation_stage_completed',
        {
          feature_identifier: 'studio',
          flow_step: 'studio_' + action,
          action_identifier: step,
          flow_id: id,
          parent_flow_id: parent,
          attempt_id: id,
          ...(run ? { run_id: run } : {}),
          duration_ms: Math.max(0, Date.now() - start),
          production_completed: terminal === 'success'
        }
      );
    } catch {
      /* Observing a job must never interrupt it. */
    }
  };
  log('requested');
  return log;
}
