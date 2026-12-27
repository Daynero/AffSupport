// @deno-types="../../../packages/shared/dist/team/catalog-video-r2.d.ts"
import { callWithLockRetry } from '../catalog-updater/rpc-error.ts';
import { isCatalogVideoR2PublicUrl } from '../../../packages/shared/dist/team/catalog-video-r2.js';
import { catalogFeedKey, type CatalogFeedStore } from '../_shared/catalog-feed.ts';
import type { DriveFileMetadata } from '../_shared/drive.ts';
import { TeamFunctionError, mapUnknownError } from '../_shared/errors.ts';
import { isRecord } from '../_shared/validation.ts';
import type { DurableCatalogDrive } from './catalog-durable.ts';
import { CatalogStepYield } from './creative-image-pool.ts';
import { catalogFeedIdFor, createCatalogFeedDocumentWriter } from './catalog-feed-document.ts';
import {
  buildUploadConflictPlan,
  catalogConflictSearchPrefix,
  displayDriveName
} from './handler.ts';
import type {
  CatalogDrive,
  CatalogLinkOutcome,
  CatalogVideo,
  CreateProductCatalogRequest,
  ProductCatalogDeps
} from './product-catalog.ts';

/**
 * 057 T041: the storage seam of `/product-catalog/create` for an R2 space (plan «Каталожні
 * маршрути drive-ops»: the catalog stays one implementation, the storage under it changes).
 *
 * What the Drive adapter reads from Drive, this reads from the space (`service_space_catalog_*`);
 * the document is the space's CSV feed (`catalog-feed-document.ts`) committed as an R2 row without
 * an object; the video is linked from its R2 copy, planned under the object's content id and
 * copied by the catalog video worker (`catalog-video-r2`, `CatalogVideoSpaceReader`). Every method
 * that could reach Drive is replaced, and the Drive client handed to the generator refuses any
 * call, so a missed path fails loudly instead of touching a Drive the space does not have.
 */

export type SpaceCatalogRpc = (
  name: string,
  parameters: Record<string, unknown>
) => Promise<unknown>;

/** Between tries of the link: each try itself waits for its turn as long as a statement may. */
const LINK_RETRY_DELAYS_MS = [250, 1000, 2000] as const;

/**
 * The database under the seam. Catalogs of one video are linked in turn: the link locks the
 * video's row, so the second of two Launches made together waits for the first — and on a busy
 * database can wait past its statement's time (beta 2026-12-24: the Launch stopped on «Каталог»
 * with INVALID_RESPONSE and passed when pressed again). A cancelled link was rolled back whole,
 * so it is tried again here instead of by the person.
 */
export function spaceCatalogRpc(
  client: {
    rpc(
      name: string,
      parameters: Record<string, unknown>
    ): PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>;
  },
  failure: (error: { code?: string; message?: string }) => Error,
  sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
): SpaceCatalogRpc {
  return async (name, parameters) => {
    const { data, error } = await callWithLockRetry(() => client.rpc(name, parameters), {
      sleep,
      delaysMs: name === 'service_link_space_catalog_feed' ? LINK_RETRY_DELAYS_MS : []
    });
    if (error) throw failure(error);
    return data;
  };
}

export type SpaceCatalogDeps = Pick<
  ProductCatalogDeps,
  | 'requireVideoLinkVariation'
  | 'loadVideo'
  | 'resolveRestitchedVideo'
  | 'driveFor'
  | 'proveVideo'
  | 'destination'
  | 'planName'
  | 'bindIntent'
  | 'finalize'
  | 'link'
  | 'documentWriter'
  | 'space'
  | 'assertVideoR2Option'
  | 'applyVideoR2Option'
  | 'publishCreativeImages'
  | 'nativeSpreadsheet'
  | 'readCreatedFile'
