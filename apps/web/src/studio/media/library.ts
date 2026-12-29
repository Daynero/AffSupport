/**
 * The montage's media library (087): the one owner of what a montage draws from. Addresses, the
 * read grant, clip facts, still pictures, frames and sound peaks all pass through here, and
 * nothing else builds an address of the space's files or measures one.
 *
 * No React in this file. Every answer is the same object until it changes (the contract in
 * `montage/types.ts`), notifications of a burst of changes are one microtask, and work starts
 * only when somebody asks: a subscriber, an address, a picture, a wave.
 */

import {
  parseClipNote,
  SPACE_DERIVATIVE_SPRITE,
  spaceFilesUrl,
  type SpaceReadGrantResult
} from '@video-compressor/shared';
import {
  spaceMaterialOf,
  spaceStorageApi,
  type SpaceClipFacts,
  type SpaceMaterialFacts
} from '../../api/space-storage';
import { mapLimited } from '../../lib/map-limited';
import { privateCacheActorEpoch, registerPrivateCache } from '../../team/private-cache-scope';
import { forgetSpaceMediaUrl, stableSpaceMediaUrl } from '../../team/storage/spaceMediaUrls';
import type { ClipFacts, ClipSprite, SpaceMedia } from '../montage/types';
import { browserVideoFacts } from './browserFacts';
import { createFileCopies, readPart, type PartRead } from './copies';
import { GRANT_RENEW_MARGIN_MS, GRANT_RENEW_RETRY_MS, renewDelay } from './grant';
import {
  peaksFromBytes,
  readPeaks,
  storedPeaks,
  storePeaks,
  type Peaks,
  type PeaksRead
} from './peaks';

/** Pictures loading at once; the browser keeps six connections to a host, and the player needs some. */
export const PICTURE_LOADS_AT_ONCE = 6;
/** A file whose sound could not be read because of the network is tried again after this. */
export const PEAKS_RETRY_MS = 30_000;
/** `materials/read` takes this many ids a call. */
const LOOKUP_CHUNK = 100;
/** Files measured in the browser at once, for those the server has no length for. */
const MEASURE_AT_ONCE = 4;

/** What the library leans on; the tests put their own in place. */
export interface SpaceMediaDeps {
  readGrant: (teamId: string, options: { refresh?: boolean }) => Promise<SpaceReadGrantResult>;
  clipFacts: (
    teamId: string,
    materialIds: readonly string[],
    signal?: AbortSignal
  ) => Promise<SpaceClipFacts[] | null>;
  readMaterials: (
    teamId: string,
    materialIds: readonly string[]
  ) => Promise<readonly { id: string; lifecycle: string }[]>;
  materialOf: (teamId: string, materialId: string) => SpaceMaterialFacts | null;
  /** Loads a picture; resolves with its size, rejects when the host refuses it. */
  loadImage: (url: string, signal: AbortSignal) => Promise<{ width: number; height: number }>;
  readPeaks: (url: string, signal: AbortSignal) => Promise<PeaksRead>;
  readPart: (url: string, from: number, signal: AbortSignal) => Promise<PartRead>;
  measure: (
    url: string,
    signal: AbortSignal
  ) => Promise<{ durationMs: number; width: number; height: number } | null>;
  now: () => number;
}

function loadImage(url: string, signal: AbortSignal): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const abort = () => {
      image.src = '';
      reject(new Error('ABORTED'));
    };
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    image.onload = () => {
      signal.removeEventListener('abort', abort);
      resolve({ width: image.naturalWidth, height: image.naturalHeight });
    };
    image.onerror = () => {
      signal.removeEventListener('abort', abort);
      reject(new Error('IMAGE'));
    };
    image.src = url;
  });
}

const defaultDeps: SpaceMediaDeps = {
  readGrant: (teamId, options) => spaceStorageApi.readGrant(teamId, options),
  clipFacts: (teamId, ids, signal) => spaceStorageApi.clipFacts(teamId, ids, signal),
  readMaterials: (teamId, ids) => spaceStorageApi.readMaterials(teamId, ids),
  materialOf: spaceMaterialOf,
  loadImage,
  readPeaks,
  readPart,
  measure: (url, signal) => browserVideoFacts(url, signal),
  now: () => Date.now()
};

type Variant = 'tile' | 'sprite';

