/**
 * The work of «Replace inserts» in the catalogs (088), kept outside the window.
 *
 * The window can be closed at any moment and the work goes on: making a new version of a video
 * takes minutes, and a person who closes the manager to look at something else must not lose
 * it. So the queue, the step each video is at and what the server last said of each video live
 * here, one store per space, for as long as the page lives. The window and the rows only read
 * it. A reload of the page loses nothing that was started: a video being made is a candidate of
 * the server's from the moment its run opens, and a «Make again» under way, which the server
 * learns of only at its end, is written down on this device and taken up by the next page
 * (`resume`).
 *
 * One video at a time per space: the computer does one heavy thing at a time.
 */

import { useSyncExternalStore } from 'react';
import type { InsertsRoot } from '../../../inserts/job';
import type { ReinsertVersionStage } from '../../../inserts/reinsertVersion';
import {
  catalogReinsertApi,
  catalogVideoSwapKnown,
  spaceRootOf,
  spaceStorageApi,
  type CatalogReinsertBlocker,
  type CatalogReinsertVideo
} from '../../../api/space-storage';
import { cancelTeamAgentProcess } from '../../../api/client';
import { TeamApiError, teamApi, type TeamOperationSnapshot } from '../../../api/team';
import { forgetFound } from '../../../inserts/reinsert/foundMemory';
import { clearPreviewUrlCache } from '../../preview-url-cache';
import {
  privateCacheActor,
  privateCacheActorEpoch,
  registerPrivateCache
} from '../../private-cache-scope';
import { beginCatalogUiFlow, noteCatalogUi } from '../analytics';

/** How soon the server is first asked about a replacement under way or a candidate being made. */
export const REINSERT_POLL_MS = 5_000;
/** Each next question waits this much longer than the one before… */
export const REINSERT_POLL_GROWTH = 1.5;
/** …up to this: a replacement takes minutes, and every open page asks. */
export const REINSERT_POLL_MAX_MS = 30_000;
/**
 * A replacement watched this long is left to the server, which finishes it by itself: the row
 * keeps its last word, and the next opening of the window reads the truth.
 */
export const REINSERT_WATCH_MS = 15 * 60_000;
/** Tries of `register` for one run, the first retry after `REINSERT_RETRY_MS`, then doubling. */
export const REINSERT_REGISTER_TRIES = 4;
export const REINSERT_RETRY_MS = 1_000;
/**
 * Tries of asking a `round` catalog's update for one candidate. The server opens the round by
 * itself after «Replace»; asking only makes it sooner, so a few tries are enough.
 */
export const REINSERT_ROUND_TRIES = 5;

/** One video asked of the window: the catalog it was asked from is the one it is registered for. */
export interface ReinsertAsk {
  videoId: string;
  videoName: string;
  catalogId: string;
  /** `<name> — вставки.mp4`, in the person's language. */
  outputName: string;
  /** The price the person agreed to on the button: another one is refused before it is paid. */
  expectedPrice?: number;
}

export interface ReinsertJob extends ReinsertAsk {
  phase: 'waiting' | 'making' | 'failed';
  stage: ReinsertVersionStage | null;
  /** «Cancel» was pressed: the work is ending, and the button says so. */
  stopping?: boolean;
  /** Why the last try failed; the window has the word for it. */
  error: unknown;
  /** «Make again»: the candidate this one takes the place of, and another choice of clips. */
  replaces: string | null;
  seed: string | null;
  /** Asked for once more: `replaces` may have been closed since, and is looked up first. */
  again?: boolean;
  folders: readonly InsertsRoot[];
  /**
   * The run of a «Make again» an earlier page started and this one only waits for: the app goes
   * on with the file without the page.
   */
  resumed?: string;
}

/**
 * One catalog asked to show another finished video of the space
 * (specs/088-reinsert/video-swap.md). Nothing is made and nothing is paid for: the unit is the
 * catalog, and two catalogs of one video are two asks.
 */
export interface VideoSwapAsk {
  catalogId: string;
  /** The video the catalog shows now… */
  videoId: string;
  videoName: string;
  /** …and the one it is to show. */
  replacement: { materialId: string; name: string };
}

export interface VideoSwapJob extends VideoSwapAsk {
  /**
   * `sending`: the ask is on its way. `replacing`: the server took it and writes the table by
   * itself. `replaced`: the table shows the new video. `blocked`: the catalog waits for
   * something. `unfit`: the server will not take this file for this catalog. `failed`: it did
   * not work.
   */
  phase: 'sending' | 'replacing' | 'replaced' | 'blocked' | 'unfit' | 'failed';
  blocker: CatalogReinsertBlocker | null;
  /** Why a `failed` one can be sent again as it is; null when it cannot. */
  error: unknown;
}

// ------------------------------------------------------------ «Make again» across a reload

const REMAKES_KEY = 'soty.catalog-reinsert.remakes.v1';
/** A «Make again» written down longer ago than this ended one way or the other. */
export const REINSERT_REMAKE_NOTE_MS = 24 * 60 * 60_000;

