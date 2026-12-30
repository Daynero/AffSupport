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
import type { BurnedCaptions, TeamErrorCode } from '@video-compressor/shared';
import { request, requestBody } from '../api/client';
import { isLinkBreak, OVER_LINK_WAIT_MS, overLink } from '../api/over-link';
import { overPause } from '../api/over-pause';
import { spaceStorageApi } from '../api/space-storage';
import { teamApi, TeamApiError } from '../api/team';
import { useToasts } from '../components/toast';
import { useI18n } from '../i18n';
import type {
  ExportModel,
  ExportResult,
  ExportRun,
  ExportWaiting,
  MovieJob,
  MovieOutcome,
  MovieRecord
} from '../studio/export/types';
import { chainedPercent, neverBack, overallPercent } from '../studio/export/progress';
import {
  chooseExportFolder,
  exportFolder,
  lastTarget,
  rememberTarget,
  showMovie
} from '../studio/export/thisComputer';
import { useMovieProgress } from '../studio/export/useMovieProgress';
import { lastStitch, rememberStitch } from '../studio/stitch/remember';
import { noPictures, STITCH_OFF, type StitchAsk, type StitchSource } from '../studio/stitch/terms';
import type { MontageHandle } from '../studio/montage/useMontage';
import type { MediaLibrary, MontageDoc, Picked } from '../studio/montage/types';
import { buildTeamRoute } from '../team/routes';
import { teamErrorCodeOf, teamErrorMessageFor } from '../team/errors';
import { studioDevice } from '../studio/device';
import { studioAttempt } from '../studio/diagnostics';
import type { VoiceoverAnalysis } from './api';
import { appendJournal, exportOutputName, exportUses } from './job';
import { forgetKeptMovies } from './kept';
import { exportFailure, RUN_ERROR_KEYS } from './plan';
import { RESULTS_LIMIT } from './project';
import { assertAppBlurs, handOverRender, renderRunOf, startSpaceRender } from './render';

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
  /** The app keeps a finished video whose upload failed under this name. */
  projectId?: string;
  /** The key the clip journal is kept under. */
  scope: string;
  montage: Pick<MontageHandle, 'snapshot' | 'docs'>;
  voice: Picked | null;
  /** Null: not listened to. The render refuses only a document that has captions to draw. */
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
  /** A stitch has ended, well or not. */
  onStitchEnd?(source: StitchSource): void;
  flow?: string;
}

/** Whether the agent knows a job made on this computer: it runs, or it has ended. */
const agentHas = async (url: string) => {
  try {
    await request(url);
    return true;
  } catch (caught) {
    if ((caught as { status?: number } | null)?.status === 404) return false;
    throw caught;
  }
};

/** What the finished video of an export goes by: its file in the space, or the export itself. */
const madeAs = ({ id, target, result }: MovieRecord): string | null =>
  result.state !== 'done' ? null : target === 'local' ? id : (result.materialId ?? null);

/** A short print of a value (FNV-1a, twice): it tells an edited montage, and guards nothing. */
function printOf(value: unknown): string {
  let [left, right] = [0x811c9dc5, 0x1000193];
  for (const char of JSON.stringify(value)) {
    left = Math.imul(left ^ char.codePointAt(0)!, 0x01000193);
    right = Math.imul(right ^ left ^ char.codePointAt(0)!, 0x01000193);
  }
  return [left, right].map(half => (half >>> 0).toString(36)).join('.');
}

/** How long the space is asked how a run ended that the app says failed. */
const FOUND_OUT_STEPS_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000];

/** How long a stopped job of the app may take to clear up after itself. */
const LET_GO_MS = 15_000;

