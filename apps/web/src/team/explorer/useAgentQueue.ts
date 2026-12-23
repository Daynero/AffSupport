import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { teamApi } from '../../api/team';
import { cancelUntilHeard } from './cancel-until-heard';
import { queueFailureText } from './queueFailure';
import {
  cancelTeamAgentProcess,
  cancelTeamDownload,
  pauseTeamAgentProcess,
  startTeamAgentProcess,
  toolEventUrl
} from '../../api/client';
import { useAgentEventStream } from '../../api/useAgentEventStream';
import { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { useOptionalAgent } from '../../AgentContext';
import { downloadOverLink, linkBeforeNext, runOverLink } from '../processing/agent-run';
import {
  anotherSoty,
  repeatOf,
  settleCutOff,
  settleLocalCutOff,
  type CutOffRun
} from '../processing/interrupted-run';
import { useTeamOperation } from '../processing/useTeamOperation';
import type { MaterialActionsClient } from '../catalog/useMaterialActions';
import { rememberLocalFolder } from './compressPlan';
import { carryTranscriptAfterProcess, reuseTranscriptFor } from '../materials/tail';
import { analytics, startTeamWorkflow, completeTeamWorkflow } from '../../analytics/service';
import {
  RESTITCH_CONTRACT_VERSION,
  type TeamAnalyticsOutcome,
  type TeamAnalyticsStage
} from '@video-compressor/shared';
import { trackToolError } from '../../analytics/errors';
export {
  agentQueueStateOf,
  attachResultToTask,
  localCompressProgress,
  localDownloadProgress,
  queueDoneMessages,
  type AgentQueueFileState,
  type AgentQueueItem
} from './agentQueueParts';
import {
  attachResultToTask,
  deliberateStop,
  takeOriginalsPlace,
  watchStall,
  localCompressProgress,
  localDownloadProgress,
  queueDoneMessages,
  type AgentQueueItem
} from './agentQueueParts';

/**
 * The explorer's one queue for work that runs on the local app (024, FR-095).
 *
 * Transcribing a video and compressing one are the same shape of job — pick
 * files, send them to Soty one at a time, watch the corner panel — and they
 * were 250 lines in the middle of `ExplorerShell`, tangled with the upload
 * zone, the clipboard, the tag writer, the keyboard handler and the view
 * state. Nothing about a queue needs to know what a folder row looks like.
 *
 * Moved whole rather than rewritten: every comment below is the one that was
 * there, because each of them records something that was learned the hard way
 * — a pause that has nothing to hold yet, a transcript that collects a
 * parenthesis every time it is remade, a failure that leaves an operation
 * running forever and refuses the next attempt at the same file.
 */

export interface AgentQueue {
  /** Add jobs, skipping anything already queued or running. */
  enqueue: (items: AgentQueueItem[]) => void;
  /** The convenience the explorer's Transcribe uses. */
  enqueueTranscriptions: (
    items: {
      id: string;
      name: string;
      folderId: string | null;
      attachTo?: { taskId: string };
      fresh?: boolean;
    }[]
  ) => void;
  active: ActiveAgentQueueItem | null;
  queued: readonly AgentQueueItem[];
  done: number;
  total: number;
  paused: boolean;
  /** Whether the local app actually suspended the file in flight. */
  held: boolean;
  pause: (paused: boolean) => void;
  /** Drop what is queued; `all` takes the running file with it. */
  clearQueued: (all: boolean) => void;
  stopNow: () => Promise<void>;
  /** 0–100 for the file in flight, from whichever source is further along. */
  activeProgress: number;
  /**
   * The job this queue finished last, whatever its outcome. `seq` grows with every finish, so a
   * surface showing that file's result knows to read it again (2026-12-05: the details pane kept
   * offering «Transcribe» for a video whose transcript had been made a minute before).
   */
  finished: { id: string; tool: AgentQueueItem['tool']; ok: boolean; seq: number } | null;
}

interface TeamOperationsEvent {
  type: 'team:operations';
  operations: Array<{ operationId: string; stage: string; progress: number }>;
}

type ActiveAgentQueueItem = AgentQueueItem & {
  operationId: string | null;
  /** The app's own id for a local run (B5), which is what stops it. */
  localOperationId?: string;
};

export function useAgentQueue({
  teamId,
  actionsClient,
  onChanged
}: {
  teamId: string;
  actionsClient: Pick<MaterialActionsClient, 'renameMaterial'>;
  /** Called after each job, so the folder listing picks up what appeared. */
  onChanged: () => void;
}): AgentQueue {
  const { t } = useI18n();
  const { push } = useToasts();
  const agentCtx = useOptionalAgent();
  const changed = onChanged;
  const [tQueue, setTQueue] = useState<AgentQueueItem[]>([]);
  const [tActive, setTActive] = useState<ActiveAgentQueueItem | null>(null);
  const [tDone, setTDone] = useState(0);
  /** How many of them did not come out (024): a failure is not a transcript. */
  const [tFailed, setTFailed] = useState(0);
  /** Stopped on purpose (B5): neither made nor failed, so neither toast counts them. */
  const [tStopped, setTStopped] = useState(0);
  const [tTotal, setTTotal] = useState(0);
  const [tFinished, setTFinished] = useState<AgentQueue['finished']>(null);
  // The batch is held: nothing new starts, and the file already in flight is
  // suspended too when the local app can do that (`tHeld`). Both are needed —
  // a pause that leaves the machine at full load for the next twenty minutes
  // is not the pause anyone pressed.
  const [tPaused, setTPaused] = useState(false);
  const [tHeld, setTHeld] = useState(false);
  /** The operation this browser has already asked the local app to hold. */
  const heldAsked = useRef<string | null>(null);
  // Stop can arrive before the cloud receipt (and therefore an operation id).
  // Keep that intent with this execution, rather than only clearing its queue.
  const activeRun = useRef<{
    stopped: boolean;
    operationId: string | null;
    localOperationId: string | null;
    /** Ends the run's wait for a Soty that is away. */
    wait: AbortController;
  } | null>(null);
  // Read by the running job, which outlives the render that started it.
  const agentRef = useRef(agentCtx);
  agentRef.current = agentCtx;
  /** Whether this batch has had Soty: a link it lost is waited for, one it never had is not. */
  const hadLink = useRef(false);
  /** Left with the space: nobody would tell this queue that Soty is back. */
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  /** Which tools this run carried, so its closing toast names what was done. */
  const runTools = useRef(new Set<AgentQueueItem['tool']>());
  /** The app's last stage of each space run, so a failure can say where it happened. */
  const agentStage = useRef(new Map<string, string>());
  /**
   * Where this batch's local compressions go (B5), once the first one has landed: the
   * picker is asked once per batch, and the file manager is shown once, not per file.
   */
  const localBatch = useRef<{ folder: string | null; revealed: boolean }>({
    folder: null,
    revealed: false
  });
  /** When the app last said anything about the download being run (a clock reading). */
  const downloadSignal = useRef(0);
  const queueRef = useRef(tQueue);
  queueRef.current = tQueue;

  const enqueueJobs = (items: AgentQueueItem[]) => {
    const known = new Set(
      [...tQueue, ...(tActive ? [tActive] : [])].map(item => `${item.tool}:${item.id}`)
    );
    const fresh = items.filter(item => !known.has(`${item.tool}:${item.id}`));
    if (fresh.length === 0) return;
    for (const item of fresh) runTools.current.add(item.tool);
    setTQueue(current => [...current, ...fresh]);
    setTTotal(current => current + fresh.length);
    if (tActive || tQueue.length > 0) {
      push({ tone: 'success', text: t('teamTranscribeQueueAdded', { count: fresh.length }) });
    }
  };

  const enqueueTranscriptions = (
    items: {
      id: string;
      name: string;
      folderId: string | null;
      attachTo?: { taskId: string };
      fresh?: boolean;
    }[]
  ) =>
    enqueueJobs(
      items.map(item => ({
        ...item,
        tool: 'transcription' as const,
        outputName: `${item.name.replace(/\.[^.]+$/u, '')}.txt`
      }))
    );

  // Takes the next queued video whenever nothing is running.
  useEffect(() => {
    if (tActive || tQueue.length === 0 || tPaused) return;
    const next = tQueue[0];
    if (agentCtx?.teamWorkspaceAvailability === 'ready') hadLink.current = true;
    const run = {
      wait: new AbortController(),
      stopped: false,
      operationId: null as string | null,
      localOperationId: null as string | null
    };
    activeRun.current = run;
    const checkStopped = () => {
      if (run.stopped) throw new Error('PROCESS_CANCELED');
    };
    /* Taken as the active file even while Soty is away, so there is something to stop; nothing
       is opened for it until the link is back, and the files behind it keep their turn. */
    let handedAt = 0;
    const linkBack = async () => {
      const away = () =>
        hadLink.current && agentRef.current?.teamWorkspaceAvailability === 'disconnected';
      if (away()) await linkBeforeNext(() => mounted.current && away(), run.wait.signal);
      await anotherSoty(next.repeats, () => mounted.current, run.wait.signal);
      if (!mounted.current) throw new Error('PROCESS_CANCELED');
      handedAt = Date.now();
    };
    setTActive({ ...next, operationId: null });
    const dropRest = (same: (job: AgentQueueItem) => boolean) => {
      const dropped = queueRef.current.slice(1).filter(same).length;
      setTQueue(current => current.filter((job, index) => index === 0 || !same(job)));
      setTTotal(current => current - dropped);
    };
    // What a transcript copy needs (012): the copy itself, and the rename this queue already uses.
    const tailClient = {
      copyMaterial: (input: Parameters<typeof teamApi.copyMaterial>[0]) =>
        teamApi.copyMaterial(input),
      renameMaterial: actionsClient.renameMaterial
    };
    void (async () => {
      let started: string | null = null;
      // The trim is the stitcher's work, and analytics knows it by that name.
      // A plain download (073) is no operation in the space, so it never names a tool.
      const analyticsTool =
        next.tool === 'restitch' ? 'stitcher' : next.tool === 'download' ? undefined : next.tool;
      const workflow = startTeamWorkflow({
        category: next.tool === 'transcription' || next.tool === 'download' ? 'other' : 'video',
        stage: 'downloading'
      });
      let outcome: TeamAnalyticsOutcome = 'success';
      let repeats: CutOffRun | null = null;
      let stage: TeamAnalyticsStage = 'downloading';
      try {
        await linkBack();
        if (next.deliver) {
          // 073: the selection's download — the original fetched by the app, cleaned unless the
          // person chose metadata, saved beside the rest of the batch.
          const grant = await teamApi.requestDownload(teamId, next.id, 'agent');
          checkStopped();
          if (grant.kind !== 'agent') throw new Error('AGENT_UPDATE_REQUIRED');
          const localOperationId = crypto.randomUUID();
          run.localOperationId = localOperationId;
          setTActive(current =>
            current && current.id === next.id ? { ...current, localOperationId } : current
          );
          const batch = next.deliver.batch;
          // The app answers once, at the end. A request it never answers — a folder picker
          // nobody sees, a closed app — would keep this file "in progress" for good, so silence
          // from the app for too long ends the run as a failure and closes its picker.
          downloadSignal.current = Date.now();
          const watch = watchStall(downloadSignal);
          let saved: Awaited<ReturnType<typeof downloadOverLink>>;
          try {
            saved = await Promise.race([
              downloadOverLink(
                {
                  operationId: localOperationId,
                  transferUrl: grant.transferUrl,
                  transferGrant: grant.grant,
                  fileName: grant.fileName ?? next.name,
                  destination: batch.destination,
                  ...(next.deliver.folders ? { folders: next.deliver.folders } : {}),
                  metadata: next.deliver.metadata,
                  reveal: !batch.destination,
                  retryOf: next.repeats?.operationId ?? null
                },
                { signal: run.wait.signal }
              ).catch(cause => settleLocalCutOff(cause, localOperationId)),
              watch.stalled
            ]);
          } catch (cause) {
            if (cause instanceof Error && cause.message === 'DOWNLOAD_STALLED') {
              // The race is over but the request's follow-up is not: it must not ask again.
              run.wait.abort(cause);
              await cancelTeamDownload(localOperationId).catch(() => false);
            }
            throw cause;
          } finally {
            watch.stop();
          }
          if (saved.destination) batch.destination = saved.destination;
          return;
        }
        if (next.local) {
          // 013 (B5): no team operation — the agent downloads the source,
          // compresses it locally and saves into a folder on this computer.
          const grant = await teamApi.requestDownload(teamId, next.id, 'agent');
          checkStopped();
          if (grant.kind !== 'agent') throw new Error('AGENT_UPDATE_REQUIRED');
          const localOperationId = crypto.randomUUID();
          run.localOperationId = localOperationId;
          setTActive(current =>
            current && current.id === next.id ? { ...current, localOperationId } : current
          );
          const batch = localBatch.current;
          const saved = await downloadOverLink(
            {
              operationId: localOperationId,
              transferUrl: grant.transferUrl,
              transferGrant: grant.grant,
              fileName: next.name,
              destination: batch.folder ?? next.local.folder ?? null,
              compress: { embed: next.local.embed, suffix: next.local.suffix },
              reveal: !batch.revealed,
              retryOf: next.repeats?.operationId ?? null
            },
            { signal: run.wait.signal }
          ).catch(cause => settleLocalCutOff(cause, localOperationId));
          batch.revealed = true;
          if (saved.destination) {
            batch.folder = saved.destination;
            rememberLocalFolder(teamId, saved.destination);
          }
          push({ tone: 'success', text: t('teamCompressLocalSaved', { name: saved.fileName }) });
          return;
        }
        // 012 (FR-T2): the same audio was already transcribed in this space — copy that text
        // instead of a whisper run. A re-transcribe (`fresh`) always runs.
        if (next.tool === 'transcription' && !next.fresh) {
          const reused = await reuseTranscriptFor({
            teamId,
            video: { id: next.id, name: next.name },
            destinationFolderId: next.folderId,
            client: tailClient
          });
          if (reused) {
            if (next.attachTo) {
              await attachResultToTask({
                teamId,
                taskId: next.attachTo.taskId,
                materialId: reused,
                name: next.outputName,
                push,
                t
              });
            }
            push({ tone: 'success', text: t('teamTranscriptReused', { name: next.name }) });
            return;
          }
        }
        checkStopped();
        // Only the download branch above runs a `download`; nothing else may reach the space.
        if (next.tool === 'download') throw new Error('INVALID_INPUT');
        // The computer does this work (077). With no Soty there is nobody to hand it to, and
        // an operation opened on the server for nobody stays there as a failure: the check
        // comes before the server is told anything. Every door into this queue is locked
        // while Soty is away; this is for the press that got through anyway.
        await linkBack();
        const agent = agentRef.current;
        if (agent && agent.teamWorkspaceAvailability !== 'ready') {
          throw new Error(
            agent.teamWorkspaceAvailability === 'too_old'
              ? 'AGENT_UPDATE_REQUIRED'
              : 'AGENT_REQUIRED'
          );
        }
        const result = await teamApi.startProcess({
          teamId,
          materialId: next.id,
          toolId: next.tool,
          optionsSummary: next.options ?? {},
          // The server's optionalDestination treats null as the space root; the
          // client type predates that and still says string.
          destinationFolderId: (next.folderId ?? null) as unknown as string,
          outputName: next.outputName,
          ...(next.versionOf ? { versionOfMaterialId: next.versionOf } : {}),
          conflictMode: 'keep_both',
          idempotencyKey: crypto.randomUUID(),
          agentContractVersion: 1,
          // The re-stitch speaks its own contract, as the catalog's runs of it do.
          toolContractVersion:
            next.tool === 'restitch'
              ? RESTITCH_CONTRACT_VERSION
              : (agent?.toolContracts?.[next.tool] ?? 0)
        });
        started = result.operationId;
        run.operationId = result.operationId;
        analytics.track('operation_started', {
          tool_identifier: analyticsTool,
          run_id: started,
          workflow_id: workflow.workflowId
        });
        checkStopped();
        setTActive(current =>
          current && current.id === next.id
            ? { ...current, operationId: result.operationId }
            : current
        );
        stage = 'processing';
        const request: Parameters<typeof startTeamAgentProcess>[0] = {
          operationId: result.operationId,
          toolId: next.tool,
          options: next.options ?? {},
          sourceGrant: result.sourceGrant,
          finalizeGrant: result.finalizeGrant,
          retryOf: next.repeats?.operationId ?? null
        };
        const finished = await runOverLink({
          teamId,
          operationId: result.operationId,
          signal: run.wait.signal,
          send: () => startTeamAgentProcess(request)
        }).catch(cause => settleCutOff(cause, teamId, result.operationId, run.wait.signal));
        stage = 'finalizing';
        /*
         * A transcript is named after its video, including the second time.
         *
         * A repeat is written while the transcript it replaces is still there,
         * so the name it asked for is taken and the conflict rule hands it
         * "16-tail (2).txt". The old one is retired during that same finalize —
         * which frees the name — and the file keeps the parenthesis forever,
         * one more each time. Asking for the canonical name here costs one call
         * and is refused (never duplicated) if something live still holds it.
         */
        if (next.attachTo && finished.materialId) {
          await attachResultToTask({
            teamId,
            taskId: next.attachTo.taskId,
            materialId: finished.materialId,
            name: next.outputName,
            push,
            t
          });
        }
        if (next.tool === 'transcription' && finished.materialId) {
          await actionsClient
            .renameMaterial({
              teamId,
              materialId: finished.materialId,
              newName: next.outputName,
              conflictMode: 'cancel',
              idempotencyKey: crypto.randomUUID()
            })
            .catch(() => undefined);
        }
        if (next.replaces && finished.materialId) {
          await takeOriginalsPlace(teamId, next.replaces, finished.materialId, next.name);
        }
        // A video a live catalog needs is not overwritten: the space kept the compression beside
        // it as a copy (20261231400000), and says so here.
        const keptBeside = Boolean(
          next.versionOf && finished.materialId && finished.materialId !== next.versionOf
        );
        if (keptBeside)
          push({ tone: 'info', text: t('teamCompressKeptBesideCatalog', { name: next.name }) });
        // 012 (T010): a compressed copy takes the source's transcript along, named after it.
        // An overwrite keeps the same material, whose companion never left.
        await carryTranscriptAfterProcess({
          teamId,
          toolId: next.tool,
          source: { id: next.id, name: next.name, category: 'video' },
          result: {
            materialId: finished.materialId,
            // The space names a kept copy as the dialog names one: `<stem>_1.mp4` for the
            // source's own name.
            name:
              keptBeside && next.outputName.toLowerCase() === next.name.toLowerCase()
                ? next.outputName.replace(/(\.[^.]+)?$/u, '_1$1')
                : next.outputName
          },
          versionOf: keptBeside ? null : next.versionOf,
          destinationFolderId: next.folderId,
          client: tailClient
        });
      } catch (cause) {
        // Soty ended with the file in its hands: the file keeps its place and is done again.
        repeats = run.stopped ? null : repeatOf(cause, next, handedAt);
        if (repeats) {
          outcome = 'failure';
          return;
        }
        // A run somebody stopped on purpose is not a failure, and saying so in red is how a
        // deliberate act starts looking like a fault. Everything below still happens — the
        // space is told the run is over either way.
        if (run.stopped || deliberateStop(cause)) {
          outcome = 'cancelled';
          setTStopped(current => current + 1);
          // A local run refused at the folder picker (or stopped) takes the rest of its
          // batch with it: each of them would open the same picker again.
          if (next.local || next.deliver)
            dropRest(job =>
              next.deliver ? job.deliver?.batch === next.deliver.batch : Boolean(job.local)
            );
        } else {
          outcome = 'failure';
          // Each of the batch's files would wait for the same silent picker.
          if (next.deliver && cause instanceof Error && cause.message === 'DOWNLOAD_STALLED')
            dropRest(job => job.deliver?.batch === next.deliver?.batch);
          trackToolError({
            tool: 'team',
            stage: 'process',
            workflowId: workflow.workflowId,
            ...(started ? { flowId: started } : {}),
            code: cause instanceof Error ? cause.message : null,
            retryable: false
          });
          push({
            tone: 'error',
            text: queueFailureText(next, cause, agentStage.current.get(started ?? ''), t)
          });
          setTFailed(current => current + 1);
        }
        // Tell the space the run is over. Without this a failed item stays
        // `running` for good: nothing else ever revisits it, it holds its
        // output name reserved, and the next attempt at the same file is
        // refused for a conflict with a run that is not happening. The run
        // often failed because the network did, so one lost call is retried
        // in the background instead of being the end of it.
        const over = started;
        if (over) {
          await cancelUntilHeard(() => teamApi.cancelOperation(teamId, over));
          agentStage.current.delete(over);
        }
      } finally {
        completeTeamWorkflow(workflow, { outcome, retryable: repeats !== null, stage });
        if (started)
          analytics.track(
            outcome === 'success'
              ? 'operation_completed'
              : outcome === 'cancelled'
                ? 'operation_cancelled'
                : 'operation_failed',
            {
              tool_identifier: analyticsTool,
              run_id: started,
              workflow_id: workflow.workflowId,
              outcome
            }
          );
        if (activeRun.current === run) activeRun.current = null;
        if (repeats) {
          // Stop may have emptied the queue meanwhile; then there is nothing to put back.
          setTQueue(current => current.map(job => (job === next ? { ...job, repeats } : job)));
          setTActive(null);
          return;
        }
        setTFinished(current => ({
          id: next.id,
          tool: next.tool,
          ok: outcome === 'success',
          seq: (current?.seq ?? 0) + 1
        }));
        setTDone(current => current + 1);
        setTActive(null);
        // Stop may have removed this job already and a fresh batch may now be
        // waiting. Remove this exact job, never the new batch's first item.
        setTQueue(current => current.filter(item => item !== next));
        changed();
      }
    })();
  }, [
    actionsClient,
    agentCtx?.teamWorkspaceAvailability,
    changed,
    push,
    t,
    tActive,
    tPaused,
    tQueue,
    teamId
  ]);

  // The queue drained: one closing toast, counters reset. A pause dies with the
  // queue it was holding; leaving it set would silently swallow the next batch.
  useEffect(() => {
    if (tActive || tQueue.length > 0 || tTotal === 0) return;
    /*
     * What actually came out of the queue (024). "Transcriptions finished: 1" was said after the
     * only file in the queue had failed, one toast under the red one that said it had — two
     * answers to the same question, and the cheerful one was wrong. A run that failed says
     * nothing here: the error toast has already spoken.
     */
    const made = Math.max(0, tDone - tFailed - tStopped);
    // Compression shares this queue (013); "transcriptions finished" after two
    // compressed videos named work that never happened.
    const done = queueDoneMessages(runTools.current);
    if (made > 0) {
      push({
        tone: 'success',
        text:
          tFailed > 0 ? t(done[1], { count: made, failed: tFailed }) : t(done[0], { count: made })
      });
    }
    runTools.current = new Set();
    hadLink.current = false;
    localBatch.current = { folder: null, revealed: false };
    setTDone(0);
    setTFailed(0);
    setTStopped(0);
    setTTotal(0);
    setTPaused(false);
    setTHeld(false);
  }, [push, t, tActive, tDone, tFailed, tQueue.length, tStopped, tTotal]);

  /**
   * Holds the batch, and the running file with it where that is possible.
   *
   * The local app is asked separately from the queue on purpose: an older build,
   * a transfer rather than an encode, or the moment between two children all
   * answer "nothing held", and the panel then says the current file is finishing
   * rather than claiming a quiet machine it cannot deliver.
   */
  const pauseQueue = useCallback(
    (paused: boolean) => {
      setTPaused(paused);
      const operationId = tActive?.operationId ?? null;
      heldAsked.current = paused ? operationId : null;
      if (!operationId) {
        setTHeld(false);
        return;
      }
      void pauseTeamAgentProcess(operationId, paused)
        .then(held => setTHeld(paused && held))
        .catch(() => setTHeld(false));
    },
    [tActive?.operationId]
  );

  /*
   * A hold the local app keeps only while this page keeps asking for it.
   *
   * A reload does not close the request the run is riding on — the socket stays
   * open and the agent keeps working, which is why a refresh costs no work. The
   * pause would survive that reload too, with nothing left to lift it, so the
   * page says "still paused" every half minute and the agent lets go on its own
   * if that stops arriving.
   */
  useEffect(() => {
    const operationId = tActive?.operationId ?? null;
    if (!tPaused || !tHeld || !operationId) return;
    const timer = window.setInterval(() => {
      void pauseTeamAgentProcess(operationId, true).catch(() => undefined);
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [tActive?.operationId, tHeld, tPaused]);

  // Pause pressed in the second between "started" and "the operation has an
  // id": there was nothing to hold then, so the hold is taken as soon as there
  // is. Asked once per operation — an agent that cannot hold has answered, and
  // repeating the question on every render would be a request per frame.
  useEffect(() => {
    const operationId = tActive?.operationId ?? null;
    if (!tPaused || !operationId || tHeld || heldAsked.current === operationId) return;
    heldAsked.current = operationId;
    void pauseTeamAgentProcess(operationId, true)
      .then(held => setTHeld(held))
      .catch(() => undefined);
  }, [tActive?.operationId, tHeld, tPaused]);

  /**
   * Abandons the file being worked on, and everything queued behind it.
   *
   * The pause is lifted first: a stopped process is not delivered its termination signal
   * until it runs again, so cancelling a held run would otherwise wait for a resume nobody
   * is coming to give it.
   */
  const stopNow = useCallback(async () => {
    const run = activeRun.current;
    if (run) run.stopped = true;
    run?.wait.abort(new Error('PROCESS_CANCELED'));
    const operationId = run?.operationId ?? tActive?.operationId ?? null;
    const localOperationId = run?.localOperationId ?? tActive?.localOperationId ?? null;
    setTQueue([]);
    if (tPaused) pauseQueue(false);
    // A local run (B5) is the app's download, stopped through its own door.
    if (localOperationId) await cancelTeamDownload(localOperationId).catch(() => false);
    if (!operationId) return;
    // Fence finalization as well as asking the local process to stop: the
    // agent may still be accepting its request when cancellation arrives.
    await teamApi.cancelOperation(teamId, operationId).catch(() => undefined);
    await cancelTeamAgentProcess(operationId).catch(() => false);
  }, [pauseQueue, tActive?.localOperationId, tActive?.operationId, tPaused, teamId]);

  const activeOperation = useTeamOperation({
    teamId,
    operationId: tActive?.operationId ?? null
  });
  const activeStage = activeOperation.localProgress?.stage ?? null;
  useEffect(() => {
    if (tActive?.operationId && activeStage)
      agentStage.current.set(tActive.operationId, activeStage);
  }, [activeStage, tActive?.operationId]);
  // A local run (B5) has no operation in the space; its progress comes straight from the app.
  const localOperationId = tActive?.localOperationId ?? null;
  const [localProgress, setLocalProgress] = useState(0);
  useEffect(() => setLocalProgress(0), [localOperationId]);
  useAgentEventStream<TeamOperationsEvent>({
    url: localOperationId ? toolEventUrl('team') : null,
    channel: 'team',
    multiplexed: Boolean(agentCtx?.capabilities?.includes('event-stream')),
    enabled: Boolean(localOperationId),
    onMessage: event => {
      if (event.type !== 'team:operations' || !localOperationId) return;
      const local = event.operations.find(item => item.operationId === localOperationId);
      if (!local) return;
      downloadSignal.current = Date.now();
      const next =
        tActive?.tool === 'download'
          ? localDownloadProgress(local.stage, local.progress)
          : localCompressProgress(local.stage, local.progress);
      // Forwards only: a late event from an earlier stage must not pull the bar back.
      setLocalProgress(current => Math.max(current, next));
    }
  });
  const activeProgress = localOperationId
    ? localProgress
    : Math.max(
        activeOperation.operation?.progress ?? 0,
        activeOperation.localProgress?.progress ?? 0
      );

  // The two enqueue functions close over much of this hook; calling the latest through a ref
  // keeps what is handed out stable, so a hidden Explorer is not repainted by every render (092).
  const enqueueRef = useRef(enqueueJobs);
  enqueueRef.current = enqueueJobs;
  const enqueueTranscriptionsRef = useRef(enqueueTranscriptions);
  enqueueTranscriptionsRef.current = enqueueTranscriptions;
  const stableEnqueue = useCallback(
    (...args: Parameters<typeof enqueueJobs>) => enqueueRef.current(...args),
    []
  );
  const stableEnqueueTranscriptions = useCallback(
    (...args: Parameters<typeof enqueueTranscriptions>) =>
      enqueueTranscriptionsRef.current(...args),
    []
  );
  const clearQueued = useCallback(
    (all?: boolean) => {
      setTQueue(all ? [] : current => current.slice(0, 1));
      setTTotal(tDone + 1);
    },
    [tDone]
  );

  return useMemo(
    () => ({
      enqueue: stableEnqueue,
      enqueueTranscriptions: stableEnqueueTranscriptions,
      active: tActive,
      queued: tQueue,
      done: tDone,
      total: tTotal,
      paused: tPaused,
      held: tHeld,
      pause: pauseQueue,
      clearQueued,
      stopNow,
      activeProgress,
      finished: tFinished
    }),
    [
      stableEnqueue,
      stableEnqueueTranscriptions,
      tActive,
      tQueue,
      tDone,
      tTotal,
      tPaused,
      tHeld,
      pauseQueue,
      clearQueued,
      stopNow,
      activeProgress,
      tFinished
    ]
  );
}
