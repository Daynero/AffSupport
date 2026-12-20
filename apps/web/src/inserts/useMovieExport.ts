/**
 * Making the finished videos. `start([0, 1])` takes the documents as they are at that moment
 * and makes them one after another; the montage can be edited freely meanwhile, because what
 * is made is the snapshot.
 *
 * What the old page did before an export, and does here the same way: three downloads' permits
 * at a time, the captions drawn here and handed to the agent, a muted lane rendered at zero, a
 * hidden lane left out, the run options checked by the agent's own parser, the space's root,
 * a name that is never refused (a number is added), the clips' uses written into the journal,
 * the space told to look again, and a job that was accepted watched to its end by the
 * observer, even across a reload, where a lost connection is not a failure.
 *
 * A job is finished once: `finish` is the one door, whoever learns of the end first.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { clipVolume, type BurnedCaptions } from '@video-compressor/shared';
import { requestBody, startTeamAgentProcess } from '../api/client';
import { spaceStorageApi } from '../api/space-storage';
import { teamApi } from '../api/team';
import { mapLimited } from '../lib/map-limited';
import { useToasts } from '../components/toast';
import { useI18n } from '../i18n';
import type {
  ExportModel,
  ExportResult,
  ExportRun,
  MovieJob,
  MovieOutcome,
  MovieRecord
} from '../studio/export/types';
import { cuesOfDoc } from '../studio/montage/document';
import { neverBack, overallPercent } from '../studio/export/progress';
import {
  chooseExportFolder,
  exportFolder,
  lastTarget,
  rememberTarget,
  showMovie
} from '../studio/export/thisComputer';
import { useMovieProgress } from '../studio/export/useMovieProgress';
import type { MontageHandle } from '../studio/montage/useMontage';
import type { MediaLibrary, MontageDoc, Picked } from '../studio/montage/types';
import { buildTeamRoute } from '../team/routes';
import { teamErrorCodeOf } from '../team/errors';
import { studioDevice } from '../studio/device';
import { studioAttempt } from '../studio/diagnostics';
import { uploadCaptions, type AgentTransfer, type VoiceoverAnalysis } from './api';
import { drawCaptionTrack } from '../studio/preview/captionTrack';
import {
  appendJournal,
  clipsOfExport,
  evenSide,
  exportOutputName,
  exportRunOptions,
  exportUses,
  REINSERT_EXPORT_CRF,
  type RenderedHook
} from './job';
import { exportFailure } from './plan';
import { RESULTS_LIMIT } from './project';

/** What the project remembers of the exports: the one that runs and the ones that ended. */
export interface Ledger {
  job: MovieJob | null;
  results: readonly MovieRecord[];
  /** Changes it from what it is at that moment. */
  change(
    make: (state: { job: MovieJob | null; results: MovieRecord[] }) => {
      job: MovieJob | null;
      results: MovieRecord[];
    }
  ): void;
}

export interface MovieExportOptions {
  teamId: string;
  /** The key the clip journal is kept under. */
  scope: string;
  montage: Pick<MontageHandle, 'snapshot'>;
  voice: Picked | null;
  analysis: VoiceoverAnalysis | null;
  media: Pick<MediaLibrary, 'facts'>;
  destination: Picked | null;
  setDestination(folder: Picked | null): void;
  ledger: Ledger;
  /** The agent's contract for the inserts tool. */
  toolContract: number;
  /**
   * Replace-inserts mode: the frame rate of the finished video and the captions burned into it.
   * The render keeps its grid and its sound, and carries those captions over the new inserts;
   * the Studio's own captions are not drawn.
   */
  reinsert?: { fps: number; captions: BurnedCaptions | null } | null;
  /** The space is told that its files changed. */
  notifyStateChanged(): void;
  flow?: string;
}

interface Waiting {
  variation: number;
  doc: MontageDoc;
  /** How many variations the montage had, for the file's name. */
  count: number;
  target: 'space' | 'local';
}

interface Preparing {
  variation: number;
  target: 'space' | 'local';
  controller: AbortController;
  count: number;
  total: number;
  stopping: boolean;
}