/**
 * A «Make again» whose run is open. Its candidate is registered only when the file is made (it
 * closes the one it replaces), so until then nothing but this note says whose file it will be.
 */
interface RemakeNote {
  actor: string;
  team: string;
  videoId: string;
  videoName: string;
  catalogId: string;
  operationId: string;
  replaces: string;
  at: number;
}

function remakeNotes(): RemakeNote[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(REMAKES_KEY) ?? '[]');
    if (!Array.isArray(raw)) return [];
    const texts = ['actor', 'team', 'videoId', 'videoName', 'catalogId', 'operationId', 'replaces'];
    return raw.filter((note): note is RemakeNote => {
      if (typeof note !== 'object' || note === null) return false;
      const row = note as Record<string, unknown>;
      return (
        texts.every(key => typeof row[key] === 'string') &&
        typeof row.at === 'number' &&
        Date.now() - row.at < REINSERT_REMAKE_NOTE_MS
      );
    });
  } catch {
    return [];
  }
}

function writeRemakeNotes(notes: readonly RemakeNote[]): void {
  try {
    if (notes.length) localStorage.setItem(REMAKES_KEY, JSON.stringify(notes));
    else localStorage.removeItem(REMAKES_KEY);
  } catch {
    /* no storage: a reload then leaves the file beside the video, as before the note */
  }
}

const noteRemake = (note: RemakeNote) =>
  writeRemakeNotes([...remakeNotes().filter(kept => kept.operationId !== note.operationId), note]);
const dropRemake = (operationId: string) =>
  writeRemakeNotes(remakeNotes().filter(kept => kept.operationId !== operationId));

export type ReinsertDecision = 'accept' | 'decline' | 'undo' | 'cancel';

export interface ReinsertSnapshot {
  jobs: ReadonlyMap<string, ReinsertJob>;
  /** What the server last said of each video it was asked about. */
  videos: ReadonlyMap<string, CatalogReinsertVideo>;
  /** The decision on its way, by video (of a swap, by catalog): which button it was. */
  deciding: ReadonlyMap<string, ReinsertDecision>;
  /** «Replace» was refused as a whole: who waits for what. */
  blocked: ReadonlyMap<string, { catalogId: string | null; blocker: CatalogReinsertBlocker }[]>;
  /** «Replace» or «Decline» failed with an error of the space. */
  decisionErrors: ReadonlyMap<string, unknown>;
  /** The swaps of a catalog's video this page sent, by catalog. */
  swaps: ReadonlyMap<string, VideoSwapJob>;
  /** The server said it can swap a catalog's video. */
  swapKnown: boolean;
}

type Listener = () => void;

/** What «Back as it was» came to; why it failed is in `decisionErrors`. */
export type ReinsertUndoAnswer =
  { state: 'done' } | { state: 'blocked'; blocker: CatalogReinsertBlocker } | { state: 'failed' };

type ReinsertUiStep = 'inserts_cancel' | 'inserts_undo' | 'swap_cancel';

/** One press of the window as a flow of the catalog manager: which step, never what of. */
function beginReinsertUi(step: ReinsertUiStep) {
  const flow = beginCatalogUiFlow('replace_video', { count: 1, detail: step });
  flow.stage('undo_requested');
  return {
    answered(taken: boolean) {
      if (!taken) return flow.fail('CONFLICT');
      flow.stage('undo_confirmed');
      flow.complete();
    },
    failed(error: unknown) {
      flow.fail(error instanceof TeamApiError ? error.code : 'UNKNOWN', 'undo_requested');
    }
  };
}
const noteReinsertUi = (step: ReinsertUiStep) =>
  noteCatalogUi('replace_video', { count: 1, detail: step });

/** Something holds this video or a catalog of it that ends by itself. */
const passing = (video: CatalogReinsertVideo | undefined): boolean =>
  Boolean(video) &&
  [video!.blocker, ...video!.catalogs.map(catalog => catalog.blocker)].some(
    blocker => blocker !== null && blocker !== 'several_creatives'
  );

const isAbort = (error: unknown) =>
  (error instanceof DOMException && error.name === 'AbortError') ||
  (error instanceof Error && 'failure' in error && error.failure === 'canceled');

export class ReinsertQueue {
  private jobs = new Map<string, ReinsertJob>();
  private videos = new Map<string, CatalogReinsertVideo>();
  private deciding = new Map<string, ReinsertDecision>();
  private blocked = new Map<
    string,
    { catalogId: string | null; blocker: CatalogReinsertBlocker }[]
  >();
  private decisionErrors = new Map<string, unknown>();
  private swaps = new Map<string, VideoSwapJob>();
  /** Candidates whose round was asked for and taken: once each, whatever the polls say after. */
  private requested = new Set<string>();
  /** Candidates whose round was not taken yet: how many tries, and not before when. */
  private roundTries = new Map<string, { tries: number; notBefore: number }>();
  /** The videos the server is watched for, since when, and how many times it was asked. */
  private watching = new Map<string, { since: number; polls: number }>();
  /** The manager is closed: no questions until it reads again. Work under way goes on. */
  private quiet = false;
  /** Dropped for good (`dispose`): nothing more is said to the server in this person's name. */
  private ended = false;
  private running: { videoId: string; controller: AbortController } | null = null;
  private listeners = new Set<Listener>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private current: ReinsertSnapshot;

