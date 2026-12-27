/**
 * `/catalog-reinsert/*` (088 «Replace inserts», wave 3): a catalog of an R2 space takes a new
 * version of its video made in the Studio.
 *
 * The new version is an ordinary run of the space (`/process/start`, a new file beside the old
 * one), so making it changes no catalog. These routes are the rest, and the database
 * (20270120200000) decides every rule; here are only the strict shapes in and out:
 *
 * - `register` ties the run to the video and the catalog it was made for (a «candidate»);
 * - `read` answers, per video, the catalogs that show it with their lane and blocker, and its
 *   latest candidate — the page polls it while a copy is made;
 * - `accept` swaps the contents in one transaction (the video keeps its id, the old version goes to
 *   the trash) or refuses as a whole: a blocker is an answer, `{ state: 'blocked', blockers }`, not
 *   an error, because the page shows which catalog waits for what, and an error's details carry
 *   no ids (`sanitizeErrorDetails` drops them);
 * - `decline` closes the candidate; its file goes to the trash;
 * - `swap` (20270125100000) points one catalog at another file of the space; the files themselves
 *   are not changed, so it needs no candidate. Like accept, a blocker is an answer, not an error;
 * - `undo` (20270313100000) gives a replaced video its old version back, while that version waits
 *   in the trash; it answers as accept does;
 * - `swap-cancel` (20270313100000) takes back a swap no round has written yet; it answers as swap.
 *
 * Every route asks the `process` right of the space first (`requireSpaceRequest`); accept asks
 * `edit` too, in the database.
 */
// @deno-types="../../../packages/shared/dist/team/space-storage.d.ts"
import { isSpaceUuid } from '../../../packages/shared/dist/team/space-storage.js';
import { TeamFunctionError } from '../_shared/errors.ts';
import { isRecord } from '../_shared/validation.ts';
import { requireSpaceRequest, spaceRpcError, type Rpc } from './handler.ts';

export const CATALOG_REINSERT_ROUTES = [
  '/catalog-reinsert/register',
  '/catalog-reinsert/read',
  '/catalog-reinsert/accept',
  '/catalog-reinsert/decline',
  '/catalog-reinsert/swap',
  '/catalog-reinsert/undo',
  '/catalog-reinsert/swap-cancel'
] as const;
export type CatalogReinsertRoute = (typeof CATALOG_REINSERT_ROUTES)[number];

/** As `service_read_catalog_reinserts` bounds it: one page of the catalogs window at most. */
export const CATALOG_REINSERT_READ_MAX = 100;
/** A material name as the space stores it (`space_replace_material_object`'s bound). */
const NAME_MAX = 1024;

/** How a catalog takes the new content: its next round, or its publication saved again. */
export const CATALOG_REINSERT_LANES = ['round', 'publication'] as const;
export type CatalogReinsertLane = (typeof CATALOG_REINSERT_LANES)[number];

/** Why a catalog (or, with no catalog, the video itself) cannot take a new content now. */
export const CATALOG_REINSERT_BLOCKERS = [
  'creating',
  'restitch',
  'renaming',
  'several_creatives',
  'updating',
  'publication'
] as const;
export type CatalogReinsertBlocker = (typeof CATALOG_REINSERT_BLOCKERS)[number];

/** `making/ready/failed` are an open candidate's run; the rest are the candidate's own state. */
export const CATALOG_REINSERT_STATES = [
  'making',
  'ready',
  'failed',
  'accepted',
  'applied'
] as const;
export type CatalogReinsertState = (typeof CATALOG_REINSERT_STATES)[number];

export interface CatalogReinsertRegister {
  teamId: string;
  videoMaterialId: string;
  catalogId: string;
  operationId: string;
  replaces?: string;
}
export interface CatalogReinsertRead {
  teamId: string;
  videoMaterialIds: string[];
}
export interface CatalogReinsertAccept {
  teamId: string;
  candidateId: string;
  previousName: string;
}
export interface CatalogReinsertDecline {
  teamId: string;
  candidateId: string;
}
export interface CatalogVideoSwapCancel {
  teamId: string;
  catalogId: string;
  swapId: string;
}