/** Stops a job made on this computer once Soty is back, and waits until it has let go of it. */
async function stopLocal(url: string, signal?: AbortSignal): Promise<void> {
  // One end for the whole of it: a Soty that takes the request and never answers would
  // otherwise hold every export behind this one.
  const bound = new AbortController();
  const end = () => bound.abort();
  signal?.addEventListener('abort', end, { once: true });
  let timer = setTimeout(end, OVER_LINK_WAIT_MS);
  try {
    await overLink(() => requestBody(url + '/cancel', {}, 'POST', bound.signal), {
      signal: bound.signal
    });
    clearTimeout(timer);
    timer = setTimeout(end, LET_GO_MS);
    while (!bound.signal.aborted) {
      // Gone, or not there at all: a 404 ends the wait as well as an end does.
      const { state } = await request<{ state: string }>(url, 'GET', bound.signal);
      if (state !== 'running') return;
      await new Promise(resolve => setTimeout(resolve, 300));
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', end);
  }
}

/** Waits for `work`, or for the person to stop: rejects with the signal's reason. */
function orStopped(work: Promise<unknown>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    void work.finally(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    });
  });
}

interface WaitingStitch {
  key: string;
  variation: number;
  source: NonNullable<MovieJob['source']>;
}

interface WaitingRender {
  key: string;
  variation: number;
  doc: MontageDoc;
  /** How many variations the montage had, for the file's name. */
  count: number;
  target: 'space' | 'local';
  stitch: StitchAsk | null;
}

type Waiting = WaitingRender | WaitingStitch;

const listed = (queue: readonly Waiting[]): ExportWaiting[] =>
  queue.map(item => ({ key: item.key, variation: item.variation, stitching: 'source' in item }));

interface Preparing {
  variation: number;
  /** What it is a part of: null for a render with nothing after it. */
  part: 'render' | 'stitch' | null;
  stitching: boolean;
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
  const [stitchOn, setStitchOn] = useState(lastStitch);
  const [ask, setAsk] = useState<StitchAsk>({ duration: null });
  const [waiting, setWaiting] = useState<readonly ExportWaiting[]>([]);
  const [preparing, setPreparing] = useState<Preparing | null>(null);

  // With the space's settings, wherever the video is saved.
  const stitchWith = stitchOn ? ask : null;

  const live = useRef({ ...options, t, target, ask, stitchWith });
  live.current = { ...options, t, target, ask, stitchWith };

  // Three things say what is going on, and `pump` looks at all of them before it starts anything:
  // a variation being prepared, a job that was accepted (also one found in the project when the
  // screen opened), and the variations still waiting.
  const queue = useRef<Waiting[]>([]);
  const preparingNow = useRef<Preparing | null>(null);
  const activeJob = useRef<MovieJob | null>(null);
  const finishing = useRef(false);
  const mounted = useRef(true);
  /** Ends with the screen: a job waiting to be handed over again stops waiting. */
  const lifetime = useRef<AbortController | null>(null);
  /** A job stopped while Soty was away: the app makes one at a time, so the next waits for it. */
  const letGo = useRef<Promise<unknown>>(Promise.resolve());
  const trace = useRef<ReturnType<typeof studioAttempt> | null>(null);
  /** The pictures given out already: the videos of one montage do not repeat them. */
  const pictures = useRef(noPictures());
  /** The clean video a stitch being prepared is made from: no job stands for it yet. */
  const drawing = useRef<string | null>(null);
  /** What a running export will leave in the journal, by job: written when it ends well. */
  const uses = useRef(new Map<string, ReturnType<typeof exportUses>>());

  const stitchFailure = useCallback((error: unknown) => {
    const now = live.current;
    const code = teamErrorCodeOf(error) ?? (error instanceof Error ? error.message : '');
    if (code === STITCH_OFF) return now.t('teamRestitchToastNotConfigured');
    if (code === 'AGENT_UPDATE_REQUIRED') return now.t('teamRestitchAgentTooOld');
    return teamErrorMessageFor(new TeamApiError(code as TeamErrorCode, false), now.t);
  }, []);

  useEffect(() => {
    mounted.current = true;
    const screen = new AbortController();
    lifetime.current = screen;
    return () => {
      mounted.current = false;
      screen.abort();
      // What was not accepted stops with the screen; an accepted job goes on by itself.
      preparingNow.current?.controller.abort();
      queue.current = [];
    };
  }, []);

