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
import { teamApi } from '../../../api/team';
import { clearPreviewUrlCache } from '../../preview-url-cache';
import {
  privateCacheActor,
  privateCacheActorEpoch,
  registerPrivateCache
} from '../../private-cache-scope';

/** How often the server is asked about a replacement under way or a candidate being made. */
export const REINSERT_POLL_MS = 5_000;

/** One video asked of the window: the catalog it was asked from is the one it is registered for. */
export interface ReinsertAsk {
  videoId: string;
  videoName: string;
  catalogId: string;
  /** `<name> — вставки.mp4`, in the person's language. */
  outputName: string;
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
  /** Candidates whose round was asked for: once each, whatever the polls say after. */
  private requested = new Set<string>();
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

  /** Asks the server about these videos; an error leaves what was known. */
  async refresh(videoIds: readonly string[]): Promise<void> {
    if (!videoIds.length) return;
    try {
      const videos = await catalogReinsertApi.read(this.teamId, videoIds);
      for (const video of videos) this.videos.set(video.videoMaterialId, video);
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

  /** A failed try is put away; the video is back at the preparation. */
  dismiss(videoId: string): void {
    if (this.jobs.get(videoId)?.phase === 'failed' && this.jobs.delete(videoId)) this.changed();
  }

  private async next(): Promise<void> {
    if (this.running) return;
    const job = [...this.jobs.values()].find(entry => entry.phase === 'waiting');
    if (!job) return;
    const controller = new AbortController();
    this.running = { videoId: job.videoId, controller };
    this.update(job.videoId, { phase: 'making', stage: null });
    try {
      // The new file goes into the video's own folder.
      const [video] = await spaceStorageApi.readMaterials(this.teamId, [job.videoId]);
      const destination = video?.parentMaterialId ?? spaceRootOf(this.teamId);
      if (!destination) throw new Error('destination');
      // The maker is the Studio's code: loaded when a video is made, not with the manager.
      const { makeReinsertVersion } = await import('../../../inserts/reinsertVersion');
      const made = await makeReinsertVersion({
        teamId: this.teamId,
        video: { id: job.videoId, name: video?.name ?? job.videoName },
        folders: job.folders,
        destinationFolderId: destination,
        outputName: job.outputName,
        ...(job.seed ? { seed: job.seed } : {}),
        signal: controller.signal,
        onStage: stage => this.update(job.videoId, { stage })
      });
      await catalogReinsertApi.register({
        teamId: this.teamId,
        videoMaterialId: job.videoId,
        catalogId: job.catalogId,
        operationId: made.operationId,
        ...(job.replaces ? { replaces: job.replaces } : {})
      });
      this.jobs.delete(job.videoId);
      this.running = null;
      await this.refresh([job.videoId]);
    } catch (error) {
      this.running = null;
      if (controller.signal.aborted || isAbort(error)) this.jobs.delete(job.videoId);
      else this.update(job.videoId, { phase: 'failed', stage: null, error });
      this.changed();
    } finally {
      if (this.running?.controller === controller) this.running = null;
      void this.next();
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
    try {
      const answer = await catalogReinsertApi.accept({
        teamId: this.teamId,
        candidateId: candidate.id,
        previousName
      });
      if (answer.state === 'blocked') this.blocked.set(videoId, answer.blockers);
      else {
        // The video kept its id and changed its content: every address of it is stale.
        clearPreviewUrlCache();
      }
    } catch (error) {
      this.decisionErrors.set(videoId, error);
    }
    this.deciding.delete(videoId);
    await this.refresh([videoId]);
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
   * A catalog of the `round` lane writes the new video on its next round. Once the copy is
   * ready, this page asks for that round now — once per candidate; a closed page leaves it to
   * the schedule. The `publication` lane needs nothing from the page.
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
      this.requested.add(candidate.id);
      if (!catalogIds.length || !actor) continue;
      try {
        // The candidate's id is the command's: a second tab asking it again asks the same.
        await teamApi.requestCatalogUpdateCommand(this.teamId, actor, {
          commandId: candidate.id,
          catalogIds
        });
      } catch {
        // The schedule does it.
      }
    }
  }

  // ------------------------------------------------------------ the poll

  /** The videos whose state the server will change by itself. */
  private moving(): string[] {
    return [...this.videos.values()]
      .filter(
        video =>
          !this.jobs.has(video.videoMaterialId) &&
          (video.candidate?.state === 'accepted' || video.candidate?.state === 'making')
      )
      .map(video => video.videoMaterialId);
  }

  private schedule() {
    if (this.timer || !this.moving().length) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      const ids = this.moving();
      if (ids.length) void this.refresh(ids);
    }, REINSERT_POLL_MS);
  }

  /** Stops everything (tests, and the person's change). */
  dispose(): void {
    this.running?.controller.abort();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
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