interface Picture {
  status: 'resolving' | 'queued' | 'loading' | 'ready' | 'failed';
  key: string;
  variant: Variant;
  url: string | null;
  width: number;
  height: number;
  /** When it last failed, and how many times: a file's picture may simply not be made yet. */
  failedAt: number;
  failures: number;
  /** The sprite as it was last handed out; one object while its facts stay the same. */
  sprite: ClipSprite | null;
}

/** A failed picture is asked for again after this, at most `PICTURE_ATTEMPTS` times in all. */
export const PICTURE_RETRY_MS = 15_000;
export const PICTURE_ATTEMPTS = 5;

/** A file's peaks could not be read for a reason that may pass (the network). */
const FAILED = Symbol('peaks read failed');

const sameFacts = (a: ClipFacts, b: ClipFacts) =>
  a.contentId === b.contentId &&
  a.name === b.name &&
  a.folder === b.folder &&
  a.durationMs === b.durationMs &&
  a.width === b.width &&
  a.height === b.height &&
  a.spriteSpanMs === b.spriteSpanMs &&
  a.gone === b.gone &&
  a.space === b.space &&
  JSON.stringify(a.hints ?? null) === JSON.stringify(b.hints ?? null);

/** What the library holds besides the contract: the scope hook of `registerPrivateCache`. */
interface Scoped {
  scopeChanged(): void;
}
const live = new Set<Scoped>();
registerPrivateCache(() => {
  for (const library of live) library.scopeChanged();
});