/** A swap's own state: `lapsed` is one the database let go (the catalog moved on, or a day passed). */
export const CATALOG_VIDEO_SWAP_STATES = ['accepted', 'applied', 'lapsed'] as const;
export type CatalogVideoSwapState = (typeof CATALOG_VIDEO_SWAP_STATES)[number];

export interface CatalogVideoSwap {
  teamId: string;
  catalogId: string;
  videoMaterialId: string;
  expectedVideoMaterialId: string;
}

/** The catalog's latest swap onto the video asked about; `fromName` is null once the old file is gone. */
export interface CatalogVideoSwapRecord {
  id: string;
  state: CatalogVideoSwapState;
  fromMaterialId: string | null;
  fromName: string | null;
  toMaterialId: string;
  acceptedAt: string;
  /** No round has written it yet: it can be taken back. */
  cancelable: boolean;
}

export interface CatalogReinsertCatalog {
  catalogId: string;
  lane: CatalogReinsertLane;
  blocker: CatalogReinsertBlocker | null;
  swap: CatalogVideoSwapRecord | null;
}
export interface CatalogReinsertCandidate {
  id: string;
  state: CatalogReinsertState;
  resultMaterialId: string | null;
  operationId: string;
  originCatalogId: string | null;
  createdAt: string;
  copyReady: boolean;
  /** This one took a replacement back: the video has its old version again. */
  undone: boolean;
}
/** The replacement that can be taken back now. */
export interface CatalogReinsertUndo {
  candidateId: string;
  acceptedAt: string;
}
export interface CatalogReinsertVideo {
  videoMaterialId: string;
  /** A reason of the video itself (`creating`, `restitch`), before any of its catalogs'. */
  blocker: CatalogReinsertBlocker | null;
  catalogs: CatalogReinsertCatalog[];
  candidate: CatalogReinsertCandidate | null;
  undo: CatalogReinsertUndo | null;
}
export type CatalogReinsertAccepted =
  | { state: 'accepted'; lanes: { catalogId: string; lane: CatalogReinsertLane }[] }
  | {
      state: 'blocked';
      blockers: { catalogId: string | null; blocker: CatalogReinsertBlocker }[];
    };

export type CatalogVideoSwapped =
  | { state: 'accepted'; lane: CatalogReinsertLane }
  | { state: 'blocked'; blocker: CatalogReinsertBlocker };

export interface CatalogReinsertDeps {
  actorId: string;
  rpc: Rpc;
}

const refuse = (code: ConstructorParameters<typeof TeamFunctionError>[0]): never => {
  throw new TeamFunctionError(code, { retryable: false });
};

const has = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (list as readonly string[]).includes(value);

/** Only the keys a route knows: an unknown key is a client the server does not understand. */
function only(body: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(body).every(key => keys.includes(key));
}

// Commands -----------------------------------------------------------------------------------------

export function parseCatalogReinsertRegister(body: unknown): CatalogReinsertRegister {
  if (
    !isRecord(body) ||
    !only(body, ['teamId', 'videoMaterialId', 'catalogId', 'operationId', 'replaces']) ||
    !isSpaceUuid(body.teamId) ||
    !isSpaceUuid(body.videoMaterialId) ||
    !isSpaceUuid(body.catalogId) ||
    !isSpaceUuid(body.operationId) ||
    (body.replaces !== undefined && !isSpaceUuid(body.replaces)) ||
    body.replaces === body.operationId
  )
    return refuse('INVALID_INPUT');
  return {
    teamId: body.teamId,
    videoMaterialId: body.videoMaterialId,
    catalogId: body.catalogId,
    operationId: body.operationId,
    ...(body.replaces === undefined ? {} : { replaces: body.replaces as string })
  };
}

