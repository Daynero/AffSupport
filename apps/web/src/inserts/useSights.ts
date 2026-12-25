/**
 * The clips of the folders that are on, looked at: a model is shown the frames of each, says what
 * is in them, and sorts them into themes, which the plan then takes for folders.
 *
 * A press with the price on it begins a folder, and pays for the clips its price was of, no more.
 * From then on a few new clips a day (`CLIP_LOOKS_AUTO_DAILY`, counted by the database) are looked
 * at by themselves for the person who pressed, until they turn it off; more waits for a press.
 * Each few clips are paid for and kept on their own, so nothing that stops the work (the
 * day's чарунки, the network) loses what was done, and what was looked at is sorted even then.
 * A clip nobody looked at, or could not, is planned by its name as before: nothing waits for this.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AI_PRICE_VERSION,
  CLIP_LOOKS_AUTO_DAILY,
  CLIP_LOOKS_BATCH,
  clipLooksPrice,
  type FolderSights
} from '@video-compressor/shared';
import { moveSpaceClip, readClipSights, setClipLooksAuto, sortClips } from '../api/clip-looks';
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
  /** A press paid for these clips; the others are of the day's few. */
  pressed: boolean;
}

/**
 * The clips nobody looked at, in the batches they are paid for in. A file that lies in several of
 * the folders is looked at once. `pressed` are the clips a button was pressed for; without it, of
 * each folder only the few that may still be looked at by themselves today.
 */