> & { fullDriveFor: (credentialId: string) => Promise<DurableCatalogDrive> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const CONTENT_ID = /^[0-9a-f]{64}$/u;
const FEED_MIME = 'text/csv';

function refused(): never {
  throw new TeamFunctionError('STORAGE_BACKEND_MISMATCH', { retryable: false });
}

/** A Drive client for a space that has none: every call is refused. */
export function noDriveForSpace(): DurableCatalogDrive & CatalogDrive {
  const refuse = async () => refused();
  return {
    listAnyonePermissions: refuse,
    createAnyoneReaderPermission: refuse,
    createConvertedFile: refuse,
    updateFileMetadata: refuse,
    getFile: refuse,
    findCatalogIntentFiles: refuse,
    createNativeSpreadsheet: refuse,
    getNativeSpreadsheetSheets: refuse,
    writeNativeSpreadsheetRows: refuse,
    writeNativeSpreadsheet: refuse
  } as DurableCatalogDrive & CatalogDrive;
}

interface SpaceMaterial {
  id: string;
  name: string;
  kind: 'file' | 'folder';
  category: string | null;
  mimeType: string | null;
  parentFolderId: string | null;
  sizeBytes: number | null;
  contentId: string | null;
}

function material(value: unknown): SpaceMaterial {
  if (!isRecord(value)) throw new TeamFunctionError('INVALID_RESPONSE');
  const { id, name, kind, category, mimeType, parentFolderId, sizeBytes, contentId } = value;
  const size =
    typeof sizeBytes === 'string' && /^\d{1,15}$/u.test(sizeBytes) ? Number(sizeBytes) : null;
  if (
    typeof id !== 'string' ||
    !UUID.test(id) ||
    typeof name !== 'string' ||
    (kind !== 'file' && kind !== 'folder') ||
    (category !== null && typeof category !== 'string') ||
    (mimeType !== null && typeof mimeType !== 'string') ||
    (parentFolderId !== null &&
      (typeof parentFolderId !== 'string' || !UUID.test(parentFolderId))) ||
    (kind === 'file' &&
      (typeof contentId !== 'string' || !CONTENT_ID.test(contentId) || size === null))
  )
    throw new TeamFunctionError('INVALID_RESPONSE');
  return {
    id,
    name,
    kind,
    category,
    mimeType,
    parentFolderId,
    sizeBytes: size,
    contentId: typeof contentId === 'string' ? contentId : null
  };
}

/**
 * A space material in the shape the generator proves a Drive file with: its parent is its folder,
 * its version is its content id (what a resumed creation compares), nothing is shareable.
 */
function asLiveFile(found: SpaceMaterial): DriveFileMetadata {
  return {
    id: found.id,
    name: found.name,
    mimeType:
      found.kind === 'folder'
        ? 'application/vnd.google-apps.folder'
        : (found.mimeType ?? 'application/octet-stream'),
    parents: found.parentFolderId ? [found.parentFolderId] : [],
    trashed: false,
    driveId: null,
    resourceKey: null,
    shortcutTargetId: null,
    shortcutTargetResourceKey: null,
    capabilities: {
      canDownload: found.kind === 'file',
      canListChildren: found.kind === 'folder',
      canAddChildren: found.kind === 'folder',
      canRename: false,
      canMoveItemWithinDrive: false,
      canMoveItemOutOfDrive: false,
      canModifyContent: false,
      canShare: false,
      canTrash: false,
      canUntrash: false
    },
    size: found.sizeBytes,
    modifiedAt: null,
    version: found.contentId ?? found.id,
    checksum: null,
    appProperties: {}
  };
}

/**
 * The create request an R2 space carries out. The dialog's video protocol (1) without re-stitched
 * videos and published at once makes the same catalog as a request without it, which the space
 * carries out as that. With re-stitched variations (T096), a link published later (T102) or a
 * Launch's creatives (T104: 062 accepts them only on the protocol), it stays protocol 1 — the
 * durable generator plans it and the space's own video authority answers for its videos
 * (catalog-space-variants.ts) — but loses what names a Drive executor or the copy option: the
 * member's own agent runs the variations, and the video or picture of a space's catalog is always
 * its R2 copy. Anything else keeps its fields and is refused before anything is made.
 */
export function spaceCatalogRequest(
  request: CreateProductCatalogRequest
): CreateProductCatalogRequest {
  const keepProtocol =
    request.catalogVideoProtocolVersion === 1 &&
    (request.restitchEnabled === true ||
      (request.restitchEnabled === false &&
        request.videoVariationCount === 1 &&
        (request.videoPublication?.mode === 'scheduled' || request.creatives !== undefined))) &&
    (request.videoPublication?.mode === 'immediate' ||
      request.videoPublication?.mode === 'scheduled');
  const plain =
    request.catalogVideoProtocolVersion === 1 &&
    request.restitchEnabled === false &&
    request.videoPublication?.mode === 'immediate' &&
    request.videoVariationCount === 1;
  if (!keepProtocol && !plain) return request;

  const space = { ...request };
  delete space.expectedExecutorId;
  delete space.foregroundExecutor;
  delete space.copyVideoToR2;
  if (!keepProtocol) {
    delete space.catalogVideoProtocolVersion;
    delete space.restitchEnabled;
    delete space.videoVariationCount;
    delete space.videoPublication;
    delete space.restitchDuration;
    delete space.restitchTail;
  }
  return space;
}

/** What names a Drive executor, a re-stitch already made or the copy option: none of it is R2's. */
function spaceProtocolRequest(request: CreateProductCatalogRequest): boolean {
  return (
    request.catalogVideoProtocolVersion === 1 &&
    !request.restitchOperationId &&
    !request.foregroundExecutor &&
    request.expectedExecutorId === undefined &&
    request.copyVideoToR2 !== true
  );
}

/** Whether an R2 request is the one with re-stitched variations its video authority makes. */
export function spaceCatalogVariations(request: CreateProductCatalogRequest): boolean {
  return (
    spaceProtocolRequest(request) &&
    request.restitchEnabled === true &&
    (request.videoPublication?.mode === 'immediate' ||
      request.videoPublication?.mode === 'scheduled')
  );
}

/** T102: whether an R2 request publishes its video link later (with or without variations). */
export function spaceCatalogScheduled(request: CreateProductCatalogRequest): boolean {
  return (
    spaceProtocolRequest(request) &&
    request.videoPublication?.mode === 'scheduled' &&
    (request.restitchEnabled === true || request.videoVariationCount === 1)
  );
}

/**
 * T104: whether an R2 request is a Launch's creatives published at once without re-stitching —
 * one video, several videos (each its own R2 copy) or pictures (each published to `c1/`).
 */
export function spaceCatalogCreatives(request: CreateProductCatalogRequest): boolean {
  return (
    spaceProtocolRequest(request) &&
    request.creatives !== undefined &&
    request.restitchEnabled === false &&
    request.videoVariationCount === 1 &&
    request.videoPublication?.mode === 'immediate'
  );
}

/** Several creatives or pictures: what one video link over every row cannot carry. */
export function spaceCatalogSeveral(request: CreateProductCatalogRequest): boolean {
  return (request.creativeKind ?? 'video') !== 'video' || (request.creatives?.length ?? 1) > 1;
}

/** What an R2 space cannot make yet, refused before a creation intent exists (same as the generator). */
export function assertSpaceCatalogRequest(request: CreateProductCatalogRequest): void {
  // Several videos re-stitched: each video has its own variation set (the plan's segments) and
  // its own links (variationLinkOf), as on Drive (062 US2). Published later too (1.8.2, prod
  // 2026-12-08: a quick catalog of 3 videos with a later link was refused at once): the link
  // registers a target per creative from the frozen plan (T117, 20261226330000), as a Launch's.
  const severalRestitched =
    (request.creativeKind ?? 'video') === 'video' && spaceCatalogVariations(request);
  if (spaceCatalogSeveral(request) && !spaceCatalogCreatives(request) && !severalRestitched)
    throw new TeamFunctionError('MULTI_CREATIVE_UNSUPPORTED', { retryable: false });
  if (
    request.restitchOperationId ||
    (request.catalogVideoProtocolVersion !== undefined &&
      !spaceCatalogVariations(request) &&
      !spaceCatalogScheduled(request) &&
      !spaceCatalogCreatives(request))
  )
    throw new TeamFunctionError('STORAGE_BACKEND_MISMATCH', { retryable: false });
}

export function spaceCatalogDeps(input: {
  rpc: SpaceCatalogRpc;
  feeds: CatalogFeedStore;
  signal: AbortSignal;
  log(message: string, detail: string): void;
  /** T096: the variation set the catalog links, once the video authority found it ready. */
  variationSet?: () => string | null;
  /** T115: a Launch's catalog of several re-stitched videos links one set per video. */
  variationSets?: () => readonly string[] | null;
  /** T115: a video creative's own first variation (its record in the catalog's layout). */
  variationLinkOf?: (materialId: string) => string | null;
  /**
   * T102: the rows' variation addresses the authority proved, for a catalog whose cells wait for
   * a later publication: the catalog's own video link is then its first variation, never a copy
   * of the original.
   */
  variationLinks?: () => readonly string[] | null;
  /** T102: the creation's key, when its link is published later: the link registers the policy. */
  publicationKey?: string | null;
  /** T104: the 062 publisher over the space's pictures (catalog-space-creative-images.ts). */
  publishCreativeImages?: ProductCatalogDeps['publishCreativeImages'];
}): SpaceCatalogDeps {
  const { rpc, feeds, signal, log } = input;
  let actor: string | null = null;
  const read = async (teamId: string, materialId: string, actorId: string, permission: string) =>
    material(
      await rpc('service_space_catalog_material', {
        p_team: teamId,
        p_material: materialId,
        p_actor: actorId,
        p_permission: permission
      })
    );
  const teams = new Map<string, string>();
  const removeFeedQuietly = async (feedId: unknown) => {
    if (typeof feedId !== 'string' || !/^[0-9a-f]{32}$/u.test(feedId)) return;
    try {
      await feeds.removeFeed(catalogFeedKey(feedId), signal);
    } catch (error) {
      log('[catalog-feed] lost the race: feed stayed', mapUnknownError(error).code);
    }
  };
  const drive = noDriveForSpace();
  return {
    nativeSpreadsheet: false,
    requireVideoLinkVariation: true,
    fullDriveFor: async () => drive,
    driveFor: async () => drive,
    readCreatedFile: async () => null,
    // A space's pictures are always published to R2: it has no Drive to link them from.
    publishCreativeImages: input.publishCreativeImages
      ? images => input.publishCreativeImages!({ ...images, copyToR2: true })
      : undefined,
    async resolveRestitchedVideo() {
      refused();
    },
    // The copy is not an option in an R2 space: the link records it with the catalog.
    async assertVideoR2Option() {},
    async applyVideoR2Option() {},
    async loadVideo({ teamId, videoId, actorId, permission }) {
      actor = actorId;
      const found = await read(teamId, videoId, actorId, permission);
      if (found.kind !== 'file') throw new TeamFunctionError('NOT_FOUND', { retryable: false });
      teams.set(found.id, teamId);
      return {
        id: found.id,
        name: found.name,
        category: found.category,
        driveFileId: found.id,
        resourceKey: null,
        parentFolderId: found.parentFolderId,
        credentialId: ''
      } satisfies CatalogVideo;
    },
    async proveVideo(video) {
      const teamId = teams.get(video.id);
      if (!teamId || !actor) throw new TeamFunctionError('NOT_FOUND', { retryable: false });
      return asLiveFile(await read(teamId, video.id, actor, 'view'));
    },
    async destination({ teamId, actorId, folderId }) {
      if (!folderId) throw new TeamFunctionError('SOURCE_CHANGED', { retryable: false });
      const folder = await read(teamId, folderId, actorId, 'upload');
      if (folder.kind !== 'folder')
        throw new TeamFunctionError('SOURCE_CHANGED', { retryable: false });
      return { materialId: folder.id, live: asLiveFile(folder) };
    },
    async planName({ teamId, destinationMaterialId, name, idempotencyKey }) {
      if (!destinationMaterialId || !actor) throw new TeamFunctionError('WRONG_STATE');
      const names = await rpc('service_space_catalog_names', {
        p_team: teamId,
        p_folder: destinationMaterialId,
        p_actor: actor,
        p_prefix: catalogConflictSearchPrefix(name) ?? ''
      });
      if (!Array.isArray(names)) throw new TeamFunctionError('INVALID_RESPONSE');
      const plan = buildUploadConflictPlan(
        {
          teamId,
          destinationFolderId: destinationMaterialId,
          name: displayDriveName(name),
          mimeType: FEED_MIME,
          sizeBytes: 0,
          conflictMode: 'keep_both',
          replaceMaterialId: null,
          versionOfMaterialId: null,
          idempotencyKey
        },
        names.flatMap(entry =>
          isRecord(entry) && typeof entry.materialId === 'string' && typeof entry.name === 'string'
            ? [{ materialId: entry.materialId, name: entry.name }]
            : []
        )
      );
      return { name: plan.name, reservationKey: plan.reservationKey };
    },
    // The feed's commit is its operation's finalization; nothing is bound to a provider file.
    async bindIntent() {},
    async finalize() {
      throw new TeamFunctionError('INVALID_RESPONSE');
    },
    documentWriter: createCatalogFeedDocumentWriter({
      store: feeds,
      signal,
      newFeedId: catalogFeedIdFor,
      async commit({ operationId, actorId, name, bytes }) {
        const value = await rpc('service_commit_space_catalog_feed', {
          p_operation: operationId,
          p_actor: actorId,
          p_name: name,
          p_bytes: bytes
        });
        if (
          !isRecord(value) ||
          typeof value.materialId !== 'string' ||
          !UUID.test(value.materialId)
        )
          throw new TeamFunctionError('INVALID_RESPONSE');
        return { materialId: value.materialId };
      },
      log
    }),
    async link({ teamId, videoId, companionId, replaces, record, publicationKey: deferredKey }) {
      if (!actor) throw new TeamFunctionError('WRONG_STATE');
      const setId = input.variationSet?.() ?? null;
      const setIds = input.variationSets?.() ?? null;
      // The generator names the key of a deferred creation; a Launch's catalog step has no
      // other way to know it before its frozen request is read (T104).
      const publicationKey = input.publicationKey ?? deferredKey ?? null;
      const value = await rpc('service_link_space_catalog_feed', {
        p_team: teamId,
        p_video: videoId,
        p_companion: companionId,
        p_replaces: replaces,
        p_record: {
          ...record,
          ...(setId ? { spaceVariantSetId: setId } : {}),
          ...(setIds?.length ? { spaceVariantSetIds: setIds } : {}),
          ...(publicationKey ? { spacePublicationKey: publicationKey } : {})
        },
        p_actor: actor
      });
      if (!isRecord(value)) throw new TeamFunctionError('INVALID_RESPONSE');
      if (value.linked === true) {
        const variant = Number(value.variant);
        return {
          linked: true,
          ...(Number.isSafeInteger(variant) && variant > 0 ? { variant } : {}),
          // A retired feed is trashed with its row; there is no Drive file to trash.
          retired: []
        } satisfies CatalogLinkOutcome;
      }
      // The feed was written for a catalog that does not exist: it leaves (a Drive sheet that
      // lost is trashed by the generator; an R2 feed has no trash to go to).
      await removeFeedQuietly(record.feedId);
      if (value.reason === 'EXISTS' && isRecord(value.existing)) {
        const existing = value.existing;
        const productCount = Number(existing.productCount);
        const variant = Number(existing.variant);
        if (
          typeof existing.id === 'string' &&
          typeof existing.name === 'string' &&
          typeof existing.sheetUrl === 'string' &&
          typeof existing.sourceLink === 'string' &&
          Number.isSafeInteger(productCount)
        )
          return {
            linked: false,
            reason: 'EXISTS',
            existing: {
              materialId: existing.id,
              name: existing.name,
              sheetUrl: existing.sheetUrl,
              sourceLink: existing.sourceLink,
              productCount,
              ...(Number.isSafeInteger(variant) && variant > 0 ? { variant } : {}),
              createdAt: typeof existing.createdAt === 'string' ? existing.createdAt : null
            }
          } satisfies CatalogLinkOutcome;
        return { linked: false, reason: 'EXISTS', existing: null } satisfies CatalogLinkOutcome;
      }
      return { linked: false, reason: 'NOT_ELIGIBLE' } satisfies CatalogLinkOutcome;
    },
    space: {
      async immediateVideoLinks({ teamId, actorId, videos }) {
        const links = await rpc('service_space_catalog_video_links', {
          p_team: teamId,
          p_actor: actorId,
          p_materials: videos.map(video => video.id)
        });
        if (
          !Array.isArray(links) ||
          links.length !== videos.length ||
          links.some(link => !isRecord(link) || !isCatalogVideoR2PublicUrl(link.url))
        )
          throw new TeamFunctionError('INVALID_RESPONSE');
        if (
          links.some(link => !['planned', 'uploading', 'verifying', 'ready'].includes(link.state))
        )
          throw new TeamFunctionError('VIDEO_R2_SOURCE_UNAVAILABLE', { retryable: true });
        if (links.some(link => link.state !== 'ready')) {
          await rpc('service_catalog_video_r2_kick', { p_route: 'claim' }).catch(() => undefined);
          throw new CatalogStepYield(true);
        }
        return links.map(link => link.url as string);
      },
      async videoLink({ teamId, actorId, video, deferred }) {
        const variation = input.variationLinkOf?.(video.id) ?? input.variationLinks?.()?.[0];
        if (variation) return variation;
        const value = await rpc('service_space_catalog_video_link', {
          p_team: teamId,
          p_actor: actorId,
          p_material: video.id
        });
        if (!isRecord(value) || !isCatalogVideoR2PublicUrl(value.url))
          throw new TeamFunctionError('INVALID_RESPONSE');
        // A planned copy is made by the catalog video worker; nudge it now (best effort).
        if (value.state !== 'ready') {
          await rpc('service_catalog_video_r2_kick', { p_route: 'claim' }).catch(() => undefined);
          if (!deferred) throw new TeamFunctionError('GROUP_RECONCILING', { retryable: true });
        }
        return value.url;
      }
    }
  };
}
