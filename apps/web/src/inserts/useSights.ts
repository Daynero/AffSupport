/**
 * The clips of the folders that are on, looked at: a model is shown the frames of each, says what
 * is in them, and sorts them into themes, which the plan then takes for folders.
 *
 * A press with the price on it begins a folder. From then on its new clips are looked at by
 * themselves, and what a closed tab left undone goes on. Each few clips are paid for and kept on
 * their own, so nothing that stops the work (the day's чарунки, the network) loses what was done.
 * A clip nobody looked at, or could not, is planned by its name as before: nothing waits for this.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CLIP_LOOKS_BATCH, clipLooksPrice, type FolderSights } from '@video-compressor/shared';
import { moveSpaceClip, readClipSights, sortClips } from '../api/clip-looks';
import { useAiWithheld } from '../credits/access';
import { refreshCredits } from '../credits/store';
import { useI18n } from '../i18n';
import { mapLimited } from '../lib/map-limited';
import { askPaid, paidFailure } from '../studio/ai/paidStep';
import { useMissingCredits } from '../studio/ai/usePaidStep';
import { studioAttempt } from '../studio/diagnostics';
import { teamErrorCodeOf, teamErrorMessageFor } from '../team/errors';
import type { SightsModel } from './model';

/** Batches on their way at once, and folders worked on at once. */
const LOOKS_AT_ONCE = 4;
const FOLDERS_AT_ONCE = 2;
/** What was added or repriced while the work ran is taken in another round. */
const ROUNDS = 3;

type Known = ReadonlyMap<string, FolderSights>;

interface Batch {
  folderId: string;
  contentIds: string[];
  price: number;
}

/** The clips of a folder nobody looked at, in the batches they are paid for in. */
export function lookBatches(folder: FolderSights): Batch[] {
  const waiting = folder.clips.filter(clip => clip.state === 'waiting');
  // In one order wherever it is asked from: two tabs then ask for the same batches, paid once.
  const ids = [...new Set(waiting.map(clip => clip.contentId))].sort();
  const batches: Batch[] = [];
  for (let at = 0; at < ids.length; at += CLIP_LOOKS_BATCH) {
    const contentIds = ids.slice(at, at + CLIP_LOOKS_BATCH);
    batches.push({ folderId: folder.id, contentIds, price: clipLooksPrice(contentIds.length) });
  }
  return batches;
}

const unsorted = (folder: FolderSights) =>
  folder.clips.some(clip => clip.state === 'seen' && !clip.sorted);

/** What is left to do in the folders that were begun, as one word to compare. */
const leftIn = (folders: readonly { id: string }[] | null, known: Known | null) =>
  (folders ?? [])
    .flatMap(({ id }) => {
      const folder = known?.get(id);
      return folder?.started ? folder.clips : [];
    })
    .filter(clip => clip.state === 'waiting' || (clip.state === 'seen' && !clip.sorted))
    .map(clip => clip.contentId + clip.state)
    .sort()
    .join();

export interface SightsHandle extends SightsModel {
  /** What is known of each folder, by its id; null before it was read, or when it cannot be. */
  known: Known | null;
  /** The first answer about these folders is on its way. */
  loading: boolean;
}