export function lookBatches(
  folders: readonly FolderSights[],
  except: ReadonlySet<string> = new Set(),
  pressed: ReadonlySet<string> | 'all' | null = 'all'
): Batch[] {
  const taken = new Set(except);
  return folders.flatMap(folder => {
    // In one order wherever it is asked from: two tabs then ask for the same batches, paid once.
    const ids = [
      ...new Set(
        folder.clips.filter(clip => clip.state === 'waiting').map(({ contentId }) => contentId)
      )
    ]
      .filter(id => !taken.has(id) && (!pressed || pressed === 'all' || pressed.has(id)))
      .sort()
      .slice(0, pressed ? undefined : folder.auto ? folder.autoLeft : 0);
    const batches: Batch[] = [];
    for (let at = 0; at < ids.length; at += CLIP_LOOKS_BATCH) {
      const contentIds = ids.slice(at, at + CLIP_LOOKS_BATCH);
      batches.push({
        folderId: folder.id,
        contentIds,
        price: clipLooksPrice(contentIds.length),
        pressed: pressed !== null
      });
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

/** What may be done by itself in the folders now, as one word to compare. */
const leftIn = (folders: readonly { id: string }[] | null, known: Known | null) => {
  const own = editableOf(folders, known).filter(folder => folder.auto);
  return [
    ...lookBatches(own, undefined, null).flatMap(({ contentIds }) => contentIds),
    ...own.filter(unsorted).map(({ id }) => id)
  ]
    .sort()
    .join();
};

/** What the button was pressed for: the folders and the clips its price was of. */
interface Pressed {
  sortOnly: boolean;
  folderIds: readonly string[];
  contentIds: ReadonlySet<string>;
}

/** No чарунки: said even when the work went by itself, or it would stand still for no reason. */
const SPENT = new Set(['INSUFFICIENT_CREDITS', 'AI_MONTH_EXHAUSTED']);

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
  /** What the switch was turned to, while the space is being told: an older answer keeps it. */
  const wish = useRef<boolean | null>(null);
  /** The space is told one turn of the switch after another, so the last one is what it keeps. */
  const telling = useRef<Promise<unknown>>(Promise.resolve());
  const turns = useRef(0);
  /** Counts what was done here: an answer asked for before the last of it is an old one. */
  const touched = useRef(0);
  /** What runs now was not pressed for. */
  const alone = useRef(false);
  /** Pressed again while what was on its way still ends, and what for. */
  const queued = useRef<Pressed | null>(null);
  /** The folders that are worked on: one may be off, and still have to be told to stop. */
  const worked = useRef<readonly string[]>([]);
  /** The themes the person gave here: an answer read before one was kept does not undo it. */
  const moved = useRef(new Map<string, string | null>());

  const withMoves = useCallback(
    (folder: FolderSights): FolderSights => ({
      ...folder,
      ...(wish.current === null ? {} : { auto: wish.current, autoNew: false }),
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

  // Another tab may have turned the switch or had clips looked at: coming back here asks again.
  useEffect(() => {
    if (!asked) return;
    let gone = false;
    // Coming back says so twice, by `focus` and by `visibilitychange`: one question is enough.
    let asking = false;
    const look = () => {
      if (document.visibilityState === 'hidden' || running.current || asking) return;
      asking = true;
      const before = touched.current;
      void readClipSights(
        teamId,
        asked.map(({ id }) => id)
      )
        .catch(() => null)
        .then(found => {
          asking = false;
          if (gone || !found || running.current || touched.current !== before) return;
          setKnown(new Map(found.map(folder => [folder.id, withMoves(folder)])));
        });
    };
    window.addEventListener('focus', look);
    document.addEventListener('visibilitychange', look);
    return () => {
      gone = true;
      window.removeEventListener('focus', look);
      document.removeEventListener('visibilitychange', look);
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
      alone.current = byItself;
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
              // No part of the key: the same clips are paid for once, pressed for or not.
              beside: { pressed: batch.pressed },
              about: null
            },
            salt
          );
          trace('clips');
          const own = typeof looked === 'number' ? looked : contentIds.length;
          done += own;
          if (own < contentIds.length)
            for (const id of contentIds) {
              // Of the day's few, the space may have given fewer: another tab took them.
              if (batch.pressed) held.add(id);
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
          folder => folder.auto || pressed.has(folder.id)
        );
      /** What was pressed for, whole; of what came since, the day's few. */
      const batchesNow = (on: readonly FolderSights[]) => {
        const own = lookBatches(
          on.filter(({ id }) => pressed.has(id)),
          passed,
          byPress?.contentIds ?? new Set()
        );
        const taken = new Set([...passed, ...(byPress?.contentIds ?? [])]);
        return [...own, ...lookBatches(on, taken, null)];
      };

      setError(null);
      try {
        for (let round = 0; round < ROUNDS && !signal.aborted; round += 1) {
          const on = onNow();
          const batches = enough ? [] : batchesNow(on);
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
        if (!enough && !done && batchesNow(onNow()).length) failure ??= repriced;
        const waits = onNow().flatMap(({ clips }) => clips.filter(c => c.state === 'waiting'));
        if (waits.some(({ contentId }) => held.has(contentId)))
          note ??= live.current.t('insertsLookHeld');
      } finally {
        running.current = null;
        touched.current += 1;
        worked.current = [];
        // What was cut short was not tried: turned on again meanwhile, it goes on.
        if (signal.aborted) setKnown(now => now && new Map(now));
        else tried.current = leftIn(live.current.asked, live.current.known);
        void refreshCredits();
        if (failure) {
          trace('failed', 'failed');
          const code = teamErrorCodeOf(failure);
          const { copy } = paidFailure(code);
          // Work nobody asked for just now does not complain: the button says what is left.
          if (byItself && code === 'INSUFFICIENT_CREDITS')
            setError(live.current.t('insertsAutoNoCells'));
          else if (!byItself || (code && SPENT.has(code)))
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
    // Until the space knows it is on, it gives nothing: the answer brings this back here.
    if (wish.current !== null) return;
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
  const enoughFor = batches.filter(({ price }) => {
    if (purse < price) return false;
    purse -= price;
    return true;
  });
  const today = clipsIn(enoughFor);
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

  const setAuto = useCallback((on: boolean) => {
    const { teamId: team, asked: now, known: before } = live.current;
    // One that was worked on may have been turned off in the recipe since.
    const ids = [
      ...new Set([...editableOf(now, before).map(({ id }) => id), ...(on ? [] : worked.current)])
    ];
    if (!ids.length) return;
    const put = (to: (folder: FolderSights) => Pick<FolderSights, 'auto' | 'autoNew'>) =>
      setKnown(
        current =>
          current && new Map([...current].map(([id, folder]) => [id, { ...folder, ...to(folder) }]))
      );
    const turned = { auto: on, autoNew: false };
    if (on) {
      halted.current = false;
      tried.current = '';
    } else if (alone.current) running.current?.abort();
    wish.current = on;
    touched.current += 1;
    setError(null);
    put(() => turned);
    const turn = (turns.current += 1);
    telling.current = telling.current
      .then(() => setClipLooksAuto(team, ids, on))
      .catch((caught: unknown) => caught)
      .then(caught => {
        // Turned again since then: that turn says how it is.
        if (turns.current !== turn) return;
        wish.current = null;
        touched.current += 1;
        if (live.current.teamId !== team) return;
        if (caught) setError(teamErrorMessageFor(caught, live.current.t));
        put(folder => (caught ? (before?.get(folder.id) ?? folder) : turned));
      });
  }, []);

  return {
    known: asked ? known : null,
    loading: asked !== null && answered !== asked && !asked.every(({ id }) => known?.has(id)),
    waiting,
    today,
    unsorted: toSort,
    begun: editable.some(({ auto, clips }) => auto || clips.some(c => c.state === 'seen')),
    price: sortOnly ? 0 : batches.reduce((sum, batch) => sum + batch.price, 0),
    missing: sortOnly ? 0 : missing,
    rest: credits ? (sortOnly ? credits.available : purse) : null,
    auto: editable.length ? editable.some(({ auto }) => auto) : null,
    turnsOn: waiting > 0 && !sortOnly && editable.some(({ autoNew }) => autoNew),
    autoPrice: editable.length * clipLooksPrice(CLIP_LOOKS_AUTO_DAILY),
    progress,
    error,
    look: useCallback(() => {
      halted.current = false;
      const { asked: on, known: now } = live.current;
      const own = editableOf(on, now);
      const press = {
        sortOnly,
        folderIds: own.map(({ id }) => id),
        contentIds: new Set(sortOnly ? [] : lookBatches(own).flatMap(batch => batch.contentIds))
      };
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
      // In every tab: what is stopped is not paid for by itself anywhere.
      setAuto(false);
    }, [setAuto]),
    setAuto,
    move
  };
}
