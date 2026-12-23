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
  /** The catalogs that go along; absent when they could not be read, so none is named. */
  withCatalogs?: string[];
  /** The catalogs that stay and keep a file from being erased. */
  standing: SpaceEffectCatalog[];
}

export function toldBy(effect: SpaceDeletionEffect | null): DeletionTold {
  if (!effect) return { standing: [] };
  return {
    ...(effect.leaving.length <= SPACE_DELETION_MAX
      ? { withCatalogs: effect.leaving.map(catalog => catalog.id) }
      : {}),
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

/** «Разом піде каталог «А».» — without the catalogs that were chosen themselves. */
export function leavingSentence(
  t: Translate,
  effect: SpaceDeletionEffect | null,
  chosen: readonly string[]
): string {
  const along = effect?.leaving.filter(catalog => !chosen.includes(catalog.id)) ?? [];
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
