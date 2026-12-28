import { useEffect, useRef, useState } from 'react';
import {
  SPACE_DELETION_MAX,
  spaceStorageApi,
  type SpaceDeletionCounts,
  type SpaceDeletionEffect,
  type SpaceEffectCatalog
} from '../api/space-storage';
import type { useI18n } from '../i18n';
import type { DeletionTold, Erased, EraseReport } from './deletionAnswer';

export type { DeletionTold } from './deletionAnswer';

/*
 * What a deletion takes along, and what it could not erase — said the same way by the delete
 * window, the toasts and the assistant's card.
 */

/** Names spelled out in one sentence; the rest are counted. */
const NAMED = 2;

type Translate = ReturnType<typeof useI18n>['t'];

export function toldBy(
  effect: SpaceDeletionEffect | null,
  chosen: readonly string[]
): DeletionTold {
  const named = effect
    ? [...effect.leaving, ...(effect.waiting ?? [])].map(catalog => catalog.id)
    : [];
  // The names shown come first: past the server's limit the chosen ids are what is dropped.
  const withCatalogs = [[...named, ...chosen], named]
    .map(list => [...new Set(list)])
    .find(list => list.length > 0 && list.length <= SPACE_DELETION_MAX);
  return { ...(withCatalogs ? { withCatalogs } : {}), standing: effect?.standing ?? [] };
}

/** How long a delete for good waits for the names before it goes on without naming any. */
export const DELETION_EFFECT_WAIT_MS = 5_000;

/**
 * The effect of deleting these, read once per set of ids. `pending` ends with the answer, a
 * failure or the wait running out; an answer that comes later is still shown. `null` asks about
 * the whole trash.
 */
export function useDeletionEffect(
  teamId: string,
  ids: readonly string[] | null
): { effect: SpaceDeletionEffect | null; pending: boolean } {
  const key = `${teamId}\n${ids === null ? '*' : ids.join('\n')}`;
  const [state, setState] = useState<{
    key: string;
    effect: SpaceDeletionEffect | null;
    pending: boolean;
  }>({ key: '', effect: null, pending: true });
  useEffect(() => {
    const [team = '', ...chosen] = key.split('\n');
    const wanted = chosen[0] === '*' ? null : chosen.filter(Boolean);
    if (wanted?.length === 0) {
      setState({ key, effect: { leaving: [], standing: [] }, pending: false });
      return;
    }
    let live = true;
    setState({ key, effect: null, pending: true });
    const timer = window.setTimeout(() => {
      if (live) setState(value => (value.key === key ? { ...value, pending: false } : value));
    }, DELETION_EFFECT_WAIT_MS);
    Promise.resolve()
      .then(() => spaceStorageApi.deletionEffect(team, wanted))
      .then(
        effect => {
          if (!live) return;
          window.clearTimeout(timer);
          setState({ key, effect, pending: false });
        },
        () => {
          if (!live) return;
          window.clearTimeout(timer);
          setState({ key, effect: null, pending: false });
        }
      );
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [key]);
  return state.key === key
    ? { effect: state.effect, pending: state.pending }
    : { effect: null, pending: true };
}

/** How long a press of a plain «Видалити» waits for names that have not come yet. */
export const DELETION_PRESS_WAIT_MS = 2_000;

/**
 * A yes pressed before the names came. It waits, up to two seconds: a catalog that then turns out
 * to go along is shown and waits for a second press; with none, or nothing read, the press stands.
 * `choice` is what was pressed on: a change of it takes the press back.
 */
export function usePressAfterNames({
  choice,
  pending,
  along,
  run
}: {
  choice: string;
  pending: boolean;
  /** The sentence naming what goes along, empty when nothing does. */
  along: string;
  run: () => void;
}): { waiting: boolean; press: () => void } {
  const [held, setHeld] = useState<string | null>(null);
  const latest = useRef(run);
  latest.current = run;
  const waiting = held === choice;
  // Back on the same choice the old press does not come to life again.
  useEffect(() => setHeld(null), [choice]);
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => {
      setHeld(null);
      latest.current();
    }, DELETION_PRESS_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [waiting]);
  useEffect(() => {
    if (!waiting || pending) return;
    setHeld(null);
    if (!along) latest.current();
  }, [waiting, pending, along]);
  return {
    waiting,
    press: () => (pending ? setHeld(choice) : latest.current())
  };
}

/** «А», «Б» і ще 3 */
export function catalogNames(t: Translate, catalogs: readonly SpaceEffectCatalog[]): string {
  const names = catalogs
    .slice(0, NAMED)
    .map(catalog => t('deleteEffectName', { name: catalog.name }))
    .join(', ');
  const rest = catalogs.length - NAMED;
  return rest > 0 ? t('deleteEffectMore', { names, count: rest }) : names;
}

/**
 * «Разом піде каталог «А».» — without the catalogs that were chosen themselves. For good, those
 * already in the trash go too.
 */
export function leavingSentence(
  t: Translate,
  effect: SpaceDeletionEffect | null,
  chosen: readonly string[],
  forever = false
): string {
  const going = [...(effect?.leaving ?? []), ...(forever ? (effect?.waiting ?? []) : [])];
  const along = going.filter(catalog => !chosen.includes(catalog.id));
  if (along.length === 0) return '';
  return t(along.length === 1 ? 'deleteEffectLeavingOne' : 'deleteEffectLeavingMany', {
    names: catalogNames(t, along)
  });
}

