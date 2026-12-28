import { useEffect, useState } from 'react';
import {
  SPACE_MUTATION_BATCH,
  SPACE_TILE_VARIANT,
  classifyMaterial,
  materialKindOf,
  type SpaceMaterialSnapshot,
  type TeamMaterialRowKind,
  type ThumbnailSession
} from '@video-compressor/shared';
import type { TeamTrashedMaterial } from '../../api/team';
import { isR2Space, spaceStorageApi } from '../../api/space-storage';
import type { Language, TranslationKey } from '../../i18n';
import { pluralRules } from '../../lib/plural-rules';
import { stableSpaceMediaUrl } from '../storage/spaceMediaUrls';
import { useThumbnailSession, type ThumbnailSessionClient } from './useThumbnailSession';

/**
 * The term of a server that does not say when a row goes: what it kept a deleted file for
 * (migration 20270101300000). A newer server sends the date itself (`deleteAfter`).
 */
export const TRASH_DAYS = 7;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** Only the last hours are a warning: with a one-day trash every row is on its last day. */
const SOON_MS = 3 * HOUR_MS;
/** A clock this far behind the server's does not make two days out of one. */
const CLOCK_MS = 5 * 60 * 1000;

/**
 * How long a row still has, in words: whole days above one day, then hours, both counted up.
 */
export function trashLeft(
  item: Pick<TeamTrashedMaterial, 'trashedAt' | 'deleteAfter'>,
  language: Language,
  now: number = Date.now()
): { key: TranslationKey; count: number; soon: boolean } {
  const end = item.deleteAfter
    ? Date.parse(item.deleteAfter)
    : Date.parse(item.trashedAt) + TRASH_DAYS * DAY_MS;
  const left = end - now;
  const soon = left <= SOON_MS;
  if (left < HOUR_MS) return { key: 'teamTrashUnderHour', count: 0, soon };
  if (left <= DAY_MS + CLOCK_MS)
    return { key: 'teamTrashHours', count: Math.min(24, Math.ceil(left / HOUR_MS)), soon };
  const count = Math.ceil((left - CLOCK_MS) / DAY_MS);
  const category = pluralRules(language).select(count);
  const key =
    category === 'one'
      ? 'teamTrashDaysOne'
      : category === 'few'
        ? 'teamTrashDaysFew'
        : 'teamTrashDaysMany';
  return { key, count, soon };
}

/** A run of rows from the anchor to the row pressed, both ends included. */
export function trashRange(
  ids: readonly string[],
  anchor: string | null,
  pressed: string
): string[] {
  const to = ids.indexOf(pressed);
  const from = anchor === null ? -1 : ids.indexOf(anchor);
  if (to < 0) return [];
  if (from < 0) return [pressed];
  return ids.slice(Math.min(from, to), Math.max(from, to) + 1);
}

/** The trash knows a name, a kind of three and a date; the rest is read for the rows shown. */
export interface TrashRowFacts {
  kind: TeamMaterialRowKind;
  /** The tile's address, where the file has one and the space can say it. */
  picture: string | null;
  /** The folder the file sat in, by id: null at the top of the space, undefined when not known. */
  parentId: string | null | undefined;
}

function extensionOf(name: string): string | null {
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1) : null;
}

function kindOf(item: TeamTrashedMaterial, snapshot: SpaceMaterialSnapshot | null | undefined) {
  const mimeType = snapshot?.mimeType ?? null;
  const category = classifyMaterial({
    kind: item.kind === 'file' ? 'file' : item.kind,
    mimeType,
    fileExtension: extensionOf(item.name)
  }).category;
  return materialKindOf({ storedKind: item.kind, mimeType, category });
}

/** For a trash that was handed no way to mint a picture grant: every row shows its kind's icon. */
const NO_PICTURES: ThumbnailSessionClient = {
  mintThumbnailSession: () => Promise.reject(new Error('pictures are not available here')),
  thumbnailUrl: () => null
};

/**
 * What each trashed row shows beside its name: the kind from the file's own type, and — in a space
 * on Soty storage — its tile. The trash list says only name, kind of three and dates, so the type
 * and the content are read once for the page of rows, by id, from the space's own storage route;
 * a row waits on its icon until they are in, and keeps the icon if they never come.
 */
export function useTrashRowFacts(
  teamId: string,
  items: readonly TeamTrashedMaterial[] | null,
  pictures: ThumbnailSessionClient | undefined
): (item: TeamTrashedMaterial) => TrashRowFacts {
  const r2 = isR2Space(teamId);
  /** Null: asked, and the route had nothing for it — the row keeps its icon and is not asked again. */
  const [snapshots, setSnapshots] = useState<ReadonlyMap<string, SpaceMaterialSnapshot | null>>(
    () => new Map()
  );
  const session: ThumbnailSession | null = useThumbnailSession({
    teamId,
    client: pictures ?? NO_PICTURES,
    enabled: r2 && pictures !== undefined
  });
  const wanted = r2 && pictures !== undefined && items ? items : [];
  const missing = wanted
    .filter(item => !snapshots.has(item.id))
    .map(item => item.id)
    .slice(0, SPACE_MUTATION_BATCH);
  const key = missing.join(',');
  useEffect(() => {
    if (!key) return;
    let live = true;
    spaceStorageApi
      .readMaterials(teamId, key.split(','))
      .then(read => {
        if (!live) return;
        setSnapshots(current => {
          const next = new Map(current);
          for (const one of read) next.set(one.id, one);
          for (const id of key.split(',')) if (!next.has(id)) next.set(id, null);
          return next;
        });
      })
      .catch(() => {
        if (!live) return;
        setSnapshots(current => {
          const next = new Map(current);
          for (const id of key.split(',')) next.set(id, null);
          return next;
        });
      });
    return () => {
      live = false;
    };
  }, [teamId, key]);

  return item => {
    const snapshot = snapshots.get(item.id);
    const kind = kindOf(item, snapshot);
    const contentId = snapshot?.contentId ?? null;
    const picture =
      (kind === 'image' || kind === 'video') && contentId && session
        ? stableSpaceMediaUrl({
            filesOrigin: session.endpoint,
            teamId,
            contentId,
            grant: session.token,
            variant: SPACE_TILE_VARIANT
          })
        : null;
    return { kind, picture, parentId: snapshot ? snapshot.parentMaterialId : undefined };
  };
}
