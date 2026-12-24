import {
  BUILD_ID,
  SPACE_DERIVATIVE_RECIPE_VERSION,
  SPACE_STORAGE_CAPABILITY,
  SPACE_STORAGE_CAPABILITY_HEADER,
  formatByteCount,
  isSpaceContentId,
  isSpaceDerivativeVariant,
  isSpaceUuid,
  parseByteCount,
  parseCatalogStorageBreakdown,
  parseSpaceAdmitResult,
  parseSpaceDerivativeUrls,
  parseSpaceMaterialSnapshot,
  parseSpaceMutationResult,
  parseSpacePartUrls,
  parseSpaceReadGrantResult,
  parseSpaceShareLinkResult,
  parseSpaceStorageItemsPage,
  parseSpaceStorageSummary,
  parseSpaceTrashEmptied,
  parseTeamProcessStartResult,
  parseRestitchTailVideos,
  parseTeamRestitchDefaults,
  type RestitchTailVideo,
  parseTeamTransferGrant,
  spaceFilesUrl
} from '@video-compressor/shared';
import type {
  AppEnvironment,
  CatalogStorageBreakdown,
  SpaceAdmitResult,
  SpaceDerivativeDeclaration,
  SpaceDerivativeUrl,
  SpaceDerivativeVariant,
  SpaceIngress,
  SpaceMaterialSnapshot,
  SpaceMutationResult,
  SpaceParsed,
  SpacePartUrl,
  SpaceReadGrantResult,
  SpaceShareLinkResult,
  SpaceStorageCategory,
  SpaceStorageItemSort,
  SpaceStorageItemsPage,
  SpaceStorageSummary,
  SpaceTrashEmptied,
  StorageBackend,
  TeamProcessStartResult,
  TeamRestitchDefaults,
  TeamTransferGrant
} from '@video-compressor/shared';
import { builtForEnvironment, type SiteChannel } from '../lib/config';
import { privateCacheActorEpoch, registerPrivateCache } from '../team/private-cache-scope';
// A cycle, as with `team-catalog-video-r2`: `team.ts` routes to this module and this module
// calls through `team.ts`'s transport. Neither touches the other while it is being loaded.
import {
  invokeTeamFunction,
  TeamApiError,
  untypedTeamRpc,
  untypedTeamRpcIfPresent,
  type TeamProcessStartInput
} from './team';

/** A read through PostgREST, parsed or refused as INVALID_RESPONSE (never a guess). */
async function readRpc<T>(
  name: string,
  args: Record<string, unknown>,
  parse: (value: unknown) => SpaceParsed<T>
): Promise<T> {
  const value = await untypedTeamRpc(name, args);
  const parsed = parse(Array.isArray(value) && value.length === 1 ? value[0] : value);
  if (!parsed.ok) throw new TeamApiError('INVALID_RESPONSE', false);
  return parsed.value;
}

/**
 * 057: the web's side of Soty spaces on R2 (the `space-storage` edge function).
 *
 * Every request declares `storage-r2/1`, so the server can tell an old client to update instead
 * of serving it, and names the build for the journal. The client never names a bucket, a key or
 * a storage URL. Creation is called through `teamApi.createR2Space`; the transfer routes
 * (uploads, mutations, read grants) are below, and `team.ts` routes a space's file operations
 * here when `spaceBackendOf` says the space is on R2 (T029).
 */
export function spaceStorageRequestHeaders(): Record<string, string> {
  return {
    [SPACE_STORAGE_CAPABILITY_HEADER]: SPACE_STORAGE_CAPABILITY,
    'x-soty-client': `web/${BUILD_ID}`
  };
}

/**
 * Whether the team lists may show R2 spaces: everywhere, the production address included since
 * 1.8.1 (owner, 2026-12-06: every space was copied to R2, and new spaces are made only there).
 * The pilot kept them off production (FR-053); the channel stays an argument for a future fence.
 */
export function listsR2Spaces(channel: SiteChannel): boolean {
  void channel;
  return true;
}

/**
 * How this bundle reads a read grant. The server names where reads go (`filesOrigin`): the
 * files host, or — on a beta stack, whose API the files host cannot reach — the local read
 * route of `space-storage`. Only a bundle built for beta follows the latter; a production
 * build refuses it as an invalid answer, so a misconfigured server cannot steer it there.
 */
export function readGrantParser(
  environment: AppEnvironment
): (value: unknown) => SpaceParsed<SpaceReadGrantResult> {
  const allowLocalRoute = environment !== 'production';
  return value => parseSpaceReadGrantResult(value, { allowLocalRoute });
}

// Which spaces live on R2 (T029) ----------------------------------------------------------

/**
 * Where each space the client has seen keeps its files, filled by `mapTeamContext` from every
 * team snapshot (the v2 list, a created space). Unknown means Drive: the old list only ever
 * returns Drive spaces, so a Drive space never depends on this registry being filled.
 */
const backends = new Map<string, StorageBackend>();
/** The root folder of an R2 space, when a snapshot or a root listing has named it. */
const roots = new Map<string, string>();

export function rememberSpaceBackend(teamId: string, backend: StorageBackend): void {
  backends.set(teamId, backend);
}

export function spaceBackendOf(teamId: string): StorageBackend {
  return backends.get(teamId) ?? 'drive';
}

/** The backend only when it was explicitly remembered; `undefined` while unknown. */
export function knownSpaceBackend(teamId: string): StorageBackend | undefined {
  return backends.get(teamId);
}

/**
 * 1.8.5: Google spaces are no longer read (the server returns nothing for their wake and resync).
 * Every control that asks for a Google re-read stays out of the screen while this is false.
 */
export const DRIVE_SYNC_ENABLED = false;

export function isR2Space(teamId: string): boolean {
  return spaceBackendOf(teamId) === 'r2';
}

export function rememberSpaceRoot(teamId: string, rootMaterialId: string): void {
  if (isSpaceUuid(rootMaterialId)) roots.set(teamId, rootMaterialId);
}

/**
 * The root's material id, or null when this client has not been told it. The server reads a
 * null parent or target as the space root (it holds `storage_root_material_id` itself).
 */
export function spaceRootOf(teamId: string): string | null {
  return roots.get(teamId) ?? null;
}

/** What the files host needs to read a material, as the lists and snapshots last said it. */
export interface SpaceMaterialFacts {
  contentId: string | null;
  mimeType: string | null;
  name: string | null;
  materialRevision: string | null;
  thumbnailReady: boolean;
  /** The original's size, for the browser to choose how to save it (T051). */
  sizeBytes: number | null;
}