export function parseCatalogReinsertRead(body: unknown): CatalogReinsertRead {
  if (
    !isRecord(body) ||
    !only(body, ['teamId', 'videoMaterialIds']) ||
    !isSpaceUuid(body.teamId) ||
    !Array.isArray(body.videoMaterialIds) ||
    body.videoMaterialIds.length < 1 ||
    body.videoMaterialIds.length > CATALOG_REINSERT_READ_MAX ||
    !body.videoMaterialIds.every(isSpaceUuid)
  )
    return refuse('INVALID_INPUT');
  return {
    teamId: body.teamId,
    videoMaterialIds: [...new Set(body.videoMaterialIds as string[])]
  };
}

export function parseCatalogReinsertAccept(body: unknown): CatalogReinsertAccept {
  if (
    !isRecord(body) ||
    !only(body, ['teamId', 'candidateId', 'previousName']) ||
    !isSpaceUuid(body.teamId) ||
    !isSpaceUuid(body.candidateId) ||
    typeof body.previousName !== 'string'
  )
    return refuse('INVALID_INPUT');
  const previousName = body.previousName.normalize('NFC').trim();
  // The old version's name in the trash: a file name, never a path.
  if (previousName.length < 1 || previousName.length > NAME_MAX || /[\p{Cc}/]/u.test(previousName))
    return refuse('INVALID_INPUT');
  return { teamId: body.teamId, candidateId: body.candidateId, previousName };
}

export function parseCatalogReinsertDecline(body: unknown): CatalogReinsertDecline {
  if (
    !isRecord(body) ||
    !only(body, ['teamId', 'candidateId']) ||
    !isSpaceUuid(body.teamId) ||
    !isSpaceUuid(body.candidateId)
  )
    return refuse('INVALID_INPUT');
  return { teamId: body.teamId, candidateId: body.candidateId };
}

export function parseCatalogVideoSwapCancel(body: unknown): CatalogVideoSwapCancel {
  if (
    !isRecord(body) ||
    !only(body, ['teamId', 'catalogId', 'swapId']) ||
    !isSpaceUuid(body.teamId) ||
    !isSpaceUuid(body.catalogId) ||
    !isSpaceUuid(body.swapId)
  )
    return refuse('INVALID_INPUT');
  return { teamId: body.teamId, catalogId: body.catalogId, swapId: body.swapId };
}

export function parseCatalogVideoSwap(body: unknown): CatalogVideoSwap {
  if (
    !isRecord(body) ||
    !only(body, ['teamId', 'catalogId', 'videoMaterialId', 'expectedVideoMaterialId']) ||
    !isSpaceUuid(body.teamId) ||
    !isSpaceUuid(body.catalogId) ||
    !isSpaceUuid(body.videoMaterialId) ||
    !isSpaceUuid(body.expectedVideoMaterialId) ||
    // Swapping a video for itself changes nothing; a catalog id is never a video id.
    body.videoMaterialId === body.expectedVideoMaterialId ||
    body.catalogId === body.videoMaterialId ||
    body.catalogId === body.expectedVideoMaterialId
  )
    return refuse('INVALID_INPUT');
  return {
    teamId: body.teamId,
    catalogId: body.catalogId,
    videoMaterialId: body.videoMaterialId,
    expectedVideoMaterialId: body.expectedVideoMaterialId
  };
}

// Answers ------------------------------------------------------------------------------------------

/** A database that predates swaps sends no field: that is `null`. A field that is there is strict. */
function parseSwapRecord(value: unknown): CatalogVideoSwapRecord | null {
  if (value === undefined || value === null) return null;
  if (
    !isRecord(value) ||
    !isSpaceUuid(value.id) ||
    !has(CATALOG_VIDEO_SWAP_STATES, value.state) ||
    (value.fromMaterialId !== null && !isSpaceUuid(value.fromMaterialId)) ||
    (value.fromName !== null && typeof value.fromName !== 'string') ||
    !isSpaceUuid(value.toMaterialId) ||
    typeof value.acceptedAt !== 'string' ||
    Number.isNaN(Date.parse(value.acceptedAt))
  )
    return refuse('INVALID_RESPONSE');
  return {
    id: value.id,
    state: value.state,
    fromMaterialId: value.fromMaterialId as string | null,
    fromName: value.fromName as string | null,
    toMaterialId: value.toMaterialId,
    acceptedAt: new Date(value.acceptedAt).toISOString(),
    // Only an explicit `true`: a database from before the cancel sends nothing.
    cancelable: value.cancelable === true
  };
}

