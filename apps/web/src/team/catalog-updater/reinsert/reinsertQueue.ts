/**
 * The work of «Replace inserts» in the catalogs (088), kept outside the window.
 *
 * The window can be closed at any moment and the work goes on: making a new version of a video
 * takes minutes, and a person who closes the manager to look at something else must not lose
 * it. So the queue, the step each video is at and what the server last said of each video live
 * here, one store per space, for as long as the page lives. The window and the rows only read
 * it. A reload of the page drops a video being made (the server has no candidate for it yet),
 * and the window opens on the preparation again — a run that was not registered leaves its file
 * beside the video, which is acceptable.
 *
 * One video at a time per space: the computer does one heavy thing at a time.
 */

import type { InsertsRoot } from '../../../inserts/job';
import type { ReinsertVersionStage } from '../../../inserts/reinsertVersion';
import {
  catalogReinsertApi,
  spaceRootOf,
  spaceStorageApi,
  type CatalogReinsertBlocker,
  type CatalogReinsertVideo
} from '../../../api/space-storage';
import { TeamApiError, teamApi } from '../../../api/team';
import { clearPreviewUrlCache } from '../../preview-url-cache';
import {
  privateCacheActor,
  privateCacheActorEpoch,
  registerPrivateCache
} from '../../private-cache-scope';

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
  /** Why the last try failed; the window has the word for it. */
  error: unknown;
  /** «Make again»: the candidate this one takes the place of, and another choice of clips. */
  replaces: string | null;
  seed: string | null;
  folders: readonly InsertsRoot[];
}

export interface ReinsertSnapshot {
  jobs: ReadonlyMap<string, ReinsertJob>;
  /** What the server last said of each video it was asked about. */
  videos: ReadonlyMap<string, CatalogReinsertVideo>;
  /** The decision is on its way. */
  deciding: ReadonlySet<string>;
  /** «Replace» was refused as a whole: who waits for what. */
  blocked: ReadonlyMap<string, { catalogId: string | null; blocker: CatalogReinsertBlocker }[]>;
  /** «Replace» or «Decline» failed with an error of the space. */
  decisionErrors: ReadonlyMap<string, unknown>;
}

type Listener = () => void;

const isAbort = (error: unknown) =>
  (error instanceof DOMException && error.name === 'AbortError') ||
  (error instanceof Error && 'failure' in error && error.failure === 'canceled');

export class ReinsertQueue {
  private jobs = new Map<string, ReinsertJob>();
  private videos = new Map<string, CatalogReinsertVideo>();
  private deciding = new Set<string>();
  private blocked = new Map<
    string,
    { catalogId: string | null; blocker: CatalogReinsertBlocker }[]
  >();
  private decisionErrors = new Map<string, unknown>();
  /** Candidates whose round was asked for and taken: once each, whatever the polls say after. */
  private requested = new Set<string>();
  /** Candidates whose round was not taken yet: how many tries, and not before when. */
  private roundTries = new Map<string, { tries: number; notBefore: number }>();
  /** The videos the server is watched for, since when, and how many times it was asked. */
  private watching = new Map<string, { since: number; polls: number }>();
  /** The manager is closed: no questions until it reads again. Work under way goes on. */
  private quiet = false;
  private running: { videoId: string; controller: AbortController } | null = null;
  private listeners = new Set<Listener>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private current: ReinsertSnapshot;

  constructor(readonly teamId: string) {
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
      deciding: new Set(this.deciding),
      blocked: new Map(this.blocked),
      decisionErrors: new Map(this.decisionErrors)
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
      }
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

  /** Stops this video: being made, it is stopped; waiting, it leaves the queue. */
  cancel(videoId: string): void {
    if (this.running?.videoId === videoId) this.running.controller.abort();
    else if (this.jobs.delete(videoId)) this.changed();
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
    const again: ReinsertJob = { ...job, phase: 'waiting', stage: null, error: null };
    if (expectedPrice === undefined) delete again.expectedPrice;
    else again.expectedPrice = expectedPrice;
    this.jobs.set(videoId, again);
    this.changed();
    void this.next();
  }