const MAX_REMEMBERED_MATERIALS = 50_000;
const materials = new Map<string, SpaceMaterialFacts>();
const materialKey = (teamId: string, materialId: string) => `${teamId}:${materialId}`;

function field(row: Record<string, unknown>, camel: string, snake: string): unknown {
  return row[camel] ?? row[snake];
}

/**
 * Remembers rows of an R2 space: from a folder page, a subtree, an upload's commit or a
 * mutation's snapshot. Reads both the RPC's snake case and the function's camel case, and keeps
 * what an earlier row said for any field a later one leaves out.
 */
export function rememberSpaceMaterials(teamId: string, rows: readonly unknown[]): void {
  for (const value of rows) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const row = value as Record<string, unknown>;
    if (typeof row.id !== 'string') continue;
    const key = materialKey(teamId, row.id);
    const previous = materials.get(key);
    const contentId = field(row, 'contentId', 'content_id');
    const mimeType = field(row, 'mimeType', 'mime_type');
    const revision = field(row, 'materialRevision', 'material_revision');
    const ready = field(row, 'thumbnailReady', 'thumbnail_ready');
    const size = field(row, 'sizeBytes', 'size_bytes');
    const sizeBytes =
      typeof size === 'number' && Number.isSafeInteger(size) && size >= 0
        ? size
        : typeof size === 'string' && parseByteCount(size) !== null
          ? Number(size)
          : null;
    materials.delete(key);
    materials.set(key, {
      contentId: isSpaceContentId(contentId) ? contentId : (previous?.contentId ?? null),
      mimeType: typeof mimeType === 'string' ? mimeType : (previous?.mimeType ?? null),
      name: typeof row.name === 'string' ? row.name : (previous?.name ?? null),
      materialRevision:
        typeof revision === 'string' && parseByteCount(revision) !== null
          ? revision
          : typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0
            ? String(revision)
            : (previous?.materialRevision ?? null),
      thumbnailReady: typeof ready === 'boolean' ? ready : (previous?.thumbnailReady ?? false),
      sizeBytes: sizeBytes ?? previous?.sizeBytes ?? null
    });
  }
  while (materials.size > MAX_REMEMBERED_MATERIALS) {
    const oldest = materials.keys().next().value;
    if (oldest === undefined) break;
    materials.delete(oldest);
  }
}

export function spaceMaterialOf(teamId: string, materialId: string): SpaceMaterialFacts | null {
  return materials.get(materialKey(teamId, materialId)) ?? null;
}

// Routes of `space-storage` (T029) ---------------------------------------------------------

/** One route, called the way every team function is, and its answer read by a shared parser. */
async function callSpaceStorage<T>(
  route: string,
  body: Record<string, unknown>,
  parse: (value: unknown) => SpaceParsed<T>,
  signal?: AbortSignal
): Promise<T> {
  let parsed: T | undefined;
  await invokeTeamFunction(
    `space-storage/${route}`,
    body,
    (value): value is unknown => {
      const result = parse(value);
      if (result.ok) parsed = result.value;
      return result.ok;
    },
    { headers: spaceStorageRequestHeaders(), ...(signal ? { signal } : {}) }
  );
  return parsed as T;
}

export type SpaceCatalogVariantRun =
  | { state: 'registered'; index: number; outputMaterialId: string }
  /** `background`: the member's delegated agent holds it (057 T107); the page waits. */
  | { state: 'failed' | 'canceled' | 'background'; index: number }
  | {
      state: 'run';
      index: number;
      operationId: string;
      sourceGrant: TeamTransferGrant;
      finalizeGrant: TeamTransferGrant;
      defaults: TeamRestitchDefaults;
      /** 086: candidates for a video tail, only when the request said the agent can cut one. */
      tailVideos?: RestitchTailVideo[];
    };

/** The answer of `/catalog-variants/run`, checked to be for the variation that was asked. */
export function parseSpaceCatalogVariantRun(
  value: unknown,
  index: number
): SpaceCatalogVariantRun | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (row.index !== index) return null;
  if (row.state === 'registered')
    return isSpaceUuid(row.outputMaterialId)
      ? { state: 'registered', index, outputMaterialId: row.outputMaterialId }
      : null;
  if (row.state === 'failed' || row.state === 'canceled' || row.state === 'background')
    return { state: row.state, index };
  if (row.state !== 'run' || !isSpaceUuid(row.operationId)) return null;
  const sourceGrant = parseTeamTransferGrant(row.sourceGrant);
  const finalizeGrant = parseTeamTransferGrant(row.finalizeGrant);
  const defaults = parseTeamRestitchDefaults(row.defaults);
  if (
    sourceGrant?.purpose !== 'process_input' ||
    finalizeGrant?.purpose !== 'finalize' ||
    !defaults.ok
  )
    return null;
  return {
    state: 'run',
    index,
    operationId: row.operationId,
    sourceGrant,
    finalizeGrant,
    defaults: defaults.value,
    tailVideos: parseRestitchTailVideos(row.tailVideos)
  };
}

export interface SpaceAdmitInput {
  teamId: string;
  /** Null for the space root. */
  parentMaterialId: string | null;
  name: string;
  contentType: string;
  bytes: number;
  contentId: string;
  ingress: SpaceIngress;
  idempotencyKey: string;
}

/** A video whose hover frames this page makes again, as `/sprites/claim` answers it. */
export interface SpaceSpriteRebuild {
  teamId: string;
  objectId: string;
  materialId: string;
  name: string;
  contentId: string;
  contentType: string;
  bytes: string;
  leaseToken: string;
  leaseUntil: string;
}

/** A picture job for this member's agent, as `/derivatives/claim` answers it (T047). */
export interface SpaceDerivativeJob {
  teamId: string;
  objectId: string;
  recipeVersion: number;
  reason: 'browser_unsupported' | 'missing_media_facts' | 'client_skipped';
  materialId: string;
  name: string;
  category: string | null;
  contentId: string;
  contentType: string;
  bytes: string;
  made: SpaceDerivativeVariant[];
  needsMediaFacts: boolean;
  leaseToken: string;
  leaseUntil: string;
  source: TeamTransferGrant;
  /** Jobs of the space still waiting after this one, for «Previews · N of M» on this computer. */
  remaining?: number;
}

