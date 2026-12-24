import {
  SPACE_FOLDER_DIAGNOSTIC_CODES,
  type SpaceFolder,
  type SpaceFolderDiagnosticCode
} from '@video-compressor/shared';
import { captureAnalyticsActor } from '../../analytics/actorScope';
import type { AnalyticsEventName, AnalyticsProperties } from '../../analytics/events';
import { analytics } from '../../analytics/service';

/**
 * What a person asks of the folder, from the press to its end. `renew` is the page's own: the pass
 * is over and is asked for again without a question.
 */
export type FolderFlowStep = 'turn_on' | 'renew' | 'turn_off' | 'sign_out' | 'answer';
export type FolderFlowStage =
  // turn_on, renew
  | 'requested'
  | 'prepared'
  | 'allowed'
  | 'connected'
  | 'enable'
  | 'listing'
  | 'window_closed'
  | 'working'
  | 'already_here'
  // turn_off, sign_out
  | 'asked'
  | 'when_sent'
  | 'files_aside'
  | 'called_off'
  | 'gone'
  // answer
  | 'delete'
  | 'put_back';

const CODES = new Set<string>(SPACE_FOLDER_DIAGNOSTIC_CODES);
const closed = (code: string): SpaceFolderDiagnosticCode =>
  CODES.has(code) ? (code as SpaceFolderDiagnosticCode) : 'UNKNOWN';

const failure = (at: FolderFlowStep | 'command' | 'file', code: string) => ({
  tool: 'team' as const,
  error_code: closed(code),
  error_stage: 'library' as const,
  error_fingerprint: `space_folder:${at}:${closed(code)}`
});

function track(event: AnalyticsEventName, properties: AnalyticsProperties) {
  try {
    analytics.track(event, { feature_identifier: 'space_folder', ...properties });
  } catch {
    /* Diagnostics never stand in the way of the folder. */
  }
}

/** Closed steps, codes and counts only: never the name of a file, a folder or a space. */
export function beginFolderFlow(step: FolderFlowStep, files?: number) {
  const ids = { flow_id: crypto.randomUUID(), attempt_id: crypto.randomUUID() };
  const ownsActor = captureAnalyticsActor(analytics);
  const start = performance.now();
  const passed = new Set<FolderFlowStage>();
  let ended = false;
  const emit = (
    event: AnalyticsEventName,
    stage: FolderFlowStage | null,
    more: AnalyticsProperties = {}
  ) => {
    if (!ownsActor()) return;
    track(event, {
      ...ids,
      flow_step: `space_folder_${step}`,
      ...(stage ? { action_identifier: stage } : {}),
      ...(files === undefined ? {} : { file_count: files }),
      duration_ms: Math.max(0, Math.round(performance.now() - start)),
      ...more
    });
  };
  emit('operation_started', 'requested');
  return {
    /** Each stage is told once: the program repeats its state as long as it lasts. */
    stage(stage: FolderFlowStage) {
      if (ended || passed.has(stage)) return;
      passed.add(stage);
      emit('operation_stage_completed', stage);
    },
    complete(stage: FolderFlowStage) {
      if (ended) return;
      ended = true;
      emit('operation_completed', stage, { outcome: 'success' });
    },
    fail(code: string) {
      if (ended) return;
      ended = true;
      emit('operation_failed', null, { outcome: 'failure', ...failure(step, code) });
    },
    cancel(stage: FolderFlowStage | null = null) {
      if (ended) return;
      ended = true;
      emit('operation_cancelled', stage, { outcome: 'cancelled' });
    }
  };
}
export type FolderFlow = ReturnType<typeof beginFolderFlow>;

/** A command the program did not take. */
export function reportFolderCommand(action: string, code: string) {
  track('error_occurred', {
    flow_step: 'space_folder_command',
    action_identifier: action.replaceAll('-', '_'),
    outcome: 'failure',
    ...failure('command', code)
  });
}

/** A file with its problem is told once in the life of the page, however often its state comes. */
const told = new Set<string>();

export function reportFolderProblems({ team, files }: SpaceFolder) {
  const fresh = new Map<SpaceFolderDiagnosticCode, number>();
  for (const { id, problem } of files) {
    if (!problem) continue;
    const key = `${team}:${id}:${problem}`;
    if (told.has(key)) continue;
    told.add(key);
    fresh.set(closed(problem), (fresh.get(closed(problem)) ?? 0) + 1);
  }
  for (const [code, count] of fresh)
    track('error_occurred', {
      flow_step: 'space_folder_file',
      outcome: 'failure',
      file_count: count,
      ...failure('file', code)
    });
}