  constructor(readonly teamId: string) {
    this.resume();
    this.current = this.build();
  }

  // ------------------------------------------------------------ reading

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot = (): ReinsertSnapshot => this.current;

  private build(): ReinsertSnapshot {
    return {
      jobs: new Map(this.jobs),
      videos: new Map(this.videos),
      deciding: new Map(this.deciding),
      blocked: new Map(this.blocked),
      decisionErrors: new Map(this.decisionErrors),
      swaps: new Map(this.swaps),
      swapKnown: catalogVideoSwapKnown()
    };
  }

  private changed() {
    this.current = this.build();
    for (const listener of [...this.listeners]) listener();
    this.schedule();
  }

  /**
   * Asks the server about these videos; an error leaves what was known. A reading by the window
   * or the manager watches them anew: a replacement left to the server is asked about again.
   */
  async refresh(videoIds: readonly string[]): Promise<void> {
    this.quiet = false;
    for (const id of videoIds) this.watching.delete(id);
    await this.read(videoIds);
  }

  private async read(videoIds: readonly string[]): Promise<void> {
    if (!videoIds.length) return;
    try {
      const videos = await catalogReinsertApi.read(this.teamId, videoIds);
      for (const video of videos) {
        this.videos.set(video.videoMaterialId, video);
        // What the server says now replaces a refusal of «Replace» given before it.
        this.blocked.delete(video.videoMaterialId);
        // The same for a «Cancel» of a swap, which is kept by catalog.
        for (const { catalogId } of video.catalogs) this.blocked.delete(catalogId);
      }
      this.settleSwaps(videos);
      await this.askRounds(videos);
    } catch {
      // The next poll or the next opening asks again.
    }
    this.changed();
  }

  // ------------------------------------------------------------ making

  /** Queues the videos that have neither a candidate nor work under way. */
  enqueue(asks: readonly ReinsertAsk[], folders: readonly InsertsRoot[]): void {
    for (const ask of asks) {
      const job = this.jobs.get(ask.videoId);
      if (job && job.phase !== 'failed') continue;
      this.jobs.set(ask.videoId, {
        ...ask,
        phase: 'waiting',
        stage: null,
        error: null,
        replaces: job?.replaces ?? null,
        seed: job?.seed ?? null,
        again: true,
        folders
      });
    }
    this.changed();
    void this.next();
  }

  /** «Make again»: another choice of clips; the new candidate takes the old one's place. */
  remake(ask: ReinsertAsk, folders: readonly InsertsRoot[]): void {
    const candidate = this.videos.get(ask.videoId)?.candidate;
    if (this.jobs.get(ask.videoId)?.phase === 'making') return;
    this.blocked.delete(ask.videoId);
    this.decisionErrors.delete(ask.videoId);
    this.jobs.set(ask.videoId, {
      ...ask,
      phase: 'waiting',
      stage: null,
      error: null,
      replaces: candidate && candidate.state !== 'applied' ? candidate.id : null,
      seed: crypto.randomUUID(),
      folders
    });
    this.changed();
    void this.next();
  }

  /**
   * Stops this video: being made, it is stopped; waiting, it leaves the queue. With no work of
   * this page behind it (another page's, or another computer's), the server is told: it closes
   * the candidate and stops its run.
   */
  cancel(videoId: string): void {
    const job = this.jobs.get(videoId);
    const candidate = this.videos.get(videoId)?.candidate;
    if (!job && candidate?.state !== 'making') return;
    noteReinsertUi('inserts_cancel');
    if (!job) {
      if (!candidate) return;
      // This computer's app may be the one that makes it: it stops at once, not at its next word.
      void cancelTeamAgentProcess(candidate.operationId).catch(() => undefined);
      void this.decline(videoId);
      return;
    }
    const resumed = job.resumed;
    if (resumed) {
      // An earlier page's run: ended in the app and in the space, as a stop of this page's is.
      void cancelTeamAgentProcess(resumed).catch(() => undefined);
      void teamApi.cancelOperation(this.teamId, resumed).catch(() => undefined);
      dropRemake(resumed);
    }
    if (this.running?.videoId === videoId) {
      this.update(videoId, { stopping: true });
      this.running.controller.abort();
    } else if (this.jobs.delete(videoId)) this.changed();
  }

  /**
   * A failed try is put away: the video is back at what the server has of it — the candidate a
   * failed «Make again» was to replace, or the preparation.
   */
  dismiss(videoId: string): void {
    if (this.jobs.get(videoId)?.phase === 'failed' && this.jobs.delete(videoId)) this.changed();
  }