export function parseSpaceDerivativeJob(value: unknown): SpaceDerivativeJob | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const source = parseTeamTransferGrant(row.source);
  if (
    !isSpaceUuid(row.teamId) ||
    !isSpaceUuid(row.objectId) ||
    !isSpaceUuid(row.materialId) ||
    row.recipeVersion !== SPACE_DERIVATIVE_RECIPE_VERSION ||
    (row.reason !== 'browser_unsupported' &&
      row.reason !== 'missing_media_facts' &&
      row.reason !== 'client_skipped') ||
    typeof row.name !== 'string' ||
    (row.category !== null && typeof row.category !== 'string') ||
    !isSpaceContentId(row.contentId) ||
    typeof row.contentType !== 'string' ||
    parseByteCount(row.bytes) === null ||
    !Array.isArray(row.made) ||
    !row.made.every(isSpaceDerivativeVariant) ||
    typeof row.needsMediaFacts !== 'boolean' ||
    typeof row.leaseToken !== 'string' ||
    !/^[A-Za-z0-9_-]{43}$/u.test(row.leaseToken) ||
    typeof row.leaseUntil !== 'string' ||
    source?.purpose !== 'download_range'
  )
    return null;
  return {
    teamId: row.teamId,
    objectId: row.objectId,
    recipeVersion: row.recipeVersion,
    reason: row.reason,
    materialId: row.materialId,
    name: row.name,
    category: row.category as string | null,
    contentId: row.contentId,
    contentType: row.contentType,
    bytes: row.bytes as string,
    made: [...row.made],
    needsMediaFacts: row.needsMediaFacts,
    leaseToken: row.leaseToken,
    leaseUntil: row.leaseUntil,
    source,
    ...(typeof row.remaining === 'number' &&
    Number.isSafeInteger(row.remaining) &&
    row.remaining >= 0
      ? { remaining: row.remaining }
      : {})
  };
}

/** What `space_clip_facts` says about one live file (Studio, 087). */
export interface SpaceClipFacts {
  id: string;
  contentId: string | null;
  name: string;
  /** Null when no length was recorded: the browser measures such a file itself. */
  durationMs: number | null;
  width: number | null;
  height: number | null;
  note: string | null;
  /** How much of the file the sprite's frames cover; null: all of it, or not recorded. */
  spriteSpanMs?: number | null;
}

/** The function takes this many files a call; more is refused as INVALID_INPUT. */
export const SPACE_CLIP_FACTS_MAX = 500;

const wholeNumber = (value: unknown): number | null => {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof number === 'number' && Number.isSafeInteger(number) && number >= 0 ? number : null;
};

/** One row of `space_clip_facts`, or null for anything this client does not understand. */
export function parseSpaceClipFacts(value: unknown): SpaceClipFacts | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (!isSpaceUuid(row.id) || typeof row.name !== 'string') return null;
  const optional = (field: unknown, valid: (value: unknown) => boolean) =>
    field === null || field === undefined || valid(field);
  if (
    !optional(row.content_id, isSpaceContentId) ||
    !optional(row.duration_ms, v => wholeNumber(v) !== null) ||
    !optional(row.width, v => wholeNumber(v) !== null) ||
    !optional(row.height, v => wholeNumber(v) !== null) ||
    !optional(row.note, v => typeof v === 'string') ||
    !optional(row.sprite_span_ms, v => wholeNumber(v) !== null)
  )
    return null;
  return {
    id: row.id,
    contentId: typeof row.content_id === 'string' ? row.content_id : null,
    name: row.name,
    durationMs: wholeNumber(row.duration_ms),
    width: wholeNumber(row.width),
    height: wholeNumber(row.height),
    note: typeof row.note === 'string' ? row.note : null,
    spriteSpanMs: wholeNumber(row.sprite_span_ms)
  };
}

/** A server without `space_clip_facts` is asked once per page load, not once per folder. */
let clipFactsMissing = false;

// A catalog's video takes a new version with other inserts (088) ----------------------------

/** How a catalog takes the new content: its next round, or its publication saved again. */
export type CatalogReinsertLane = 'round' | 'publication';
/** Why a catalog (or, with no catalog, the video itself) cannot take a new content now. */
export type CatalogReinsertBlocker =
  'creating' | 'restitch' | 'renaming' | 'several_creatives' | 'updating' | 'publication';
/** `making/ready/failed` are an open candidate's run; the rest are the candidate's own state. */
export type CatalogReinsertState = 'making' | 'ready' | 'failed' | 'accepted' | 'applied';

const REINSERT_LANES: readonly string[] = ['round', 'publication'];
const REINSERT_BLOCKERS: readonly string[] = [
  'creating',
  'restitch',
  'renaming',
  'several_creatives',
  'updating',
  'publication'
];
const REINSERT_STATES: readonly string[] = ['making', 'ready', 'failed', 'accepted', 'applied'];
/**
 * A catalog shown another video of the space (specs/088-reinsert/video-swap.md): taken by the
 * server, written into the table, or let go unproven.
 */
export type CatalogVideoSwapState = 'accepted' | 'applied' | 'lapsed';
const VIDEO_SWAP_STATES: readonly string[] = ['accepted', 'applied', 'lapsed'];
/** As the server bounds one read: a page of the catalogs window at most. */
export const CATALOG_REINSERT_READ_MAX = 100;

/** A catalog's last swap of its video, said only under the video the swap brought it to. */
export interface CatalogVideoSwap {
  id: string;
  state: CatalogVideoSwapState;
  /** The video the catalog showed before; both null once that file is gone. */
  fromMaterialId: string | null;
  fromName: string | null;
  toMaterialId: string;
  acceptedAt: string;
  /** No round has written it yet: it can be taken back. Absent: a server from before that. */
  cancelable?: boolean;
}
export interface CatalogReinsertCatalog {
  catalogId: string;
  lane: CatalogReinsertLane;
  blocker: CatalogReinsertBlocker | null;
  /** Null or absent: no swap led here, or the server is from before the swap. */
  swap?: CatalogVideoSwap | null;
}
export interface CatalogReinsertCandidate {
  id: string;
  state: CatalogReinsertState;
  resultMaterialId: string | null;
  operationId: string;
  originCatalogId: string | null;
  createdAt: string;
  /** The public copy of the accepted content is ready: a round can now write it. */
  copyReady: boolean;
  /** It took a replacement back: the video has its old version again. */
  undone?: boolean;
}
/** The replacement that can be taken back now: its old version still waits in the trash. */
export interface CatalogReinsertUndo {
  candidateId: string;
  acceptedAt: string;
}
export interface CatalogReinsertVideo {
  videoMaterialId: string;
  /** A reason of the video itself, before any of its catalogs'. */
  blocker: CatalogReinsertBlocker | null;
  catalogs: CatalogReinsertCatalog[];
  candidate: CatalogReinsertCandidate | null;
  undo?: CatalogReinsertUndo | null;
}
export type CatalogReinsertAccepted =
  | { state: 'accepted'; lanes: { catalogId: string; lane: CatalogReinsertLane }[] }
  /** Nothing was changed: these catalogs (or, with no id, the video) wait for something. */
  | {
      state: 'blocked';
      blockers: { catalogId: string | null; blocker: CatalogReinsertBlocker }[];
    };
