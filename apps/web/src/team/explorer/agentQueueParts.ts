import { teamApi } from '../../api/team';
import type { useToasts } from '../../components/toast';
import type { useI18n } from '../../i18n';
import { announceTaskAttachmentsChanged } from '../tasks/taskAttachmentEvents';
import type { AgentQueue, AgentQueueItem } from './useAgentQueue';

/**
 * The agent queue's pure parts: where a file stands, the closing toast's words, the progress
 * bar's arithmetic, and the hand-off of a result to its task. Split out of `useAgentQueue.ts`
 * (the explorer keeps each file under 800 lines); that module re-exports every name here.
 */

/** Where one file stands in the queue for one tool: running, waiting (1 = next), or not in it. */
export type AgentQueueFileState =
  { state: 'running'; progress: number } | { state: 'queued'; position: number };

export function agentQueueStateOf(
  queue: Pick<AgentQueue, 'active' | 'queued' | 'activeProgress'>,
  id: string,
  tool: AgentQueueItem['tool']
): AgentQueueFileState | null {
  if (queue.active?.id === id && queue.active.tool === tool)
    return { state: 'running', progress: queue.activeProgress };
  // The running job stays the head of `queued` until it settles; it is not a place in line.
  const waiting = queue.queued.filter(
    item => !(queue.active && item.id === queue.active.id && item.tool === queue.active.tool)
  );
  const index = waiting.findIndex(item => item.id === id && item.tool === tool);
  return index < 0 ? null : { state: 'queued', position: index + 1 };
}

/** The closing toast's words, named after what the run actually carried. */
export function queueDoneMessages(tools: ReadonlySet<AgentQueueItem['tool']>) {
  if (tools.size === 1 && tools.has('compressor'))
    return ['teamCompressQueueDone', 'teamCompressQueueDoneSome'] as const;
  if (tools.size === 1 && tools.has('transcription'))
    return ['teamTranscribeQueueDone', 'teamTranscribeQueueDoneSome'] as const;
  if (tools.size === 1 && tools.has('restitch'))
    return ['teamTrimQueueDone', 'teamTrimQueueDoneSome'] as const;
  if (tools.size === 1 && tools.has('download'))
    return ['teamDownloadQueueDone', 'teamDownloadQueueDoneSome'] as const;
  return ['teamProcessQueueDone', 'teamProcessQueueDoneSome'] as const;
}

/**
 * One bar for a local compression's three waits (013 B5).
 *
 * The app reports each stage from zero — the download, then the encode, then the copy into
 * the folder — and a bar that runs to the end and starts over twice reads as the work being
 * redone. The encode is most of the wait, so it gets most of the bar.
 */
/** A plain download (073) is one transfer and a short save: the transfer is the bar. */
export function localDownloadProgress(stage: string, progress: number): number {
  const share = Math.max(0, Math.min(100, progress)) / 100;
  if (stage === 'downloading') return Math.round(share * 95);
  if (stage === 'finalizing' || stage === 'completed') return Math.max(95, Math.round(progress));
  return 0;
}

export function localCompressProgress(stage: string, progress: number): number {
  const share = Math.max(0, Math.min(100, progress)) / 100;
  if (stage === 'downloading') return Math.round(share * 15);
  if (stage === 'processing') return Math.round(15 + share * 80);
  if (stage === 'finalizing' || stage === 'completed') return Math.max(95, Math.round(progress));
  return 0;
}

/**
 * Puts what a run made onto the task it was started from (024, FR-078).
 *
 * Quiet about everything that is not news: a result already on the task (a
 * reload during finalize attaches twice), and a task that is gone — nobody is
 * looking at it, and the file is still where it was written. The one sentence
 * worth saying is that it arrived, with the way to take it off again.
 */
export async function attachResultToTask({
  teamId,
  taskId,
  materialId,
  name,
  push,
  t
}: {
  teamId: string;
  taskId: string;
  materialId: string;
  name: string;
  push: ReturnType<typeof useToasts>['push'];
  t: ReturnType<typeof useI18n>['t'];
}): Promise<void> {
  try {
    const result = await teamApi.attachTaskMaterials({ teamId, taskId, materialIds: [materialId] });
    if (!result.attached.includes(materialId)) return;
  } catch {
    return;
  }
  announceTaskAttachmentsChanged(taskId);
  push({
    tone: 'success',
    text: t('teamTaskResultAttached', { name }),
    action: {
      label: t('teamTaskResultTakeOff'),
      run: async () => {
        await teamApi.detachTaskMaterial(teamId, taskId, materialId).catch(() => undefined);
        announceTaskAttachmentsChanged(taskId);
      }
    }
  });
}