export function useSights(options: {
  teamId: string;
  /** The folders whose clips were read. */
  folders: readonly { id: string }[];
  flow: string;
}): SightsHandle {
  const { teamId, folders, flow } = options;
  const { t } = useI18n();
  const withheld = useAiWithheld();
  const [known, setKnown] = useState<Known | null>(null);
  const [answered, setAnswered] = useState<unknown>(null);
  const [progress, setProgress] = useState<SightsModel['progress']>(null);
  const [error, setError] = useState<string | null>(null);

  // Another reading of the clips is another list: a clip added meanwhile is asked about too.
  const asked = withheld || folders.length === 0 ? null : folders;
  const live = useRef({ teamId, asked, known, t });
  live.current = { teamId, asked, known, t };
  const running = useRef<AbortController | null>(null);
  // What was begun goes on by itself, once for each thing there is to do: a day without чарунки
  // or a clip that cannot be read is not asked about in a circle.
  const tried = useRef('');
  /** The person stopped it: it goes on when they press again. */
  const halted = useRef(false);

  useEffect(() => {
    if (!asked) return setKnown(null);
    const reading = new AbortController();
    readClipSights(
      teamId,
      asked.map(({ id }) => id),
      reading.signal
    )
      .then(found => found && new Map(found.map(folder => [folder.id, folder])))
      // Without it the clips are planned by their names, as they are on an older server.
      .catch(() => null)
      .then(found => {
        if (reading.signal.aborted) return;
        setKnown(found);
        setAnswered(asked);
      });
    return () => reading.abort();
  }, [teamId, asked]);

  useEffect(() => () => running.current?.abort(), [teamId]);

  const work = useCallback(
    async (byItself: boolean) => {
      if (running.current || !live.current.known) return;
      const mine = new AbortController();
      running.current = mine;
      const { signal } = mine;
      const trace = studioAttempt('looks', flow);
      let salt = '';
      let failure: unknown = null;
      let done = 0;
      let total = 0;
      const tell = (sorting = false) =>
        signal.aborted || setProgress({ done, total: Math.max(total, done), sorting });
      const stop = (caught: unknown) => {
        failure ??= caught;
        mine.abort();
      };

      const look = async ({ folderId, contentIds, price }: Batch, again = false): Promise<void> => {
        if (signal.aborted) return;
        try {
          await askPaid(
            {
              fn: 'clip-looks',
              price,
              body: { op: 'look', teamId, folderId, contentIds },
              about: null
            },
            salt
          );
          trace('clips');
          done += contentIds.length;
          tell();
        } catch (caught) {
          const code = teamErrorCodeOf(caught);
          // Some of them were looked at meanwhile: the next round asks for the rest.
          if (code === 'PRICE_CHANGED' || code === 'IDEMPOTENCY_CONFLICT') return;
          const details = (caught as { details?: Record<string, unknown> } | null)?.details;
          if (!paidFailure(code, details).freshKey || again) return stop(caught);
          salt = crypto.randomUUID();
          return look({ folderId, contentIds, price }, true);
        }
      };

      const finish = async (folder: FolderSights) => {
        await mapLimited(lookBatches(folder), LOOKS_AT_ONCE, batch => look(batch));
        if (signal.aborted) return;
        tell(true);
        await sortClips(teamId, folder.id).catch(stop);
        trace('results');
      };

      const reread = async (ids: readonly string[]) => {
        const found = await readClipSights(teamId, ids).catch(() => null);
        if (!found || live.current.teamId !== teamId) return null;
        const next = new Map(live.current.known);
        for (const folder of found) next.set(folder.id, folder);
        live.current.known = next;
        setKnown(next);
        return found;
      };

      setError(null);
      try {
        for (let round = 0; round < ROUNDS && !signal.aborted; round += 1) {
          const on = new Set(live.current.asked?.map(({ id }) => id));
          const left = [...(live.current.known?.values() ?? [])].filter(
            folder =>
              on.has(folder.id) &&
              (!byItself || folder.started) &&
              (lookBatches(folder).length > 0 || unsorted(folder))
          );
          if (!left.length) break;
          total =
            done +
            left.flatMap(lookBatches).reduce((sum, { contentIds }) => sum + contentIds.length, 0);
          tell();
          await mapLimited(left, FOLDERS_AT_ONCE, async folder => {
            if (signal.aborted) return;
            await finish(folder);
            await reread([folder.id]);
          });
        }
      } finally {
        running.current = null;
        tried.current = leftIn(live.current.asked, live.current.known);
        void refreshCredits();
        setProgress(null);
        if (failure) {
          trace('failed', 'failed');
          const code = teamErrorCodeOf(failure);
          const { copy } = paidFailure(code);
          // Work nobody asked for just now does not complain: the button says what is left.
          if (!byItself)
            setError(copy ? live.current.t(copy) : teamErrorMessageFor(failure, live.current.t));
        } else if (signal.aborted) trace('cancelled', 'cancelled');
        else trace('charged', 'success');
      }
    },
    [teamId, flow]
  );

  useEffect(() => {
    if (!known || !asked || answered !== asked || running.current || halted.current) return;
    const left = leftIn(asked, known);
    if (left && tried.current !== left) void work(true);
  }, [known, asked, answered, work]);

  const batches = useMemo(
    () => (asked ?? []).flatMap(({ id }) => (known?.has(id) ? lookBatches(known.get(id)!) : [])),
    [asked, known]
  );
  const price = batches.reduce((sum, batch) => sum + batch.price, 0);
  const missing = useMissingCredits(price || null);

  const move = useCallback((folderId: string, materialId: string, themeId: string | null) => {
    const { teamId: team, known: before } = live.current;
    const folder = before?.get(folderId);
    const clip = folder?.clips.find(entry => entry.materialId === materialId);
    if (!before || !folder || !clip) return;
    const put = (theme: string | null, sorted: boolean) =>
      setKnown(now => {
        const own = now?.get(folderId);
        if (!now || !own) return now;
        const clips = own.clips.map(entry =>
          entry.contentId === clip.contentId ? { ...entry, theme, sorted } : entry
        );
        return new Map(now).set(folderId, { ...own, clips });
      });
    setError(null);
    put(themeId, true);
    moveSpaceClip({ teamId: team, folderId, contentId: clip.contentId, themeId }).catch(caught => {
      put(clip.theme, clip.sorted);
      setError(teamErrorMessageFor(caught, live.current.t));
    });
  }, []);

  return {
    known: asked ? known : null,
    loading: asked !== null && answered !== asked && !asked.every(({ id }) => known?.has(id)),
    waiting: batches.reduce((sum, { contentIds }) => sum + contentIds.length, 0),
    unsorted: (asked ?? []).some(({ id }) => known?.has(id) && unsorted(known.get(id)!)),
    begun: (asked ?? []).some(({ id }) => known?.get(id)?.started),
    price,
    missing,
    progress,
    error,
    look: useCallback(() => {
      halted.current = false;
      void work(false);
    }, [work]),
    stop: useCallback(() => {
      halted.current = true;
      running.current?.abort();
    }, []),
    move
  };
}