/** The answer to a swap of one catalog's video: taken, or the one thing the catalog waits for. */
export type CatalogVideoSwapped =
  | { state: 'accepted'; lane: CatalogReinsertLane }
  | { state: 'blocked'; blocker: CatalogReinsertBlocker };

const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const oneOf = (list: readonly string[], value: unknown): value is string =>
  typeof value === 'string' && list.includes(value);
const blockerOrNull = (value: unknown): value is CatalogReinsertBlocker | null =>
  value === null || oneOf(REINSERT_BLOCKERS, value);

/** A swap, `null` for none, or `undefined` when the answer is not one. */
function parseVideoSwap(value: unknown): CatalogVideoSwap | null | undefined {
  // A server from before the swap leaves the field out.
  if (value === null || value === undefined) return null;
  if (
    !isObject(value) ||
    !isSpaceUuid(value.id) ||
    !oneOf(VIDEO_SWAP_STATES, value.state) ||
    (value.fromMaterialId !== null && !isSpaceUuid(value.fromMaterialId)) ||
    (value.fromName !== null && typeof value.fromName !== 'string') ||
    !isSpaceUuid(value.toMaterialId) ||
    typeof value.acceptedAt !== 'string' ||
    Number.isNaN(Date.parse(value.acceptedAt))
  )
    return undefined;
  return {
    id: value.id,
    state: value.state as CatalogVideoSwapState,
    fromMaterialId: value.fromMaterialId as string | null,
    fromName: value.fromName as string | null,
    toMaterialId: value.toMaterialId,
    acceptedAt: value.acceptedAt,
    ...(value.cancelable === true ? { cancelable: true } : {})
  };
}

/** One catalog of a video as `/catalog-reinsert/read` answers it, or null if it is not one. */
function parseReinsertCatalog(value: unknown): CatalogReinsertCatalog | null {
  if (
    !isObject(value) ||
    !isSpaceUuid(value.catalogId) ||
    !oneOf(REINSERT_LANES, value.lane) ||
    !blockerOrNull(value.blocker)
  )
    return null;
  const swap = parseVideoSwap(value.swap);
  if (swap === undefined) return null;
  return {
    catalogId: value.catalogId,
    lane: value.lane as CatalogReinsertLane,
    blocker: value.blocker,
    swap
  };
}

/** A candidate, `null` for none, or `undefined` when the answer is not one. */
function parseReinsertCandidate(value: unknown): CatalogReinsertCandidate | null | undefined {
  if (value === null) return null;
  if (
    !isObject(value) ||
    !isSpaceUuid(value.id) ||
    !oneOf(REINSERT_STATES, value.state) ||
    (value.resultMaterialId !== null && !isSpaceUuid(value.resultMaterialId)) ||
    !isSpaceUuid(value.operationId) ||
    (value.originCatalogId !== null && !isSpaceUuid(value.originCatalogId)) ||
    typeof value.createdAt !== 'string' ||
    Number.isNaN(Date.parse(value.createdAt)) ||
    typeof value.copyReady !== 'boolean'
  )
    return undefined;
  return {
    id: value.id,
    state: value.state as CatalogReinsertState,
    resultMaterialId: value.resultMaterialId as string | null,
    operationId: value.operationId,
    originCatalogId: value.originCatalogId as string | null,
    createdAt: value.createdAt,
    copyReady: value.copyReady,
    ...(value.undone === true ? { undone: true } : {})
  };
}

/** What can be taken back; nothing when the answer does not say it well. */
const parseReinsertUndo = (value: unknown): CatalogReinsertUndo | null =>
  isObject(value) && isSpaceUuid(value.candidateId) && typeof value.acceptedAt === 'string'
    ? { candidateId: value.candidateId, acceptedAt: value.acceptedAt }
    : null;

/**
 * The answer of `/catalog-reinsert/read`, strictly: one wrong field refuses all of it. `swap` is
 * the server saying it can swap a catalog's video; one from before the swap does not say it.
 */
export function parseCatalogReinsertAnswer(
  value: unknown
): SpaceParsed<{ videos: CatalogReinsertVideo[]; swap: boolean }> {
  if (
    !isObject(value) ||
    !Array.isArray(value.videos) ||
    (value.swap !== undefined && typeof value.swap !== 'boolean')
  )
    return { ok: false };
  const videos: CatalogReinsertVideo[] = [];
  for (const video of value.videos) {
    if (
      !isObject(video) ||
      !isSpaceUuid(video.videoMaterialId) ||
      !blockerOrNull(video.blocker) ||
      !Array.isArray(video.catalogs)
    )
      return { ok: false };
    const catalogs = video.catalogs.map(parseReinsertCatalog);
    const candidate = parseReinsertCandidate(video.candidate);
    if (catalogs.some(catalog => catalog === null) || candidate === undefined) return { ok: false };
    videos.push({
      videoMaterialId: video.videoMaterialId,
      blocker: video.blocker,
      catalogs: catalogs as CatalogReinsertCatalog[],
      candidate,
      undo: parseReinsertUndo(video.undo)
    });
  }
  return { ok: true, value: { videos, swap: value.swap === true } };
}

/** The videos alone of that answer. */
export function parseCatalogReinsertVideos(value: unknown): SpaceParsed<CatalogReinsertVideo[]> {
  const answer = parseCatalogReinsertAnswer(value);
  return answer.ok ? { ok: true, value: answer.value.videos } : answer;
}

