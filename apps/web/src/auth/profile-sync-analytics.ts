import { analytics, type ProductAnalytics } from '../analytics/service';
import type { AnalyticsProperties } from '../analytics/events';
import type { ProfileSyncCode } from '@video-compressor/shared';
import { pageContext, readProbeReport } from '../lib/read-probe';

/**
 * What a profile read was waiting for when its 10 s ran out (Vady a5cc743b): the database reads
 * a profile in 0.08 ms, so a timeout is the page or the line, and this says which.
 */
export interface ProfileReadSeen {
  /** Where the read hung: `awaiting_response`, `before_send`, `answered`, `no_request`, … */
  phase: string;
  /** Requests of the page still unanswered, this read's own included. */
  parallel: number;
  /** `visible_online`, `hidden_online`, `visible_offline`, `hidden_offline`. */
  context: string;
}

/** Take it before aborting the read: an abort ends the requests and with them the evidence. */
export function seeProfileRead(since: number): ProfileReadSeen | null {
  try {
    const seen = readProbeReport(since);
    return { phase: seen.phase, parallel: seen.parallel, context: pageContext() };
  } catch {
    return null; // Diagnostics cannot block a profile read.
  }
}

/** State publication, not proof that every sibling received a message or painted the UI. */
export function observeProfileSync(
  actorId: string,
  action: 'refresh' | 'update',
  source: 'sibling' | 'focus' | 'visible' | 'form',
  tracker: Pick<ProductAnalytics, 'trackForActor'> = analytics
) {
  let attempt: string | undefined;
  try {
    attempt = crypto.randomUUID();
  } catch {
    /* Diagnostics cannot block a profile read. */
  }
  const started = Date.now();
  let terminal = false;
  const emit = (
    event: 'operation_started' | 'operation_completed' | 'operation_failed' | 'operation_cancelled',
    properties: AnalyticsProperties = {}
  ) => {
    if (!attempt) return;
    try {
      tracker.trackForActor(actorId, event, {
        flow_id: attempt,
        attempt_id: attempt,
        flow_step: `auth_profile_${action}`,
        source_kind: source,
        ...properties
      });
    } catch {
      /* Missing telemetry remains a coverage gap. */
    }
  };
  const finish = (
    event: 'operation_completed' | 'operation_failed' | 'operation_cancelled',
    properties: AnalyticsProperties
  ) => {
    if (terminal) return;
    terminal = true;
    emit(event, { duration_ms: Math.max(0, Date.now() - started), ...properties });
  };
  emit('operation_started');
  return {
    completed: () => finish('operation_completed', { outcome: 'success' }),
    superseded: () => finish('operation_cancelled', { outcome: 'cancelled' }),
    failed: (code: ProfileSyncCode, seen?: ProfileReadSeen | null) =>
      finish('operation_failed', {
        outcome: 'failure',
        error_category: 'profile_sync',
        error_stage: 'library',
        error_code: code,
        error_fingerprint: `auth:library:${code}`,
        ...(seen
          ? {
              action_identifier: seen.phase,
              attempt_number: Math.max(1, seen.parallel),
              feature_identifier: `profile_${seen.context}`
            }
          : {})
      })
  };
}
