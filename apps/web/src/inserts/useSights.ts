/**
 * The clips of the folders that are on, looked at: a model is shown the frames of each, says what
 * is in them, and sorts them into themes, which the plan then takes for folders.
 *
 * A press with the price on it begins a folder. From then on its new clips are looked at by
 * themselves for the person who pressed, until they stop it, and what a closed tab left undone
 * goes on. Each few clips are paid for and kept on their own, so nothing that stops the work (the
 * day's чарунки, the network) loses what was done, and what was looked at is sorted even then.
 * A clip nobody looked at, or could not, is planned by its name as before: nothing waits for this.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AI_PRICE_VERSION,
  CLIP_LOOKS_BATCH,
  clipLooksPrice,
  type FolderSights
} from '@video-compressor/shared';
import { moveSpaceClip, readClipSights, sortClips, stopClipLooks } from '../api/clip-looks';
import { useCellsKnown } from '../credits/access';
import { refreshCredits, useCredits } from '../credits/store';
import { useI18n } from '../i18n';
import { mapLimited } from '../lib/map-limited';
import { askPaid, paidFailure } from '../studio/ai/paidStep';
import { studioAttempt } from '../studio/diagnostics';
import { teamErrorCodeOf, teamErrorMessageFor } from '../team/errors';
import type { SightsModel } from './model';

/** Batches of a folder on their way at once, and folders worked on at once. */
const LOOKS_AT_ONCE = 4;
const FOLDERS_AT_ONCE = 2;
/** What was added while the work ran is taken in another round. */
const ROUNDS = 3;
/** A batch the model cannot take is passed by; this many of them mean it is not the clips. */
const FAILURES_MAX = 3;
/** A big folder is sorted in several calls, each of which keeps what it did. */
const SORT_CALLS = 8;
/** The themes are a help to the plan: it does not wait longer than this to know them. */
const READ_WAIT_MS = 15_000;

type Known = ReadonlyMap<string, FolderSights>;

interface Batch {
  folderId: string;
  contentIds: string[];
  price: number;
}

/**
 * The clips nobody looked at, in the batches they are paid for in. A file that lies in several of
 * the folders is looked at once.
 */
export function lookBatches(
  folders: readonly FolderSights[],
  except: ReadonlySet<string> = new Set()
): Batch[] {
  const taken = new Set(except);
  return folders.flatMap(folder => {
    // In one order wherever it is asked from: two tabs then ask for the same batches, paid once.
    const ids = [
      ...new Set(
        folder.clips.filter(clip => clip.state === 'waiting').map(({ contentId }) => contentId)
      )
    ]
      .filter(id => !taken.has(id))
      .sort();
    const batches: Batch[] = [];
    for (let at = 0; at < ids.length; at += CLIP_LOOKS_BATCH) {
      const contentIds = ids.slice(at, at + CLIP_LOOKS_BATCH);
      batches.push({ folderId: folder.id, contentIds, price: clipLooksPrice(contentIds.length) });
    }
    for (const id of ids) taken.add(id);
    return batches;
  });
}

const clipsIn = (batches: readonly Batch[]) =>
  batches.reduce((sum, { contentIds }) => sum + contentIds.length, 0);

const unsorted = (folder: FolderSights) =>
  folder.clips.some(clip => clip.state === 'seen' && !clip.sorted);

/** The folders that are on and that the person may have looked at. */
const editableOf = (folders: readonly { id: string }[] | null, known: Known | null) =>
  (folders ?? []).flatMap(({ id }) => {
    const folder = known?.get(id);
    return folder?.editable ? [folder] : [];
  });

/** What is left to do in the folders that were begun, as one word to compare. */
const leftIn = (folders: readonly { id: string }[] | null, known: Known | null) =>
  editableOf(folders, known)
    .flatMap(folder => (folder.started ? folder.clips : []))
    .filter(clip => clip.state === 'waiting' || (clip.state === 'seen' && !clip.sorted))
    .map(clip => clip.contentId + clip.state)
    .sort()
    .join();