function parseCatalog(value: unknown): CatalogReinsertCatalog {
  if (
    !isRecord(value) ||
    !isSpaceUuid(value.catalogId) ||
    !has(CATALOG_REINSERT_LANES, value.lane) ||
    (value.blocker !== null && !has(CATALOG_REINSERT_BLOCKERS, value.blocker))
  )
    return refuse('INVALID_RESPONSE');
  return {
    catalogId: value.catalogId,
    lane: value.lane,
    blocker: value.blocker as CatalogReinsertBlocker | null,
    swap: parseSwapRecord(value.swap)
  };
}

function parseCandidate(value: unknown): CatalogReinsertCandidate | null {
  if (value === null) return null;
  if (
    !isRecord(value) ||
    !isSpaceUuid(value.id) ||
    !has(CATALOG_REINSERT_STATES, value.state) ||
    (value.resultMaterialId !== null && !isSpaceUuid(value.resultMaterialId)) ||
    !isSpaceUuid(value.operationId) ||
    (value.originCatalogId !== null && !isSpaceUuid(value.originCatalogId)) ||
    typeof value.createdAt !== 'string' ||
    Number.isNaN(Date.parse(value.createdAt)) ||
    typeof value.copyReady !== 'boolean'
  )
    return refuse('INVALID_RESPONSE');
  return {
    id: value.id,
    state: value.state,
    resultMaterialId: value.resultMaterialId as string | null,
    operationId: value.operationId,
    originCatalogId: value.originCatalogId as string | null,
    createdAt: new Date(value.createdAt).toISOString(),
    copyReady: value.copyReady,
    undone: value.undone === true
  };
}

/** A database from before the undo sends no field: that is `null`. One that is there is strict. */
function parseUndo(value: unknown): CatalogReinsertUndo | null {
  if (value === undefined || value === null) return null;
  if (
    !isRecord(value) ||
    !isSpaceUuid(value.candidateId) ||
    typeof value.acceptedAt !== 'string' ||
    Number.isNaN(Date.parse(value.acceptedAt))
  )
    return refuse('INVALID_RESPONSE');
  return {
    candidateId: value.candidateId,
    acceptedAt: new Date(value.acceptedAt).toISOString()
  };
}

export function parseCatalogReinsertVideos(value: unknown): {
  videos: CatalogReinsertVideo[];
  swap: boolean;
} {
  if (!isRecord(value) || !Array.isArray(value.videos)) return refuse('INVALID_RESPONSE');
  return {
    // Only an explicit `true` says the database swaps; an older one sends nothing.
    swap: value.swap === true,
    videos: value.videos.map(video => {
      if (
        !isRecord(video) ||
        !isSpaceUuid(video.videoMaterialId) ||
        (video.blocker !== null && !has(CATALOG_REINSERT_BLOCKERS, video.blocker)) ||
        !Array.isArray(video.catalogs)
      )
        return refuse('INVALID_RESPONSE');
      return {
        videoMaterialId: video.videoMaterialId,
        blocker: video.blocker as CatalogReinsertBlocker | null,
        catalogs: video.catalogs.map(parseCatalog),
        candidate: parseCandidate(video.candidate),
        undo: parseUndo(video.undo)
      };
    })
  };
}