/** The answer of `/catalog-reinsert/swap`: accepted with its lane, or blocked with why. */
export function parseCatalogVideoSwapped(value: unknown): SpaceParsed<CatalogVideoSwapped> {
  if (!isObject(value)) return { ok: false };
  if (value.state === 'accepted' && oneOf(REINSERT_LANES, value.lane))
    return { ok: true, value: { state: 'accepted', lane: value.lane as CatalogReinsertLane } };
  if (value.state === 'blocked' && oneOf(REINSERT_BLOCKERS, value.blocker))
    return {
      ok: true,
      value: { state: 'blocked', blocker: value.blocker as CatalogReinsertBlocker }
    };
  return { ok: false };
}

/**
 * Whether the server can swap a catalog's video. Every answer of `/catalog-reinsert/read` says
 * it; until one has, and with a server from before the swap, it cannot.
 */
let videoSwapServer = false;
export const catalogVideoSwapKnown = (): boolean => videoSwapServer;
/** What a reading said; the tests say it for a reading they stand in for. */
export function rememberCatalogVideoSwap(can: boolean): void {
  videoSwapServer = can;
}

/** The answer of `/catalog-reinsert/accept`: accepted with its lanes, or blocked with why. */
export function parseCatalogReinsertAccepted(value: unknown): SpaceParsed<CatalogReinsertAccepted> {
  if (!isObject(value)) return { ok: false };
  if (value.state === 'accepted' && Array.isArray(value.lanes)) {
    const lanes: { catalogId: string; lane: CatalogReinsertLane }[] = [];
    for (const lane of value.lanes) {
      if (!isObject(lane) || !isSpaceUuid(lane.catalogId) || !oneOf(REINSERT_LANES, lane.lane))
        return { ok: false };
      lanes.push({ catalogId: lane.catalogId, lane: lane.lane as CatalogReinsertLane });
    }
    return { ok: true, value: { state: 'accepted', lanes } };
  }
  if (value.state === 'blocked' && Array.isArray(value.blockers) && value.blockers.length > 0) {
    const blockers: { catalogId: string | null; blocker: CatalogReinsertBlocker }[] = [];
    for (const entry of value.blockers) {
      if (
        !isObject(entry) ||
        (entry.catalogId !== null && !isSpaceUuid(entry.catalogId)) ||
        !oneOf(REINSERT_BLOCKERS, entry.blocker)
      )
        return { ok: false };
      blockers.push({
        catalogId: entry.catalogId as string | null,
        blocker: entry.blocker as CatalogReinsertBlocker
      });
    }
    return { ok: true, value: { state: 'blocked', blockers } };
  }
  return { ok: false };
}

/**
 * The routes of a catalog's new video (088): the run that made the file is tied to the video
 * («register»), the videos' catalogs and candidates are read, and the person's decision is
 * sent. «swap» is the other way to a new video: the catalog shows another finished file of the
 * space. Every rule is the database's; the page only reads and asks.
 */
export const catalogReinsertApi = {
  register(input: {
    teamId: string;
    videoMaterialId: string;
    catalogId: string;
    operationId: string;
    /** «Make again»: the candidate this one takes the place of. */
    replaces?: string;
  }): Promise<{ candidateId: string }> {
    return callSpaceStorage<{ candidateId: string }>(
      'catalog-reinsert/register',
      {
        teamId: input.teamId,
        videoMaterialId: input.videoMaterialId,
        catalogId: input.catalogId,
        operationId: input.operationId,
        ...(input.replaces ? { replaces: input.replaces } : {})
      },
      value =>
        isObject(value) && isSpaceUuid(value.candidateId)
          ? { ok: true, value: { candidateId: value.candidateId } }
          : { ok: false }
    );
  },

  /** The videos' catalogs and latest candidates, in calls of at most a hundred videos. */
  async read(
    teamId: string,
    videoMaterialIds: readonly string[],
    signal?: AbortSignal
  ): Promise<CatalogReinsertVideo[]> {
    const unique = [...new Set(videoMaterialIds)];
    const videos: CatalogReinsertVideo[] = [];
    for (let at = 0; at < unique.length; at += CATALOG_REINSERT_READ_MAX) {
      const answer = await callSpaceStorage(
        'catalog-reinsert/read',
        { teamId, videoMaterialIds: unique.slice(at, at + CATALOG_REINSERT_READ_MAX) },
        parseCatalogReinsertAnswer,
        signal
      );
      videoSwapServer = answer.swap;
      videos.push(...answer.videos);
    }
    return videos;
  },

  /**
   * The catalog shows `videoMaterialId` instead of `expectedVideoMaterialId`. The same call
   * again, while the swap is under way, is the same answer.
   */
  swap(input: {
    teamId: string;
    catalogId: string;
    videoMaterialId: string;
    expectedVideoMaterialId: string;
  }): Promise<CatalogVideoSwapped> {
    return callSpaceStorage(
      'catalog-reinsert/swap',
      {
        teamId: input.teamId,
        catalogId: input.catalogId,
        videoMaterialId: input.videoMaterialId,
        expectedVideoMaterialId: input.expectedVideoMaterialId
      },
      parseCatalogVideoSwapped
    );
  },

  /** Takes back a swap no round has written yet; the same call again is the same answer. */
  cancelSwap(teamId: string, catalogId: string, swapId: string): Promise<CatalogVideoSwapped> {
    return callSpaceStorage(
      'catalog-reinsert/swap-cancel',
      { teamId, catalogId, swapId },
      parseCatalogVideoSwapped
    );
  },

  /** «Back as it was»: `previousName` is the name of the version it leaves, in the trash. */
  undo(
    teamId: string,
    candidateId: string,
    previousName: string
  ): Promise<CatalogReinsertAccepted> {
    return callSpaceStorage(
      'catalog-reinsert/undo',
      { teamId, candidateId, previousName },
      parseCatalogReinsertAccepted
    );
  },

  accept(input: {
    teamId: string;
    candidateId: string;
    /** The old version's name in the trash. */
    previousName: string;
  }): Promise<CatalogReinsertAccepted> {
    return callSpaceStorage(
      'catalog-reinsert/accept',
      { teamId: input.teamId, candidateId: input.candidateId, previousName: input.previousName },
      parseCatalogReinsertAccepted
    );
  },

  decline(teamId: string, candidateId: string): Promise<{ state: 'declined' }> {
    return callSpaceStorage<{ state: 'declined' }>(
      'catalog-reinsert/decline',
      { teamId, candidateId },
      value =>
        isObject(value) && value.state === 'declined'
          ? { ok: true, value: { state: 'declined' as const } }
          : { ok: false }
    );
  }
};