/** What the button was pressed for: the folders its price was of. */
interface Pressed {
  sortOnly: boolean;
  folderIds: readonly string[];
}

/** Kept with the space, so a page opened later does not go on by itself. */
const tellStop = (teamId: string, folderIds: readonly string[]) => {
  if (folderIds.length) void stopClipLooks(teamId, folderIds).catch(() => undefined);
};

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
  // Not before it is known: nothing here may flash before a person it is not for.
  const paid = useCellsKnown();
  const { status: credits } = useCredits(false);
  const [known, setKnown] = useState<Known | null>(null);
  const [answered, setAnswered] = useState<unknown>(null);
  const [progress, setProgress] = useState<SightsModel['progress']>(null);
  const [error, setError] = useState<string | null>(null);

  // Another reading of the clips is another list: a clip added meanwhile is asked about too.
  const asked = !paid || folders.length === 0 ? null : folders;
  const live = useRef({ teamId, asked, known, t });
  live.current = { teamId, asked, known, t };
  const running = useRef<AbortController | null>(null);
  // What was begun goes on by itself, once for each thing there is to do: a day without чарунки
  // or a clip that cannot be read is not asked about in a circle.
  const tried = useRef('');
  /** The person stopped it: it goes on when they press again. */
  const halted = useRef(false);
  /** Pressed again while what was on its way still ends, and what for. */
  const queued = useRef<Pressed | null>(null);
  /** The folders that are worked on: one may be off, and still have to be told to stop. */
  const worked = useRef<readonly string[]>([]);
  /** The themes the person gave here: an answer read before one was kept does not undo it. */
  const moved = useRef(new Map<string, string | null>());

  const withMoves = useCallback(
    (folder: FolderSights): FolderSights => ({
      ...folder,
      clips: folder.clips.map(clip => {
        const theme = moved.current.get(folder.id + clip.contentId);
        return theme === undefined ? clip : { ...clip, theme, sorted: true };
      })
    }),
    []
  );

  useEffect(() => {
    if (!asked) return setKnown(null);
    const reading = new AbortController();
    const ids = asked.map(({ id }) => id);
    const read = () => readClipSights(teamId, ids, reading.signal);
    const late = window.setTimeout(() => setAnswered(asked), READ_WAIT_MS);
    read()
      .catch(read)
      .then(found => found && new Map(found.map(folder => [folder.id, withMoves(folder)])))
      // Without it the clips are planned by their names, as they are on an older server.
      .catch(() => null)
      .then(found => {
        if (reading.signal.aborted) return;
        window.clearTimeout(late);
        setKnown(found);
        setAnswered(asked);
      });
    return () => {
      window.clearTimeout(late);
      reading.abort();
    };
  }, [teamId, asked, withMoves]);

  useEffect(
    () => () => {
      queued.current = null;
      running.current?.abort();
    },
    [teamId]
  );

  const work = useCallback(
    async (byPress: Pressed | null) => {
      if (running.current) return;
      // What a press waits with is not left on the screen when there is nothing to do any more.
      if (!live.current.known) return setProgress(null);
      const byItself = byPress === null;
      const sortOnly = byPress?.sortOnly === true;
      const mine = new AbortController();
      running.current = mine;
      const { signal } = mine;
      const trace = studioAttempt('looks', flow);
      let failure: unknown = null;
      let repriced: unknown = null;
      let note: string | null = null;
      let failures = 0;
      /** No more clips are looked at; those that were are still sorted. */
      let enough = sortOnly;
      let done = 0;
      let total = 0;
      /** Clips of batches that failed, and folders that cannot be sorted now: not asked again. */
      const passed = new Set<string>();
      const settled = new Set<string>();
      /** Clips somebody else is having looked at now. */
      const held = new Set<string>();
      // A press is for the folders its price was of; one added meanwhile waits for its own.
      const pressed = new Set(byPress?.folderIds);
      const isOn = (folderId: string) =>
        live.current.asked?.some(({ id }) => id === folderId) === true;
      const tell = (sorting = false) =>
        signal.aborted || setProgress({ done, total: Math.max(total, done), sorting });

      const look = async (batch: Batch, salt = ''): Promise<void> => {
        const { folderId, contentIds, price } = batch;
        if (signal.aborted || enough || !isOn(folderId)) return;
        try {
          const { looked } = await askPaid(
            {
              fn: 'clip-looks',
              price,
              body: { op: 'look', teamId, folderId, contentIds },
              about: null
            },
            salt
          );
          trace('clips');
          const own = typeof looked === 'number' ? looked : contentIds.length;
          done += own;
          if (own < contentIds.length)
            for (const id of contentIds) {
              held.add(id);
              passed.add(id);
            }
          tell();
        } catch (caught) {
          const code = teamErrorCodeOf(caught);
          // Some of them were looked at meanwhile: the next round asks for the rest.
          if (code === 'IDEMPOTENCY_CONFLICT') return;
          const details = (caught as { details?: Record<string, unknown> } | null)?.details;
          // A batch that is not what it was is asked for as it is now. With other prices in force
          // every batch is answered so, and nothing here can be bought until the page is loaded.
          if (code === 'PRICE_CHANGED' && details?.priceVersion === AI_PRICE_VERSION) {
            repriced = caught;
            return;
          }
          if (paidFailure(code, details).freshKey && !salt) return look(batch, crypto.randomUUID());
          failure ??= caught;
          failures += 1;
          for (const id of contentIds) passed.add(id);
          // One batch the model cannot take costs the others nothing; a limit stops them all.
          const own = code === 'MODEL_UNAVAILABLE' || code === 'MODEL_OUTPUT_REJECTED';
          if (!own || failures >= FAILURES_MAX) enough = true;
        }
      };

      const sort = async (folderId: string) => {
        let named = live.current.known?.get(folderId)?.themes.length ?? 0;
        for (let call = 0; call < SORT_CALLS && !signal.aborted; call += 1) {
          tell(true);
          const { state, sorted, themes } = await sortClips(teamId, folderId);
          // Naming the themes of a big folder may take a call of its own.
          const further = sorted > 0 || themes > named;
          named = themes;
          if (state === 'more' && further) continue;
          if (state === 'busy') note = live.current.t('insertsSortBusy');
          if (state === 'spent') note = live.current.t('insertsSortSpent');
          if (state !== 'done') settled.add(folderId);
          break;
        }
        trace('results');
      };

      const reread = async (ids: readonly string[]) => {
        const found = await readClipSights(teamId, ids).catch(() => null);
        if (!found || live.current.teamId !== teamId) return;
        const next = new Map(live.current.known);
        for (const folder of found) next.set(folder.id, withMoves(folder));
        live.current.known = next;
        setKnown(next);
      };

      const onNow = () =>
        editableOf(live.current.asked, live.current.known).filter(
          folder => folder.started || pressed.has(folder.id)
        );

      setError(null);
      try {
        for (let round = 0; round < ROUNDS && !signal.aborted; round += 1) {
          const on = onNow();
          const batches = enough ? [] : lookBatches(on, passed);
          const left = on.filter(
            folder =>
              batches.some(({ folderId }) => folderId === folder.id) ||
              (unsorted(folder) && !settled.has(folder.id))
          );
          if (!left.length) break;
          worked.current = [...new Set([...worked.current, ...left.map(({ id }) => id)])];
          total = done + clipsIn(batches);
          tell();
          await mapLimited(left, FOLDERS_AT_ONCE, async folder => {
            const own = batches.filter(({ folderId }) => folderId === folder.id);
            await mapLimited(own, LOOKS_AT_ONCE, batch => look(batch));
            if (!signal.aborted && !settled.has(folder.id))
              await sort(folder.id).catch(caught => {
                failure ??= caught;
                settled.add(folder.id);
              });
            await reread([folder.id]);
          });
          // A file of two folders was looked at in one of them.
          if (left.length > 1) await reread(left.map(({ id }) => id));
        }
        if (!enough && !done && lookBatches(onNow(), passed).length) failure ??= repriced;
        const waits = onNow().flatMap(({ clips }) => clips.filter(c => c.state === 'waiting'));
        if (waits.some(({ contentId }) => held.has(contentId)))
          note ??= live.current.t('insertsLookHeld');
      } finally {
        running.current = null;
        // What was on its way at the stop may have come to the server after it.
        if (halted.current) tellStop(teamId, worked.current);
        worked.current = [];
        tried.current = leftIn(live.current.asked, live.current.known);
        void refreshCredits();
        if (failure) {
          trace('failed', 'failed');
          const code = teamErrorCodeOf(failure);
          const { copy } = paidFailure(code);
          // Work nobody asked for just now does not complain: the button says what is left.
          if (!byItself)
            setError(copy ? live.current.t(copy) : teamErrorMessageFor(failure, live.current.t));
        } else if (signal.aborted) trace('cancelled', 'cancelled');
        else {
          trace('charged', 'success');
          if (!byItself) setError(note);
        }
        const next = queued.current;
        queued.current = null;
        if (next) void work(next);
        else setProgress(null);
      }
    },
    [teamId, flow, withMoves]
  );

  useEffect(() => {
    if (!known || !asked || answered !== asked || running.current || halted.current) return;
    const left = leftIn(asked, known);
    if (left && tried.current !== left) void work(null);
  }, [known, asked, answered, work]);

  const editable = useMemo(() => editableOf(asked, known), [asked, known]);
  const batches = useMemo(() => lookBatches(editable), [editable]);
  const waiting = clipsIn(batches);
  const toSort = editable.some(unsorted);
  // A folder is paid for in small parts, so what is needed now is the price of the first of them.
  const missing = credits && batches[0] ? Math.max(0, batches[0].price - credits.available) : 0;
  let purse = credits?.available ?? Infinity;
  const today = clipsIn(batches.filter(({ price }) => (purse -= price) >= 0));
  /** Nothing more can be looked at now, but what was can be sorted, and that is free. */
  const sortOnly = toSort && (waiting === 0 || missing > 0);

  const move = useCallback((folderId: string, materialId: string, themeId: string | null) => {
    const { teamId: team, known: before } = live.current;
    const folder = before?.get(folderId);
    const clip = folder?.clips.find(entry => entry.materialId === materialId);
    if (!before || !folder || !clip) return;
    const key = folderId + clip.contentId;
    const last = moved.current.get(key);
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
    moved.current.set(key, themeId);
    put(themeId, true);
    moveSpaceClip({ teamId: team, folderId, contentId: clip.contentId, themeId }).catch(caught => {
      // Put somewhere else since then: that is where it stays.
      if (moved.current.get(key) !== themeId) return;
      if (last === undefined) moved.current.delete(key);
      else moved.current.set(key, last);
      put(clip.theme, clip.sorted);
      setError(teamErrorMessageFor(caught, live.current.t));
    });
  }, []);

  return {
    known: asked ? known : null,
    loading: asked !== null && answered !== asked && !asked.every(({ id }) => known?.has(id)),
    waiting,
    today,
    unsorted: toSort,
    begun: editable.some(({ started, clips }) => started || clips.some(c => c.state === 'seen')),
    price: sortOnly ? 0 : batches.reduce((sum, batch) => sum + batch.price, 0),
    missing: sortOnly ? 0 : missing,
    progress,
    error,
    look: useCallback(() => {
      halted.current = false;
      const { asked: on, known: now } = live.current;
      const press = { sortOnly, folderIds: editableOf(on, now).map(({ id }) => id) };
      if (!running.current) return void work(press);
      // What was stopped is still ending: it goes on as soon as that is known.
      if (!running.current.signal.aborted) return;
      queued.current = press;
      setProgress({ done: 0, total: waiting, sorting: sortOnly });
    }, [work, sortOnly, waiting]),
    stop: useCallback(() => {
      halted.current = true;
      queued.current = null;
      running.current?.abort();
      setProgress(null);
      const { teamId: team, asked: on } = live.current;
      tellStop(team, [...new Set([...worked.current, ...(on ?? []).map(({ id }) => id)])]);
    }, []),
    move
  };
}
