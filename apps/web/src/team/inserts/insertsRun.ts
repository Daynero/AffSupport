/**
 * The clips of the folders a space gives (100), looked at and sorted: one run a space, which goes on
 * when the settings are closed and stops with the page. Every few clips are kept on their own, so
 * nothing that cuts it short loses what was done; what is ready is given to the team on the way.
 * A short pause of the server is waited out: the very same request is asked again, and the server
 * knows it by its key, so nothing is looked at or paid for twice.
 *
 * Within the month of the team a batch costs nothing and says so (`price` 0): the server then never
 * takes чарунки for it. What is past the month is paid for by the press that showed the price, or, the
 * next days, out of the day's чарунки of whoever pressed.
 */

import { useSyncExternalStore } from 'react';
import { CLIP_LOOKS_BATCH, clipLooksPrice } from '@video-compressor/shared';
import { sortClips } from '../../api/clip-looks';
import {
  holdInserts,
  readInsertsWork,
  refreshInserts,
  type InsertsReview
} from '../../api/team-inserts';
import { refreshCredits } from '../../credits/store';
import type { TranslationKey } from '../../i18n';
import { mapLimited } from '../../lib/map-limited';
import { isPause, overPause } from '../../api/over-pause';
import { askPaid, paidFailure } from '../../studio/ai/paidStep';
import { studioAttempt } from '../../studio/diagnostics';
import { teamErrorCodeOf } from '../errors';
import { privateCacheActorEpoch, registerActorCache } from '../private-cache-scope';
import { insertsReview, refreshGivenInserts } from './givenStore';

const LOOKS_AT_ONCE = 4;
const FOLDERS_AT_ONCE = 2;
/** The server takes a run that was silent for 90 seconds for one whose page was closed. */
const WORD_EVERY_MS = 30_000;
/** What is ready is given to the team no more often than this, and at the end. */
const GIVE_EVERY_MS = 60_000;
/** A batch the model cannot take is passed by; this many of them mean it is not the clips. */
const FAILURES_MAX = 3;
/** A big folder is sorted in several calls, each of which keeps what it did. */
const SORT_CALLS = 8;

type Work = readonly { id: string; contents: readonly string[] }[];
export interface InsertBatch {
  folderId: string;
  contentIds: string[];
  price: number;
}

/** The clips in the batches they are looked at in: the first ones are the month's, the rest paid. */
export function insertBatches(work: Work, left: number): InsertBatch[] {
  let room = left;
  const seen = new Set<string>();
  return work.flatMap(({ id, contents }) => {
    const own = contents.filter(content => !seen.has(content) && seen.add(content));
    const batches: InsertBatch[] = [];
    for (let at = 0; at < own.length; at += CLIP_LOOKS_BATCH) {
      const contentIds = own.slice(at, at + CLIP_LOOKS_BATCH);
      const within = contentIds.length <= room;
      room = within ? room - contentIds.length : 0;
      batches.push({
        folderId: id,
        contentIds,
        price: within ? 0 : clipLooksPrice(contentIds.length)
      });
    }
    return batches;
  });
}

export const clipsOf = (batches: readonly InsertBatch[]) =>
  batches.reduce((sum, { contentIds }) => sum + contentIds.length, 0);
export const priceOf = (batches: readonly InsertBatch[]) =>
  batches.reduce((sum, { price }) => sum + price, 0);

/** The batches that so many чарунки are enough for, from the first one on. */
export function withinCells(batches: readonly InsertBatch[], cells: number): InsertBatch[] {
  let room = cells;
  const end = batches.findIndex(({ price }) => (room -= price) < 0);
  return batches.slice(0, end < 0 ? undefined : end);
}

export interface InsertsRunState {
  /** At work in this tab; null when it is not. */
  run: {
    done: number;
    total: number;
    sorting: boolean;
    /** The server does not answer for the moment: it is asked again by itself. */
    waiting: boolean;
  } | null;
  /**
   * Why the last one ended before its end: the shared words for `cause`, or `copy`. `job` is of one
   * the connection cut: the server may still hold the space for it, so it goes on under that name.
   */
  error: { copy: TranslationKey | null; cause: unknown; job: string | null } | null;
}