  /**
   * A failed try is made again, as it was asked: the same folders, seed and candidate, at the
   * price the person agrees to now (a price that moved is shown first).
   */
  retry(videoId: string, expectedPrice?: number): void {
    const job = this.jobs.get(videoId);
    if (job?.phase !== 'failed') return;
    const again: ReinsertJob = { ...job, phase: 'waiting', stage: null, error: null, again: true };
    if (expectedPrice === undefined) delete again.expectedPrice;
    else again.expectedPrice = expectedPrice;
    this.jobs.set(videoId, again);
    this.changed();
    void this.next();
  }

  private async next(): Promise<void> {
    if (this.running) return;
    const asked = [...this.jobs.values()].find(entry => entry.phase === 'waiting');
    if (!asked) return;
    let job: ReinsertJob = asked;
    const controller = new AbortController();
    this.running = { videoId: job.videoId, controller };
    this.update(job.videoId, { phase: 'making', stage: null });
    /*
     * The candidate is registered as soon as the run is opened: a reload of the page, a closed
     * tab or a lost answer then leave a candidate the server shows as being made and then ready
     * (the app finishes the file without the page), not a file nobody knows of. «Make again» is
     * the exception: registering it closes the candidate it replaces, which must stay if the new
     * try fails — it is registered when the file is made.
     */
    let registering: Promise<string> | null = null;
    let refused: unknown = null;
    const register = (operationId: string) =>
      (registering ??= this.register(job, operationId, controller.signal).catch(
        (error: unknown) => {
          // Stopped by the person: that is the end of it, not a refusal.
          if (!controller.signal.aborted) refused = error;
          controller.abort();
          throw error;
        }
      ));
    let made: { materialId: string } | null = null;
    /** The run of a «Make again», written down while it is open (`resume`). */
    const noted: { operationId: string | null } = { operationId: null };
    try {
      if (job.again && job.replaces) {
        // Its own version may be declined by now, here or in another tab: the server would refuse
        // to replace it only after the whole video is made.
        const [now] = await catalogReinsertApi.read(this.teamId, [job.videoId]);
        controller.signal.throwIfAborted();
        const candidate = now?.candidate;
        if (
          candidate?.id !== job.replaces ||
          !['ready', 'failed', 'making'].includes(candidate.state)
        ) {
          job = { ...job, replaces: null };
          this.update(job.videoId, { replaces: null });
        }
      }
      // The new file goes into the video's own folder.
      const [video] = await spaceStorageApi.readMaterials(this.teamId, [job.videoId]);
      const destination = video?.parentMaterialId ?? spaceRootOf(this.teamId);
      if (!destination) throw new Error('destination');
      // The maker is the Studio's code: loaded when a video is made, not with the manager.
      const { makeReinsertVersion } = await import('../../../inserts/reinsertVersion');
      const result = await makeReinsertVersion({
        teamId: this.teamId,
        video: { id: job.videoId, name: video?.name ?? job.videoName },
        folders: job.folders,
        destinationFolderId: destination,
        outputName: job.outputName,
        ...(job.seed ? { seed: job.seed } : {}),
        ...(job.expectedPrice !== undefined ? { expectedPrice: job.expectedPrice } : {}),
        onStarted: (operationId: string) => {
          const actor = privateCacheActor();
          if (!job.replaces) void register(operationId).catch(() => undefined);
          else if (actor) {
            noted.operationId = operationId;
            noteRemake({
              actor,
              team: this.teamId,
              videoId: job.videoId,
              videoName: job.videoName,
              catalogId: job.catalogId,
              operationId,
              replaces: job.replaces,
              at: Date.now()
            });
          }
        },
        signal: controller.signal,
        onStage: stage => this.update(job.videoId, { stage })
      });
      made = { materialId: result.materialId };
      // Stopped at the very end: the file is made, and the version it was to replace stays.
      controller.signal.throwIfAborted();
      await register(result.operationId);
      this.jobs.delete(job.videoId);
      this.running = null;
      await this.read([job.videoId]);
    } catch (error) {
      this.running = null;
      if (refused !== null) {
        // The server would not take the version: its file is not left beside the video.
        if (made)
          void teamApi.trashMaterials(this.teamId, [made.materialId]).catch(() => undefined);
        this.update(job.videoId, {
          phase: 'failed',
          stage: null,
          stopping: false,
          error: refused
        });
      } else if (controller.signal.aborted || isAbort(error)) {
        this.jobs.delete(job.videoId);
        this.putAway(job.videoId, registering, made?.materialId ?? null, noted.operationId);
      } else this.update(job.videoId, { phase: 'failed', stage: null, error });
      this.changed();
    } finally {
      // The page saw the run's end, whatever it was: nothing is left for the next page.
      if (noted.operationId) dropRemake(noted.operationId);
      if (this.running?.controller === controller) this.running = null;
      void this.next();
    }
  }