export function createSpaceMedia(
  teamId: string,
  overrides: Partial<SpaceMediaDeps> = {}
): SpaceMedia {
  const deps: SpaceMediaDeps = { ...defaultDeps, ...overrides };
  const aborter = new AbortController();
  let disposed = false;
  let actorEpoch = privateCacheActorEpoch();

  // ------------------------------------------------------------ notifications

  const listeners = new Set<() => void>();
  let notifying = false;
  const notify = () => {
    if (notifying || disposed) return;
    notifying = true;
    queueMicrotask(() => {
      notifying = false;
      for (const listener of [...listeners]) listener();
    });
  };

  // ------------------------------------------------------------ the read grant

  let grant: SpaceReadGrantResult | null = null;
  /** Counts grants taken, so a picture that failed can tell whether a newer one exists. */
  let grantVersion = 0;
  let touched = false;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let renewing: Promise<void> | null = null;
  let renewedAt = -Infinity;
  let firstGrant: Promise<void> | null = null;
  let grantWaiters: (() => void)[] = [];

  const demanded = () => listeners.size > 0 || touched;

  const setGrant = (next: SpaceReadGrantResult) => {
    grant = next;
    grantVersion += 1;
    const waiting = grantWaiters;
    grantWaiters = [];
    for (const wake of waiting) wake();
    schedule();
    notify();
    pumpPictures();
    copies.resume();
  };

  /** One attempt; true when a grant came. A failure is tried again after a while. */
  const takeGrant = async (refresh: boolean): Promise<boolean> => {
    try {
      const next = await deps.readGrant(teamId, refresh ? { refresh: true } : {});
      if (disposed) return false;
      setGrant(next);
      return true;
    } catch {
      if (disposed) return false;
      clearTimeout(timer);
      if (demanded()) timer = setTimeout(() => void renew(), GRANT_RENEW_RETRY_MS);
      return false;
    }
  };

  function schedule(): void {
    clearTimeout(timer);
    if (!grant || !demanded() || disposed) return;
    timer = setTimeout(() => void renew(), renewDelay(Date.parse(grant.expiresAt), deps.now()));
  }

  const renew = (): Promise<void> => {
    if (!renewing) renewedAt = deps.now();
    renewing ??= takeGrant(true)
      .then(() => undefined)
      .finally(() => {
        renewing = null;
      });
    return renewing;
  };

  const ensureGrant = () => {
    if (grant || firstGrant || disposed) return;
    firstGrant = takeGrant(false)
      .then(() => undefined)
      .finally(() => {
        firstGrant = null;
      });
  };

  const runsOut = () =>
    grant !== null && Date.parse(grant.expiresAt) - deps.now() <= GRANT_RENEW_MARGIN_MS;

  // A sleeping computer or a hidden tab does not run timers on time: look again on return.
  const wake = () => {
    if (disposed || document.visibilityState === 'hidden') return;
    if (!grant) return ensureGrant();
    if (runsOut()) void renew();
  };

  /** Starts or stops the grant's upkeep: only a library somebody uses keeps one alive. */
  const syncDemand = () => {
    const wanted = demanded() && !disposed;
    if (wanted === running) return;
    running = wanted;
    if (wanted) {
      document.addEventListener('visibilitychange', wake);
      window.addEventListener('focus', wake);
      if (grant) schedule();
      else ensureGrant();
    } else {
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
      clearTimeout(timer);
    }
  };

  const touch = () => {
    if (touched) return;
    touched = true;
    syncDemand();
  };

  const whenGrant = (): Promise<void> =>
    grant || disposed ? Promise.resolve() : new Promise(resolve => grantWaiters.push(resolve));

  // ------------------------------------------------------------ facts and content addresses

  const factsOf = new Map<string, ClipFacts>();

  const liveContentId = (key: string): string | null => {
    const facts = factsOf.get(key);
    if (facts?.gone) return null;
    return facts?.contentId ?? deps.materialOf(teamId, key)?.contentId ?? null;
  };

  /** Files nobody here has listed: looked up together, in one call a hundred, never one by one. */
  const lookups = new Map<string, ((contentId: string | null) => void)[]>();
  let lookupScheduled = false;

  const flushLookups = async () => {
    lookupScheduled = false;
    const waiting = new Map(lookups);
    lookups.clear();
    const ids = [...waiting.keys()];
    const trashed = new Set<string>();
    let failed = false;
    try {
      const chunks: string[][] = [];
      for (let at = 0; at < ids.length; at += LOOKUP_CHUNK)
        chunks.push(ids.slice(at, at + LOOKUP_CHUNK));
      for (const snapshots of await Promise.all(
        chunks.map(chunk => deps.readMaterials(teamId, chunk))
      ))
        for (const snapshot of snapshots)
          if (snapshot.lifecycle !== 'active') trashed.add(snapshot.id);
    } catch {
      failed = true;
    }
    for (const [key, resolvers] of waiting) {
      const contentId = failed || disposed || trashed.has(key) ? null : liveContentId(key);
      for (const resolve of resolvers) resolve(contentId);
    }
  };

  const resolveContent = (key: string): Promise<string | null> => {
    const known = liveContentId(key);
    if (known || factsOf.get(key)?.gone) return Promise.resolve(known);
    return new Promise(resolve => {
      const resolvers = lookups.get(key);
      if (resolvers) resolvers.push(resolve);
      else lookups.set(key, [resolve]);
      if (lookupScheduled) return;
      lookupScheduled = true;
      queueMicrotask(() => void flushLookups());
    });
  };

  const fileUrl = (contentId: string): string | null => {
    if (!grant) return null;
    try {
      return spaceFilesUrl({
        filesOrigin: grant.filesOrigin,
        teamId,
        contentId,
        grant: grant.grant
      });
    } catch {
      return null;
    }
  };

  /** Reads a file from its address; a refused grant is renewed once, as a player's would be. */
  const readWithGrant = async <Read extends { state: string; status?: number }>(
    contentId: string,
    read: (url: string) => Promise<Read>
  ): Promise<Read | { state: 'failed' }> => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await whenGrant();
      const url = disposed ? null : fileUrl(contentId);
      if (!url) break;
      const answer = await read(url);
      const refused = answer.status === 401 || answer.status === 403;
      if (answer.state !== 'failed' || !refused || attempt > 0) return answer;
      await renew();
    }
    return { state: 'failed' };
  };

  // ------------------------------------------------------------ whole copies

  const copies = createFileCopies({
    read: (contentId, from, signal) =>
      readWithGrant<PartRead>(contentId, url => deps.readPart(url, from, signal)),
    changed: notify
  });

  // ------------------------------------------------------------ still pictures

  const pictures = new Map<string, Picture>();
  /** Waiting to load, the one asked last at the end: it is the one the person is looking at. */
  const queue: string[] = [];
  let loading = 0;

  const pictureId = (variant: Variant, key: string) => `${variant}:${key}`;

  const dropQueued = (id: string) => {
    const at = queue.indexOf(id);
    if (at >= 0) queue.splice(at, 1);
  };

  const loadPicture = async (id: string, picture: Picture) => {
    const own = () => pictures.get(id) === picture && !disposed;
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const contentId = liveContentId(picture.key);
        if (!contentId || !grant) break;
        const startedWith = grantVersion;
        try {
          const url = stableSpaceMediaUrl({
            teamId,
            contentId,
            variant: picture.variant,
            filesOrigin: grant.filesOrigin,
            grant: grant.grant
          });
          const size = await deps.loadImage(url, aborter.signal);
          if (!own()) return;
          picture.url = url;
          picture.width = size.width;
          picture.height = size.height;
          picture.status = 'ready';
          return;
        } catch {
          if (!own()) return;
          // The kept address was refused (its grant ran out and the browser no longer has the
          // bytes): forget it and try once more from the current grant.
          forgetSpaceMediaUrl(teamId, contentId, picture.variant);
          if (attempt === 0 && grantVersion === startedWith) await renew();
        }
      }
      if (own()) fail(picture);
    } finally {
      loading -= 1;
      if (own()) notify();
      pumpPictures();
    }
  };

  function pumpPictures(): void {
    while (!disposed && grant && loading < PICTURE_LOADS_AT_ONCE && queue.length) {
      const id = queue.pop()!;
      const picture = pictures.get(id);
      if (!picture || picture.status !== 'queued') continue;
      picture.status = 'loading';
      loading += 1;
      void loadPicture(id, picture);
    }
  }

  /** The one timer: tells once when the nearest failed picture may be tried again. */
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleRetry = () => {
    clearTimeout(retryTimer);
    retryTimer = undefined;
    if (disposed) return;
    const now = deps.now();
    let soonest = Infinity;
    for (const picture of pictures.values())
      if (picture.status === 'failed' && picture.failures < PICTURE_ATTEMPTS) {
        const due = picture.failedAt + PICTURE_RETRY_MS;
        if (due > now) soonest = Math.min(soonest, due);
      }
    if (soonest === Infinity) return;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      notify();
      scheduleRetry();
    }, soonest - now);
  };

  const fail = (picture: Picture) => {
    picture.status = 'failed';
    picture.failures += 1;
    picture.failedAt = deps.now();
    scheduleRetry();
  };

  const startPicture = (id: string, picture: Picture) => {
    picture.status = 'resolving';
    void resolveContent(picture.key).then(contentId => {
      if (pictures.get(id) !== picture || disposed) return;
      if (!contentId) {
        fail(picture);
        return notify();
      }
      picture.status = 'queued';
      queue.push(id);
      pumpPictures();
    });
  };

  const askPicture = (variant: Variant, key: string): Picture => {
    const id = pictureId(variant, key);
    const known = pictures.get(id);
    if (known) {
      if (known.status === 'queued' && queue[queue.length - 1] !== id) {
        dropQueued(id);
        queue.push(id);
      } else if (
        known.status === 'failed' &&
        known.failures < PICTURE_ATTEMPTS &&
        deps.now() - known.failedAt >= PICTURE_RETRY_MS
      )
        startPicture(id, known);
      return known;
    }
    touch();
    const picture: Picture = {
      status: 'resolving',
      key,
      variant,
      url: null,
      width: 0,
      height: 0,
      failedAt: 0,
      failures: 0,
      sprite: null
    };
    pictures.set(id, picture);
    startPicture(id, picture);
    return picture;
  };

  const forgetPictures = (key: string) => {
    for (const variant of ['tile', 'sprite'] as const) {
      const id = pictureId(variant, key);
      dropQueued(id);
      pictures.delete(id);
    }
  };

  // ------------------------------------------------------------ sound

  /** What was read in this session, by the file's content: it never changes under its address. */
  const peaksOfContent = new Map<string, Promise<Peaks | null | typeof FAILED>>();
  const peaksFailedAt = new Map<string, number>();
  const peaksQueue: { contentId: string; resolve: (read: Peaks | null | typeof FAILED) => void }[] =
    [];
  let peaksBusy = false;

  const fetchPeaks = async (contentId: string): Promise<PeaksRead> => {
    const copy = copies.blob(contentId);
    if (copy) {
      const peaks = await peaksFromBytes(await copy.arrayBuffer());
      return peaks ? { state: 'peaks', peaks } : { state: 'silent' };
    }
    return readWithGrant<PeaksRead>(contentId, url => deps.readPeaks(url, aborter.signal));
  };

  const pumpPeaks = async () => {
    if (peaksBusy || disposed) return;
    // The file asked for last is the one on screen now.
    const job = peaksQueue.pop();
    if (!job) return;
    peaksBusy = true;
    try {
      const read = await fetchPeaks(job.contentId);
      if (read.state === 'peaks') {
        await storePeaks(job.contentId, read.peaks);
        job.resolve(read.peaks);
      } else if (read.state === 'silent') {
        await storePeaks(job.contentId, null);
        job.resolve(null);
      } else job.resolve(FAILED);
    } finally {
      peaksBusy = false;
      void pumpPeaks();
    }
  };

  const readSound = async (contentId: string): Promise<Peaks | null | typeof FAILED> => {
    const stored = await storedPeaks(contentId);
    if (stored !== undefined) return stored;
    return new Promise(resolve => {
      peaksQueue.push({ contentId, resolve });
      void pumpPeaks();
    });
  };

  // ------------------------------------------------------------ changing facts

  const resetFile = (key: string) => {
    forgetPictures(key);
  };

  /** Puts facts in; what did not change keeps its object. True when something did. */
  const commit = (list: readonly ClipFacts[]): boolean => {
    let changed = false;
    for (const facts of list) {
      const before = factsOf.get(facts.key);
      if (before && sameFacts(before, facts)) continue;
      if (before && before.contentId !== facts.contentId) resetFile(facts.key);
      factsOf.set(facts.key, facts);
      changed = true;
    }
    if (changed) notify();
    return changed;
  };

  const factsFromRow = (row: SpaceClipFacts, before: ClipFacts | undefined): ClipFacts => {
    const hints = parseClipNote(row.note);
    const same = before && !before.gone && before.contentId === row.contentId;
    const durationMs = row.durationMs ?? (same ? before.durationMs : 0);
    return {
      key: row.id,
      contentId: row.contentId,
      name: row.name,
      folder: before?.folder ?? '',
      durationMs,
      width: row.width ?? (same ? before.width : null),
      height: row.height ?? (same ? before.height : null),
      ...(row.spriteSpanMs != null ? { spriteSpanMs: row.spriteSpanMs } : {}),
      ...(hints ? { hints } : {}),
      ...(before?.space ? { space: before.space } : {})
    };
  };

  /** Measures in the browser the files the server had no length for, and puts it in. */
  const measureMissing = async (keys: readonly string[]) => {
    await mapLimited(keys, MEASURE_AT_ONCE, async key => {
      const facts = factsOf.get(key);
      if (!facts?.contentId || facts.gone) return;
      await whenGrant();
      const url = disposed ? null : fileUrl(facts.contentId);
      if (!url) return;
      const measured = await deps.measure(url, aborter.signal).catch(() => null);
      const current = factsOf.get(key);
      if (!measured || !current || current.contentId !== facts.contentId) return;
      commit([
        {
          ...current,
          durationMs: Math.round(measured.durationMs),
          width: current.width ?? measured.width,
          height: current.height ?? measured.height
        }
      ]);
    });
  };

  /** What the space says now about `keys`, from the facts call. */
  const applyRows = (keys: readonly string[], rows: readonly SpaceClipFacts[]): string[] => {
    const byId = new Map(rows.map(row => [row.id, row]));
    const next: ClipFacts[] = [];
    const unmeasured: string[] = [];
    for (const key of keys) {
      const before = factsOf.get(key);
      const row = byId.get(key);
      if (!row) {
        if (before && !before.gone) next.push({ ...before, gone: true });
        continue;
      }
      const facts = factsFromRow(row, before);
      if (!facts.durationMs) unmeasured.push(key);
      next.push(facts);
    }
    commit(next);
    return unmeasured;
  };

  /** The same, for a server without the facts call: whether the file is there and the same. */
  const applySnapshots = async (keys: readonly string[]): Promise<string[]> => {
    const chunks: string[][] = [];
    for (let at = 0; at < keys.length; at += LOOKUP_CHUNK)
      chunks.push(keys.slice(at, at + LOOKUP_CHUNK));
    const snapshots = (
      await Promise.all(chunks.map(chunk => deps.readMaterials(teamId, chunk)))
    ).flat();
    const alive = new Set(
      snapshots.filter(item => item.lifecycle === 'active').map(item => item.id)
    );
    const next: ClipFacts[] = [];
    const unmeasured: string[] = [];
    for (const key of keys) {
      const before = factsOf.get(key);
      if (!alive.has(key)) {
        if (before && !before.gone) next.push({ ...before, gone: true });
        continue;
      }
      const known = deps.materialOf(teamId, key);
      const contentId = known?.contentId ?? null;
      if (before && !before.gone && before.contentId === contentId) continue;
      // A replaced file, or one learned now: its length is measured, as nothing else says it.
      next.push({
        key,
        contentId,
        name: known?.name ?? before?.name ?? '',
        folder: before?.folder ?? '',
        durationMs: 0,
        width: null,
        height: null
      });
      unmeasured.push(key);
    }
    commit(next);
    return unmeasured;
  };

  // ------------------------------------------------------------ the contract

  const library: SpaceMedia & Scoped = {
    facts: key => factsOf.get(key) ?? null,

    url(key) {
      touch();
      const contentId = liveContentId(key);
      if (!contentId) return null;
      const copy = copies.url(contentId);
      if (copy) return copy;
      // The computer slept and woke with this page before it, so nothing called `wake`.
      if (!disposed && runsOut() && deps.now() - renewedAt >= GRANT_RENEW_RETRY_MS) void renew();
      return fileUrl(contentId);
    },

    hold(files) {
      if (disposed) return;
      touch();
      copies.want(
        files.flatMap(({ key, ...file }) => {
          const id = liveContentId(key);
          return id ? [{ ...file, id }] : [];
        })
      );
    },

    tile(key) {
      const picture = askPicture('tile', key);
      return picture.status === 'ready' ? picture.url : null;
    },

    sprite(key) {
      const picture = askPicture('sprite', key);
      if (picture.status !== 'ready' || !picture.url) return null;
      const facts = factsOf.get(key);
      const durationMs = facts?.durationMs ?? 0;
      // A span past the file's own length is no span at all.
      const spanMs =
        facts?.spriteSpanMs !== undefined &&
        facts.spriteSpanMs > 0 &&
        facts.spriteSpanMs < durationMs
          ? facts.spriteSpanMs
          : undefined;
      if (picture.sprite?.durationMs !== durationMs || picture.sprite.spanMs !== spanMs) {
        const { frames, columns } = SPACE_DERIVATIVE_SPRITE;
        const rows = Math.ceil(frames / columns);
        picture.sprite = {
          url: picture.url,
          columns,
          rows,
          frames,
          aspect: picture.width / columns / (picture.height / rows),
          durationMs,
          ...(spanMs !== undefined ? { spanMs } : {})
        };
      }
      return picture.sprite;
    },

    async peaks(key) {
      touch();
      const contentId = await resolveContent(key);
      if (!contentId || disposed) return null;
      const failedAt = peaksFailedAt.get(contentId);
      if (failedAt !== undefined && deps.now() - failedAt < PEAKS_RETRY_MS) return null;
      let read = peaksOfContent.get(contentId);
      if (!read) {
        read = readSound(contentId);
        peaksOfContent.set(contentId, read);
      }
      const answer = await read;
      if (answer === FAILED) {
        peaksOfContent.delete(contentId);
        peaksFailedAt.set(contentId, deps.now());
        return null;
      }
      peaksFailedAt.delete(contentId);
      return answer;
    },

    renew,

    subscribe(listener) {
      listeners.add(listener);
      syncDemand();
      return () => {
        listeners.delete(listener);
        syncDemand();
      };
    },

    remember(list) {
      commit(list);
    },

    async refresh(keys, signal) {
      const wanted = [...new Set(keys)];
      if (!wanted.length || disposed) return;
      try {
        const rows = await deps.clipFacts(teamId, wanted, signal);
        if (disposed || signal?.aborted) return;
        const unmeasured = rows ? applyRows(wanted, rows) : await applySnapshots(wanted);
        if (unmeasured.length && !disposed) await measureMissing(unmeasured);
      } catch {
        // What could not be read stays as it was.
      }
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      aborter.abort();
      clearTimeout(timer);
      clearTimeout(retryTimer);
      syncDemand();
      listeners.clear();
      copies.clear();
      for (const wakeUp of grantWaiters) wakeUp();
      grantWaiters = [];
      queue.length = 0;
      pictures.clear();
      for (const waiting of peaksQueue.splice(0)) waiting.resolve(FAILED);
      for (const resolvers of lookups.values()) for (const resolve of resolvers) resolve(null);
      lookups.clear();
      live.delete(library);
    },

    scopeChanged() {
      if (disposed) return;
      // A grant is the person's: whatever the change of scope, the next one is asked for anew.
      grant = null;
      clearTimeout(timer);
      renewing = null;
      firstGrant = null;
      if (privateCacheActorEpoch() !== actorEpoch) {
        actorEpoch = privateCacheActorEpoch();
        factsOf.clear();
        copies.clear();
        pictures.clear();
        clearTimeout(retryTimer);
        queue.length = 0;
        peaksOfContent.clear();
        peaksFailedAt.clear();
      }
      if (demanded()) ensureGrant();
      notify();
    }
  };
  live.add(library);
  return library;
}