export function useMovieExport(options: MovieExportOptions): ExportModel {
  const { teamId, ledger } = options;
  const { t } = useI18n();
  const { push } = useToasts();
  const [flow] = useState(() => options.flow ?? crypto.randomUUID());
  const [target, setTarget] = useState(lastTarget);
  const [waiting, setWaiting] = useState<readonly number[]>([]);
  const [preparing, setPreparing] = useState<Preparing | null>(null);

  const live = useRef({ ...options, t, target });
  live.current = { ...options, t, target };

  // Three things say what is going on, and `pump` looks at all of them before it starts anything:
  // a variation being prepared, a job that was accepted (also one found in the project when the
  // screen opened), and the variations still waiting.
  const queue = useRef<Waiting[]>([]);
  const preparingNow = useRef<Preparing | null>(null);
  const activeJob = useRef<MovieJob | null>(null);
  const finishing = useRef(false);
  const mounted = useRef(true);
  const trace = useRef<ReturnType<typeof studioAttempt> | null>(null);
  /** What a running export will leave in the journal, by job: written when it ends well. */
  const uses = useRef(new Map<string, ReturnType<typeof exportUses>>());

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // What was not accepted stops with the screen; an accepted job goes on by itself.
      preparingNow.current?.controller.abort();
      queue.current = [];
    };
  }, []);

  const drop = useCallback((variation: number) => {
    queue.current = queue.current.filter(item => item.variation !== variation);
    setWaiting(queue.current.map(item => item.variation));
  }, []);

  /** A job found in the project on opening: the observer picks it up where it was left. */
  const { job } = ledger;
  useEffect(() => {
    if (!job || activeJob.current?.id === job.id) return;
    activeJob.current = job;
    trace.current = studioAttempt(job.target, flow);
    trace.current('restored', undefined, job.id);
  }, [job, flow]);

  const linkFor = useCallback(
    (record: MovieRecord, open = true) => {
      const itemId = record.result.state === 'done' ? (record.result.materialId ?? null) : null;
      return itemId
        ? buildTeamRoute({
            spaceId: teamId,
            section: 'explorer',
            query: { folderId: record.folderId, itemId, open }
          })
        : null;
    },
    [teamId]
  );

  /**
   * Puts a result into the project, newest first; `ended` also lets go of the job. A variation
   * made again takes away what its earlier tries left: a failure that was put right is no news.
   */
  const record = useCallback((entry: MovieJob, result: MovieOutcome, ended: boolean) => {
    const now = live.current;
    const line: MovieRecord = {
      ...entry,
      result,
      sourceName: now.voice?.name,
      finishedAt: Date.now()
    };
    now.ledger.change(state => ({
      job: ended && state.job?.id === entry.id ? null : state.job,
      results: [
        line,
        ...state.results.filter(
          item => item.id !== line.id && (item.index !== line.index || item.result.state === 'done')
        )
      ].slice(0, RESULTS_LIMIT)
    }));
  }, []);

  // `pump` and `finish` call each other: a job's end starts the next variation.
  const pumpRef = useRef<() => void>(() => undefined);

  /** Ends a job, once, whoever learns of it first: the result goes into the project. */
  const finish = useCallback(
    async (active: MovieJob, result: MovieOutcome) => {
      if (activeJob.current?.id !== active.id || finishing.current) return;
      finishing.current = true;
      try {
        const now = live.current;
        let final = result;
        // The clips used are written down for «do not repeat», for a file in the space and for
        // one on this computer alike.
        const used = uses.current.get(active.id);
        if (result.state === 'done' && used) appendJournal(now.scope, used);
        uses.current.delete(active.id);
        if (result.state === 'done' && result.materialId) {
          try {
            const [material] = await spaceStorageApi.readMaterials(now.teamId, [result.materialId]);
            if (material?.id === result.materialId) final = { ...result, name: material.name };
          } catch {
            /* keep the exact result id for an explicit readback */
          }
          now.notifyStateChanged();
        }
        trace.current?.(
          final.state === 'done'
            ? 'saved'
            : final.state === 'canceled'
              ? 'cancelled'
              : final.code === 'destination'
                ? 'destination'
                : 'failed',
          final.state === 'done' ? 'success' : final.state === 'canceled' ? 'cancelled' : 'failed',
          active.id
        );
        // Let go of the job before the project says so: a draw in between must not take it back.
        activeJob.current = null;
        record(active, final, true);
      } finally {
        finishing.current = false;
      }
      pumpRef.current();
    },
    [record]
  );

  /** A job the agent or the space has accepted: from here the observer owns its end. */
  const accepted = useCallback((active: MovieJob) => {
    trace.current?.('accepted', undefined, active.id);
    activeJob.current = active;
    preparingNow.current = null;
    setPreparing(null);
    live.current.ledger.change(state => ({ ...state, job: active }));
  }, []);

  // ------------------------------------------------------------ one variation, up to its job

  /** Prepares one variation and hands it over; the end of the job is the observer's. */
  const prepare = async (item: Waiting) => {
    const now = live.current;
    const { voice, analysis } = now;
    const destination = now.destination ?? { id: 'root', name: now.t('studioRoot') };
    const attempt: MovieJob = {
      id: crypto.randomUUID(),
      index: item.variation,
      target: item.target,
      started: Date.now(),
      folderId: destination.id === 'root' ? null : destination.id,
      device: studioDevice()
    };
    const failed = (caught: unknown) => {
      const code = teamErrorCodeOf(caught) ?? (caught instanceof Error ? caught.message : '');
      record(attempt, { state: 'failed', code, message: exportFailure(caught, now.t) }, false);
    };
    if (!voice || !analysis) {
      failed(new Error('INSERTS_SOURCE_NOT_VIDEO'));
      pumpRef.current();
      return;
    }
    const controller = new AbortController();
    const mine: Preparing = {
      variation: item.variation,
      target: item.target,
      controller,
      count: 0,
      total: 0,
      stopping: false
    };
    preparingNow.current = mine;
    setPreparing(mine);
    trace.current = studioAttempt(item.target, flow, attempt.id);
    const progress = (change: Partial<Preparing>) => {
      if (preparingNow.current !== mine || !mounted.current) return;
      Object.assign(mine, change);
      setPreparing({ ...mine });
    };
    controller.signal.addEventListener('abort', () => progress({ stopping: true }), {
      once: true
    });

    let handedOver = false;
    try {
      const { doc } = item;
      // A lane without sound is rendered at zero, and a hidden lane is not rendered at all; the
      // clips keep their own lines for when the lane is on again.
      const lane = doc.tracks.insertsMuted ? 0 : 1;
      const shown = !doc.tracks.insertsHidden;
      const placements = shown
        ? doc.placements.map(entry => ({ ...entry, volume: lane * clipVolume(entry.volume) }))
        : [];
      const hook: RenderedHook | null =
        shown && doc.hook ? { ...doc.hook, volume: lane * clipVolume(doc.hook.volume) } : null;
      const music = doc.music ? { clipKey: doc.music.clipKey, offsetMs: doc.music.offsetMs } : null;
      const keys = clipsOfExport({ placements, hook, music });
      // A clip the space no longer has is a sentence, not a crash.
      if (keys.some(key => now.media.facts(key)?.gone)) throw new Error('INSERTS_CLIP_UNAVAILABLE');

      const transfers = new Map<string, AgentTransfer>();
      progress({ total: keys.length });
      await mapLimited(keys, 3, async key => {
        controller.signal.throwIfAborted();
        const grant = await teamApi.requestDownload(now.teamId, key, 'agent');
        if (grant.kind !== 'agent') throw new Error('AGENT_UPDATE_REQUIRED');
        transfers.set(key, { transferUrl: grant.transferUrl, grant: grant.grant });
        progress({ count: transfers.size });
      });
      controller.signal.throwIfAborted();

      // The captions are drawn here, by the same code that draws them in the preview.
      const width = evenSide(analysis.width);
      const height = evenSide(analysis.height);
      // The same lines the preview shows, the person's own among them.
      const cues = now.reinsert ? [] : cuesOfDoc({ ...doc, hook }, analysis);
      const style = doc.captions === 'none' ? 'classic' : doc.captions;
      const options = { style, layout: doc.captionLayout, width, height };
      const track = cues.length
        ? await drawCaptionTrack(
            { cues, totalMs: analysis.durationMs, options },
            controller.signal
          ).catch(() => {
            controller.signal.throwIfAborted();
            throw new Error('INSERTS_CAPTIONS_FAILED');
          })
        : null;
      const captionsId = track ? await uploadCaptions(track, width, height) : null;
      controller.signal.throwIfAborted();

      const run = exportRunOptions({
        placements,
        hook,
        music,
        voiceVolume: doc.tracks.voiceMuted ? 0 : doc.voiceVolume,
        musicVolume: doc.tracks.musicMuted ? 0 : doc.musicVolume,
        captionsId,
        transfers,
        ...(now.reinsert ? { reinsert: now.reinsert, crf: REINSERT_EXPORT_CRF } : {})
      });
      const outputName = exportOutputName(
        voice.name,
        item.variation,
        item.count,
        now.t('insertsOutputLabel')
      );
      const used = exportUses({ placements, hook, music, now: Date.now() });

      if (item.target === 'local') {
        const source = await teamApi.requestDownload(now.teamId, voice.id, 'agent');
        if (source.kind !== 'agent') throw new Error('AGENT_UPDATE_REQUIRED');
        controller.signal.throwIfAborted();
        try {
          await requestBody('/api/inserts/local/' + attempt.id, {
            source: { contentKey: voice.id, grant: source.grant, transferUrl: source.transferUrl },
            options: run,
            name: outputName
          });
        } catch (caught) {
          // The agent may have it though the answer was lost on the way: the observer finds out.
          if (!(caught instanceof Error && caught.message === 'CONNECTION_FAILED')) throw caught;
        }
        uses.current.set(attempt.id, used);
        handedOver = true;
        accepted(attempt);
        return;
      }

      // Several variations go to one folder; a name already there gets a number, never a refusal.
      // The picker names the space root 'root'; the server wants the root folder's real id.
      const destinationId =
        destination.id === 'root' ? await teamApi.spaceRoot(now.teamId) : destination.id;
      if (!destinationId) throw new Error('INSERTS_DESTINATION_MISSING');
      const started = await teamApi.startProcess({
        teamId: now.teamId,
        materialId: voice.id,
        toolId: 'inserts',
        optionsSummary: { inserts: placements.length, variation: item.variation + 1 },
        destinationFolderId: destinationId,
        outputName,
        conflictMode: 'keep_both',
        idempotencyKey: attempt.id,
        agentContractVersion: 1,
        toolContractVersion: now.toolContract
      });
      const active: MovieJob = { ...attempt, id: started.operationId };
      uses.current.set(active.id, used);
      handedOver = true;
      accepted(active);
      // The reply comes when the job ends, or is lost: the observer tells the end either way.
      void startTeamAgentProcess({
        operationId: started.operationId,
        toolId: 'inserts',
        options: run,
        sourceGrant: started.sourceGrant,
        finalizeGrant: started.finalizeGrant
      }).then(
        outcome =>
          finish(
            active,
            outcome.state === 'succeeded' && outcome.materialId
              ? { state: 'done', name: '', materialId: outcome.materialId }
              : { state: outcome.state === 'canceled' ? 'canceled' : 'failed' }
          ),
        () => trace.current?.('uncertain')
      );
    } catch (caught) {
      if (handedOver) return;
      preparingNow.current = null;
      if (mounted.current) setPreparing(null);
      if (controller.signal.aborted) {
        // Stopped by the person before anyone had it. The ones that wait go on.
        trace.current?.('cancelled', 'cancelled');
        record(attempt, { state: 'canceled' }, false);
      } else {
        trace.current?.('failed', 'failed');
        failed(caught);
      }
      pumpRef.current();
    }
  };

  const preparer = useRef(prepare);
  preparer.current = prepare;

  /** Starts the next waiting variation, but only when nothing is being prepared or running. */
  const pump = useCallback(() => {
    if (preparingNow.current || activeJob.current || !mounted.current) return;
    const next = queue.current.shift();
    setWaiting(queue.current.map(item => item.variation));
    if (next) void preparer.current(next);
  }, []);
  pumpRef.current = pump;

  const start = useCallback(
    (variations: readonly number[]) => {
      const now = live.current;
      const docs = now.montage.snapshot();
      rememberTarget(now.target);
      for (const variation of variations) {
        const doc = docs[variation];
        // One that is waiting, being made or accepted already is not queued again.
        if (
          !doc ||
          preparingNow.current?.variation === variation ||
          activeJob.current?.index === variation ||
          now.ledger.job?.index === variation ||
          queue.current.some(item => item.variation === variation)
        )
          continue;
        queue.current.push({ variation, doc, count: docs.length, target: now.target });
      }
      setWaiting(queue.current.map(item => item.variation));
      pump();
    },
    [pump]
  );

  // ------------------------------------------------------------ what the screen sees

  const progress = useMovieProgress(job, teamId, {
    finish: outcome => {
      if (job) void finish(job, outcome);
    },
    trace: trace.current
  });

  const running = useMemo<ExportRun | null>(() => {
    if (job)
      return {
        variation: job.index,
        target: job.target,
        label: progress.label,
        // An accepted job goes on from where its preparation ended: the number never goes back.
        percent: neverBack(overallPercent('preparing', 100, false), progress.percent),
        leftSeconds: progress.leftSeconds,
        stopping: progress.stopping,
        cancel: progress.cancel
      };
    if (preparing) {
      const share = preparing.total ? (preparing.count / preparing.total) * 100 : 0;
      const percent = overallPercent('preparing', share, preparing.target === 'local');
      return {
        variation: preparing.variation,
        target: preparing.target,
        label: preparing.stopping ? t('studioStopping') : t('studioPrepare'),
        percent: percent === null ? null : Math.round(percent),
        leftSeconds: null,
        stopping: preparing.stopping,
        cancel: preparing.stopping ? null : () => preparing.controller.abort()
      };
    }
    return null;
  }, [job, preparing, progress, t]);

  const results = useMemo<ExportResult[]>(
    () =>
      ledger.results.map(record => {
        const { result } = record;
        const text =
          result.state === 'done'
            ? result.name || t('studioPending')
            : result.state === 'canceled'
              ? t('studioCanceled')
              : (result.message ??
                t(result.code === 'destination' ? 'studioCannotSave' : 'studioFailed'));
        return {
          id: record.id,
          variation: record.index,
          target: record.target,
          state: result.state,
          text,
          at: record.finishedAt ?? record.started,
          materialId: result.state === 'done' ? (result.materialId ?? null) : null,
          href: linkFor(record),
          // The list is on every computer of its author, the file only where it was made.
          show:
            result.state === 'done' && record.target === 'local' && record.device === studioDevice()
              ? () =>
                  void showMovie(record.id).catch(() =>
                    push({ tone: 'error', text: t('errorFileUnavailable') })
                  )
              : null
        };
      }),
    [ledger.results, linkFor, push, t]
  );

  const [folder, setFolder] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  useEffect(() => {
    if (target !== 'local') return;
    let gone = false;
    exportFolder().then(
      found => {
        if (!gone) setFolder(found);
      },
      // Without the app nothing is made here either, and the window says that by itself.
      () => undefined
    );
    return () => {
      gone = true;
    };
  }, [target]);
  const chooseFolder = async () => {
    setChoosing(true);
    try {
      setFolder(await chooseExportFolder());
    } catch {
      push({ tone: 'error', text: t('studioActionFailed') });
    } finally {
      setChoosing(false);
    }
  };

  return {
    target,
    setTarget,
    destination: options.destination,
    setDestination: options.setDestination,
    folder,
    chooseFolder: choosing ? null : () => void chooseFolder(),
    start,
    running,
    waiting,
    drop,
    results
  };
}
