import { TeamApiError } from '../../api/team';
import type { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
import type { AgentQueueItem } from './agentQueueParts';

/** The app's stages after the work itself is done: the result is on its way to Drive. */
const SAVING_STAGES = new Set(['uploading', 'finalizing']);

/**
 * What the queue says about a file that did not come out, named for what it was trying to do:
 * "this file could not be processed" says nothing a person can act on. Split out of
 * `useAgentQueue.ts` (the explorer keeps each file under 800 lines).
 */
export function queueFailureText(
  item: AgentQueueItem,
  cause: unknown,
  /** The app's last stage of this run, when it was a run in the space. */
  lastStage: string | undefined,
  t: ReturnType<typeof useI18n>['t']
): string {
  /* A trim that did not happen leaves the upload as it was, whatever the reason — most often
     a video with no stitching to cut — and that is what the person needs to know. */
  if (item.tool === 'restitch') return t('teamTrimFailedFile', { name: item.name });
  if (cause instanceof Error && cause.message === 'PROCESS_FAILED') {
    /* Production 2026-11-26: the text was made and the network dropped on the way to Drive;
       "the video may have no speech" sent the person looking at the wrong thing. */
    if (lastStage && SAVING_STAGES.has(lastStage))
      return t('teamProcessSaveFailedFile', { name: item.name });
    return item.tool === 'compressor'
      ? t('teamErrorProcessFailed')
      : t('teamTranscribeFailedFile', { name: item.name });
  }
  if (
    item.tool === 'transcription' &&
    cause instanceof TeamApiError &&
    cause.code === 'NAME_CONFLICT'
  )
    return t('teamTranscribeStillRunning', { name: item.name });
  return teamErrorMessageFor(cause, t);
}