const IDLE: InsertsRunState = { run: null, error: null };
const states = new Map<string, InsertsRunState>();
const working = new Map<string, AbortController>();
const listeners = new Set<() => void>();

const put = (teamId: string, state: InsertsRunState) => {
  states.set(teamId, state);
  for (const listener of listeners) listener();
};
registerActorCache(() => {
  for (const controller of working.values()) controller.abort();
  working.clear();
  states.clear();
  queueMicrotask(() => {
    for (const listener of listeners) listener();
  });
});

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const useInsertsRun = (teamId: string): InsertsRunState =>
  useSyncExternalStore(subscribe, () => states.get(teamId) ?? IDLE);

/** Ends the run of this person, in whichever tab it is. */
export async function stopInserts(teamId: string): Promise<void> {
  const own = working.get(teamId);
  if (own) return own.abort();
  await holdInserts(teamId, crypto.randomUUID(), 'stop', 0, 0);
  await insertsReview.refresh(teamId);
}

const sortFolder = async (
  teamId: string,
  folderId: string,
  signal: AbortSignal,
  ask: <T>(call: () => Promise<T>) => Promise<T>
) => {
  let named = -1;
  for (let call = 0; call < SORT_CALLS && !signal.aborted; call += 1) {
    const { state, sorted, themes } = await ask(() => sortClips(teamId, folderId));
    // Naming the themes of a big folder may take a call of its own.
    if (state !== 'more' || (!sorted && themes === named)) return;
    named = themes;
  }
};

/**
 * Looks at what is left. Without `cells` nothing is paid for: no price was shown. With it, up to so
 * many чарунки are, and what they are not enough for is left for the next day; `of` are the clips
 * the price was of, and one added meanwhile waits for a press of its own.
 */