  private async next(): Promise<void> {
    if (this.running) return;
    const job = [...this.jobs.values()].find(entry => entry.phase === 'waiting');
    if (!job) return;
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
    let registering: Promise<void> | null = null;
    let refused: unknown = null;
    const register = (operationId: string) =>
      (registering ??= this.register(job, operationId).catch((error: unknown) => {
        refused = error;
        controller.abort();
        throw error;
      }));
    let made: { materialId: string } | null = null;
    try {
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
        ...(job.replaces
          ? {}
          : {
              onStarted: (operationId: string) => void register(operationId).catch(() => undefined)
            }),
        signal: controller.signal,
        onStage: stage => this.update(job.videoId, { stage })
      });
      made = { materialId: result.materialId };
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
        this.update(job.videoId, { phase: 'failed', stage: null, error: refused });
      } else if (controller.signal.aborted || isAbort(error)) this.jobs.delete(job.videoId);
      else this.update(job.videoId, { phase: 'failed', stage: null, error });
      this.changed();
    } finally {
      if (this.running?.controller === controller) this.running = null;
      void this.next();
    }
  }

  /**
   * Registers a run's version. The call is the same for the same run, so a lost answer or a
   * failure of the network is asked again; a refusal of the space is final.
   */
  private async register(job: ReinsertJob, operationId: string): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await catalogReinsertApi.register({
          teamId: this.teamId,
          videoMaterialId: job.videoId,
          catalogId: job.catalogId,
          operationId,
          ...(job.replaces ? { replaces: job.replaces } : {})
        });
        return;
      } catch (error) {
        const final = error instanceof TeamApiError && !error.retryable;
        if (final || attempt >= REINSERT_REGISTER_TRIES) throw error;
        await new Promise(resolve => setTimeout(resolve, REINSERT_RETRY_MS * 2 ** (attempt - 1)));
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
  async accept(videoId: string, previousName: string): Promise<void> {
    const candidate = this.videos.get(videoId)?.candidate;
    if (!candidate || candidate.state !== 'ready' || this.deciding.has(videoId)) return;
    this.deciding.add(videoId);
    this.blocked.delete(videoId);
    this.decisionErrors.delete(videoId);
    this.changed();
    let blockers: { catalogId: string | null; blocker: CatalogReinsertBlocker }[] | null = null;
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
      }
    } catch (error) {
      this.decisionErrors.set(videoId, error);
    }
    this.deciding.delete(videoId);
    await this.refresh([videoId]);
    // Said after the reading, which clears what an earlier answer said: the next reading
    // replaces this one.
    if (blockers) {
      this.blocked.set(videoId, blockers);
      this.changed();
    }
  }

  /** «Decline»: the candidate is closed and its file goes to the trash. */
  async decline(videoId: string): Promise<void> {
    const candidate = this.videos.get(videoId)?.candidate;
    if (!candidate || this.deciding.has(videoId)) return;
    this.deciding.add(videoId);
    this.blocked.delete(videoId);
    this.decisionErrors.delete(videoId);
    this.changed();
    try {
      await catalogReinsertApi.decline(this.teamId, candidate.id);
    } catch (error) {
      this.decisionErrors.set(videoId, error);
    }
    this.deciding.delete(videoId);
    await this.refresh([videoId]);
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

  // ------------------------------------------------------------ the poll

  /**
   * The videos whose state the server will change by itself. A replacement is watched for
   * `REINSERT_WATCH_MS`, then left to the server; a version being made is watched until it is
   * done, for its file is made by the app on this computer.
   */
  private moving(now = Date.now()): string[] {
    const ids: string[] = [];
    for (const video of this.videos.values()) {
      const id = video.videoMaterialId;
      const state = video.candidate?.state;
      if (this.jobs.has(id) || (state !== 'accepted' && state !== 'making')) {
        this.watching.delete(id);
        continue;
      }
      const watched = this.watching.get(id);
      if (!watched) this.watching.set(id, { since: now, polls: 0 });
      else if (state === 'accepted' && now - watched.since >= REINSERT_WATCH_MS) continue;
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
    this.running?.controller.abort();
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
