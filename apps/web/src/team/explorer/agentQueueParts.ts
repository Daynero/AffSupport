import { spaceStorageApi } from '../../api/space-storage';
import { teamApi } from '../../api/team';
import type { useToasts } from '../../components/toast';
import type { useI18n } from '../../i18n';
import { DELETION_EFFECT_WAIT_MS } from '../deletionAnswer';
import { announceTaskAttachmentsChanged } from '../tasks/taskAttachmentEvents';
import type { CutOffRun } from '../processing/interrupted-run';
import type { AgentQueue } from './useAgentQueue';

/**
 * The agent queue's pure parts: where a file stands, the closing toast's words, the progress
 * bar's arithmetic, and the hand-off of a result to its task. Split out of `useAgentQueue.ts`
 * (the explorer keeps each file under 800 lines); that module re-exports every name here.
 */

export type AgentQueueItem = {
  id: string;
  name: string;
  folderId: string | null;
  /**
   * `restitch` is the space's re-stitch run with `unstitch`: the trim a drop asks about (070),
   * with `versionOf` on storage backends that support versions.
   */
  tool: 'transcription' | 'compressor' | 'restitch' | 'download';
  outputName: string;
  /** Overwrite-the-original: upload as a new version of this material. */
  versionOf?: string;
  /**
   * 013 (B5): compress on the agent and save to a folder on this computer — no team
   * operation, nothing written to the space. `folder` null asks the app's picker once; the
   * rest of the batch follows the answer.
   */
  local?: { embed: boolean; suffix: string; folder?: string | null };
  /**
   * 073: a plain download from the selection — the agent saves the file into
   * The first job opens the destination picker; later jobs keep that batch's chosen directory.
   */
  deliver?: {
    batch: { destination: string | null };
    folders?: string[];
    metadata: 'clean' | 'original';
  };
  /**
   * The task this run was started from (024, FR-078). What it writes is put on
   * that task when it finishes, so a performer never has to go and find the
   * transcript they just asked for.
   */
  attachTo?: { taskId: string };
  /**
   * 012 (T007): a re-transcribe. Skips the reuse of another video's identical transcript,
   * because the person asked for a new one.
   */
  fresh?: boolean;
  /**
   * Overwrite where the storage keeps no versions (an R2 space): once the result is in, this
   * original goes to the trash, where it can be restored, and the result takes its name.
   */
  replaces?: string;
  /** Soty's end cut this file off once: the queue is doing it a second, last time. */
  repeats?: CutOffRun | null;
  options?: Record<string, unknown>;
};

/**
 * Was this the person stopping the work, rather than the work going wrong?
 *
 * The agent answers a cancelled run with the same shape as a failed one — a machine code on a
 * rejected promise — so the only thing separating "I pressed stop" from "it broke" is which
 * code it is.
 */
export function deliberateStop(cause: unknown): boolean {
  const code = cause instanceof Error ? cause.message : String(cause);
  return code === 'PROCESS_CANCELED' || code === 'DOWNLOAD_CANCELED' || code === 'PREVIEW_CANCELED';
}

/**
 * How long a delivered download may stay silent before it counts as lost. The app answers one
 * request when the file is saved and reports progress as it goes — but first it asks where to
 * save, in a window of its own, and says nothing while it waits. A person choosing a folder is
 * silent too, so the limit is minutes, not seconds: long enough to pick a folder without being
 * cut off, short enough that a window nobody sees does not keep the file "in progress" for good.
 */
export const DOWNLOAD_STALL_MS = 5 * 60_000;

/**
 * Rejects with `DOWNLOAD_STALLED` once `lastSignal` has not moved for `ms`. Race it against the
 * request; call `stop` when the request settles. `lastSignal` is a clock reading the caller
 * refreshes whenever the app says anything about the run. A hidden tab hears nothing of a file that
 * is coming along well, so the app is asked (`working`) before it is given up on; when it cannot
 * be asked, a minute more.
 */