export const spaceStorageApi = {
  /** 057 T053: the scale — capacity, used, reserved and the six segments (US9.1). */
  storageSummary(teamId: string): Promise<SpaceStorageSummary> {
    return readRpc('get_space_storage_summary', { p_team: teamId }, parseSpaceStorageSummary);
  },

  /** One page of a category's things, biggest first or by date or author (US9.2). */
  storageItems(input: {
    teamId: string;
    category: SpaceStorageCategory;
    sort: SpaceStorageItemSort;
    search?: string;
    cursor?: string | null;
    limit?: number;
  }): Promise<SpaceStorageItemsPage> {
    return readRpc(
      'list_space_storage_items',
      {
        p_team: input.teamId,
        p_category: input.category,
        p_sort: input.sort,
        p_search: input.search?.trim() ? input.search.trim() : null,
        p_cursor: input.cursor ?? null,
        p_limit: input.limit ?? 50
      },
      parseSpaceStorageItemsPage
    );
  },

  /** What a catalog takes, what of it is shared and stays, what deleting it frees (US9.3). */
  catalogStorage(catalogId: string): Promise<CatalogStorageBreakdown> {
    return readRpc(
      'get_catalog_storage_breakdown',
      { p_catalog: catalogId },
      parseCatalogStorageBreakdown
    );
  },

  admitUpload(input: SpaceAdmitInput, signal?: AbortSignal): Promise<SpaceAdmitResult> {
    return callSpaceStorage(
      'uploads/admit',
      {
        teamId: input.teamId,
        parentMaterialId: input.parentMaterialId,
        name: input.name,
        contentType: input.contentType,
        bytes: formatByteCount(BigInt(input.bytes)),
        contentId: input.contentId,
        sha256: null,
        derivatives: [],
        ingress: input.ingress,
        idempotencyKey: input.idempotencyKey
      },
      parseSpaceAdmitResult,
      signal
    );
  },

  partUrls(
    teamId: string,
    uploadId: string,
    parts: readonly { partNumber: number; md5: string }[],
    signal?: AbortSignal
  ): Promise<SpacePartUrl[]> {
    return callSpaceStorage(
      `uploads/${encodeURIComponent(uploadId)}/parts`,
      { teamId, parts: parts.map(part => ({ partNumber: part.partNumber, md5: part.md5 })) },
      parseSpacePartUrls,
      signal
    );
  },

  completeUpload(
    teamId: string,
    uploadId: string,
    parts: readonly { partNumber: number; etag: string }[]
  ): Promise<SpaceMaterialSnapshot> {
    return callSpaceStorage(
      `uploads/${encodeURIComponent(uploadId)}/complete`,
      { teamId, parts: parts.map(part => ({ partNumber: part.partNumber, etag: part.etag })) },
      parseSpaceMaterialSnapshot
    );
  },

  /**
   * What the browser made of the file it is uploading (T047): one signed PUT per declared
   * derivative, to a staging key. Declared while the session is open; checked at complete.
   */
  declareDerivatives(
    teamId: string,
    uploadId: string,
    input: {
      derivatives: readonly SpaceDerivativeDeclaration[];
      media: {
        durationMs: number | null;
        width: number | null;
        height: number | null;
        spriteSpanMs?: number | null;
      } | null;
      unsupported: boolean;
    },
    signal?: AbortSignal
  ): Promise<SpaceDerivativeUrl[]> {
    return callSpaceStorage(
      `uploads/${encodeURIComponent(uploadId)}/derivatives`,
      {
        teamId,
        derivatives: input.derivatives.map(item => ({ ...item })),
        ...(input.media ? { media: { ...input.media } } : {}),
        unsupported: input.unsupported
      },
      parseSpaceDerivativeUrls,
      signal
    );
  },

  /**
   * A video whose hover frames this page makes again (owner, 2026-12-05): a lease, or null when
   * none waits. The lease token is a secret, never logged.
   */
  claimSpriteRebuild(teamId: string): Promise<SpaceSpriteRebuild | null> {
    return callSpaceStorage<SpaceSpriteRebuild | null>('sprites/claim', { teamId }, value => {
      if (!value || typeof value !== 'object') return { ok: false };
      const job = (value as { job?: unknown }).job;
      if (job === null) return { ok: true, value: null };
      const row = job as Partial<SpaceSpriteRebuild> | undefined;
      return row &&
        typeof row.objectId === 'string' &&
        typeof row.materialId === 'string' &&
        typeof row.contentId === 'string' &&
        typeof row.contentType === 'string' &&
        typeof row.leaseToken === 'string'
        ? { ok: true, value: row as SpaceSpriteRebuild }
        : { ok: false };
    });
  },

  /** One signed PUT for the new sprite. */
  stageSpriteRebuild(
    job: SpaceSpriteRebuild,
    derivative: SpaceDerivativeDeclaration
  ): Promise<SpaceDerivativeUrl[]> {
    return callSpaceStorage(
      'sprites/stage',
      {
        teamId: job.teamId,
        objectId: job.objectId,
        leaseToken: job.leaseToken,
        derivative: { ...derivative }
      },
      parseSpaceDerivativeUrls
    );
  },

  /** The outcome: `ready` once the staged sprite is in (the server checks it). */
  finishSpriteRebuild(
    job: SpaceSpriteRebuild,
    outcome:
      | { outcome: 'ready'; derivative: SpaceDerivativeDeclaration; spriteSpanMs?: number | null }
      | { outcome: 'failed'; errorCode: string }
  ): Promise<{ state: string }> {
    return callSpaceStorage<{ state: string }>(
      'sprites/finish',
      { teamId: job.teamId, objectId: job.objectId, leaseToken: job.leaseToken, ...outcome },
      value =>
        value && typeof (value as { state?: unknown }).state === 'string'
          ? { ok: true, value: { state: (value as { state: string }).state } }
          : { ok: false }
    );
  },

  /** The space's files whose frames were made again (their sprite is at recipe 2). */
  rebuiltSprites(teamId: string): Promise<string[]> {
    return callSpaceStorage<string[]>('sprites/rebuilt', { teamId }, value => {
      const ids = (value as { contentIds?: unknown } | null)?.contentIds;
      return Array.isArray(ids) && ids.every(id => typeof id === 'string')
        ? { ok: true, value: ids as string[] }
        : { ok: false };
    });
  },

  /**
   * One open picture job of the space for this member's own agent (T047): a lease and a source
   * ticket, or null when nothing waits. The lease token is a secret, never logged.
   */
  claimDerivativeJob(teamId: string): Promise<SpaceDerivativeJob | null> {
    return callSpaceStorage<SpaceDerivativeJob | null>('derivatives/claim', { teamId }, value => {
      if (!value || typeof value !== 'object') return { ok: false };
      const job = (value as { job?: unknown }).job;
      if (job === null) return { ok: true, value: null };
      const parsed = parseSpaceDerivativeJob(job);
      return parsed ? { ok: true, value: parsed } : { ok: false };
    });
  },

  abortUpload(teamId: string, uploadId: string): Promise<{ aborted: true }> {
    return callSpaceStorage<{ aborted: true }>(
      `uploads/${encodeURIComponent(uploadId)}/abort`,
      { teamId },
      value =>
        value && typeof value === 'object' && (value as { aborted?: unknown }).aborted === true
          ? { ok: true, value: { aborted: true as const } }
          : { ok: false }
    );
  },

  /**
   * A tool run in an R2 space (T035): the same grants drive-ops answers, opened by space-storage.
   * The caller (`teamApi.startProcess`) records the run so the agent is handed R2 endpoints.
   */
  startProcess(input: TeamProcessStartInput): Promise<TeamProcessStartResult> {
    return callSpaceStorage<TeamProcessStartResult>('process/start', { ...input }, value => {
      const parsed = parseTeamProcessStartResult(value);
      return parsed ? { ok: true, value: parsed } : { ok: false };
    });
  },

  /**
   * 057 T100: one re-stitched variation of a catalog being created in an R2 space, handed to this
   * member's agent. The server opens (or finds) the variation's run and answers its two tickets
   * with the settings the set froze — or that it is already made, or cannot be made any more.
   */
  runCatalogVariant(input: {
    teamId: string;
    setId: string;
    index: number;
    toolContractVersion: number;
    /** 086: RESTITCH_TAIL_VIDEO_CAPABILITY, only when this computer's agent can cut a video tail. */
    tailVideo?: number;
  }): Promise<SpaceCatalogVariantRun> {
    return callSpaceStorage<SpaceCatalogVariantRun>('catalog-variants/run', { ...input }, value => {
      const parsed = parseSpaceCatalogVariantRun(value, input.index);
      return parsed ? { ok: true, value: parsed } : { ok: false };
    });
  },

  /** The public address of one R2 file (opens without Soty; view and download only). */
  shareLink(teamId: string, materialId: string): Promise<SpaceShareLinkResult> {
    const allowLocalRoute = builtForEnvironment() !== 'production';
    return callSpaceStorage('share-link', { teamId, materialId }, value =>
      parseSpaceShareLinkResult(value, { allowLocalRoute })
    );
  },

  /** A ticket for the agent to save one R2 file (T033); the web builds the agent's address. */
  agentDownloadGrant(
    teamId: string,
    materialId: string
  ): Promise<{ fileName: string; grant: TeamTransferGrant }> {
    return callSpaceStorage<{ fileName: string; grant: TeamTransferGrant }>(
      'materials/agent-grant',
      { teamId, materialId },
      value => {
        if (!value || typeof value !== 'object') return { ok: false };
        const record = value as { fileName?: unknown; grant?: unknown };
        const grant = parseTeamTransferGrant(record.grant);
        return grant?.purpose === 'download_range' && typeof record.fileName === 'string'
          ? { ok: true, value: { fileName: record.fileName, grant } }
          : { ok: false };
      }
    );
  },

  async mutate(input: SpaceMutationInput): Promise<SpaceMutationResult> {
    const result = await callSpaceStorage(
      'materials/mutate',
      { ...input },
      parseSpaceMutationResult
    );
    rememberSpaceMaterials(input.teamId, result.materials);
    return result;
  },

  /** Snapshots of materials this client has not listed; they are remembered for reads. */
  async readMaterials(
    teamId: string,
    materialIds: readonly string[]
  ): Promise<SpaceMaterialSnapshot[]> {
    const materials = await callSpaceStorage<SpaceMaterialSnapshot[]>(
      'materials/read',
      { teamId, materialIds: [...materialIds] },
      value => {
        if (
          !value ||
          typeof value !== 'object' ||
          !Array.isArray((value as { materials?: unknown }).materials)
        )
          return { ok: false };
        const parsed: SpaceMaterialSnapshot[] = [];
        for (const item of (value as { materials: unknown[] }).materials) {
          const one = parseSpaceMaterialSnapshot(item);
          if (!one.ok) return { ok: false };
          parsed.push(one.value);
        }
        return { ok: true, value: parsed };
      }
    );
    rememberSpaceMaterials(teamId, materials);
    return materials;
  },

  /**
   * The length, frame size, content id, name and note of many files in one call (Studio, 087),
   * in chunks of `SPACE_CLIP_FACTS_MAX`. Files the space no longer has are simply absent.
   * Null: the server has no such function (an older one); that is remembered for the session
   * and the caller reads each file the old way. Rows are remembered for file reads.
   */
  async clipFacts(
    teamId: string,
    materialIds: readonly string[],
    signal?: AbortSignal
  ): Promise<SpaceClipFacts[] | null> {
    if (clipFactsMissing) return null;
    const unique = [...new Set(materialIds)];
    const chunks: string[][] = [];
    for (let at = 0; at < unique.length; at += SPACE_CLIP_FACTS_MAX)
      chunks.push(unique.slice(at, at + SPACE_CLIP_FACTS_MAX));
    const answers = await Promise.all(
      chunks.map(chunk =>
        untypedTeamRpcIfPresent(
          'space_clip_facts',
          { p_team: teamId, p_materials: chunk },
          signal ? { signal } : {}
        )
      )
    );
    const facts: SpaceClipFacts[] = [];
    for (const answer of answers) {
      if (!answer.present) {
        clipFactsMissing = true;
        return null;
      }
      if (!Array.isArray(answer.data)) throw new TeamApiError('INVALID_RESPONSE', false);
      for (const item of answer.data) {
        const row = parseSpaceClipFacts(item);
        if (!row) throw new TeamApiError('INVALID_RESPONSE', false);
        facts.push(row);
      }
    }
    rememberSpaceMaterials(
      teamId,
      facts.map(({ id, contentId, name }) => ({ id, contentId, name }))
    );
    return facts;
  },

  /** What deleting these would take along, read before the person confirms. */
  async deletionEffect(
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
  },

  /** The catalogs rows of the trash hold without showing them (`space_trash_catalogs`). */
  async trashCatalogs(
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
  },

  emptyTrash(
    teamId: string,
    materialIds?: readonly string[],
    /** With `materialIds`: the catalogs the person was shown; one unnamed stops the erasing. */
    withCatalogs?: readonly string[]
  ): Promise<SpaceTrashEmptied> {
    return callSpaceStorage(
      'trash/empty',
      {
        teamId,
        ...(materialIds ? { materialIds: [...materialIds] } : {}),
        ...(materialIds && withCatalogs?.length ? { withCatalogs: [...withCatalogs] } : {})
      },
      parseSpaceTrashEmptied
    );
  },

  /**
   * The space's read grant, shared by every read of the space until a minute before it runs
   * out. `refresh` asks again — what a 401 from the files host calls for, once. The grant is
   * never logged, nor any URL that carries it.
   */
  readGrant(teamId: string, options: { refresh?: boolean } = {}): Promise<SpaceReadGrantResult> {
    const cached = grants.get(teamId);
    if (!options.refresh && cached && cached.freshUntil > Date.now()) return cached.promise;
    const promise = callSpaceStorage(
      'read-grant',
      { teamId },
      readGrantParser(builtForEnvironment())
    );
    const entry = { promise, freshUntil: Number.POSITIVE_INFINITY };
    grants.set(teamId, entry);
    promise.then(
      grant => {
        if (grants.get(teamId) === entry)
          entry.freshUntil = Date.parse(grant.expiresAt) - READ_GRANT_REFRESH_MARGIN_MS;
      },
      () => {
        if (grants.get(teamId) === entry) grants.delete(teamId);
      }
    );
    return promise;
  }
};

