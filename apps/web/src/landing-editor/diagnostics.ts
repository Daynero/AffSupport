import { analytics } from '../analytics/service';
import { captureAnalyticsActor } from '../analytics/actorScope';
import { trackToolError, type ToolErrorStage } from '../analytics/errors';

/** One attempt at a step of the landing editor (031, 097). */
export type EditorAction =
  'open' | 'analyze' | 'translate' | 'forms' | 'pictures' | 'media' | 'export';

const STAGE: Record<EditorAction, ToolErrorStage<'landing-editor'>> = {
  open: 'open',
  analyze: 'process',
  forms: 'process',
  pictures: 'process',
  translate: 'translate',
  media: 'upload',
  export: 'package'
};

export interface EditorAttempt {
  /** `count`: parts, languages or files of the attempt; never what is in them. */
  done: (count?: number) => void;
  canceled: () => void;
  failed: (error: unknown) => void;
}

/** Edits are saved all the time, so only a save that failed is said. */
export function reportSaveFailure(code: string, flow: string): void {
  trackToolError({ tool: 'landing-editor', stage: 'save', code, flowId: flow });
}

/**
 * Says that the step began and how it ended. Only the step, its time and a closed code: no text of
 * the landing, no name of a file and no path ever comes here.
 */
export function editorAttempt(action: EditorAction, parent: string): EditorAttempt {
  const owns = captureAnalyticsActor(analytics);
  const id = crypto.randomUUID() as string;
  const start = Date.now();
  let ended = false;
  const log = (
    event: 'operation_started' | 'operation_completed' | 'operation_failed' | 'operation_cancelled',
    count?: number
  ) => {
    if (ended || !owns()) return false;
    ended = event !== 'operation_started';
    try {
      analytics.track(event, {
        tool_identifier: 'landing-editor',
        flow_step: `landing_editor_${action}`,
        flow_id: id,
        parent_flow_id: parent,
        attempt_id: id,
        duration_ms: Math.max(0, Date.now() - start),
        ...(count === undefined ? {} : { item_count: count })
      });
    } catch {
      /* Watching the work must never interrupt it. */
    }
    return true;
  };
  log('operation_started');
  return {
    done: count => void log('operation_completed', count),
    canceled: () => void log('operation_cancelled'),
    failed: error => {
      if (!log('operation_failed')) return;
      try {
        trackToolError({
          tool: 'landing-editor',
          stage: STAGE[action],
          code: error,
          flowId: id,
          attemptId: id
        });
      } catch {
        /* As above. */
      }
    }
  };
}