  const drop = useCallback((key: string) => {
    const gone = queue.current.find(item => item.key === key);
    queue.current = queue.current.filter(item => item !== gone);
    setWaiting(listed(queue.current));
    if (gone && 'source' in gone) live.current.onStitchEnd?.(gone.source);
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

  const queueStitch = useCallback(
    (variation: number, source: NonNullable<MovieJob['source']>, first: boolean) => {
      const item: WaitingStitch = { key: crypto.randomUUID(), variation, source };
      queue.current = first ? [item, ...queue.current] : [...queue.current, item];
      setWaiting(listed(queue.current));
    },
    []
  );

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
        // The app may have lost only the answer: the space says whether the video is there.
        if (result.state === 'failed' && active.target === 'space' && !active.source) {
          const operation = await overPause(() => teamApi.getOperation(now.teamId, active.id), {
            signal: lifetime.current?.signal,
            steps: FOUND_OUT_STEPS_MS
          }).catch(() => null);
          if (operation?.state === 'succeeded' && operation.resultMaterialId) {
            final = { state: 'done', name: '', materialId: operation.resultMaterialId };
            if (now.projectId) forgetKeptMovies(now.projectId, active.index);
          }
        }
        // The clips used are written down for «do not repeat», for a file in the space and for
        // one on this computer alike.
        const used = uses.current.get(active.id);
        if (final.state === 'done' && used) appendJournal(now.scope, used);
        uses.current.delete(active.id);
        if (final.state === 'done' && final.materialId) {
          try {
            const { materialId } = final;
            const [material] = await spaceStorageApi.readMaterials(now.teamId, [materialId]);
            if (material?.id === materialId) final = { ...final, name: material.name };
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
        // The stitch goes before the variations that wait: one export is finished, then the next.
        const clean = madeAs({ ...active, result: final });
        if (active.stitch && final.state === 'done' && clean)
          queueStitch(
            active.index,
            {
              id: clean,
              target: active.target,
              name: final.name || now.voice?.name || now.t('insertsOutputLabel'),
              ask: active.stitch,
              chained: true
            },
            true
          );
        // Let go of the job before the project says so: a draw in between must not take it back.
        activeJob.current = null;
        record(active, final, true);
        if (active.source) now.onStitchEnd?.(active.source);
      } finally {
        finishing.current = false;
      }
      pumpRef.current();
    },
    [record, queueStitch]
  );

  /** A job the agent or the space has accepted: from here the observer owns its end. */
  const accepted = useCallback((active: MovieJob) => {
    trace.current?.('accepted', undefined, active.id);
    activeJob.current = active;
    preparingNow.current = null;
    setPreparing(null);
    live.current.ledger.change(state => ({ ...state, job: active }));
  }, []);

  /** Whether a job in the space is over: here already, or as far as the space knows. */
  const ended = async (active: MovieJob) => {
    if (activeJob.current?.id !== active.id) return true;
    const operation = await teamApi.getOperation(live.current.teamId, active.id).catch(() => null);
    return operation !== null && ['succeeded', 'failed', 'canceled'].includes(operation.state);
  };

  /**
   * Hands a job of this computer to the app under its own id, over a break in the link; `make`
   * gives what is sent, anew when it is sent again. Rejects when the app refused it, never got
   * it, or the person stopped it. An answer lost on the way does not: the app may have the job,
   * and the observer finds out.
   */
  const handToApp = async (
    id: string,
    { signal }: AbortController,
    path: string,
    make: (again: boolean) => Promise<object>
  ) => {
    const url = '/api/inserts/local/' + id;
    let sent = false;
    try {
      await overLink(
        async () => {
          // Sent again only when the agent does not know it: a restarted agent remembers what
          // it made, but would make it once more if it were told to.
          if (sent && (await agentHas(url))) return;
          const body = await make(sent);
          signal.throwIfAborted();
          sent = true;
          await requestBody(path, body);
        },
        { signal }
      );
      // Stopped while it was being handed over: Soty has it, and is told to stop.
      if (mounted.current) signal.throwIfAborted();
    } catch (caught) {
      if (!sent) throw caught;
      if (signal.aborted && mounted.current) {
        // It may have the job, also when it is away now: it is told as soon as it is there.
        letGo.current = stopLocal(url, lifetime.current?.signal).catch(() => undefined);
        throw caught;
      }
      if (!isLinkBreak(caught) && !signal.aborted) throw caught;
    }
  };

  /**
   * Before a variation goes to the space again, its failed runs are closed there: one whose
   * answer was lost must not put its file beside the new one later. True when a run had put it
   * there after all: that is the result, and nothing is made again.
   */
  const settleEarlier = async (
    item: WaitingRender,
    made: string,
    signal: AbortSignal
  ): Promise<boolean> => {
    const now = live.current;
    const earlier = now.ledger.results.filter(
      ({ index, target, source, result }) =>
        index === item.variation && target === 'space' && !source && result.state === 'failed'
    );
    let found = false;
    for (const run of earlier) {
      const operation = await overPause(() => teamApi.cancelOperation(now.teamId, run.id), {
        signal
      }).catch((caught: unknown) => {
        signal.throwIfAborted();
        // It never became a run, or is not this person's: nothing of it can come later.
        if (['NOT_FOUND', 'PERMISSION_DENIED'].includes(teamErrorCodeOf(caught) ?? '')) return null;
        throw caught;
      });
      if (operation?.state !== 'succeeded' || !operation.resultMaterialId) continue;
      const outcome = {
        state: 'done',
        name: exportOutputName(
          now.voice?.name ?? '',
          run.index,
          item.count,
          now.t('insertsOutputLabel')
        ),
        materialId: operation.resultMaterialId
      } as const;
      if (now.projectId) forgetKeptMovies(now.projectId, run.index);
      // Edited since: that file is the earlier montage, and the new one is still to be made.
      if (run.made !== made) {
        record(run, outcome, false);
        continue;
      }
      found = true;
      preparingNow.current = null;
      if (mounted.current) setPreparing(null);
      activeJob.current = run;
      await finish(run, outcome);
    }
    return found;
  };

  // ------------------------------------------------------------ one variation, up to its job

  /** Prepares one variation and hands it over; the end of the job is the observer's. */
  const prepare = async (item: WaitingRender) => {
    const now = live.current;
    const { voice, analysis } = now;
    const destination = now.destination ?? { id: 'root', name: now.t('studioRoot') };
    const attempt: MovieJob = {
      id: crypto.randomUUID(),
      index: item.variation,
      target: item.target,
      started: Date.now(),
      folderId: destination.id === 'root' ? null : destination.id,
      device: studioDevice(),
      ...(item.stitch ? { stitch: item.stitch } : {})
    };
    const failed = (caught: unknown) => {
      const code = teamErrorCodeOf(caught) ?? (caught instanceof Error ? caught.message : '');
      record(attempt, { state: 'failed', code, message: exportFailure(caught, now.t) }, false);
    };
    if (!voice) {
      failed(new Error('INSERTS_SOURCE_NOT_VIDEO'));
      pumpRef.current();
      return;
    }
    const controller = new AbortController();
    const mine: Preparing = {
      variation: item.variation,
      target: item.target,
      part: item.stitch ? 'render' : null,
      stitching: false,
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
      const { placements, hook, music, run, again } = await renderRunOf({
        teamId: now.teamId,
        doc: item.doc,
        analysis,
        reinsert: now.reinsert,
        facts: key => now.media.facts(key),
        signal: controller.signal,
        ...(now.projectId && item.target === 'space'
          ? { montage: { id: now.projectId, variation: item.variation } }
          : {}),
        onGrants: (count, total) => progress({ count, total })
      });
      const outputName = exportOutputName(
        voice.name,
        item.variation,
        item.count,
        now.t('insertsOutputLabel')
      );
      const used = exportUses({ placements, hook, music, now: Date.now() });

      if (item.target === 'local') {
        await orStopped(letGo.current, controller.signal);
        const source = await teamApi.requestDownload(
          now.teamId,
          voice.id,
          'agent',
          controller.signal
        );
        if (source.kind !== 'agent') throw new Error('AGENT_UPDATE_REQUIRED');
        controller.signal.throwIfAborted();
        const { grant, transferUrl } = source;
        await handToApp(
          attempt.id,
          controller,
          '/api/inserts/local/' + attempt.id,
          async sentBefore => {
            const options = sentBefore ? await again() : run;
            await assertAppBlurs(options, controller.signal);
            return {
              source: { contentKey: voice.id, grant, transferUrl },
              options,
              name: outputName
            };
          }
        );
        uses.current.set(attempt.id, used);
        handedOver = true;
        accepted(attempt);
        return;
      }

      // Several variations go to one folder; a name already there gets a number, never a refusal.
      // The picker names the space root 'root'; the server wants the root folder's real id.
      const destinationId =
        destination.id === 'root'
          ? await overPause(() => teamApi.spaceRoot(now.teamId), { signal: controller.signal })
          : destination.id;
      if (!destinationId) throw new Error('INSERTS_DESTINATION_MISSING');
      const made = printOf([voice.id, item.doc]);
      if (await settleEarlier(item, made, controller.signal)) return;
      const started = await startSpaceRender({
        teamId: now.teamId,
        videoId: voice.id,
        destinationFolderId: destinationId,
        outputName,
        inserts: placements.length,
        variation: item.variation,
        idempotencyKey: attempt.id,
        toolContract: now.toolContract
      });
      const active: MovieJob = { ...attempt, id: started.operationId, made };
      uses.current.set(active.id, used);
      handedOver = true;
      accepted(active);
      // The reply comes when the job ends, or is lost: the observer tells the end either way.
      let sent = false;
      const handOver = async () => {
        // Handed over again after a break, under the same id: a run the agent still has is
        // refused (`WRONG_STATE`), and one that has ended is not made a second time.
        // Asked last: the captions take their time, and the run may end while they go up.
        const options = sent ? await again() : run;
        if (sent && (await ended(active))) throw new Error('WRONG_STATE');
        sent = true;
        return handOverRender(started, options);
      };
      void overLink(handOver, { signal: lifetime.current?.signal }).then(
        outcome =>
          finish(
            active,
            outcome.state === 'succeeded' && outcome.materialId
              ? { state: 'done', name: '', materialId: outcome.materialId }
              : { state: outcome.state === 'canceled' ? 'canceled' : 'failed' }
          ),
        (error: unknown) => {
          const code = error instanceof Error ? error.message : '';
          // Another Soty has come in the meantime, one that cannot blur: nobody has this run.
          if (code !== 'AGENT_UPDATE_REQUIRED') return trace.current?.('uncertain');
          void finish(active, {
            state: 'failed',
            code,
            message: exportFailure(error, live.current.t)
          });
        }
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

  /** Draws the pictures and hands the finished video over; the end is the observer's, as above. */
  const stitchOne = async ({ variation, source }: WaitingStitch) => {
    const now = live.current;
    const target = source.target ?? 'space';
    const attempt: MovieJob = {
      id: crypto.randomUUID(),
      index: variation,
      target,
      started: Date.now(),
      folderId: null,
      device: studioDevice(),
      source
    };
    const controller = new AbortController();
    const mine: Preparing = {
      variation,
      target,
      part: source.chained ? 'stitch' : null,
      stitching: true,
      controller,
      count: 0,
      total: 0,
      stopping: false
    };
    drawing.current = source.id;
    preparingNow.current = mine;
    setPreparing(mine);
    trace.current = studioAttempt('stitch', flow, attempt.id);
    controller.signal.addEventListener(
      'abort',
      () => {
        if (preparingNow.current !== mine || !mounted.current) return;
        mine.stopping = true;
        setPreparing({ ...mine });
      },
      { once: true }
    );
    let active: MovieJob | null = null;
    const started = (id: string, folderId: string | null) => {
      active = { ...attempt, id, folderId };
      drawing.current = null;
      accepted(active);
    };
    const failed = (caught: unknown) => {
      const code = teamErrorCodeOf(caught) ?? (caught instanceof Error ? caught.message : '');
      const outcome: MovieOutcome = { state: 'failed', code, message: stitchFailure(caught) };
      if (active) {
        // «It did not succeed» says nothing: the operation itself says whether it was stopped.
        if (code !== 'PROCESS_FAILED') void finish(active, outcome);
        return;
      }
      drawing.current = null;
      preparingNow.current = null;
      if (mounted.current) setPreparing(null);
      const stopped = controller.signal.aborted;
      trace.current?.(stopped ? 'cancelled' : 'failed', stopped ? 'cancelled' : 'failed');
      record(attempt, stopped ? { state: 'canceled' } : outcome, false);
      now.onStitchEnd?.(source);
      pumpRef.current();
    };
    const { signal } = controller;
    const { teamId } = now;
    const had = pictures.current;
    try {
      const { stitchOptions, stitchVideo } = await import('../studio/stitch/stitch');
      signal.throwIfAborted();
      if (target === 'space')
        return await stitchVideo(
          { teamId, source, ask: source.ask, key: attempt.id, had, signal, started },
          failed
        );
      await orStopped(letGo.current, signal);
      await handToApp(
        attempt.id,
        controller,
        `/api/inserts/local/${source.id}/stitch`,
        async () => ({
          id: attempt.id,
          options: await stitchOptions({ teamId, ask: source.ask, had, signal })
        })
      );
    } catch (caught) {
      return failed(caught);
    }
    started(attempt.id, null);
  };

  const preparer = useRef((item: Waiting) => ('source' in item ? stitchOne(item) : prepare(item)));
  preparer.current = item => ('source' in item ? stitchOne(item) : prepare(item));

  /** Starts the next waiting variation, but only when nothing is being prepared or running. */
  const pump = useCallback(() => {
    if (preparingNow.current || activeJob.current || !mounted.current) return;
    const next = queue.current.shift();
    setWaiting(listed(queue.current));
    if (next) void preparer.current(next);
  }, []);
  pumpRef.current = pump;

  const start = useCallback(
    (variations: readonly number[]) => {
      const now = live.current;
      const docs = now.montage.snapshot();
      rememberTarget(now.target);
      // A stitch of an earlier video of the variation does not stand in the way of a new one.
      const making = (entry: MovieJob | null) => (entry && !entry.source ? entry.index : null);
      const prepared = preparingNow.current;
      for (const variation of variations) {
        const doc = docs[variation];
        // One that is waiting, being made or accepted already is not queued again.
        if (
          !doc ||
          (prepared && !prepared.stitching && prepared.variation === variation) ||
          making(activeJob.current) === variation ||
          making(now.ledger.job) === variation ||
          queue.current.some(item => 'doc' in item && item.variation === variation)
        )
          continue;
        queue.current.push({
          key: crypto.randomUUID(),
          variation,
          doc,
          count: now.montage.docs.length,
          target: now.target,
          stitch: now.stitchWith
        });
      }
      setWaiting(listed(queue.current));
      pump();
    },
    [pump]
  );

  const stitch = useCallback(
    (source: StitchSource, ask?: StitchAsk) => {
      const now = live.current;
      const same = (job: MovieJob | null) => job?.source?.id === source.id;
      if (
        drawing.current === source.id ||
        same(activeJob.current) ||
        same(now.ledger.job) ||
        queue.current.some(item => 'source' in item && item.source.id === source.id)
      )
        return;
      const made = now.ledger.results.find(entry => madeAs(entry) === source.id);
      const { id, name, target } = source;
      queueStitch(made?.index ?? 0, { id, name, target, ask: ask ?? now.ask }, false);
      pump();
    },
    [pump, queueStitch]
  );

  // ------------------------------------------------------------ what the screen sees

  const progress = useMovieProgress(job, teamId, {
    finish: outcome => {
      if (job) void finish(job, outcome);
    },
    trace: trace.current
  });

  const running = useMemo<ExportRun | null>(() => {
    if (job) {
      // An accepted job goes on from where its preparation ended: the number never goes back.
      const percent = neverBack(overallPercent('preparing', 100, false), progress.percent);
      const part = job.stitch ? 'render' : job.source?.chained ? 'stitch' : null;
      return {
        variation: job.index,
        target: job.target,
        label: progress.label,
        percent: part ? chainedPercent(percent, part) : percent,
        // The render's time left is not the export's when the stitch is still to come.
        leftSeconds: job.stitch ? null : progress.leftSeconds,
        stopping: progress.stopping,
        cancel: progress.cancel
      };
    }
    if (preparing) {
      const share = preparing.total ? (preparing.count / preparing.total) * 100 : 0;
      const percent = overallPercent('preparing', share, preparing.target === 'local');
      return {
        variation: preparing.variation,
        target: preparing.target,
        label: t(
          preparing.stopping
            ? 'studioStopping'
            : preparing.stitching
              ? 'studioStitch'
              : 'studioPrepare'
        ),
        percent: preparing.part
          ? chainedPercent(percent, preparing.part)
          : percent === null
            ? null
            : Math.round(percent),
        leftSeconds: null,
        stopping: preparing.stopping,
        cancel: preparing.stopping ? null : () => preparing.controller.abort()
      };
    }
    return null;
  }, [job, preparing, progress, t]);

  const results = useMemo<ExportResult[]>(() => {
    const stitched = new Set(
      ledger.results.flatMap(({ source, result }) =>
        source && result.state === 'done' ? [source.id] : []
      )
    );
    return ledger.results.map(record => {
      const { result, source } = record;
      // The list is on every computer of its author, a file of this one only where it was made.
      const here = record.target === 'local' && record.device === studioDevice();
      const made = record.target === 'space' || here ? madeAs(record) : null;
      // What did not come out is stitched again from the same video, and so is a finished one
      // that never was; a stitched video is not stitched a second time.
      const again: MovieJob['source'] | null = source
        ? result.state !== 'done' && (record.target === 'space' || here)
          ? source
          : null
        : result.state === 'done' && made && !stitched.has(made)
          ? { id: made, target: record.target, name: result.name, ask }
          : null;
      const text =
        result.state === 'done'
          ? result.name || t('studioPending')
          : result.state === 'canceled'
            ? t('studioCanceled')
            : (result.message ??
              (result.code === 'destination'
                ? t('studioCannotSave')
                : source && result.code !== 'INSERTS_DISK_FULL'
                  ? stitchFailure(new Error(result.code ?? ''))
                  : t(RUN_ERROR_KEYS[result.code ?? ''] ?? 'studioFailed')));
      return {
        id: record.id,
        variation: record.index,
        target: record.target,
        state: result.state,
        text,
        from: source?.id ?? null,
        at: record.finishedAt ?? record.started,
        materialId: result.state === 'done' ? (result.materialId ?? null) : null,
        href: linkFor(record),
        show:
          result.state === 'done' && here
            ? () =>
                void showMovie(record.id).catch(() =>
                  push({ tone: 'error', text: t('errorFileUnavailable') })
                )
            : null,
        stitch: again ? () => stitch(again, again.ask) : null
      };
    });
  }, [ask, ledger.results, linkFor, push, stitch, stitchFailure, t]);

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
    stitching: {
      on: stitchOn,
      ask,
      setOn: on => {
        setStitchOn(on);
        rememberStitch(on);
      },
      setAsk
    },
    stitch,
    results
  };
}
