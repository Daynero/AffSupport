import { isSpaceUuid, type SpaceParsed } from '@video-compressor/shared';
import { emptyTrashFully } from '../team/deletionEffect';
import {
  readRpc,
  SPACE_DELETION_MAX,
  spaceStorageApi,
  type SpaceDeletionEffect,
  type SpaceEffectCatalog,
  type SpaceTrashCatalog
} from './space-storage';
import { TeamApiError, untypedTeamRpc, type TrashMaterialResult } from './team';

/*
 * The catalogs a deletion touches, read from the server, and a delete for good. Apart from
 * `space-storage.ts` because nobody needs them before the delete window or the trash is open: the
 * two API objects fetch this file on the first call, and `preloadDeleteWindow` ahead of it.
 */

/** What deleting these would take along, read before the person confirms. */
export async function readDeletionEffect(
  teamId: string,
  /** `null`: the whole trash. */
  materialIds: readonly string[] | null
): Promise<SpaceDeletionEffect> {
  if (materialIds === null)
    return readRpc('space_deletion_effect', { p_team: teamId, p_ids: null }, parseDeletionEffect);
  const unique = [...new Set(materialIds)];
  const leaving = new Map<string, SpaceEffectCatalog>();
  const standing = new Map<string, SpaceEffectCatalog>();
  const waiting = new Map<string, SpaceEffectCatalog>();
  for (let at = 0; at < unique.length; at += SPACE_DELETION_MAX) {
    const effect = await readRpc(
      'space_deletion_effect',
      { p_team: teamId, p_ids: unique.slice(at, at + SPACE_DELETION_MAX) },
      parseDeletionEffect
    );
    for (const catalog of effect.leaving) leaving.set(catalog.id, catalog);
    for (const catalog of effect.standing) standing.set(catalog.id, catalog);
    for (const catalog of effect.waiting ?? []) waiting.set(catalog.id, catalog);
  }
  return {
    leaving: [...leaving.values()],
    standing: [...standing.values()].filter(catalog => !leaving.has(catalog.id)),
    waiting: [...waiting.values()].filter(catalog => !leaving.has(catalog.id))
  };
}

/** The catalogs rows of the trash hold without showing them (`space_trash_catalogs`). */
export async function readTrashCatalogs(
  teamId: string,
  materialIds: readonly string[]
): Promise<SpaceTrashCatalog[]> {
  const unique = [...new Set(materialIds)];
  const held: SpaceTrashCatalog[] = [];
  for (let at = 0; at < unique.length; at += SPACE_DELETION_MAX) {
    // A list, so it is read as it comes: `readRpc` would unwrap a list of one.
    const value = await untypedTeamRpc('space_trash_catalogs', {
      p_team: teamId,
      p_ids: unique.slice(at, at + SPACE_DELETION_MAX)
    });
    const parsed = parseTrashCatalogs(value);
    if (!parsed) throw new TeamApiError('INVALID_RESPONSE', false);
    held.push(...parsed);
  }
  return held;
}

/**
 * A delete for good in an R2 space. The counts come back with it: a file the server kept must
 * never be reported as erased. The server cuts the erasing by time, so what it did not reach is
 * finished here, through the trash.
 */
export async function eraseInSpace(input: {
  teamId: string;
  materialId: string;
  idempotencyKey: string;
  withCatalogs?: readonly string[];
}): Promise<TrashMaterialResult> {
  // What was chosen is named even by a caller that names nothing: a catalog chosen itself counts.
  const all = [...new Set([...(input.withCatalogs ?? []), input.materialId])];
  const withCatalogs = all.length <= SPACE_DELETION_MAX ? all : [...(input.withCatalogs ?? [])];
  const result = await spaceStorageApi.mutate({
    teamId: input.teamId,
    action: 'trash',
    materialIds: [input.materialId],
    permanent: true,
    withCatalogs
  });
  const receipt: TrashMaterialResult = {
    operationId: input.idempotencyKey,
    state: 'succeeded',
    materialId: result.materials[0]?.id ?? input.materialId,
    reused: false
  };
  const { deleted, held, remaining, untoldCatalogs } = result;
  if (deleted === undefined && untoldCatalogs === undefined) return receipt;
  const counts = {
    deleted: deleted ?? 0,
    held: held ?? 0,
    remaining: remaining ?? 0,
    ...(untoldCatalogs === undefined ? {} : { untoldCatalogs })
  };
  if (counts.remaining > 0) {
    // The rest is erased through the trash, where the same files are still lying.
    const rest = await emptyTrashFully(() =>
      spaceStorageApi.emptyTrash(input.teamId, [input.materialId], withCatalogs)
    ).catch(() => null);
    if (rest) {
      counts.deleted += rest.deleted ?? 0;
      counts.held = rest.held;
      counts.remaining = rest.remaining;
      if (rest.untoldCatalogs) counts.untoldCatalogs = rest.untoldCatalogs;
    }
  }
  return { ...receipt, deletion: counts };
}

function parseTrashCatalogs(value: unknown): SpaceTrashCatalog[] | null {
  const catalogs = parseEffectCatalogs(value);
  if (!catalogs) return null;
  const rows = value as { root?: unknown }[];
  return rows.every(row => isSpaceUuid(row.root))
    ? catalogs.map((catalog, at) => ({ ...catalog, root: rows[at]!.root as string }))
    : null;
}

function parseEffectCatalogs(value: unknown): SpaceEffectCatalog[] | null {
  if (!Array.isArray(value)) return null;
  const catalogs: SpaceEffectCatalog[] = [];
  for (const item of value) {
    const record = item as { id?: unknown; name?: unknown } | null;
    if (!record || !isSpaceUuid(record.id) || typeof record.name !== 'string') return null;
    catalogs.push({ id: record.id, name: record.name });
  }
  return catalogs;
}

function parseDeletionEffect(value: unknown): SpaceParsed<SpaceDeletionEffect> {
  const record = value as { leaving?: unknown; standing?: unknown; waiting?: unknown } | null;
  const leaving = parseEffectCatalogs(record?.leaving);
  const standing = parseEffectCatalogs(record?.standing);
  const waiting = parseEffectCatalogs(record?.waiting ?? []);
  return leaving && standing && waiting
    ? { ok: true, value: { leaving, standing, waiting } }
    : { ok: false };
}