  /**
   * A stopped run that was registered already leaves a candidate behind: it is closed, or the
   * video would read as a version that failed. Not waited for: the server lets another try in.
   */
  private putAway(
    videoId: string,
    registering: Promise<string> | null,
    file: string | null,
    operationId: string | null | undefined
  ): void {
    // A file with no candidate of its own is nobody's; the other goes with its candidate.
    const alone = async () => {
      // Stopped as the file was being saved: only the run knows of it.
      const left =
        file ??
        (operationId
          ? (await teamApi.getOperation(this.teamId, operationId)).resultMaterialId
          : null);
      if (left) await teamApi.trashMaterials(this.teamId, [left]);
    };
    void (registering ?? Promise.reject(new Error('NOT_REGISTERED')))
      .then(async candidateId => {
        if (this.ended) return;
        await catalogReinsertApi.decline(this.teamId, candidateId).catch(() => undefined);
        await this.read([videoId]);
      }, alone)
      .catch(() => undefined);
  }

  /**
   * Takes up every «Make again» of this person in this space that an earlier page left open:
   * the video reads as being made, and its run is waited for.
   */
  private resume(): void {
    const actor = privateCacheActor();
    if (!actor) return;
    for (const note of remakeNotes()) {
      if (note.actor !== actor || note.team !== this.teamId || this.jobs.has(note.videoId))
        continue;
      this.jobs.set(note.videoId, {
        videoId: note.videoId,
        videoName: note.videoName,
        catalogId: note.catalogId,
        outputName: '',
        phase: 'making',
        stage: { step: 'rendering', progress: null },
        error: null,
        replaces: note.replaces,
        seed: null,
        folders: [],
        resumed: note.operationId
      });
      void this.follow(note);
    }
  }

  /**
   * Waits for the end of a run an earlier page opened. Made: it is registered in the place of
   * the candidate it replaces, and a file the server will not take goes to the trash. Failed or
   * stopped: nothing was made, the old candidate stands.
   */
  private async follow(note: RemakeNote): Promise<void> {
    const mine = () => this.jobs.get(note.videoId)?.resumed === note.operationId;
    const end = () => {
      dropRemake(note.operationId);
      if (mine() && this.jobs.delete(note.videoId)) this.changed();
    };
    for (
      let wait = REINSERT_POLL_MS;
      ;
      wait = Math.min(wait * REINSERT_POLL_GROWTH, REINSERT_POLL_MAX_MS)
    ) {
      let operation: TeamOperationSnapshot | null = null;
      try {
        operation = await teamApi.getOperation(this.teamId, note.operationId);
      } catch (error) {
        // The run is gone, or is not this person's any more: there is nothing to wait for.
        if (error instanceof TeamApiError && !error.retryable) return end();
      }
      // Stopped meanwhile, or the queues were dropped.
      if (!mine()) return;
      if (operation?.state === 'succeeded' && operation.resultMaterialId) {
        const job = this.jobs.get(note.videoId);
        try {
          if (job) await this.register(job, note.operationId);
        } catch {
          void teamApi
            .trashMaterials(this.teamId, [operation.resultMaterialId])
            .catch(() => undefined);
        }
        end();
        await this.read([note.videoId]).catch(() => undefined);
        return;
      }
      if (operation?.state === 'failed' || operation?.state === 'canceled') return end();
      if (operation)
        this.update(note.videoId, {
          stage: ['uploading', 'finalizing', 'completed'].includes(operation.stage)
            ? { step: 'saving' }
            : { step: 'rendering', progress: null }
        });
      await new Promise(resolve => setTimeout(resolve, wait));
      if (!mine()) return;
    }
  }