/** One catalog a deletion touches, named so the person can be told. */
export interface SpaceEffectCatalog {
  id: string;
  name: string;
}

/**
 * What deleting files and folders would do to catalogs (`space_deletion_effect`): `leaving` go to
 * the trash with them (chosen catalogs are among these), `standing` stay and go on using one of
 * them, so that file is not erased even when asked to delete for good; `waiting` are already in the
 * trash and a delete for good would erase them too.
 */
export interface SpaceDeletionEffect {
  leaving: SpaceEffectCatalog[];
  standing: SpaceEffectCatalog[];
  /** Absent in an older answer, which means none. */
  waiting?: SpaceEffectCatalog[];
}

/** A catalog that comes back, and leaves, with the row of the trash it lies under. */
export interface SpaceTrashCatalog extends SpaceEffectCatalog {
  root: string;
}

function parseTrashCatalogs(value: unknown): SpaceTrashCatalog[] | null {
  const catalogs = parseEffectCatalogs(value);
  if (!catalogs) return null;
  const rows = value as { root?: unknown }[];
  return rows.every(row => isSpaceUuid(row.root))
    ? catalogs.map((catalog, at) => ({ ...catalog, root: rows[at]!.root as string }))
    : null;
}

/** What a delete for good answered: how much left, and what stayed in the trash. */
export type SpaceDeletionCounts = Pick<
  SpaceMutationResult,
  'deleted' | 'held' | 'remaining' | 'untoldCatalogs'