export async function startInserts(
  teamId: string,
  { left }: Pick<InsertsReview, 'left'>,
  { cells, of }: { cells?: number; of?: ReadonlySet<string> } = {}
): Promise<void> {
  if (working.has(teamId)) return;
  const mine = new AbortController();
  const { signal } = mine;
  working.set(teamId, mine);
  const epoch = privateCacheActorEpoch();
  const here = () => epoch === privateCacheActorEpoch();
  const job = states.get(teamId)?.error?.job ?? crypto.randomUUID();
  const trace = studioAttempt('looks', job);

  let done = 0;
  let total = 0;
  let sorting = 0;
  /** Somebody else has the run by now, or it was stopped from another tab. */
  let taken = false;
  let spent = false;
  let enough = false;
  let failures = 0;
  let failure: unknown = null;
  /** The server did not come back in time: nothing more is asked of it. */
  let lost = false;
  let asking = 0;
  let away = 0;
  let given = Date.now();

  const tell = () => {
    if (here() && !signal.aborted)
      put(teamId, {
        run: {
          done,
          total,
          sorting: sorting > 0 && done >= total,
          waiting: away > 0 && away === asking
        },
        error: null
      });
  };
  /** Asks again through a pause of the server; only for what it knows by its name or key. */
  const patiently = async <T>(ask: () => Promise<T>): Promise<T> => {
    let waits = false;
    const turn = (now: boolean) => {
      if (waits === now) return;
      waits = now;
      away += now ? 1 : -1;
      tell();
    };
    asking += 1;
    try {
      return await overPause(ask, {
        signal,
        pause: error => {
          // The answer was lost, not the request: the server is still at it.
          const still = waits && teamErrorCodeOf(error) === 'IDEMPOTENCY_CONFLICT';
          if (!still && !isPause(error)) return false;
          turn(true);
          trace('uncertain');
          return true;
        }
      });
    } catch (caught) {
      if (isPause(caught) && !signal.aborted) {
        lost = enough = true;
        failure = caught;
      }
      throw caught;
    } finally {
      asking -= 1;
      turn(false);
    }
  };
  const word = async (state: 'start' | 'run') => {
    const naming = state === 'run' && sorting > 0 && done >= total;
    const run = await holdInserts(teamId, job, naming ? 'sorting' : state, done, total);
    if (run?.job === job) return;
    taken = true;
    mine.abort();
  };
  const give = async () => {
    given = Date.now();
    await (lost || signal.aborted
      ? refreshInserts(teamId)
      : patiently(() => refreshInserts(teamId)));
    await refreshGivenInserts(teamId);
  };

  const look = async (batch: InsertBatch, salt = ''): Promise<void> => {
    if (signal.aborted || enough) return;
    const { folderId, contentIds, price } = batch;
    try {
      await patiently(() =>
        askPaid(
          {
            fn: 'clip-looks',
            price,
            body: { op: 'look', teamId, folderId, contentIds, inserts: true },
            about: null
          },
          salt
        )
      );
      trace('clips');
      done += contentIds.length;
      tell();
    } catch (caught) {
      // Stopped by hand while it waited: nothing went wrong.
      if (signal.aborted) return;
      const code = teamErrorCodeOf(caught);
      // Somebody is having them looked at in the Studio.
      if (code === 'IDEMPOTENCY_CONFLICT') return;
      if (code === 'INSUFFICIENT_CREDITS') {
        spent = enough = true;
        return;
      }
      const details = (caught as { details?: Record<string, unknown> } | null)?.details;
      if (paidFailure(code, details).freshKey && !salt) return look(batch, crypto.randomUUID());
      failure ??= caught;
      failures += 1;
      // One batch the model cannot take costs the others nothing; a limit stops them all.
      const own = code === 'MODEL_UNAVAILABLE' || code === 'MODEL_OUTPUT_REJECTED';
      if (!own || failures >= FAILURES_MAX) enough = true;
    }
  };

  tell();
  let words: ReturnType<typeof setInterval> | undefined;
  try {
    await patiently(() => word('start'));
    // A word that is lost is said again: the server waits for three of them.
    words = setInterval(() => void word('run').catch(() => undefined), WORD_EVERY_MS);
    const work = signal.aborted ? [] : await patiently(() => readInsertsWork(teamId));
    const every = insertBatches(work, left);
    const asked = every.filter(
      ({ price, contentIds }) => !price || !of || contentIds.every(id => of.has(id))
    );
    const batches = withinCells(asked, cells ?? 0);
    spent = cells !== undefined && batches.length < asked.length;
    total = clipsOf(batches);
    tell();
    await mapLimited(work, FOLDERS_AT_ONCE, async folder => {
      const own = batches.filter(({ folderId }) => folderId === folder.id);
      await mapLimited(own, LOOKS_AT_ONCE, batch => look(batch));
      if (signal.aborted || lost) return;
      sorting += 1;
      tell();
      await sortFolder(teamId, folder.id, signal, patiently).catch(caught => {
        if (!signal.aborted) failure ??= caught;
      });
      sorting -= 1;
      if (!signal.aborted && Date.now() - given > GIVE_EVERY_MS)
        await give().catch(() => undefined);
    });
    trace('results');
  } catch (caught) {
    if (!signal.aborted) failure ??= caught;
  }
  clearInterval(words);
  try {
    // What was done is the team's, however it ended.
    if (here() && !taken) {
      await give();
      await holdInserts(teamId, job, spent && !signal.aborted ? 'later' : 'stop', done, total);
    }
  } catch (caught) {
    failure ??= caught;
  }
  if (failure) trace('failed', 'failed');
  else if (signal.aborted) trace('cancelled', 'cancelled');
  else trace('charged', 'success');
  if (working.get(teamId) === mine) working.delete(teamId);
  if (!here()) return;
  if (cells) void refreshCredits();
  await insertsReview.refresh(teamId);
  const { copy } = paidFailure(teamErrorCodeOf(failure));
  put(teamId, {
    run: null,
    error: failure ? { copy, cause: failure, job: isPause(failure) ? job : null } : null
  });
}
