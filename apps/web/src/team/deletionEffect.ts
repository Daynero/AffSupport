import { useEffect, useState } from 'react';
import {
  SPACE_DELETION_MAX,
  spaceStorageApi,
  type SpaceDeletionCounts,
  type SpaceDeletionEffect,
  type SpaceEffectCatalog
} from '../api/space-storage';
import type { useI18n } from '../i18n';

/*
 * What a deletion takes along, and what it could not erase — said the same way by the delete
 * window, the toasts and the assistant's card.
 */

/** How long a delete for good waits for the names before it goes on without naming any. */
export const DELETION_EFFECT_WAIT_MS = 5_000;

/** Names spelled out in one sentence; the rest are counted. */
const NAMED = 2;

type Translate = ReturnType<typeof useI18n>['t'];

/** What the person was shown when they pressed «Видалити». */
export interface DeletionTold {
  /**
   * The catalogs that go along, with those already in the trash that only a delete for good
   * erases; the server ignores an id it has no use for. Absent when they could not be read.
   */
  withCatalogs?: string[];
  /** The catalogs that stay and keep a file from being erased. */
  standing: SpaceEffectCatalog[];
}

export function toldBy(effect: SpaceDeletionEffect | null): DeletionTold {
  if (!effect) return { standing: [] };
  const named = [
    ...new Set([...effect.leaving, ...(effect.waiting ?? [])].map(catalog => catalog.id))
  ];
  return {
    ...(named.length <= SPACE_DELETION_MAX ? { withCatalogs: named } : {}),
    standing: effect.standing
  };
}

/**
 * The effect of deleting these, read once per set of ids. `pending` ends with the answer, a
 * failure or the wait running out; an answer that comes later is still shown.
 */
export function useDeletionEffect(
  teamId: string,
  ids: readonly string[]
): { effect: SpaceDeletionEffect | null; pending: boolean } {
  const key = `${teamId}\n${ids.join('\n')}`;
  const [state, setState] = useState<{
    key: string;
    effect: SpaceDeletionEffect | null;
    pending: boolean;
  }>({ key: '', effect: null, pending: true });
  useEffect(() => {
    const [team = '', ...chosen] = key.split('\n');
    const wanted = chosen.filter(Boolean);
    if (wanted.length === 0) {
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
  if ((counts?.untoldCatalogs ?? 0) > 0) return t('deleteKeptUntold');
  if (standing.length > 0 && (counts?.held ?? 0) > 0)
    return t(standing.length === 1 ? 'deleteKeptUsedOne' : 'deleteKeptUsedMany', {
      names: catalogNames(t, standing)
    });
  return t('deleteKeptInTrash');
}

/** Portions «empty the trash» goes on with before it says what is left. */
const EMPTY_TRASH_ROUNDS = 20;

export interface EmptiedTrash {
  /** Absent when the server answered no count. */
  deleted: number | undefined;
  /** Stays because something still uses it. */
  held: number;
  /** Not reached: the server cuts the work by time. */
  remaining: number;
}

/**
 * Asks again while the server says there is more, as long as each portion erases something.
 * A later portion that fails leaves the count of what is still there.
 */
export async function emptyTrashFully(empty: () => Promise<unknown>): Promise<EmptiedTrash> {
  type Answer = { deleted?: number; held?: number; remaining?: number } | null | undefined;
  let answer = (await empty()) as Answer;
  const total: EmptiedTrash = {
    deleted: answer?.deleted,
    held: answer?.held ?? 0,
    remaining: answer?.remaining ?? 0
  };
  for (let round = 1; total.remaining > 0 && round < EMPTY_TRASH_ROUNDS; round += 1) {
    answer = await (empty() as Promise<Answer>).catch(() => null);
    if (!answer) break;
    total.deleted = (total.deleted ?? 0) + (answer.deleted ?? 0);
    total.held = answer.held ?? 0;
    total.remaining = answer.remaining ?? 0;
    if (!answer.deleted) break;
  }
  return total;
}