/** «Файл лишиться в кошику: його використовує каталог «В».» */
export function standingSentence(t: Translate, standing: readonly SpaceEffectCatalog[]): string {
  if (standing.length === 0) return '';
  return t(standing.length === 1 ? 'deleteEffectStandingOne' : 'deleteEffectStandingMany', {
    names: catalogNames(t, standing)
  });
}

/** Whether a delete for good left anything in the trash. Without counts nothing says it did. */
export function keptInTrash(counts: SpaceDeletionCounts | undefined): boolean {
  if (!counts) return false;
  return (
    (counts.untoldCatalogs ?? 0) > 0 ||
    (counts.held ?? 0) > 0 ||
    (counts.remaining ?? 0) > 0 ||
    counts.deleted === 0
  );
}

/** What is said instead of «Видалено назавжди» when something stayed. */
export function keptMessage(
  t: Translate,
  counts: SpaceDeletionCounts | undefined,
  standing: readonly SpaceEffectCatalog[] = []
): string {
  // After a portion that did erase, «nothing was erased» would be untrue.
  if ((counts?.untoldCatalogs ?? 0) > 0)
    return t((counts?.deleted ?? 0) > 0 ? 'deleteEraseRefused' : 'deleteKeptUntold');
  if (standing.length > 0 && (counts?.held ?? 0) > 0)
    return t(standing.length === 1 ? 'deleteKeptUsedOne' : 'deleteKeptUsedMany', {
      names: catalogNames(t, standing)
    });
  return t('deleteKeptInTrash');
}

/** Several deletes for good, told as one: only what the server says is gone counts as erased. */
export function reportOf(
  t: Translate,
  answers: readonly Erased[],
  standing?: readonly SpaceEffectCatalog[]
): EraseReport {
  const left = answers.filter(answer => answer === 'trashed' || keptInTrash(answer));
  const gone = answers.length - left.length;
  if (left.length === 0) return { gone, kept: null };
  // «Nothing was erased» is said only when nothing was, a part of a folder included.
  const counts = { deleted: gone, held: 0, untoldCatalogs: 0 };
  for (const answer of left) {
    if (!answer || answer === 'trashed') continue;
    counts.deleted += answer.deleted ?? 0;
    counts.held += answer.held ?? 0;
    counts.untoldCatalogs += answer.untoldCatalogs ?? 0;
  }
  return { gone, kept: keptMessage(t, counts, standing) };
}

/** Portions «empty the trash» goes on with before it says what is left. */
const EMPTY_TRASH_ROUNDS = 20;

export interface EmptiedTrash {
  /** Absent when the server answered no count. */
  deleted: number | undefined;
  /** Stays because something still uses it. */
  held: number;
  /** How many of those a task holds, when the server says so. */
  heldByTasks?: number;
  /** Not reached: the server cuts the work by time. */
  remaining: number;
  /** Set when the server refused a portion: a catalog the person was not told about would go. */
  untoldCatalogs?: number;
}

/**
 * Asks again while the server says there is more, as long as each portion erases something.
 * A later portion that fails leaves the count of what is still there.
 */
export async function emptyTrashFully(empty: () => Promise<unknown>): Promise<EmptiedTrash> {
  type Answer =
    | {
        deleted?: number;
        held?: number;
        heldByTasks?: number;
        remaining?: number;
        untoldCatalogs?: number;
      }
    | null
    | undefined;
  let answer = (await empty()) as Answer;
  const total: EmptiedTrash = {
    deleted: answer?.deleted,
    held: answer?.held ?? 0,
    heldByTasks: answer?.heldByTasks,
    remaining: answer?.remaining ?? 0,
    ...(answer?.untoldCatalogs ? { untoldCatalogs: answer.untoldCatalogs } : {})
  };
  for (
    let round = 1;
    !total.untoldCatalogs && total.remaining > 0 && round < EMPTY_TRASH_ROUNDS;
    round += 1
  ) {
    answer = await (empty() as Promise<Answer>).catch(() => null);
    if (!answer) break;
    // A refusal erased nothing and counts nothing: what was left is still there.
    if (answer.untoldCatalogs) {
      total.untoldCatalogs = answer.untoldCatalogs;
      break;
    }
    total.deleted = (total.deleted ?? 0) + (answer.deleted ?? 0);
    total.held = answer.held ?? 0;
    total.heldByTasks = answer.heldByTasks;
    total.remaining = answer.remaining ?? 0;
    if (!answer.deleted) break;
  }
  return total;
}

/** What to say once the trash was emptied: how much stayed, and how much of it tasks hold. */
export function emptiedTrashToast(
  t: Translate,
  emptied: EmptiedTrash
): { tone: 'info' | 'success'; text: string } {
  const count = emptied.held + emptied.remaining;
  if (count === 0) return { tone: 'success', text: t('spaceStorageTrashEmptied') };
  return {
    tone: 'info',
    text: emptied.heldByTasks
      ? t('spaceStorageTrashKeptByTasks', { count, tasks: emptied.heldByTasks })
      : t('spaceStorageTrashKept', { count })
  };
}