export function watchStall(
  lastSignal: { current: number },
  ms: number = DOWNLOAD_STALL_MS,
  tick: number = 1000,
  working: () => Promise<boolean> = async () => false
): { stalled: Promise<never>; stop: () => void } {
  let timer: ReturnType<typeof setInterval> | null = null;
  let asking = false;
  const stalled = new Promise<never>((_, reject) => {
    timer = setInterval(() => {
      const heard = lastSignal.current;
      if (asking || Date.now() - heard < ms) return;
      asking = true;
      void working()
        .catch(() => (Date.now() - heard < ms + 60_000 ? null : false))
        .then(answer => {
          asking = false;
          if (answer) lastSignal.current = Date.now();
          if (answer !== false || lastSignal.current !== heard) return;
          if (timer) clearInterval(timer);
          reject(new Error('DOWNLOAD_STALLED'));
        });
    }, tick);
  });
  // The caller may stop the watch without ever racing it to the end.
  stalled.catch(() => undefined);
  return {
    stalled,
    stop: () => {
      if (timer) clearInterval(timer);
    }
  };
}

/**
 * The file in hand waits for a Soty that is away as the files behind it do, while the page is
 * still in the space. The silence is not the picker's, so the watch above starts over.
 */
export function waitsForSoty(
  here: { current: boolean },
  lastSignal: { current: number }
): () => boolean {
  return () => {
    lastSignal.current = Date.now();
    return here.current;
  };
}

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

/** `catalog`: a catalog uses the original; `unread`: nobody could say whether one does. */
export type OriginalsPlace = 'taken' | 'catalog' | 'unread';

/** A queue does not stand behind this read for longer than a person would. */
async function catalogsAllow(teamId: string, original: string): Promise<OriginalsPlace> {
  let timer: number | undefined;
  try {
    const effect = await Promise.race([
      spaceStorageApi.deletionEffect(teamId, [original]),
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error('TIMEOUT')), DELETION_EFFECT_WAIT_MS);
      })
    ]);
    return effect.leaving.length + effect.standing.length > 0 ? 'catalog' : 'taken';
  } catch {
    return 'unread';
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * The original goes to the trash, where it can be restored, and the result takes its name. A video
 * a catalog uses stays as it is (as under the compressor, 2026-12-08): the trash would take the
 * catalog with it. One that could not be checked stays too.
 */
export async function takeOriginalsPlace(
  teamId: string,
  original: string,
  materialId: string,
  name: string
): Promise<OriginalsPlace> {
  const allowed = await catalogsAllow(teamId, original);
  if (allowed !== 'taken') return allowed;
  await teamApi.trashMaterial({
    teamId,
    materialId: original,
    idempotencyKey: crypto.randomUUID()
  });
  await teamApi
    .renameMaterial({
      teamId,
      materialId,
      newName: name,
      conflictMode: 'cancel',
      idempotencyKey: crypto.randomUUID()
    })
    .catch(() => undefined);
  return 'taken';
}

/**
 * What became of the original once the run made its result: the words to say when it stayed as it
 * was and the result lies beside it, or null. `replaces` puts the result in its place (a space
 * with no versions); a video a live catalog needs is not overwritten either way — the space kept a
 * compression beside it as a copy (20261231400000).
 */
export async function settleOriginal(
  teamId: string,
  item: AgentQueueItem,
  materialId: string | null | undefined
): Promise<
  | 'teamUnstitchKeptBesideCatalog'
  | 'teamUnstitchKeptUnchecked'
  | 'teamCompressKeptBesideCatalog'
  | null
> {
  if (!materialId) return null;
  if (item.replaces) {
    const place = await takeOriginalsPlace(teamId, item.replaces, materialId, item.name);
    if (place === 'taken') return null;
    return place === 'catalog' ? 'teamUnstitchKeptBesideCatalog' : 'teamUnstitchKeptUnchecked';
  }
  return item.versionOf && materialId !== item.versionOf ? 'teamCompressKeptBesideCatalog' : null;
}
