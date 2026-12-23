import { useCallback, useEffect, useRef } from 'react';
import { TeamApiError } from '../../api/team';
import { isLinkBreak } from '../../api/over-link';
import { PROCESS_INTERRUPTED } from '@video-compressor/shared';
import { useToasts, type ToastInput } from '../../components/toast';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
import type { AgentQueueItem } from './agentQueueParts';

/** The app's stages after the work itself is done: the result is on its way to Drive. */
const SAVING_STAGES = new Set(['uploading', 'finalizing']);

/** Lost with Soty rather than refused by it: the same file may well come out the next time. */
function lostWithSoty(cause: unknown): boolean {
  return isLinkBreak(cause) || (cause instanceof Error && cause.message === PROCESS_INTERRUPTED);
}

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
  if (lostWithSoty(cause))
    return t(isLinkBreak(cause) ? 'teamQueueLinkLostFile' : 'teamQueueCutOffFile', {
      name: item.name
    });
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

/**
 * The words above as a toast. A file lost with Soty was lost while nobody was looking: that one
 * stays until it is closed, and offers to do the file again.
 */
function queueFailureToast(
  item: AgentQueueItem,
  cause: unknown,
  lastStage: string | undefined,
  t: ReturnType<typeof useI18n>['t'],
  again: () => void
): ToastInput {
  return {
    tone: 'error',
    text: queueFailureText(item, cause, lastStage, t),
    ...(lostWithSoty(cause) && {
      sticky: true,
      action: { label: t('catalogVideosRunAgain'), run: again }
    })
  };
}

/**
 * Tells of each file that did not come out. The queue ends with its space, so the offer to do a
 * file again is taken back then: the words stay, a button that starts nothing does not.
 */
export function useQueueFailures(again: (item: AgentQueueItem) => void) {
  const { push, update } = useToasts();
  const { t } = useI18n();
  const offers = useRef<number[]>([]);
  const latest = useRef(again);
  latest.current = again;
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
      for (const id of offers.current) update(id, { action: undefined });
    };
  }, [update]);
  return useCallback(
    (item: AgentQueueItem, cause: unknown, lastStage: string | undefined) => {
      const toast = queueFailureToast(item, cause, lastStage, t, () => latest.current(item));
      // A file may be given up on after the space was left: words only, from the start.
      if (!open.current) delete toast.action;
      const id = push(toast);
      if (toast.action) offers.current.push(id);
    },
    [push, t]
  );
}