  /**
   * Registers a run's version. The call is the same for the same run, so a lost answer or a
   * failure of the network is asked again; a refusal of the space is final.
   */
  private async register(
    job: ReinsertJob,
    operationId: string,
    signal?: AbortSignal
  ): Promise<string> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        const { candidateId } = await catalogReinsertApi.register({
          teamId: this.teamId,
          videoMaterialId: job.videoId,
          catalogId: job.catalogId,
          operationId,
          ...(job.replaces ? { replaces: job.replaces } : {})
        });
        return candidateId;
      } catch (error) {
        const final = error instanceof TeamApiError && !error.retryable;
        if (final || attempt >= REINSERT_REGISTER_TRIES) throw error;
        await new Promise(resolve => setTimeout(resolve, REINSERT_RETRY_MS * 2 ** (attempt - 1)));
        signal?.throwIfAborted();
      }
    }
  }

  private update(videoId: string, patch: Partial<ReinsertJob>) {
    const job = this.jobs.get(videoId);
    if (!job) return;
    this.jobs.set(videoId, { ...job, ...patch });
    this.changed();
  }

  // ------------------------------------------------------------ deciding

  /** «Replace»: the video takes the candidate's content in every catalog that shows it. */
  async accept(videoId: string, previousName: string): Promise<boolean> {
    const candidate = this.videos.get(videoId)?.candidate;
    if (!candidate || candidate.state !== 'ready' || this.deciding.has(videoId)) return false;
    this.deciding.set(videoId, 'accept');
    this.blocked.delete(videoId);
    this.decisionErrors.delete(videoId);
    this.changed();
    let blockers: { catalogId: string | null; blocker: CatalogReinsertBlocker }[] | null = null;
    let accepted = false;
    try {
      const answer = await catalogReinsertApi.accept({
        teamId: this.teamId,
        candidateId: candidate.id,
        previousName
      });
      if (answer.state === 'blocked') blockers = answer.blockers;
      else {
        // The video kept its id and changed its content: every address of it is stale.
        clearPreviewUrlCache();
        accepted = true;
      }
    } catch (error) {
      this.decisionErrors.set(videoId, error);
    }
    // Until the reading: without it the buttons of the state before stood again for a moment.
    await this.refresh([videoId]);
    this.deciding.delete(videoId);
    // Said after the reading, which clears what an earlier answer said: the next reading
    // replaces this one.
    if (blockers) this.blocked.set(videoId, blockers);
    this.changed();
    return accepted;
  }

  /**
   * «Back as it was»: the video takes its old version again, in every catalog that shows it.
   * `previousName` is the name the version it leaves gets in the trash.
   */
  async undo(videoId: string, previousName: string): Promise<ReinsertUndoAnswer> {
    const candidateId = this.videos.get(videoId)?.undo?.candidateId;
    if (!candidateId || this.deciding.has(videoId)) return { state: 'failed' };
    this.deciding.set(videoId, 'undo');
    this.blocked.delete(videoId);
    this.decisionErrors.delete(videoId);
    this.changed();
    const flow = beginReinsertUi('inserts_undo');
    let answer: ReinsertUndoAnswer = { state: 'failed' };
    let blockers: { catalogId: string | null; blocker: CatalogReinsertBlocker }[] | null = null;
    try {
      const said = await catalogReinsertApi.undo(this.teamId, candidateId, previousName);
      if (said.state === 'accepted') {
        clearPreviewUrlCache();
        forgetFound(this.teamId, videoId);
        answer = { state: 'done' };
      } else {
        blockers = said.blockers;
        answer = { state: 'blocked', blocker: said.blockers[0]!.blocker };
      }
      flow.answered(said.state === 'accepted');
    } catch (error) {
      this.decisionErrors.set(videoId, error);
      flow.failed(error);
    }
    // Until the reading: without it the buttons of the state before stood again for a moment.
    await this.refresh([videoId]);
    this.deciding.delete(videoId);
    if (blockers) this.blocked.set(videoId, blockers);
    this.changed();
    return answer;
  }

  /** «Decline»: the candidate is closed and its file goes to the trash. */
  async decline(videoId: string): Promise<void> {
    const candidate = this.videos.get(videoId)?.candidate;
    if (!candidate || this.deciding.has(videoId)) return;
    this.deciding.set(videoId, 'decline');
    this.blocked.delete(videoId);
    this.decisionErrors.delete(videoId);
    this.changed();
    try {
      await catalogReinsertApi.decline(this.teamId, candidate.id);
    } catch (error) {
      this.decisionErrors.set(videoId, error);
    }
    // Until the reading: without it the buttons of the state before stood again for a moment.
    await this.refresh([videoId]);
    this.deciding.delete(videoId);
    this.changed();
  }

  /**
   * A catalog of the `round` lane writes the new video on its next round. The server opens that
   * round by itself once the copy is ready; this page asks for it at once, to make it sooner.
   * Each try is a command of its own — a repeat of the same one would only read the old receipt
   * — and a try counts only when every catalog was taken: `already_pending` and a refusal (no app
   * to run it) are tried again later, a little later each time, a few times at most.
   */
  private async askRounds(videos: readonly CatalogReinsertVideo[]) {
    const actor = privateCacheActor();
    for (const video of videos) {
      const candidate = video.candidate;
      if (!candidate || candidate.state !== 'accepted' || !candidate.copyReady) continue;
      if (this.requested.has(candidate.id)) continue;
      const catalogIds = video.catalogs
        .filter(catalog => catalog.lane === 'round')
        .map(catalog => catalog.catalogId);
      if (!catalogIds.length || !actor) {
        this.requested.add(candidate.id);
        continue;
      }
      const tried = this.roundTries.get(candidate.id) ?? { tries: 0, notBefore: 0 };
      if (tried.tries >= REINSERT_ROUND_TRIES || Date.now() < tried.notBefore) continue;
      try {
        const receipt = await teamApi.requestCatalogUpdateCommand(this.teamId, actor, {
          commandId: crypto.randomUUID(),
          catalogIds
        });
        const taken =
          receipt.status === 'accepted' &&
          catalogIds.every(id =>
            receipt.items.some(item => item.catalogId === id && item.accepted)
          );
        if (taken) {
          this.requested.add(candidate.id);
          this.roundTries.delete(candidate.id);
          continue;
        }
      } catch {
        // Tried again below; the server does it in any case.
      }
      this.roundTries.set(candidate.id, {
        tries: tried.tries + 1,
        notBefore: Date.now() + REINSERT_POLL_MS * 2 ** tried.tries
      });
    }
  }

  // ------------------------------------------------------------ another video for a catalog

  /**
   * «Replace» of a swap: the catalog is to show the other video. Each catalog is a call of its
   * own, and there is no queue — the server does the rest, with the page closed too. The answer
   * is kept by catalog: the window shows it, and the row says «replacing» until the table is
   * written.
   */
  async swap(ask: VideoSwapAsk): Promise<void> {
    const known = this.swaps.get(ask.catalogId);
    if (known?.phase === 'sending' || known?.phase === 'replacing') return;
    const from = ask.videoId;
    const to = ask.replacement.materialId;
    const say = (phase: VideoSwapJob['phase'], more: Partial<VideoSwapJob> = {}) => {
      // The table is written: an address kept for the catalog's video is of the old one.
      if (phase === 'replaced') clearPreviewUrlCache();
      this.swaps.set(ask.catalogId, { ...ask, phase, blocker: null, error: null, ...more });
      this.changed();
    };
    say('sending');
    try {
      const answer = await catalogReinsertApi.swap({
        teamId: this.teamId,
        catalogId: ask.catalogId,
        videoMaterialId: to,
        expectedVideoMaterialId: from
      });
      if (answer.state === 'accepted') {
        say('replacing');
        // The catalog is under both videos until the table is written: both are watched.
        await this.refresh([from, to]);
        return;
      }
      // Said after the reading, which puts away a refusal given before it.
      await this.refresh([from, to]);
      say('blocked', { blocker: answer.blocker });
    } catch (error) {
      const code = error instanceof TeamApiError ? error.code : null;
      if (code === 'WRONG_STATE' || code === 'NOT_FOUND') say('unfit');
      else if (code === 'SOURCE_CHANGED') {
        // The catalog shows another video than this page thought — perhaps this very one, by
        // an earlier ask whose answer was lost, or from another page.
        await this.refresh([from, to]);
        const shown = this.catalogUnder(to, ask.catalogId);
        if (!shown || shown.swap?.state === 'lapsed') say('failed');
        else say(shown.swap?.state === 'accepted' ? 'replacing' : 'replaced');
      } else say('failed', { error });
    }
  }

  /** The swap of this catalog the server can still take back; null when there is none. */
  cancelableSwap(catalogId: string, replacementId: string): string | null {
    const swap = this.catalogUnder(replacementId, catalogId)?.swap;
    return swap?.state === 'accepted' && swap.cancelable ? swap.id : null;
  }

  /**
   * «Cancel» of a swap under way: the catalog shows the video it had. What went wrong is kept by
   * catalog, in the same places as the refusals of a video's own decisions. True: it is back.
   */
  async cancelSwap(ask: VideoSwapAsk): Promise<boolean> {
    const { catalogId } = ask;
    const to = ask.replacement.materialId;
    const swapId = this.cancelableSwap(catalogId, to);
    if (!swapId || this.deciding.has(catalogId)) return false;
    this.deciding.set(catalogId, 'cancel');
    this.blocked.delete(catalogId);
    this.decisionErrors.delete(catalogId);
    this.changed();
    const flow = beginReinsertUi('swap_cancel');
    let blocker: CatalogReinsertBlocker | null = null;
    let taken = false;
    try {
      const said = await catalogReinsertApi.cancelSwap(this.teamId, catalogId, swapId);
      if (said.state === 'accepted') {
        clearPreviewUrlCache();
        this.swaps.delete(catalogId);
        taken = true;
      } else blocker = said.blocker;
      flow.answered(said.state === 'accepted');
    } catch (error) {
      this.decisionErrors.set(catalogId, error);
      flow.failed(error);
    }
    await this.refresh([ask.videoId, to]);
    this.deciding.delete(catalogId);
    // Said after the reading, as in `accept`.
    if (blocker) this.blocked.set(catalogId, [{ catalogId, blocker }]);
    this.changed();
    return taken;
  }

  /** A swap that is not under way leaves the page's memory: the window's «Decline». */
  dropSwap(catalogId: string): void {
    const phase = this.swaps.get(catalogId)?.phase;
    if (phase === 'sending' || phase === 'replacing') return;
    if (this.swaps.delete(catalogId)) this.changed();
  }

  private catalogUnder(videoId: string, catalogId: string) {
    return this.videos.get(videoId)?.catalogs.find(catalog => catalog.catalogId === catalogId);
  }

  /**
   * What a reading says of the swaps this page sent. Only the answer itself counts, not what was
   * known before it: the new video may have shown this catalog in an earlier swap.
   */
  private settleSwaps(videos: readonly CatalogReinsertVideo[]) {
    for (const job of [...this.swaps.values()]) {
      const shown = videos
        .find(read => read.videoMaterialId === job.replacement.materialId)
        ?.catalogs.find(catalog => catalog.catalogId === job.catalogId);
      const state = shown?.swap?.state;
      if (job.phase === 'replacing' && state === 'applied') {
        clearPreviewUrlCache();
        this.swaps.set(job.catalogId, { ...job, phase: 'replaced' });
      } else if (job.phase === 'replacing' && state === 'lapsed')
        this.swaps.set(job.catalogId, { ...job, phase: 'failed' });
      // Taken back in another tab: the catalog is under its old video, and no longer under the new.
      else if (
        job.phase === 'replacing' &&
        !shown?.swap &&
        videos.some(read => read.videoMaterialId === job.replacement.materialId) &&
        videos.some(
          read =>
            read.videoMaterialId === job.videoId &&
            read.catalogs.some(catalog => catalog.catalogId === job.catalogId)
        )
      ) {
        clearPreviewUrlCache();
        this.swaps.delete(job.catalogId);
      }
      // What the server says of the catalog now replaces a refusal given before it.
      else if (job.phase === 'blocked' && videos.some(read => read.videoMaterialId === job.videoId))
        this.swaps.delete(job.catalogId);
    }
  }

  /** The videos of the swaps this page still waits for: the old one and the new one of each. */
  private swapping(): Set<string> {
    const ids = new Set<string>();
    for (const job of this.swaps.values())
      if (job.phase === 'replacing') ids.add(job.videoId).add(job.replacement.materialId);
    return ids;
  }

  // ------------------------------------------------------------ the poll

  /**
   * The videos whose state the server will change by itself. A replacement is watched for
   * `REINSERT_WATCH_MS`, then left to the server; a version being made is watched until it is
   * done, for its file is made by the app on this computer. A swap of a catalog's video is
   * watched as a replacement is: both of its videos when this page sent it, and the video a
   * catalog was brought to when only the server says so (the page was loaded again). A video that
   * waits for something is watched the same way: read once while its catalog was being created,
   * it said «Being created» long after (the owner's note I, 2026-12-22).
   */
  private moving(now = Date.now()): string[] {
    const ids: string[] = [];
    const swapping = this.swapping();
    for (const id of new Set([...this.videos.keys(), ...swapping])) {
      const video = this.videos.get(id);
      const state = video?.candidate?.state;
      const own = !this.jobs.has(id) && (state === 'accepted' || state === 'making');
      const swapped =
        swapping.has(id) ||
        Boolean(video?.catalogs.some(catalog => catalog.swap?.state === 'accepted'));
      if (!own && !swapped && !passing(video)) {
        this.watching.delete(id);
        continue;
      }
      const watched = this.watching.get(id);
      if (!watched) this.watching.set(id, { since: now, polls: 0 });
      else if (!(own && state === 'making') && now - watched.since >= REINSERT_WATCH_MS) continue;
      ids.push(id);
    }
    return ids;
  }

  /** How long to wait before the next question: longer each time, up to the most. */
  private delay(ids: readonly string[]): number {
    const polls = Math.min(...ids.map(id => this.watching.get(id)?.polls ?? 0));
    return Math.min(REINSERT_POLL_MAX_MS, REINSERT_POLL_MS * REINSERT_POLL_GROWTH ** polls);
  }

  private schedule() {
    if (this.timer || this.quiet) return;
    const ids = this.moving();
    if (!ids.length) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      // A hidden page asks nothing; it asks again as soon as it is seen.
      if (typeof document !== 'undefined' && document.hidden) {
        document.addEventListener('visibilitychange', this.wake, { once: true });
        return;
      }
      const now = this.moving();
      for (const id of now) {
        const watched = this.watching.get(id);
        if (watched) watched.polls += 1;
      }
      if (now.length) void this.read(now);
    }, this.delay(ids));
  }

  private wake = () => this.schedule();

  /**
   * The manager is closed or another space is open: no more questions and no timers. A video
   * being made goes on; reading again (`refresh`) wakes the questions.
   */
  rest(): void {
    this.quiet = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (typeof document !== 'undefined')
      document.removeEventListener('visibilitychange', this.wake);
  }

  /** Stops everything, the work under way too (tests, and another person signing in). */
  dispose(): void {
    this.ended = true;
    this.running?.controller.abort();
    // A run waited for from an earlier page is waited for no longer; its note stays for the
    // person it belongs to.
    for (const [videoId, job] of this.jobs) if (job.resumed) this.jobs.delete(videoId);
    this.rest();
    this.listeners.clear();
  }
}