>;

/** Ids one `space_deletion_effect` call takes, and catalogs one `withCatalogs` may name. */
export const SPACE_DELETION_MAX = 1000;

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

export type SpaceMutationInput =
  | {
      teamId: string;
      action: 'rename';
      materialIds: [string];
      name: string;
      expectedRevision?: string;
    }
  | {
      teamId: string;
      action: 'move' | 'copy';
      materialIds: string[];
      targetFolderId: string | null;
    }
  | {
      teamId: string;
      action: 'create_folder';
      parentMaterialId: string | null;
      name: string;
      ensure?: true;
    }
  | { teamId: string; action: 'restore'; materialIds: string[] }
  /** `permanent`: deleted for good at once, past the trash (20270101300000). */
  | {
      teamId: string;
      action: 'trash';
      materialIds: string[];
      permanent?: true;
      /**
       * With `permanent`: the catalogs the person was shown. One that would go and is not named
       * here makes the server erase nothing (20270221110000).
       */
      withCatalogs?: string[];
    };

const READ_GRANT_REFRESH_MARGIN_MS = 60_000;
const grants = new Map<string, { promise: Promise<SpaceReadGrantResult>; freshUntil: number }>();

/** Everything this module remembers (tests, and a full reset). */
export function clearSpaceStorageCaches(): void {
  clipFactsMissing = false;
  grants.clear();
  backends.clear();
  roots.clear();
  materials.clear();
}

/*
 * A grant is the person's: any change of scope drops it. What a material is called and holds is
 * kept across a same-person access refresh, which re-reads no folder, and dropped with the
 * account. Where a space keeps its files never changes, so it is kept.
 */
let materialsActorEpoch = privateCacheActorEpoch();
registerPrivateCache(() => {
  grants.clear();
  if (privateCacheActorEpoch() === materialsActorEpoch) return;
  materialsActorEpoch = privateCacheActorEpoch();
  materials.clear();
});

/** A material's URL on the files host: its original, its `tile`, or a download of it. */
export async function spaceMaterialUrl(input: {
  teamId: string;
  materialId: string;
  derivative?: SpaceDerivativeVariant;
  download?: boolean;
  /** A read was refused with the grant in hand (401): ask for a new one, once. */
  freshGrant?: boolean;
}): Promise<{ url: string; expiresAt: string; facts: SpaceMaterialFacts }> {
  let facts = spaceMaterialOf(input.teamId, input.materialId);
  if (!facts?.contentId) {
    // Not listed yet on this page (a task attachment, a search hit): ask the space once.
    await spaceStorageApi.readMaterials(input.teamId, [input.materialId]);
    facts = spaceMaterialOf(input.teamId, input.materialId);
  }
  if (!facts?.contentId) throw new TeamApiError('NOT_FOUND', false);
  const grant = await spaceStorageApi.readGrant(
    input.teamId,
    input.freshGrant ? { refresh: true } : {}
  );
  return {
    url: spaceFilesUrl({
      filesOrigin: grant.filesOrigin,
      teamId: input.teamId,
      contentId: facts.contentId,
      grant: grant.grant,
      ...(input.derivative
        ? {
            derivative: {
              recipeVersion: SPACE_DERIVATIVE_RECIPE_VERSION,
              variant: input.derivative
            }
          }
        : {}),
      ...(input.download ? { download: facts.name ?? 'download' } : {})
    }),
    expiresAt: grant.expiresAt,
    facts
  };
}