export function parseCatalogReinsertAccepted(value: unknown): CatalogReinsertAccepted {
  if (!isRecord(value)) return refuse('INVALID_RESPONSE');
  if (value.state === 'accepted' && Array.isArray(value.lanes)) {
    return {
      state: 'accepted',
      lanes: value.lanes.map(lane => {
        if (
          !isRecord(lane) ||
          !isSpaceUuid(lane.catalogId) ||
          !has(CATALOG_REINSERT_LANES, lane.lane)
        )
          return refuse('INVALID_RESPONSE');
        return { catalogId: lane.catalogId, lane: lane.lane };
      })
    };
  }
  if (value.state === 'blocked' && Array.isArray(value.blockers) && value.blockers.length > 0) {
    return {
      state: 'blocked',
      blockers: value.blockers.map(entry => {
        if (
          !isRecord(entry) ||
          (entry.catalogId !== null && !isSpaceUuid(entry.catalogId)) ||
          !has(CATALOG_REINSERT_BLOCKERS, entry.blocker)
        )
          return refuse('INVALID_RESPONSE');
        return { catalogId: entry.catalogId as string | null, blocker: entry.blocker };
      })
    };
  }
  return refuse('INVALID_RESPONSE');
}

export function parseCatalogVideoSwapped(value: unknown): CatalogVideoSwapped {
  if (isRecord(value)) {
    if (value.state === 'accepted' && has(CATALOG_REINSERT_LANES, value.lane))
      return { state: 'accepted', lane: value.lane };
    if (value.state === 'blocked' && has(CATALOG_REINSERT_BLOCKERS, value.blocker))
      return { state: 'blocked', blocker: value.blocker };
  }
  return refuse('INVALID_RESPONSE');
}

// Routes -------------------------------------------------------------------------------------------

async function call(rpc: Rpc, name: string, args: Record<string, unknown>): Promise<unknown> {
  try {
    return await rpc(name, args);
  } catch (cause) {
    if (cause instanceof TeamFunctionError) throw cause;
    throw spaceRpcError(cause as { message?: unknown; code?: unknown });
  }
}

/**
 * A «Replace» the database did not answer is asked once more.
 *
 * Unanswered, here, is in practice a statement cancelled for running out of the role's time. It
 * wrote nothing — the cancelled statement is the whole transaction — and the second call is the
 * one that answers: what took the time was reading pages nobody had read for hours, and now they
 * are read (beta, 2026-12-20: two of three presses were told «the storage does not answer», and
 * the third did the same work in two seconds). Where the first call did write and only its answer
 * was lost, the second is refused by the state the first left — which is what pressing the button
 * again would get.
 *
 * The entry's `rpc` has already turned the database's error into the one the person is told, so
 * that is what is recognised; a refusal is an answer and is not asked twice.
 */
async function callAgainWhenUnanswered(
  rpc: Rpc,
  name: string,
  args: Record<string, unknown>
): Promise<unknown> {
  try {
    return await call(rpc, name, args);
  } catch (cause) {
    const unanswered =
      cause instanceof TeamFunctionError && cause.code === 'STORAGE_UNAVAILABLE' && cause.retryable;
    if (!unanswered) throw cause;
  }
  return call(rpc, name, args);
}

const space = (deps: CatalogReinsertDeps, teamId: string) =>
  requireSpaceRequest(deps.rpc, { teamId, actorId: deps.actorId, permission: 'process' });

export async function registerCatalogReinsert(
  command: CatalogReinsertRegister,
  deps: CatalogReinsertDeps
): Promise<{ candidateId: string }> {
  await space(deps, command.teamId);
  const value = await call(deps.rpc, 'service_register_catalog_reinsert', {
    p_team: command.teamId,
    p_actor: deps.actorId,
    p_video: command.videoMaterialId,
    p_catalog: command.catalogId,
    p_operation: command.operationId,
    p_replaces: command.replaces ?? null
  });
  if (!isRecord(value) || !isSpaceUuid(value.candidateId)) return refuse('INVALID_RESPONSE');
  return { candidateId: value.candidateId };
}

export async function readCatalogReinserts(
  command: CatalogReinsertRead,
  deps: CatalogReinsertDeps
): Promise<{ videos: CatalogReinsertVideo[]; swap: boolean }> {
  await space(deps, command.teamId);
  return parseCatalogReinsertVideos(
    await call(deps.rpc, 'service_read_catalog_reinserts', {
      p_team: command.teamId,
      p_actor: deps.actorId,
      p_videos: command.videoMaterialIds
    })
  );
}