const queues = new Map<string, ReinsertQueue>();

/** The space's one queue, made the first time it is asked for. */
export function reinsertQueueOf(teamId: string): ReinsertQueue {
  let queue = queues.get(teamId);
  if (!queue) {
    queue = new ReinsertQueue(teamId);
    queues.set(teamId, queue);
  }
  return queue;
}

/**
 * What the space's queue knows, for a reader that already has this code: the windows. The
 * manager's rows read it through `useCatalogReinsert`, which asks for this code only when it has
 * something to ask the queue.
 */
export function useReinsertSnapshot(teamId: string): ReinsertSnapshot {
  const queue = reinsertQueueOf(teamId);
  return useSyncExternalStore(queue.subscribe, queue.snapshot);
}

/** Drops every queue (tests, and another person signing in). */
export function clearReinsertQueues(): void {
  for (const queue of queues.values()) queue.dispose();
  queues.clear();
}

/*
 * The work is the person's: another person signing in drops it. A refresh of the same person's
 * access re-reads nothing and must not stop a video being made.
 */
let actorEpoch = privateCacheActorEpoch();
registerPrivateCache(() => {
  if (privateCacheActorEpoch() === actorEpoch) return;
  actorEpoch = privateCacheActorEpoch();
  clearReinsertQueues();
});