export async function acceptCatalogReinsert(
  command: CatalogReinsertAccept,
  deps: CatalogReinsertDeps
): Promise<CatalogReinsertAccepted> {
  await space(deps, command.teamId);
  return parseCatalogReinsertAccepted(
    await callAgainWhenUnanswered(deps.rpc, 'service_accept_catalog_reinsert', {
      p_team: command.teamId,
      p_actor: deps.actorId,
      p_candidate: command.candidateId,
      p_previous_name: command.previousName
    })
  );
}

export async function swapCatalogVideo(
  command: CatalogVideoSwap,
  deps: CatalogReinsertDeps
): Promise<CatalogVideoSwapped> {
  await space(deps, command.teamId);
  return parseCatalogVideoSwapped(
    await callAgainWhenUnanswered(deps.rpc, 'service_swap_catalog_video', {
      p_team: command.teamId,
      p_actor: deps.actorId,
      p_catalog: command.catalogId,
      p_video: command.videoMaterialId,
      p_expected_video: command.expectedVideoMaterialId
    })
  );
}

/** «Back as it was»: the video takes its old version again; the name is the new one's in the trash. */
export async function undoCatalogReinsert(
  command: CatalogReinsertAccept,
  deps: CatalogReinsertDeps
): Promise<CatalogReinsertAccepted> {
  await space(deps, command.teamId);
  return parseCatalogReinsertAccepted(
    await callAgainWhenUnanswered(deps.rpc, 'service_undo_catalog_reinsert', {
      p_team: command.teamId,
      p_actor: deps.actorId,
      p_candidate: command.candidateId,
      p_previous_name: command.previousName
    })
  );
}

export async function cancelCatalogVideoSwap(
  command: CatalogVideoSwapCancel,
  deps: CatalogReinsertDeps
): Promise<CatalogVideoSwapped> {
  await space(deps, command.teamId);
  return parseCatalogVideoSwapped(
    await callAgainWhenUnanswered(deps.rpc, 'service_cancel_catalog_video_swap', {
      p_team: command.teamId,
      p_actor: deps.actorId,
      p_catalog: command.catalogId,
      p_swap: command.swapId
    })
  );
}

export async function declineCatalogReinsert(
  command: CatalogReinsertDecline,
  deps: CatalogReinsertDeps
): Promise<{ state: 'declined' }> {
  await space(deps, command.teamId);
  const value = await call(deps.rpc, 'service_decline_catalog_reinsert', {
    p_team: command.teamId,
    p_actor: deps.actorId,
    p_candidate: command.candidateId
  });
  if (!isRecord(value) || value.state !== 'declined') return refuse('INVALID_RESPONSE');
  return { state: 'declined' };
}

/** The entry's one call: the route's command parsed, then the route. */
export async function catalogReinsertRoute(
  route: CatalogReinsertRoute,
  body: unknown,
  deps: CatalogReinsertDeps
): Promise<unknown> {
  switch (route) {
    case '/catalog-reinsert/register':
      return registerCatalogReinsert(parseCatalogReinsertRegister(body), deps);
    case '/catalog-reinsert/read':
      return readCatalogReinserts(parseCatalogReinsertRead(body), deps);
    case '/catalog-reinsert/accept':
      return acceptCatalogReinsert(parseCatalogReinsertAccept(body), deps);
    case '/catalog-reinsert/decline':
      return declineCatalogReinsert(parseCatalogReinsertDecline(body), deps);
    case '/catalog-reinsert/swap':
      return swapCatalogVideo(parseCatalogVideoSwap(body), deps);
    case '/catalog-reinsert/undo':
      return undoCatalogReinsert(parseCatalogReinsertAccept(body), deps);
    case '/catalog-reinsert/swap-cancel':
      return cancelCatalogVideoSwap(parseCatalogVideoSwapCancel(body), deps);
  }
}
