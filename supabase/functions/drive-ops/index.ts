import { handleCatalogVideoReplacement } from './catalog-video-replacement.ts';
import { commitRenameWithPreview } from './rename-preview.ts';
import { readCatalogVideoFailure } from './catalog-video-failure.ts';
import { handleCatalogVideoForeground } from './catalog-video-foreground.ts';
import { logCatalogVideoRefusal } from './catalog-video-refusal-log.ts';
import {
  prepareCatalogVideoForeground,
  foregroundRpc
} from './catalog-video-foreground-authority.ts';
import { parseCatalogVideoForegroundExecutor } from '../../../packages/shared/dist/team/catalog-video-foreground.js';
import { runInitialCatalogRecovery } from './catalog-initial-recovery.ts';
import {
  readLaunchCatalogVideo,
  cancelLaunchCatalogVideo
} from './launch-created-catalog-video.ts';
import {
  startCatalogUpdaterVariants,
  readCatalogUpdaterVariants,
  cancelCatalogUpdaterVariants,
  resumeCatalogUpdaterVariants
} from './updater-variants.ts';
import { createCatalogInitialVideoAuthority } from './catalog-initial-video-authority.ts';
import {
  readCatalogInitialVideoProgress,
  cancelCatalogInitialVideo,
  readAcceptedInitialCatalogRequest,
  withCatalogVideoWriter
} from './catalog-video-generation.ts';
import { admitCatalogVideoVariant } from './catalog-video-variant-admission.ts';
import {
  handleCatalogPublicationVerify,
  handleCatalogPublicationVerifyRead
} from './catalog-publication-baseline.ts';
import {
  handleCatalogPublicationAction,
  handleCatalogPublicationRead,
  handleCatalogPublicationSave,
  withCatalogPublicationWriter
} from './catalog-publication.ts';
import { nativeRestitchEnabled, targetedCatalogWriterEnabled } from '../_shared/restitch-native.ts';
import { handleRestitchNativeControl } from './restitch-native-control.ts';
import { authorizeRestitchNativeEnrollment } from './restitch-native-auth.ts';
import { handleRestitchNativeSelection } from './restitch-native-selection.ts';
import { acceptManualRestitchRoot, readManualRestitchRoot } from './restitch-root.ts';
import { betaNativeCatalogSheets } from '../_shared/catalog-native-sheet.ts';
import { catalogDriveScope } from '../_shared/catalog-drive-scope.ts';
import { finalizeProcessOutput } from './process-finalize.ts';
import { startProcessTakingOverOwnRun } from './process-reservation-takeover.ts';
import { acceptMutationPreflight } from './mutation-preflight.ts';
import { parseMaterialHistoricalReceipt } from './material-historical-receipt.ts';
import { drawCatalogImagePool, assertCatalogImageContract } from '../_shared/catalog-image-draw.ts';
import {
  requireProcessUploadProducer,
  startOwnedProcessUpload,
  verifyOwnedProcessUploadResult
} from './process-output-upload.ts';
import { recoveryTokenHash } from '../team-recovery/digest.ts';
import { publicFunctionEndpoint } from '../_shared/function-endpoints.ts';
import { launchFailure } from '../_shared/launch-failures.ts';
import {
  parseLaunchSources,
  launchMaterialIdentity,
  type LaunchConfig,
  type LaunchSourceSnapshot
} from '../../../packages/shared/dist/team/launches.js';
import {
  createDurableProductCatalog,
  catalogIntentStore,
  resumeOrReadInitialCatalog
} from './catalog-durable.ts';
import { generateLaunch, launchOtherMaterialSnapshots } from './launches.ts';
import { createCreativeImagePublisher } from './creative-images.ts';
import { createCatalogImageDriveSources } from '../_shared/catalog-drive-image-read.ts';
import { catalogImageObject } from '../_shared/catalog-images.ts';
import { CatalogImageR2, readCatalogR2Config } from '../_shared/r2-catalog-images.ts';
import { AwsClient } from 'npm:aws4fetch@1.0.20';
import {
  acceptLaunchBatch,
  recoverLaunchBatchOther,
  type LaunchBatchDeps
} from './launch-batch.ts';
import {
  admitQuickCatalogs,
  drainQuickCatalogs,
  quickCatalogLanes,
  quickCatalogProductsInFlight,
  quickCatalogProductsPerInvocation,
  runQuickCatalogRows,
  wakeQuickCatalogs,
  type QuickCatalogClaimSlot
} from './quick-catalogs.ts';
import { CatalogStepYield, workerShutdownAnnounced } from './creative-image-pool.ts';
import { launchNameTemplateReader } from './launch-name-templates.ts';
import {
  handleCatalogRename,
  recoverCatalogRenames,
  type CatalogRenameDeps
} from './catalog-rename.ts';
import { handleCatalogContent } from './catalog-content.ts';
import { handleCatalogSheet } from './catalog-sheet.ts';
import { executeLaunchCatalog } from './launch-catalog.ts';
import {
  launchCatalogLanes,
  runLaunchCatalogRecovery,
  wakeLaunchRecovery
} from './launch-recovery.ts';
import { createClient } from 'npm:@supabase/supabase-js@2';
// Narrow module imports, never the `types.js` barrel: the barrel re-exports the
// whole shared package (release, environment, lifecycle, the stitcher…), and the
// local Supabase stack bind-mounts one file per module in the import graph, each
// resolved when the stack starts. Importing the barrel therefore made every
// team operation answer 503 (`BOOT_ERROR`) as soon as a new shared module
// appeared, until the stack was restarted — for code this function never uses.
import {
  AGENT_INTAKE_MAX_BYTES,
  OPERATION_GRANT_TTL_SECONDS,
  RANGE_REQUEST_MAX_BYTES,
  TRANSCRIPT_INDEX_MAX_BYTES,
  TRANSFER_GRANT_TTL_SECONDS,
  UPLOAD_CHUNK_MULTIPLE_BYTES
} from '../../../packages/shared/dist/team/contract.js';
import {
  classifyMaterial,
  type MaterialCategory
} from '../../../packages/shared/dist/team/material-category.js';
import { ingestTranscript } from '../../../packages/shared/dist/team/transcript.js';
import {
  TEAM_ERROR_CODES,
  parseTeamFileOperationResult,
  type TeamErrorCode,
  type TeamTransferGrant
} from '../../../packages/shared/dist/team/transport.js';
import {
  authorizeCaller,
  requireNamedWorkerSecret,
  type OAuthProductionSignals,
  type CallerAuthClient
} from '../_shared/auth.ts';
import { thumbnailCachePath } from '../_shared/thumbnails.ts';
import {
  DriveThumbnailCache,
  ensureDriveCacheRoot,
  moveGeneratedFolderToCache,
  consolidateGeneratedFolders
} from '../_shared/drive-cache.ts';
import { corsHeadersForRequest, corsPreflight } from '../_shared/cors.ts';
import { cappedCatalogRequest, spaceStorageBackendOf } from '../_shared/space-storage-backend.ts';
import { catalogFeedStoreFromEnv } from '../_shared/catalog-feed-store.ts';
import { SpaceR2, readSpaceR2Config } from '../_shared/r2-space.ts';
import { restitchChoiceBuildNote } from '../_shared/restitch-choice-build.ts';
import { spaceCreativeImageSource } from './catalog-space-creative-images.ts';
import {
  proveSpaceLaunch,
  proveSpaceLaunchMaterial,
  proveSpaceLaunchSource
} from './launch-space-source.ts';
import {
  assertSpaceCatalogRequest,
  spaceCatalogCreatives,
  spaceCatalogDeps,
  spaceCatalogRpc,
  spaceCatalogRequest,
  spaceCatalogScheduled,
  spaceCatalogVariations
} from './catalog-space-source.ts';
import {
  cancelSpaceCatalogVariants,
  readSpaceCatalogCreation,
  readSpaceCatalogVariants,
  spaceCatalogVideoAuthority,
  spaceVariantBindingSeam,
  type SpaceVariantBinding
} from './catalog-space-variants.ts';
import {
  readDriveCredential,
  refreshGoogleAccessToken,
  type ServiceRpcClient
} from '../_shared/credentials.ts';
import {
  GoogleDriveClient,
  proveLiveAncestry,
  requireDriveCapability,
  type DriveFileMetadata
} from '../_shared/drive.ts';
import {
  errorResponse,
  mapUnknownError,
  quotaRefusalDetails,
  successResponse,
  TeamFunctionError
} from '../_shared/errors.ts';
import {
  issueTransferGrant,
  materialGroupRequestNonce,
  releaseNameReservation,
  startOperation,
  transitionOperation,
  withOperationFailure,
  type OperationAuthority
} from '../_shared/operations.ts';
import { applyLibraryGroupMutation, parseLibraryGroupIntent } from '../_shared/library.ts';
import { resolveRestitchedFolder } from './restitched-folder.ts';
import { resolveTaskDropFolder } from './task-drop-folder.ts';
import { resolveWorkspaceFolder } from './workspace-folder.ts';
import { resolveUploadFolder } from './upload-folder.ts';
import {
  parseCreateProductCatalogRequest,
  type CatalogLinkOutcome,
  type ExistingCatalog,
  type ProductCatalogDeps
} from './product-catalog.ts';
import { SPREADSHEET_MIME_TYPE } from '../_shared/product-catalog.ts';
import { reconcileUncertainProcessUploads } from './uncertain-upload-reconcile.ts';
import {
  claimRestitchJob,
  completeRestitchJob,
  heartbeatRestitchJob,
  recordRestitchOutput,
  type UpdaterRestitchDeps
} from './updater-restitch.ts';
import {
  isRecord,
  parseBoundedString,
  parseEnum,
  parseIdempotencyKey,
  parseJsonBody,
  parseUuid
} from '../_shared/validation.ts';
import {
  assertExpectedSourceIdentity,
  assertExpectedProcessSourceIdentity,
  assertTextEditEligibility,
  buildUploadConflictPlan,
  catalogConflictSearchPrefix,
  displayDriveName,
  normalizeReservedName,
  postconditionForMutation,
  PROCESS_TOOL_RULES,
  validateLiveMutationTarget,
  assertExpectedMutationActor,
  validateUploadStartRequest,
  type DriveOperationMaterial,
  type LiveDriveTarget,
  type UploadStartRequest
} from './handler.ts';

interface RpcFailure {
  code?: string;
  message?: string;
  details?: unknown;
}

type RpcClient = ServiceRpcClient;

interface MaterialOperationContext extends DriveOperationMaterial {
  category: MaterialCategory | null;
  actorId: string;
  connectionId: string;
  credentialId: string;
  rootFolderId: string;
  rootResourceKey: string | null;
  driveId: string | null;
  resourceKey: string | null;
}

interface OperationContext {
  operationId: string;
  teamId: string;
  actorId: string;
  kind: string;
  state: string;
  sourceMaterialId: string | null;
  destinationFolderId: string | null;
  resultMaterialId: string | null;
  expectedName: string | null;
  mimeType: string | null;
  expectedSize: number | null;
  replaceMaterialId: string | null;
  versionOfMaterialId: string | null;
  relation: string | null;
  toolId: string | null;
  toolContractVersion: number | null;
  providerResultId: string | null;
}

interface ConsumedOperationGrant {
  operationId: string;
  teamId: string;
  actorId: string;
  materialId: string | null;
  destinationFolderId: string | null;
  toolId: string | null;
  maxRangeBytes: number;
}

// The tool rules a run is checked against live in handler.ts, shared with space-storage (057).
const TOOL_RULES = PROCESS_TOOL_RULES;

function clients(request: Request): {
  caller: RpcClient;
  service: RpcClient &
    import('../_shared/auth.ts').CallerAuthClient &
    Pick<ReturnType<typeof createClient>, 'from'>;
} {
  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !anonKey || !serviceKey) {
    throw new TeamFunctionError('DRIVE_UNAVAILABLE', { retryable: true });
  }
  const authorization = request.headers.get('authorization') ?? '';
  return {
    caller: createClient(url, anonKey, {
      global: { headers: { authorization } },
      auth: { persistSession: false, autoRefreshToken: false }
    }) as unknown as RpcClient,
    service: createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    }) as unknown as RpcClient &
      import('../_shared/auth.ts').CallerAuthClient &
      Pick<ReturnType<typeof createClient>, 'from'>
  };
}

function mappedRpcError(error: RpcFailure): TeamFunctionError {
  const candidates = [error.message, error.code]
    .filter((value): value is string => typeof value === 'string')
    .flatMap(value => value.match(/[A-Z][A-Z0-9_]+/gu) ?? []);
  const code = candidates.find(candidate =>
    (TEAM_ERROR_CODES as readonly string[]).includes(candidate)
  ) as TeamErrorCode | undefined;
  return new TeamFunctionError(code ?? 'INVALID_RESPONSE', {
    retryable: code === 'DRIVE_UNAVAILABLE' || code === 'RATE_LIMITED',
    details: quotaRefusalDetails(code, error.details)
  });
}

async function rpcValue(
  client: RpcClient,
  name: string,
  parameters: Record<string, unknown>
): Promise<unknown> {
  const { data, error } = await client.rpc(name, parameters);
  if (error) throw mappedRpcError(error);
  return data;
}

function firstRecord(value: unknown): Record<string, unknown> | null {
  const row = Array.isArray(value) ? value[0] : value;
  return isRecord(row) ? row : null;
}

function stringValue(row: Record<string, unknown>, key: string): string | null {
  return typeof row[key] === 'string' ? row[key] : null;
}

function safeInteger(value: unknown): number | null {
  const converted = typeof value === 'string' && /^\d+$/u.test(value) ? Number(value) : value;
  return typeof converted === 'number' && Number.isSafeInteger(converted) && converted >= 0
    ? converted
    : null;
}

/** Provider file ids are opaque; this only refuses what could not be one. */
const PROVIDER_FOLDER_ID = /^[\w-]{6,256}$/u;

/**
 * A destination named as a material id, as the provider's folder id, or not
 * named at all — the last meaning the space root, which is not a material.
 */
function optionalDestination(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  if (parseUuid(value).ok || PROVIDER_FOLDER_ID.test(value)) return value;
  throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
}

function requireUuid(value: unknown): string {
  const parsed = parseUuid(value);
  if (!parsed.ok) throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  return parsed.value;
}

function requireIdempotency(value: unknown): string {
  const parsed = parseIdempotencyKey(value);
  if (!parsed.ok) throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  return parsed.value;
}

function materialContext(value: unknown): MaterialOperationContext | null {
  const row = firstRecord(value);
  if (!row) return null;
  const id = stringValue(row, 'material_id');
  const teamId = stringValue(row, 'team_id');
  const actorId = stringValue(row, 'actor_id');
  const connectionId = stringValue(row, 'connection_id');
  const credentialId = stringValue(row, 'credential_id');
  const rootFolderId = stringValue(row, 'root_folder_id');
  const driveFileId = stringValue(row, 'drive_file_id');
  const name = stringValue(row, 'name');
  const kind = stringValue(row, 'kind');
  const lifecycle = stringValue(row, 'lifecycle');
  const transcriptIngestState = stringValue(row, 'transcript_ingest_state');
  if (
    !id ||
    !teamId ||
    !actorId ||
    !connectionId ||
    !credentialId ||
    !rootFolderId ||
    !driveFileId ||
    !name ||
    !['file', 'folder', 'shortcut'].includes(kind ?? '') ||
    !['active', 'trashed', 'missing'].includes(lifecycle ?? '') ||
    !['not_applicable', 'pending', 'full', 'truncated', 'invalid_encoding', 'unavailable'].includes(
      transcriptIngestState ?? ''
    ) ||
    typeof row.transcript_truncated !== 'boolean'
  ) {
    return null;
  }
  return {
    id,
    teamId,
    actorId,
    connectionId,
    credentialId,
    rootFolderId,
    rootResourceKey: stringValue(row, 'root_resource_key'),
    driveId: stringValue(row, 'drive_id'),
    driveFileId,
    resourceKey: stringValue(row, 'resource_key'),
    parentFolderId: stringValue(row, 'parent_folder_id'),
    name,
    kind: kind as DriveOperationMaterial['kind'],
    lifecycle: lifecycle as DriveOperationMaterial['lifecycle'],
    category: stringValue(row, 'category') as MaterialCategory | null,
    mimeType: stringValue(row, 'mime_type'),
    fileExtension: stringValue(row, 'file_extension'),
    sizeBytes: safeInteger(row.size_bytes),
    driveVersion: stringValue(row, 'drive_version'),
    checksum: stringValue(row, 'checksum'),
    transcriptIngestState: transcriptIngestState as DriveOperationMaterial['transcriptIngestState'],
    transcriptTruncated: row.transcript_truncated
  };
}

function operationContext(value: unknown): OperationContext | null {
  const row = firstRecord(value);
  if (!row) return null;
  const operationId = stringValue(row, 'operation_id');
  const teamId = stringValue(row, 'team_id');
  const actorId = stringValue(row, 'actor_id');
  const kind = stringValue(row, 'kind');
  const state = stringValue(row, 'state');
  if (!operationId || !teamId || !actorId || !kind || !state) return null;
  return {
    operationId,
    teamId,
    actorId,
    kind,
    state,
    sourceMaterialId: stringValue(row, 'source_material_id'),
    destinationFolderId: stringValue(row, 'destination_folder_id'),
    resultMaterialId: stringValue(row, 'result_material_id'),
    expectedName: stringValue(row, 'expected_name'),
    mimeType: stringValue(row, 'mime_type'),
    expectedSize: row.expected_size === null ? null : safeInteger(row.expected_size),
    replaceMaterialId: stringValue(row, 'replace_material_id'),
    versionOfMaterialId: stringValue(row, 'version_of_material_id'),
    relation: stringValue(row, 'relation'),
    toolId: stringValue(row, 'tool_id'),
    toolContractVersion:
      row.tool_contract_version === null ? null : safeInteger(row.tool_contract_version),
    providerResultId: stringValue(row, 'provider_result_id')
  };
}

function consumedGrant(value: unknown): ConsumedOperationGrant | null {
  const row = firstRecord(value);
  if (!row) return null;
  const operationId = stringValue(row, 'operation_id');
  const teamId = stringValue(row, 'team_id');
  const actorId = stringValue(row, 'actor_id');
  const maxRangeBytes = safeInteger(row.max_range_bytes);
  if (!operationId || !teamId || !actorId || maxRangeBytes === null) return null;
  return {
    operationId,
    teamId,
    actorId,
    materialId: stringValue(row, 'material_id'),
    destinationFolderId: stringValue(row, 'destination_folder_id'),
    toolId: stringValue(row, 'tool_id'),
    maxRangeBytes
  };
}

/** 062: the public image bucket the white pool uses, for a Launch's image creatives. */
function creativeImageR2(): CatalogImageR2 | null {
  const env = (key: string) => Deno.env.get(key);
  const configured = readCatalogR2Config(env);
  const accessKeyId = env('R2_CATALOG_ACCESS_KEY_ID');
  const secretAccessKey = env('R2_CATALOG_SECRET_ACCESS_KEY');
  return configured && accessKeyId && secretAccessKey
    ? new CatalogImageR2(
        configured,
        new AwsClient({ accessKeyId, secretAccessKey, service: 's3', region: 'auto' })
      )
    : null;
}

/** 057: the space bucket, read on the server (an R2 space's picture creatives). */
function spaceR2(): SpaceR2 | null {
  const configured = readSpaceR2Config(key => Deno.env.get(key));
  return configured
    ? new SpaceR2(
        configured,
        new AwsClient({
          accessKeyId: configured.accessKeyId,
          secretAccessKey: configured.secretAccessKey,
          service: 's3',
          region: 'auto'
        }),
        (input, init) => fetch(input, init)
      )
    : null;
}

/** 057 T104: 062's picture publisher over an R2 space's files (always R2, keyed by content). */
function spaceCreativeImagePublisher(service: RpcClient) {
  return createCreativeImagePublisher({
    service,
    r2: creativeImageR2(),
    ...spaceCreativeImageSource({
      rpc: (name, parameters) => rpcValue(service, name, parameters),
      space: spaceR2()
    })
  });
}

function productionSignals(request: Request): OAuthProductionSignals {
  return {
    siteUrl: Deno.env.get('WISHLY_SITE_URL'),
    requestOrigin: request.headers.get('origin')
  };
}

async function driveClient(service: RpcClient, credentialId: string, request: Request) {
  return new GoogleDriveClient(await driveAccessToken(service, credentialId, request));
}

async function driveAccessToken(
  service: RpcClient,
  credentialId: string,
  request: Request
): Promise<string> {
  const credential = await readDriveCredential(service, credentialId);
  const clientId = Deno.env.get('GOOGLE_CLIENT_ID');
  const clientSecret = Deno.env.get('GOOGLE_CLIENT_SECRET');
  if (!clientId || !clientSecret) {
    throw new TeamFunctionError('DRIVE_UNAVAILABLE', { retryable: false });
  }
  try {
    const token = await refreshGoogleAccessToken({
      credential,
      clientId,
      clientSecret,
      oauthMode: Deno.env.get('DRIVE_OAUTH_MODE'),
      productionSignals: productionSignals(request)
    });
    return token.accessToken;
  } catch (error) {
    if (error instanceof TeamFunctionError && error.code === 'NEEDS_REAUTH') {
      await rpcValue(service, 'service_mark_drive_needs_reauth', {
        p_credential: credentialId
      }).catch(() => undefined);
    }
    throw error;
  }
}

/**
 * Where an operation is going.
 *
 * A destination is usually a folder the catalog knows, and is named by its
 * material id. The space's own root is not a material — catalog-sync keeps it
 * out on purpose — so it is named by the provider's folder id instead and
 * carries no `materialId`. Everything downstream needs the same four things
 * either way: which folder, whose credential, which connection, and the root
 * the operation must stay inside.
 */
interface DestinationContext {
  driveId?: string | null;
  materialId: string | null;
  driveFolderId: string;
  connectionId: string;
  credentialId: string;
  rootFolderId: string;
  resourceKey: string | null;
}

async function rootDestination(input: {
  service: RpcClient;
  teamId: string;
  actorId: string;
  permission: string;
}): Promise<DestinationContext> {
  const row = firstRecord(
    await rpcValue(input.service, 'service_get_root_operation_context', {
      p_team: input.teamId,
      p_actor: input.actorId,
      p_permission: input.permission
    })
  );
  const driveFolderId = row ? stringValue(row, 'root_folder_id') : null;
  const connectionId = row ? stringValue(row, 'connection_id') : null;
  const credentialId = row ? stringValue(row, 'credential_id') : null;
  if (!row || !driveFolderId || !connectionId || !credentialId) {
    throw new TeamFunctionError('PERMISSION_DENIED', { retryable: false });
  }
  return {
    materialId: null,
    driveId: stringValue(row, 'drive_id'),
    driveFolderId,
    connectionId,
    credentialId,
    rootFolderId: driveFolderId,
    resourceKey: stringValue(row, 'root_resource_key')
  };
}

/**
 * Accepts a material id, a provider folder id, or nothing at all — the last two
 * both meaning "the space root" when they name it. The explorer navigates by
 * provider ids, so it could not otherwise say where a file should go.
 */
async function loadDestination(input: {
  service: RpcClient;
  teamId: string;
  actorId: string;
  permission: string;
  destination: string | null;
}): Promise<DestinationContext> {
  if (!input.destination) return rootDestination(input);
  if (parseUuid(input.destination).ok) {
    const context = await loadContext({
      service: input.service,
      teamId: input.teamId,
      materialId: input.destination,
      actorId: input.actorId,
      permission: input.permission
    });
    return {
      materialId: context.id,
      driveFolderId: context.driveFileId,
      connectionId: context.connectionId,
      credentialId: context.credentialId,
      rootFolderId: context.rootFolderId,
      resourceKey: context.resourceKey
    };
  }
  const root = await rootDestination(input);
  if (input.destination === root.driveFolderId) return root;
  const folder = firstRecord(
    await rpcValue(input.service, 'service_resolve_team_folder', {
      p_team: input.teamId,
      p_actor: input.actorId,
      p_drive_folder_id: input.destination,
      p_permission: input.permission
    })
  );
  const materialId = folder ? stringValue(folder, 'material_id') : null;
  if (!materialId) throw new TeamFunctionError('NOT_FOUND', { retryable: false });
  return loadDestination({ ...input, destination: materialId });
}

async function loadContext(input: {
  service: RpcClient;
  teamId: string;
  materialId: string;
  actorId: string;
  permission: string;
  allowTrashed?: boolean;
}): Promise<MaterialOperationContext> {
  const context = materialContext(
    await rpcValue(input.service, 'service_get_material_operation_context', {
      p_team: input.teamId,
      p_material: input.materialId,
      p_actor: input.actorId,
      p_permission: input.permission,
      p_allow_trashed: input.allowTrashed ?? false
    })
  );
  if (!context) throw new TeamFunctionError('PERMISSION_DENIED', { retryable: false });
  return context;
}

function liveTarget(metadata: DriveFileMetadata): LiveDriveTarget {
  return {
    id: metadata.id,
    name: metadata.name,
    mimeType: metadata.mimeType,
    parents: metadata.parents,
    trashed: metadata.trashed,
    shortcutTargetId: metadata.shortcutTargetId,
    sizeBytes: metadata.size,
    driveVersion: metadata.version,
    checksum: metadata.checksum,
    capabilities: metadata.capabilities
  };
}

async function proveContext(
  context: MaterialOperationContext,
  client: GoogleDriveClient,
  allowTrashedTarget = false,
  readAncestor?: (id: string) => Promise<DriveFileMetadata>
) {
  return proveLiveAncestry({
    client,
    fileId: context.driveFileId,
    rootFolderId: context.rootFolderId,
    resourceKey: context.resourceKey,
    allowTrashedTarget,
    readAncestor
  });
}

/**
 * The same ancestry proof for a destination that may be the root. Proving the
 * root against itself is trivially true, so it is fetched directly rather than
 * walked — every other folder is still walked up to the root as before.
 */
async function proveDestination(
  destination: DestinationContext,
  client: GoogleDriveClient,
  readAncestor?: (id: string) => Promise<DriveFileMetadata>
) {
  if (destination.materialId === null) {
    return client.getFile(destination.driveFolderId, destination.resourceKey);
  }
  return proveLiveAncestry({
    client,
    fileId: destination.driveFolderId,
    rootFolderId: destination.rootFolderId,
    resourceKey: destination.resourceKey,
    allowTrashedTarget: false,
    readAncestor
  });
}

function requestNonce(idempotencyKey: string): string {
  return `request:${idempotencyKey}`;
}

function operationRecord(authority: OperationAuthority) {
  return { operationId: authority.operationId, state: authority.state, reused: authority.reused };
}

function extensionOf(name: string): string | null {
  const leaf = name.split('/').at(-1) ?? name;
  const dot = leaf.lastIndexOf('.');
  return dot > 0 && dot < leaf.length - 1 ? leaf.slice(dot + 1).toLocaleLowerCase('en-US') : null;
}

/**
 * What a mutation commit accepts — and only that.
 *
 * The upload result carries everything the catalog needs to describe a new
 * file; a rename or a move changes a row that already exists, so its command
 * takes a much shorter list and refuses anything else outright. Sending the
 * long shape at it failed every rename and move with "some of the data is
 * wrong", which is true but says nothing about whose data.
 */
function mutationResult(metadata: DriveFileMetadata) {
  return {
    driveFileId: metadata.id,
    name: metadata.name,
    parentFolderId: metadata.parents[0] ?? null,
    driveVersion: metadata.version,
    checksum: metadata.checksum,
    sizeBytes: metadata.size,
    trashed: metadata.trashed
  };
}

function driveResult(metadata: DriveFileMetadata) {
  const classification = classifyMaterial({
    kind: 'file',
    mimeType: metadata.mimeType,
    fileExtension: extensionOf(metadata.name),
    sourceVersion: metadata.version
  });
  return {
    driveFileId: metadata.id,
    driveId: metadata.driveId,
    resourceKey: metadata.resourceKey,
    parentFolderId: metadata.parents[0] ?? null,
    name: metadata.name,
    mimeType: metadata.mimeType,
    fileExtension: classification.normalizedExtension,
    kind: 'file',
    category: classification.category,
    classificationSource: classification.source,
    sizeBytes: metadata.size,
    modifiedAt: metadata.modifiedAt,
    driveVersion: metadata.version,
    checksum: metadata.checksum
  };
}

async function cacheGeneratedTextResult(input: {
  service: RpcClient;
  client: GoogleDriveClient;
  materialId: string;
  result: DriveFileMetadata;
}): Promise<void> {
  const extension = extensionOf(input.result.name);
  let state: 'full' | 'truncated' | 'invalid_encoding' | 'unavailable' = 'unavailable';
  let text: string | null = null;
  let indexedBytes = 0;
  let errorCode: string | null;
  try {
    const body = await input.client.downloadFileRange({
      fileId: input.result.id,
      resourceKey: input.result.resourceKey,
      maximumBytes: TRANSCRIPT_INDEX_MAX_BYTES + 4
    });
    const ingested = ingestTranscript(body.bytes, {
      extension,
      totalBytes: body.totalBytes
    });
    state =
      ingested.state === 'not_applicable' || ingested.state === 'pending'
        ? 'unavailable'
        : ingested.state;
    text = ingested.text;
    indexedBytes = ingested.indexedBytes;
    errorCode = ingested.errorCode;
  } catch (error) {
    errorCode = mapUnknownError(error).code;
  }
  await rpcValue(input.service, 'service_commit_catalog_transcript', {
    p_material: input.materialId,
    p_expected_version: input.result.version,
    p_expected_checksum: input.result.checksum,
    p_expected_mime_type: input.result.mimeType,
    p_expected_extension: extension,
    p_state: state,
    p_text: text,
    p_indexed_bytes: indexedBytes,
    p_error_code: errorCode
  });
}

async function nameCandidates(
  client: GoogleDriveClient,
  destination: DriveFileMetadata,
  maximumPages = 10,
  namePrefix?: string
): Promise<Array<{ materialId: string; name: string }>> {
  const output: Array<{ materialId: string; name: string }> = [];
  let pageToken: string | null = null;
  for (let page = 0; page < maximumPages; page += 1) {
    // Names only, a thousand a page (production 2026-12-04: at 100 a page the 1001st file in a
    // space's «Restitched» refused every name plan as RATE_LIMITED, and its catalog videos stopped).
    const result = await client.listChildNames({
      parentId: destination.id,
      pageToken,
      driveId: destination.driveId,
      namePrefix
    });
    if (result.incompleteSearch || result.invalidEntries > 0)
      throw new TeamFunctionError('INVALID_RESPONSE', { retryable: true });
    output.push(...result.files.map(file => ({ materialId: file.id, name: file.name })));
    pageToken = result.nextPageToken;
    if (!pageToken) return output;
  }
  throw new TeamFunctionError('RATE_LIMITED', { retryable: true });
}

async function exactCatalogConflicts(input: {
  service: RpcClient;
  teamId: string;
  /** The provider's folder id, so the space root — which has no material — counts. */
  destinationDriveFolderId: string;
  actorId: string;
  name: string;
}) {
  const value = await rpcValue(input.service, 'service_find_team_name_conflicts_in_folder', {
    p_team: input.teamId,
    p_drive_folder_id: input.destinationDriveFolderId,
    p_actor: input.actorId,
    p_reserved_name_key: normalizeReservedName(input.name)
  });
  if (!Array.isArray(value)) return [];
  return value.flatMap(row => {
    if (!isRecord(row)) return [];
    const materialId = stringValue(row, 'material_id');
    const name = stringValue(row, 'name');
    const driveFileId = stringValue(row, 'drive_file_id');
    return materialId && name && driveFileId ? [{ materialId, name, driveFileId }] : [];
  });
}

async function bindIntent(input: {
  service: RpcClient;
  authority: OperationAuthority;
  actorId: string;
  expectedName: string | null;
  mimeType: string | null;
  expectedSize: number | null;
  replaceMaterialId?: string | null;
  versionOfMaterialId?: string | null;
  toolId?: string | null;
  toolContractVersion?: number | null;
}) {
  await rpcValue(input.service, 'service_set_team_operation_intent', {
    p_operation: input.authority.operationId,
    p_actor: input.actorId,
    p_expected_name: input.expectedName,
    p_mime_type: input.mimeType,
    p_expected_size: input.expectedSize,
    p_replace_material: input.replaceMaterialId ?? null,
    p_version_of_material: input.versionOfMaterialId ?? null,
    p_tool: input.toolId ?? null,
    p_tool_contract_version: input.toolContractVersion ?? null
  });
}

async function bindSource(
  service: RpcClient,
  operationId: string,
  actorId: string,
  source: DriveFileMetadata
) {
  await rpcValue(service, 'service_bind_team_operation_source', {
    p_operation: operationId,
    p_actor: actorId,
    p_drive_file_id: source.id,
    p_drive_version: source.version,
    p_checksum: source.checksum
  });
}

function relayEndpoint(request: Request, operationId: string) {
  const url = new URL(request.url);
  /**
   * The gateway terminates the caller's request and forwards it here on an
   * internal address, so the URL this function sees is one no browser can
   * reach — the relay was advertised as `127.0.0.1:8081`, which is the runtime
   * talking to itself. The forwarded headers carry the address the caller
   * actually used; without them the request came in directly and its own URL
   * is right.
   */
  const forwardedHost = request.headers.get('x-forwarded-host');
  if (forwardedHost) {
    const forwardedProto = request.headers.get('x-forwarded-proto');
    url.protocol = `${forwardedProto ?? url.protocol.replace(':', '')}:`;
    url.host = forwardedHost;
  }
  url.search = '';
  url.hash = '';
  url.pathname = `${url.pathname.replace(/\/uploads\/start.*$/u, '').replace(/\/$/u, '')}/uploads/${operationId}/relay`;
  return url.toString();
}

function rangeEndpoint(request: Request) {
  return publicFunctionEndpoint(request, 'drive-transfer/range');
}

async function handleUploadStart(
  request: Request,
  body: Record<string, unknown>,
  service: RpcClient,
  actorId: string
) {
  const upload = validateUploadStartRequest(body);
  const destination = await loadDestination({
    service,
    teamId: upload.teamId,
    actorId,
    permission: 'upload',
    destination: upload.destinationFolderId
  });
  const destinationDrive = await driveClient(service, destination.credentialId, request);
  const liveDestination = await proveDestination(destination, destinationDrive);
  if (liveDestination.mimeType !== 'application/vnd.google-apps.folder') {
    throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  }
  requireDriveCapability(liveDestination, 'canAddChildren');

  const liveNames = await nameCandidates(destinationDrive, liveDestination);
  const catalogConflicts = await exactCatalogConflicts({
    service,
    teamId: upload.teamId,
    destinationDriveFolderId: destination.driveFolderId,
    actorId,
    name: upload.name
  });
  const exactByProvider = new Map(catalogConflicts.map(item => [item.driveFileId, item]));
  const conflicts = liveNames.map(item => ({
    materialId: exactByProvider.get(item.materialId)?.materialId ?? item.materialId,
    name: item.name
  }));
  const plan = buildUploadConflictPlan(upload, conflicts);

  let replacement: { context: MaterialOperationContext; live: DriveFileMetadata } | null = null;
  if (plan.replaceMaterialId) {
    const context = await loadContext({
      service,
      teamId: upload.teamId,
      materialId: plan.replaceMaterialId,
      actorId,
      permission: 'edit'
    });
    const client =
      context.credentialId === destination.credentialId
        ? destinationDrive
        : await driveClient(service, context.credentialId, request);
    const live = await proveContext(context, client);
    requireDriveCapability(live, 'canModifyContent');
    if (!live.parents.includes(liveDestination.id)) {
      throw new TeamFunctionError('SOURCE_CHANGED', { retryable: false });
    }
    replacement = { context, live };
  }

  let versionSource: { context: MaterialOperationContext; live: DriveFileMetadata } | null = null;
  if (upload.versionOfMaterialId) {
    const context = await loadContext({
      service,
      teamId: upload.teamId,
      materialId: upload.versionOfMaterialId,
      actorId,
      permission: 'view'
    });
    const client =
      context.credentialId === destination.credentialId
        ? destinationDrive
        : await driveClient(service, context.credentialId, request);
    const live = await proveContext(context, client);
    if (live.id === replacement?.live.id) {
      throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
    }
    versionSource = { context, live };
  }

  const kind = upload.versionOfMaterialId ? 'new_version' : 'upload';
  const authority = await startOperation({
    service,
    teamId: upload.teamId,
    actorId,
    kind,
    idempotencyKey: upload.idempotencyKey,
    requestNonce: requestNonce(upload.idempotencyKey),
    sourceMaterialId: upload.versionOfMaterialId,
    // Null when the destination is the space root, which has no material.
    destinationFolderId: destination.materialId,
    reservedNameKey: plan.reservationKey,
    reservationExpiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
    bytesTotal: upload.sizeBytes
  });
  await bindIntent({
    service,
    authority,
    actorId,
    expectedName: plan.name,
    mimeType: upload.mimeType,
    expectedSize: upload.sizeBytes,
    replaceMaterialId: plan.replaceMaterialId,
    versionOfMaterialId: upload.versionOfMaterialId
  });
  if (versionSource) {
    await bindSource(service, authority.operationId, actorId, versionSource.live);
  }
  if (authority.reused) {
    if (!['pending', 'running'].includes(authority.state)) {
      throw new TeamFunctionError('WRONG_STATE', { retryable: false });
    }
    return {
      operationId: authority.operationId,
      state: authority.state,
      sessionUri: null,
      sessionUnavailable: true,
      name: plan.name,
      chunkMultiple: UPLOAD_CHUNK_MULTIPLE_BYTES,
      expiresAt: null,
      relayUrl: relayEndpoint(request, authority.operationId)
    };
  }
  try {
    const session = await destinationDrive.startResumableUpload({
      name: plan.name,
      mimeType: upload.mimeType,
      sizeBytes: upload.sizeBytes,
      parentId: liveDestination.id,
      existingFileId: replacement?.live.id
    });
    await transitionOperation({
      service,
      operationId: authority.operationId,
      state: 'running',
      stage: 'uploading',
      progress: 0
    });
    return {
      operationId: authority.operationId,
      state: 'running',
      sessionUri: session.sessionUri,
      sessionUnavailable: false,
      name: plan.name,
      chunkMultiple: UPLOAD_CHUNK_MULTIPLE_BYTES,
      expiresAt: session.expiresAt,
      relayUrl: relayEndpoint(request, authority.operationId)
    };
  } catch (error) {
    await transitionOperation({
      service,
      operationId: authority.operationId,
      state: 'failed',
      stage: 'upload_start',
      progress: 0,
      errorCode: error instanceof TeamFunctionError ? error.code : 'DRIVE_UNAVAILABLE',
      retryable: error instanceof TeamFunctionError ? error.retryable : true
    }).catch(() => undefined);
    throw error;
  }
}

async function getOperation(service: RpcClient, operationId: string, actorId: string) {
  const operation = operationContext(
    await rpcValue(service, 'service_get_team_operation', {
      p_operation: operationId,
      p_actor: actorId
    })
  );
  if (!operation) throw new TeamFunctionError('NOT_FOUND', { retryable: false });
  return operation;
}

async function verifyBoundSource(
  service: RpcClient,
  operation: OperationContext,
  request: Request,
  uploadedFileId?: string
) {
  if (!operation.sourceMaterialId) return;
  const binding = firstRecord(
    await rpcValue(service, 'service_get_team_operation_source_binding', {
      p_operation: operation.operationId,
      p_actor: operation.actorId
    })
  );
  if (!binding) return;
  // Overwrite runs write the result INTO the source file, so by finalize
  // time the source's drive version has legitimately advanced past the
  // binding taken at start. That is not a stale source — it is the result.
  // (The intent RPC drops version_of_material_id on conflict, so compare
  // file ids instead of trusting operation.versionOfMaterialId.)
  if (uploadedFileId && stringValue(binding, 'drive_file_id') === uploadedFileId) return;
  const context = await loadContext({
    service,
    teamId: operation.teamId,
    materialId: operation.sourceMaterialId,
    actorId: operation.actorId,
    permission: operation.kind === 'process' ? 'process' : 'view'
  });
  const client = await driveClient(service, context.credentialId, request);
  const live = await proveContext(context, client);
  const assertIdentity =
    operation.kind === 'process'
      ? assertExpectedProcessSourceIdentity
      : assertExpectedSourceIdentity;
  assertIdentity(liveTarget(live), {
    driveFileId: stringValue(binding, 'drive_file_id') ?? context.driveFileId,
    driveVersion: stringValue(binding, 'drive_version') ?? context.driveVersion ?? '',
    checksum: stringValue(binding, 'checksum') ?? undefined
  });
}

async function handleUploadFinalize(
  request: Request,
  operationId: string,
  body: Record<string, unknown>,
  service: RpcClient,
  actorId: string
) {
  requireIdempotency(body.idempotencyKey);
  const driveFileId = parseBoundedString(body.driveFileId, 1, 1024);
  if (!driveFileId.ok) throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  const operation = await getOperation(service, operationId, actorId);
  if (!['upload', 'new_version', 'process'].includes(operation.kind)) {
    throw new TeamFunctionError('WRONG_STATE', { retryable: false });
  }
  if (operation.state === 'succeeded') {
    return {
      operationId,
      state: 'succeeded',
      materialId: operation.resultMaterialId,
      reused: true
    };
  }
  if (operation.toolId === 'translation')
    throw new TeamFunctionError('FEATURE_RETIRED', { retryable: false });
  // A null destination is the space root, which has no material to name.
  if (!operation.expectedName) {
    throw new TeamFunctionError('WRONG_STATE', { retryable: false });
  }
  const destination = await loadDestination({
    service,
    teamId: operation.teamId,
    actorId,
    permission: operation.kind === 'process' ? 'process' : 'upload',
    destination: operation.destinationFolderId
  });
  const client = await driveClient(service, destination.credentialId, request);
  const liveDestination = await proveDestination(destination, client);
  requireDriveCapability(liveDestination, 'canAddChildren');
  const result = await proveLiveAncestry({
    client,
    fileId: driveFileId.value,
    rootFolderId: destination.rootFolderId
  });
  if (
    !result.parents.includes(liveDestination.id) ||
    result.name !== operation.expectedName ||
    result.mimeType !== operation.mimeType ||
    result.size !== operation.expectedSize ||
    (operation.replaceMaterialId && result.id !== driveFileId.value)
  ) {
    console.error('[finalize] mismatch', 'SOURCE_CHANGED');
    throw new TeamFunctionError('SOURCE_CHANGED', { retryable: false });
  }
  if (operation.kind === 'process') {
    const ownership = await rpcValue(service, 'service_get_process_upload', {
      p_operation: operationId,
      p_actor: actorId
    });
    verifyOwnedProcessUploadResult(ownership, result, operationId);
  }
  await verifyBoundSource(service, operation, request, driveFileId.value);
  try {
    const committed = await rpcValue(service, 'service_finalize_uploaded_material', {
      p_operation: operationId,
      p_actor: actorId,
      p_drive: driveResult(result)
    });
    if (!isRecord(committed)) {
      throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
    }
    const resultMaterialId = stringValue(committed, 'materialId');
    if (resultMaterialId && operation.kind === 'process' && operation.toolId === 'transcription') {
      await cacheGeneratedTextResult({
        service,
        client,
        materialId: resultMaterialId,
        result
      });
    }
    // 012 (T006): a transcription result is the video's transcript companion —
    // link it so it follows the video and the card reflects it. Best-effort:
    // the .txt is committed regardless, and the text is filled by ingestion.
    // The fingerprint (T004) comes from the agent's finalize, when it sent one.
    if (
      resultMaterialId &&
      operation.kind === 'process' &&
      operation.toolId === 'transcription' &&
      operation.sourceMaterialId
    ) {
      const fingerprint =
        typeof body.audioFingerprint === 'string' && /^[a-f0-9]{64}$/u.test(body.audioFingerprint)
          ? body.audioFingerprint
          : null;
      const linked = await rpcValue(service, 'service_link_transcript_companion', {
        p_team: operation.teamId,
        p_video: operation.sourceMaterialId,
        p_companion: resultMaterialId,
        p_fingerprint: fingerprint,
        p_text: null
      }).catch(() => null);
      // The transcript this one replaces leaves Drive as well as the catalog.
      // Retiring only the row left the file in the folder — invisible in Soty,
      // still holding the name the video expects, so the next run was written
      // as "name (2).txt" and the folder stopped matching what Soty showed.
      await trashRetiredCompanions(client, linked);
    }
    // 023: a re-stitched copy the updater asked for becomes the catalog's spare. Best-effort like
    // the transcript link: the file is committed either way, and an unrecorded copy is prepared again.
    // A run written over its own source is never one (a catalog copy is always a new file, and a
    // launch refuses an overwrite): it is a creative trimmed in place on upload (070), and
    // recording it would share that file with anyone who has the link.
    if (
      resultMaterialId &&
      operation.kind === 'process' &&
      operation.toolId === 'restitch' &&
      !operation.versionOfMaterialId
    ) {
      await recordRestitchOutput(
        {
          drive: client,
          rpc: (name, parameters) => rpcValue(service, name, parameters),
          log: (message, detail) => console.error(message, detail)
        },
        { operationId, materialId: resultMaterialId, driveFileId: result.id }
      ).catch(error => {
        console.error('[finalize] restitch copy not recorded', mapUnknownError(error).code);
      });
    }
    return committed;
  } catch (error) {
    console.error('[finalize] failed:', mapUnknownError(error).code);
    await transitionOperation({
      service,
      operationId,
      state: 'running',
      stage: 'reconcile_required',
      progress: 95
    }).catch(() => undefined);
    throw error;
  }
}

function parseMutationBody(body: Record<string, unknown>) {
  return {
    teamId: requireUuid(body.teamId),
    materialId: requireUuid(body.materialId),
    idempotencyKey: requireIdempotency(body.idempotencyKey)
  };
}

async function startSimpleOperation(input: {
  service: RpcClient;
  teamId: string;
  actorId: string;
  kind: 'rename' | 'move' | 'trash' | 'restore' | 'content_edit' | 'upload';
  idempotencyKey: string;
  sourceMaterialId: string;
  destinationFolderId?: string | null;
  reservedNameKey?: string | null;
  bytesTotal?: number | null;
}) {
  return startOperation({
    service: input.service,
    teamId: input.teamId,
    actorId: input.actorId,
    kind: input.kind,
    idempotencyKey: input.idempotencyKey,
    requestNonce: ['move', 'trash', 'restore'].includes(input.kind)
      ? await materialGroupRequestNonce(input.idempotencyKey)
      : requestNonce(input.idempotencyKey),
    sourceMaterialId: input.sourceMaterialId,
    destinationFolderId: input.destinationFolderId,
    reservedNameKey: input.reservedNameKey,
    reservationExpiresAt: input.reservedNameKey
      ? new Date(Date.now() + 15 * 60 * 1000).toISOString()
      : null,
    bytesTotal: input.bytesTotal
  });
}

async function handleRename(
  request: Request,
  body: Record<string, unknown>,
  service: RpcClient,
  actorId: string
) {
  const common = parseMutationBody(body);
  const newName = displayDriveName(body.newName);
  const conflictMode = parseEnum(body.conflictMode, ['cancel', 'keep_both'] as const);
  if (!conflictMode.ok) throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  const source = await loadContext({
    service,
    teamId: common.teamId,
    materialId: common.materialId,
    actorId,
    permission: 'edit'
  });
  if (!source.parentFolderId) throw new TeamFunctionError('ROOT_ESCAPE', { retryable: false });
  // A file directly in the space root has a parent the catalog does not store,
  // and asking for its material id came back empty — so renaming anything at
  // the top level was refused as if it were trying to escape the root.
  const parent = await loadDestination({
    service,
    teamId: common.teamId,
    actorId,
    permission: 'edit',
    destination: source.parentFolderId
  });
  const folderId = parent.materialId;
  const client = await driveClient(service, source.credentialId, request);
  const live = await proveContext(source, client);
  validateLiveMutationTarget({
    action: 'rename',
    target: liveTarget(live),
    rootFolderId: source.rootFolderId,
    ancestryProven: true
  });
  const liveParent = await client.getFile(source.parentFolderId);
  const names = await nameCandidates(client, liveParent);
  const fakeUpload: UploadStartRequest = {
    teamId: common.teamId,
    destinationFolderId: folderId,
    name: newName,
    mimeType: source.mimeType ?? 'application/octet-stream',
    sizeBytes: source.sizeBytes ?? 0,
    conflictMode: conflictMode.value,
    replaceMaterialId: null,
    versionOfMaterialId: null,
    idempotencyKey: common.idempotencyKey
  };
  const plan = buildUploadConflictPlan(fakeUpload, names);
  const authority = await startSimpleOperation({
    service,
    teamId: common.teamId,
    actorId,
    kind: 'rename',
    idempotencyKey: common.idempotencyKey,
    sourceMaterialId: common.materialId,
    destinationFolderId: folderId,
    reservedNameKey: plan.reservationKey
  });
  await bindIntent({
    service,
    authority,
    actorId,
    expectedName: plan.name,
    mimeType: null,
    expectedSize: null
  });
  if (authority.reused) return operationRecord(authority);
  return withOperationFailure(service, authority.operationId, async () => {
    await transitionOperation({
      service,
      operationId: authority.operationId,
      state: 'running',
      stage: 'renaming',
      progress: 25
    });
    const updated = await client.updateFileMetadata({
      fileId: live.id,
      resourceKey: live.resourceKey,
      name: plan.name
    });
    postconditionForMutation('rename', liveTarget(updated), { name: plan.name });
    return commitRenameWithPreview({
      before: { checksum: source.checksum, size: source.sizeBytes, mimeType: source.mimeType },
      after: updated,
      commit: () =>
        rpcValue(service, 'service_commit_team_material_mutation', {
          p_operation: authority.operationId,
          p_actor: actorId,
          p_drive: mutationResult(updated)
        }),
      preserve: () =>
        copyCachedThumbnail({
          service,
          sourceCache: new DriveThumbnailCache(client, common.teamId, source.rootFolderId),
          destinationCache: new DriveThumbnailCache(client, common.teamId, source.rootFolderId),
          teamId: common.teamId,
          source: {
            materialId: common.materialId,
            identity: source.driveVersion ?? source.checksum,
            mimeType: source.mimeType
          },
          copy: {
            materialId: common.materialId,
            identity: updated.version ?? updated.checksum,
            mimeType: updated.mimeType,
            driveVersion: updated.version
          }
        })
    });
  });
}

function catalogRenameDeps(request: Request, service: RpcClient): CatalogRenameDeps {
  return {
    service,
    prove: async (scope, signal) => {
      signal.throwIfAborted();
      const context = await loadContext({ service, ...scope, permission: 'edit' });
      signal.throwIfAborted();
      const drive = (await driveClient(service, context.credentialId, request)).withRequestDeadline(
        Date.now() + 7000
      );
      const live = await proveContext(context, drive);
      signal.throwIfAborted();
      validateLiveMutationTarget({
        action: 'rename',
        target: liveTarget(live),
        rootFolderId: context.rootFolderId,
        ancestryProven: true
      });
      return { drive, live };
    }
  };
}

async function destinationWithClient(input: {
  request: Request;
  service: RpcClient;
  teamId: string;
  /** Material id, provider folder id, or null for the space root. */
  destinationFolderId: string | null;
  actorId: string;
  permission: 'edit' | 'upload' | 'process' | 'delete';
  clientFor?: (credentialId: string) => Promise<GoogleDriveClient>;
  ancestorFor?: (credentialId: string) => (id: string) => Promise<DriveFileMetadata>;
}) {
  const context = await loadDestination({
    service: input.service,
    teamId: input.teamId,
    actorId: input.actorId,
    permission: input.permission,
    destination: input.destinationFolderId
  });
  const client = input.clientFor
    ? await input.clientFor(context.credentialId)
    : await driveClient(input.service, context.credentialId, input.request);
  const live = await proveDestination(context, client, input.ancestorFor?.(context.credentialId));
  if (live.mimeType !== 'application/vnd.google-apps.folder') {
    throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  }
  requireDriveCapability(live, 'canAddChildren');
  return { context, client, live };
}

async function handleMove(
  request: Request,
  body: Record<string, unknown>,
  service: RpcClient,
  actorId: string
) {
  const common = parseMutationBody(body);
  // Material id, provider folder id, or absent for the space root — the
  // explorer navigates by provider ids, and moving a file back to the root is
  // an ordinary thing to want.
  const destinationFolderId = optionalDestination(body.destinationFolderId);
  const conflictMode = parseEnum(body.conflictMode, ['cancel', 'keep_both'] as const);
  if (!conflictMode.ok) throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  const source = await loadContext({
    service,
    teamId: common.teamId,
    materialId: common.materialId,
    actorId,
    permission: 'edit'
  });
  const sourceClient = await driveClient(service, source.credentialId, request);
  const liveSource = await proveContext(source, sourceClient);
  const destination = await destinationWithClient({
    request,
    service,
    teamId: common.teamId,
    destinationFolderId,
    actorId,
    permission: 'edit'
  });
  if (
    liveSource.driveId === destination.live.driveId
      ? !liveSource.capabilities.canMoveItemWithinDrive
      : !liveSource.capabilities.canMoveItemOutOfDrive
  ) {
    throw new TeamFunctionError('PERMISSION_DENIED', { retryable: false });
  }
  const names = await nameCandidates(destination.client, destination.live);
  const plan = buildUploadConflictPlan(
    {
      teamId: common.teamId,
      destinationFolderId: destination.context.materialId,
      name: source.name,
      mimeType: source.mimeType ?? 'application/octet-stream',
      sizeBytes: source.sizeBytes ?? 0,
      conflictMode: conflictMode.value,
      replaceMaterialId: null,
      versionOfMaterialId: null,
      idempotencyKey: common.idempotencyKey
    },
    names
  );
  const authority = await startSimpleOperation({
    service,
    teamId: common.teamId,
    actorId,
    kind: 'move',
    idempotencyKey: common.idempotencyKey,
    sourceMaterialId: common.materialId,
    destinationFolderId: destination.context.materialId,
    reservedNameKey: plan.reservationKey
  });
  await bindIntent({
    service,
    authority,
    actorId,
    expectedName: plan.name,
    mimeType: null,
    expectedSize: null
  });
  if (authority.reused && authority.state === 'succeeded') return operationRecord(authority);
  return withOperationFailure(service, authority.operationId, async () => {
    await transitionOperation({
      service,
      operationId: authority.operationId,
      state: 'running',
      stage: 'moving',
      progress: 25
    });
    const intent = parseLibraryGroupIntent(
      await rpcValue(service, 'service_create_material_lifecycle_intent', {
        p_team: common.teamId,
        p_actor: actorId,
        p_operation: authority.operationId,
        p_material: common.materialId,
        p_action: 'move',
        p_destination_parent_id: destination.live.id
      })
    );
    if (!intent) throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
    await applyLibraryGroupMutation({
      service,
      drive: sourceClient,
      rootFolderId: source.rootFolderId,
      intent,
      destinationFolderId: destination.live.id,
      sourceName: plan.name
    });
    // The DB commit updates team_materials; catalog_move_scope emits both old
    // and new parent invalidations in that same transaction. Do not send a
    // second, non-atomic event from the Edge worker after Drive has moved it.
    return rpcValue(service, 'service_complete_material_group_intent', {
      p_intent: intent.intentId
    });
  });
}

/**
 * Drive-side duplicate of a file into a folder (Cmd/Ctrl+C → V). Folders are
 * refused — the Drive API cannot copy them. The copy runs as an `upload`
 * operation: it creates new content in the destination, reserves the name the
 * way an upload would, and finalizes through the same commit, so the material
 * row appears immediately.
 */
async function handleCopy(
  request: Request,
  body: Record<string, unknown>,
  service: RpcClient,
  actorId: string
) {
  const common = parseMutationBody(body);
  const destinationFolderId = optionalDestination(body.destinationFolderId);
  const source = await loadContext({
    service,
    teamId: common.teamId,
    materialId: common.materialId,
    actorId,
    permission: 'view'
  });
  const sourceClient = await driveClient(service, source.credentialId, request);
  const liveSource = await proveContext(source, sourceClient);
  if (liveSource.mimeType === 'application/vnd.google-apps.folder') {
    throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  }
  const destination = await destinationWithClient({
    request,
    service,
    teamId: common.teamId,
    destinationFolderId,
    actorId,
    permission: 'upload'
  });
  const names = await nameCandidates(destination.client, destination.live);
  const plan = buildUploadConflictPlan(
    {
      teamId: common.teamId,
      destinationFolderId: destination.context.materialId,
      name: source.name,
      mimeType: source.mimeType ?? 'application/octet-stream',
      sizeBytes: source.sizeBytes ?? 0,
      conflictMode: 'keep_both',
      replaceMaterialId: null,
      versionOfMaterialId: null,
      idempotencyKey: common.idempotencyKey
    },
    names
  );
  const authority = await startSimpleOperation({
    service,
    teamId: common.teamId,
    actorId,
    kind: 'upload',
    idempotencyKey: common.idempotencyKey,
    sourceMaterialId: common.materialId,
    destinationFolderId: destination.context.materialId,
    reservedNameKey: plan.reservationKey,
    bytesTotal: source.sizeBytes ?? null
  });
  await bindIntent({
    service,
    authority,
    actorId,
    expectedName: plan.name,
    mimeType: source.mimeType ?? null,
    expectedSize: source.sizeBytes ?? null
  });
  if (authority.reused && authority.state === 'succeeded') return operationRecord(authority);
  return withOperationFailure(service, authority.operationId, async () => {
    await transitionOperation({
      service,
      operationId: authority.operationId,
      state: 'running',
      stage: 'uploading',
      progress: 30
    });
    const metadata = await sourceClient.copyFile({
      fileId: liveSource.id,
      name: plan.name,
      parentId: destination.live.id,
      resourceKey: liveSource.resourceKey
    });
    const committed = await rpcValue(service, 'service_finalize_uploaded_material', {
      p_operation: authority.operationId,
      p_actor: actorId,
      p_drive: driveResult(metadata)
    });
    if (!isRecord(committed)) {
      throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
    }
    // The copy is the same bytes, so everything already known about the
    // original describes it too: Drive's thumbnail state, and a landing's
    // rendered preview, which points at the same artifact rather than being
    // rendered a second time. Best-effort — a copy that lands is a copy that
    // landed, even if its tile takes a moment longer to fill in.
    const copyMaterialId = stringValue(committed, 'materialId');
    if (copyMaterialId) {
      await rpcValue(service, 'service_clone_material_extras', {
        p_team: common.teamId,
        p_source: common.materialId,
        p_copy: copyMaterialId
      }).catch(() => undefined);
      await copyCachedThumbnail({
        service,
        sourceCache: new DriveThumbnailCache(sourceClient, common.teamId, source.rootFolderId),
        destinationCache: new DriveThumbnailCache(
          destination.client,
          common.teamId,
          destination.context.rootFolderId
        ),
        teamId: common.teamId,
        source: {
          materialId: common.materialId,
          identity: source.driveVersion ?? source.checksum,
          mimeType: source.mimeType
        },
        copy: {
          materialId: copyMaterialId,
          identity: metadata.version ?? metadata.checksum,
          mimeType: metadata.mimeType,
          driveVersion: metadata.version
        }
      });
    }
    return committed;
  });
}

async function handleTrashRestore(
  request: Request,
  body: Record<string, unknown>,
  service: RpcClient,
  actorId: string,
  action: 'trash' | 'restore'
) {
  const common = parseMutationBody(body);
  if (action === 'trash' && body.confirmed !== true) {
    throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  }
  const destinationFolderId =
    action === 'restore' && body.destinationFolderId !== undefined
      ? requireUuid(body.destinationFolderId)
      : null;
  if (body.receiptProtocol === 2) {
    const historical = await rpcValue(service, 'service_read_material_historical_receipt_by_key', {
      p_team: common.teamId,
      p_actor: actorId,
      p_material: common.materialId,
      p_action: action,
      p_key: common.idempotencyKey,
      p_destination: destinationFolderId
    });
    if (historical !== null) {
      if (!isRecord(historical) || typeof historical.operationId !== 'string')
        throw new TeamFunctionError('PROCESS_RESULT_UNCERTAIN', { retryable: false });
      return parseMaterialHistoricalReceipt(historical, {
        operationId: historical.operationId,
        materialId: common.materialId,
        action
      });
    }
  }
  const source = await loadContext({
    service,
    teamId: common.teamId,
    materialId: common.materialId,
    actorId,
    permission: 'delete',
    // An accepted trash may already be observed by catalog sync before its
    // receipt is finalized. Fresh writes still require live preflight below.
    allowTrashed: true
  });
  const accepted = await startSimpleOperation({
    service,
    teamId: common.teamId,
    actorId,
    kind: action,
    idempotencyKey: common.idempotencyKey,
    sourceMaterialId: common.materialId,
    destinationFolderId
  });
  if (accepted.reused && accepted.state === 'succeeded' && body.receiptProtocol === 2) {
    const historical = await rpcValue(service, 'service_read_material_historical_receipt', {
      p_team: common.teamId,
      p_actor: actorId,
      p_operation: accepted.operationId,
      p_material: common.materialId,
      p_action: action,
      p_destination: destinationFolderId
    });
    return parseMaterialHistoricalReceipt(historical, {
      operationId: accepted.operationId,
      materialId: common.materialId,
      action
    });
  }
  if (accepted.reused && ['pending', 'running'].includes(accepted.state)) {
    const reconciled = await rpcValue(service, 'service_reconcile_confirmed_material_group', {
      p_team: common.teamId,
      p_actor: actorId,
      p_operation: accepted.operationId,
      p_material: common.materialId,
      p_action: action,
      p_destination: destinationFolderId
    });
    if (reconciled !== null) {
      const receipt = parseTeamFileOperationResult(reconciled);
      if (
        !receipt ||
        receipt.state !== 'succeeded' ||
        receipt.operationId !== accepted.operationId ||
        receipt.materialId !== common.materialId
      )
        throw new TeamFunctionError('GROUP_RECONCILING', { retryable: true });
      return receipt;
    }
  }
  const prepared = await acceptMutationPreflight({
    accept: async () => accepted,
    preflight: async () => {
      const client = await driveClient(service, source.credentialId, request);
      const live = await proveContext(source, client, action === 'restore');
      validateLiveMutationTarget({
        action,
        target: liveTarget(live),
        rootFolderId: source.rootFolderId,
        ancestryProven: true
      });
      const destination = destinationFolderId
        ? await destinationWithClient({
            request,
            service,
            teamId: common.teamId,
            destinationFolderId,
            actorId,
            permission: 'delete'
          })
        : null;
      return { client, destination };
    },
    fail: async (authority, error) => {
      await rpcValue(service, 'service_fail_drive_mutation_preflight', {
        p_operation: authority.operationId,
        p_actor: actorId,
        p_error_code: error.code,
        p_retryable: error.retryable
      });
    }
  });
  const { authority } = prepared;
  const { client, destination } = prepared.value;
  await transitionOperation({
    service,
    operationId: authority.operationId,
    state: 'running',
    stage: action === 'trash' ? 'trashing' : 'restoring',
    progress: 25
  });
  const intent = parseLibraryGroupIntent(
    await rpcValue(
      service,
      source.kind === 'folder'
        ? 'service_create_folder_lifecycle_intent'
        : 'service_create_material_lifecycle_intent',
      {
        p_team: common.teamId,
        p_actor: actorId,
        p_operation: authority.operationId,
        p_material: common.materialId,
        p_action: action,
        p_destination_parent_id: destination?.live.id ?? null
      }
    )
  );
  if (!intent) throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
  await applyLibraryGroupMutation({
    service,
    drive: client,
    rootFolderId: source.rootFolderId,
    intent,
    destinationFolderId: destination?.live.id ?? null
  });
  return rpcValue(service, 'service_complete_material_group_intent', {
    p_intent: intent.intentId
  });
}

async function handleTextEdit(
  request: Request,
  body: Record<string, unknown>,
  service: RpcClient,
  actorId: string
) {
  const common = parseMutationBody(body);
  const text = body.text;
  const expectedDriveVersion = parseBoundedString(body.expectedDriveVersion, 1, 256);
  const expectedChecksum =
    body.expectedChecksum === undefined || body.expectedChecksum === null
      ? null
      : parseBoundedString(body.expectedChecksum, 1, 256);
  if (
    typeof text !== 'string' ||
    !expectedDriveVersion.ok ||
    (expectedChecksum !== null && !expectedChecksum.ok)
  ) {
    throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  }
  await loadContext({
    service,
    teamId: common.teamId,
    materialId: common.materialId,
    actorId,
    permission: 'view'
  });
  const source = await loadContext({
    service,
    teamId: common.teamId,
    materialId: common.materialId,
    actorId,
    permission: 'edit'
  });
  const sizeBytes = assertTextEditEligibility(source, text);
  const client = await driveClient(service, source.credentialId, request);
  const live = await proveContext(source, client);
  validateLiveMutationTarget({
    action: 'text_edit',
    target: liveTarget(live),
    rootFolderId: source.rootFolderId,
    ancestryProven: true
  });
  assertExpectedSourceIdentity(liveTarget(live), {
    driveFileId: source.driveFileId,
    driveVersion: expectedDriveVersion.value,
    checksum: expectedChecksum?.ok ? expectedChecksum.value : undefined
  });
  const authority = await startSimpleOperation({
    service,
    teamId: common.teamId,
    actorId,
    kind: 'content_edit',
    idempotencyKey: common.idempotencyKey,
    sourceMaterialId: common.materialId,
    bytesTotal: sizeBytes
  });
  if (authority.reused) return operationRecord(authority);
  await transitionOperation({
    service,
    operationId: authority.operationId,
    state: 'running',
    stage: 'writing',
    progress: 25
  });
  const updated = await client.updateSmallFileContent({
    fileId: live.id,
    resourceKey: live.resourceKey,
    mimeType: 'text/plain; charset=utf-8',
    bytes: new TextEncoder().encode(text)
  });
  postconditionForMutation('text_edit', liveTarget(updated), {
    previousVersion: live.version ?? expectedDriveVersion.value
  });
  return rpcValue(service, 'service_commit_team_text_edit', {
    p_operation: authority.operationId,
    p_actor: actorId,
    p_expected_version: expectedDriveVersion.value,
    p_expected_checksum: expectedChecksum?.ok ? expectedChecksum.value : null,
    p_new_version: updated.version,
    p_new_checksum: updated.checksum,
    p_text: text,
    p_size_bytes: sizeBytes
  });
}

function randomTicket(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');
}

/**
 * Gives a copy the picture its original already has.
 *
 * The cache holds one object per (material, source identity), so the copy needs
 * its own — but not its own *fetch*: the bytes are the same picture of the same
 * frame. Copying the object is instant and, unlike waiting for Drive to make a
 * thumbnail for a file created a second ago, it is certain.
 *
 * Best-effort: a copy with no cached picture yet simply goes through the
 * ordinary warm pass, which is where it would have been anyway.
 */
async function copyCachedThumbnail(input: {
  service: RpcClient;
  sourceCache: DriveThumbnailCache;
  destinationCache: DriveThumbnailCache;
  teamId: string;
  source: { materialId: string; identity: string | null; mimeType: string | null };
  copy: {
    materialId: string;
    identity: string | null;
    mimeType: string | null;
    driveVersion: string | null;
  };
}): Promise<void> {
  if (!input.copy.driveVersion) return;
  const from = await thumbnailCachePath({
    teamId: input.teamId,
    materialId: input.source.materialId,
    sourceIdentity: input.source.identity,
    mimeType: input.source.mimeType
  });
  const to = await thumbnailCachePath({
    teamId: input.teamId,
    materialId: input.copy.materialId,
    sourceIdentity: input.copy.identity,
    mimeType: input.copy.mimeType
  });
  if (!from || !to) return;
  const cached = await input.sourceCache.read(from).catch(() => null);
  if (!cached) return;
  try {
    await input.destinationCache.store(
      to,
      new Uint8Array(await cached.body.arrayBuffer()),
      cached.mimeType
    );
  } catch {
    return;
  }
  await rpcValue(input.service, 'service_commit_thumbnail', {
    p_material: input.copy.materialId,
    p_state: 'ready',
    p_reason: null,
    p_version: input.copy.driveVersion
  }).catch(() => undefined);
}

/**
 * Sends the companions a link retired into Drive's trash.
 *
 * Best-effort by design: the new transcript is committed either way, and a
 * Drive that refuses the trash (a permission changed, the file already gone)
 * must not turn a finished transcription into a failed operation. It is logged
 * so the divergence is findable rather than silent.
 */
async function trashRetiredCompanions(client: GoogleDriveClient, linked: unknown): Promise<void> {
  if (!isRecord(linked) || !Array.isArray(linked.retired)) return;
  for (const entry of linked.retired) {
    if (!isRecord(entry)) continue;
    const fileId = stringValue(entry, 'driveFileId');
    if (!fileId) continue;
    try {
      await client.updateFileMetadata({
        fileId,
        resourceKey: stringValue(entry, 'resourceKey'),
        trashed: true
      });
    } catch (error) {
      console.error(
        '[finalize] retired companion stayed in Drive:',
        fileId,
        error instanceof Error ? error.message : String(error)
      );
    }
  }
}

async function operationGrant(input: {
  service: RpcClient;
  purpose: 'process_input' | 'finalize';
  operationId: string;
  teamId: string;
  actorId: string;
  materialId: string | null;
  destinationFolderId: string | null;
  toolId: string;
  maxUses: number;
  /**
   * Defaults to the transfer TTL, which suits a transfer that begins at once.
   * A grant spent *after* a whole transcription or encode needs the operation
   * TTL instead, or the work is finished and then thrown away.
   */
  ttlSeconds?: number;
}): Promise<TeamTransferGrant> {
  const ticket = randomTicket();
  const expiresAt = new Date(
    Date.now() + (input.ttlSeconds ?? TRANSFER_GRANT_TTL_SECONDS) * 1000
  ).toISOString();
  await issueTransferGrant({
    service: input.service,
    token: ticket,
    operationId: input.operationId,
    teamId: input.teamId,
    actorId: input.actorId,
    purpose: input.purpose,
    materialId: input.materialId,
    destinationFolderId: input.destinationFolderId,
    toolId: input.toolId,
    maxRangeBytes: RANGE_REQUEST_MAX_BYTES,
    expiresAt,
    maxUses: input.maxUses
  });
  return {
    ticket,
    purpose: input.purpose,
    expiresAt,
    maxRangeBytes: RANGE_REQUEST_MAX_BYTES,
    maxUses: input.maxUses
  };
}

/** The source as Drive has it now, with its row brought up to a metadata-only move. */
async function liveSourceFor(
  request: Request,
  service: RpcClient,
  teamId: string,
  actorId: string,
  materialId: string
): Promise<{ version: string; checksum: string | null }> {
  const source = await loadContext({ service, teamId, materialId, actorId, permission: 'process' });
  const client = await driveClient(service, source.credentialId, request);
  const live = await proveContext(source, client);
  if (!live.version) throw new TeamFunctionError('SOURCE_CHANGED');
  if (live.version !== source.driveVersion) {
    await rpcValue(service, 'service_refresh_material_revision', {
      p_material: materialId,
      p_drive_file_id: live.id,
      p_drive_version: live.version,
      p_checksum: live.checksum
    });
  }
  return { version: live.version, checksum: live.checksum ?? null };
}

async function handleProcessStart(
  request: Request,
  body: Record<string, unknown>,
  service: RpcClient,
  actorId: string,
  trustedVariant?: { sourceVersion: string }
) {
  const expectedSourceVersion = trustedVariant?.sourceVersion;
  const teamId = requireUuid(body.teamId);
  const materialId = requireUuid(body.materialId);
  // The explorer names a destination by its provider folder id (or leaves it
  // out for the space root, "beside the original"). It is resolved to a
  // material id below, the way move and upload already do — requireUuid here
  // refused every process with "part of the data is wrong" (011, findings N1).
  const rawDestination = optionalDestination(body.destinationFolderId);
  const idempotencyKey = requireIdempotency(body.idempotencyKey);
  const toolId = typeof body.toolId === 'string' ? body.toolId : '';
  if (idempotencyKey.startsWith('catalog-variant:') && !trustedVariant)
    throw new TeamFunctionError('INVALID_INPUT');
  if (
    trustedVariant &&
    (toolId !== 'restitch' ||
      !idempotencyKey.startsWith('catalog-variant:') ||
      typeof expectedSourceVersion !== 'string' ||
      !expectedSourceVersion ||
      expectedSourceVersion.length > 1024)
  )
    throw new TeamFunctionError('INVALID_INPUT');
  if (toolId === 'translation')
    throw new TeamFunctionError('FEATURE_RETIRED', { retryable: false });
  const tool = TOOL_RULES[toolId];
  const outputName = displayDriveName(body.outputName);
  // 013 (B4): overwrite-the-original. The compressed result is uploaded as a
  // new Drive version of the source file itself — same material id, so every
  // transcript companion stays attached; the modified date refreshes. Only the
  // operation's own source may be overwritten.
  const versionOfMaterialId =
    body.versionOfMaterialId === undefined || body.versionOfMaterialId === null
      ? null
      : requireUuid(body.versionOfMaterialId);
  const conflictMode = parseEnum(body.conflictMode, ['cancel', 'keep_both'] as const);
  const agentContractVersion = safeInteger(body.agentContractVersion);
  const toolContractVersion = safeInteger(body.toolContractVersion);
  if (
    !tool ||
    (versionOfMaterialId !== null && versionOfMaterialId !== materialId) ||
    !conflictMode.ok ||
    agentContractVersion === null ||
    agentContractVersion < 1 ||
    toolContractVersion === null ||
    toolContractVersion < tool.contractVersion ||
    (body.optionsSummary !== undefined && !isRecord(body.optionsSummary))
  ) {
    throw new TeamFunctionError(
      tool && agentContractVersion !== null ? 'AGENT_UPDATE_REQUIRED' : 'INVALID_INPUT',
      { retryable: false }
    );
  }
  const source = await loadContext({
    service,
    teamId,
    materialId,
    actorId,
    permission: 'process'
  });
  if (!source.category || !tool.categories.includes(source.category)) {
    throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  }
  if (source.sizeBytes === null || source.sizeBytes > AGENT_INTAKE_MAX_BYTES) {
    throw new TeamFunctionError('TOO_LARGE', { retryable: false });
  }
  const sourceClient = await driveClient(service, source.credentialId, request);
  const liveSource = await proveContext(source, sourceClient);
  if (expectedSourceVersion !== undefined && liveSource.version !== expectedSourceVersion)
    throw new TeamFunctionError('SOURCE_CHANGED');
  requireDriveCapability(liveSource, 'canDownload');
  // The version finalize will hold the row to is the live one bound below; a row left behind by a
  // metadata-only change (sharing by link moves the version) is brought up to it first.
  if (liveSource.version && liveSource.version !== source.driveVersion) {
    await rpcValue(service, 'service_refresh_material_revision', {
      p_material: materialId,
      p_drive_file_id: liveSource.id,
      p_drive_version: liveSource.version,
      p_checksum: liveSource.checksum
    });
  }
  const destination = await destinationWithClient({
    request,
    service,
    teamId,
    destinationFolderId: rawDestination,
    actorId,
    permission: 'process'
  });
  const destinationFolderId = destination.context.materialId;
  const names = await nameCandidates(destination.client, destination.live);
  const plan = buildUploadConflictPlan(
    {
      teamId,
      destinationFolderId,
      name: outputName,
      mimeType: tool.outputMimeType,
      sizeBytes: 0,
      // Overwrite may keep the source's own name: that "collision" is the
      // point, so it resolves as a replace of the source instead of a rename.
      // The plan's collision ids are DRIVE file ids (nameCandidates maps
      // listChildren), so the replace target is the source's live Drive id.
      conflictMode: versionOfMaterialId ? 'replace' : conflictMode.value,
      replaceMaterialId: versionOfMaterialId ? liveSource.id : null,
      versionOfMaterialId,
      idempotencyKey
    },
    names
  );
  const authority = await startProcessTakingOverOwnRun({
    start: () =>
      startOperation({
        service,
        teamId,
        actorId,
        kind: 'process',
        idempotencyKey,
        requestNonce: requestNonce(idempotencyKey),
        sourceMaterialId: materialId,
        destinationFolderId,
        reservedNameKey: plan.reservationKey,
        reservationExpiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
        bytesTotal: source.sizeBytes
      }),
    release: () =>
      rpcValue(service, 'service_release_own_process_reservation', {
        p_team: teamId,
        p_actor: actorId,
        p_source: materialId,
        p_destination: destinationFolderId,
        p_name_key: plan.reservationKey
      }),
    idempotencyKey,
    reservedNameKey: plan.reservationKey ?? null,
    trusted: trustedVariant !== undefined
  });
  await bindIntent({
    service,
    authority,
    actorId,
    expectedName: plan.name,
    mimeType: tool.outputMimeType,
    expectedSize: null,
    versionOfMaterialId,
    toolId,
    toolContractVersion
  });
  await bindSource(service, authority.operationId, actorId, liveSource);
  if (authority.reused) {
    throw new TeamFunctionError('WRONG_STATE', { retryable: false });
  }
  await transitionOperation({
    service,
    operationId: authority.operationId,
    state: 'running',
    stage: 'awaiting_agent',
    progress: 0
  });
  // Existing headroom also covers the bounded four range retries.
  const ranges = Math.ceil((liveSource.size ?? source.sizeBytes) / RANGE_REQUEST_MAX_BYTES) + 8;
  const [sourceGrant, finalizeGrant] = await Promise.all([
    operationGrant({
      service,
      purpose: 'process_input',
      operationId: authority.operationId,
      teamId,
      actorId,
      materialId,
      destinationFolderId,
      toolId,
      maxUses: Math.min(Math.max(ranges, 1), 10_000),
      ttlSeconds: OPERATION_GRANT_TTL_SECONDS
    }),
    operationGrant({
      service,
      purpose: 'finalize',
      operationId: authority.operationId,
      teamId,
      actorId,
      materialId,
      destinationFolderId,
      toolId,
      // One upload start and up to three idempotent finalize requests.
      maxUses: 4,
      ttlSeconds: OPERATION_GRANT_TTL_SECONDS
    })
  ]);
  return {
    operationId: authority.operationId,
    state: 'running',
    sourceGrant,
    finalizeGrant,
    agentContractVersion: 1
  };
}

async function sha256(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
}

function byteaHex(value: Uint8Array): string {
  return `\\x${[...value].map(byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

async function consumeOperationGrant(service: RpcClient, ticket: unknown, purpose: 'finalize') {
  if (typeof ticket !== 'string' || ticket.length < 32 || ticket.length > 2048) {
    throw new TeamFunctionError('PERMISSION_DENIED', { retryable: false });
  }
  const grant = consumedGrant(
    await rpcValue(service, 'consume_team_transfer_grant', {
      p_token_hash: byteaHex(await sha256(ticket)),
      p_purpose: purpose
    })
  );
  if (!grant) throw new TeamFunctionError('PERMISSION_DENIED', { retryable: false });
  return grant;
}

async function handleProcessOutputQuiesced(
  request: Request,
  body: Record<string, unknown>,
  service: RpcClient
) {
  const operationId = requireUuid(body.operationId);
  if (typeof body.ticket !== 'string' || body.ticket.length < 32 || body.ticket.length > 2048)
    throw new TeamFunctionError('PERMISSION_DENIED', { retryable: false });
  const tokenHash = byteaHex(await sha256(body.ticket));
  const acknowledged = await rpcValue(service, 'service_ack_launch_upload_quiescence', {
    p_operation: operationId,
    p_token_hash: tokenHash
  });
  if (acknowledged === true) return { acknowledged: true };
  // A catalog variant: its uploader has settled without a confirmed result.
  // Reconcile it now (the generated Drive id tells), not after silence.
  const requested = await rpcValue(service, 'service_request_process_upload_reconcile', {
    p_operation: operationId,
    p_token_hash: tokenHash
  });
  if (requested !== true) throw new TeamFunctionError('WRONG_STATE', { retryable: false });
  const outcome = await reconcileUncertainProcessUploads(
    service,
    credentialId => driveClient(service, credentialId, request),
    { operationId, limit: 1 }
  ).catch(() => []);
  return { acknowledged: true, reconciled: outcome[0] ?? 'waiting' };
}

async function handleProcessOutputStart(
  request: Request,
  body: Record<string, unknown>,
  service: RpcClient
) {
  const operationId = requireUuid(body.operationId);
  const sizeBytes = safeInteger(body.sizeBytes);
  if (sizeBytes === null) throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  const grant = await consumeOperationGrant(service, body.ticket, 'finalize');
  // A null destination is the connected space root, not a missing permission.
  // The operation below binds the grant to that destination, and resolving it
  // rechecks the actor's process permission and the live Drive capabilities.
  if (grant.operationId !== operationId || !grant.toolId) {
    throw new TeamFunctionError('PERMISSION_DENIED', { retryable: false });
  }
  const operation = await getOperation(service, operationId, grant.actorId);
  if (operation.toolId === 'translation')
    throw new TeamFunctionError('FEATURE_RETIRED', { retryable: false });
  // 057: the output of a run in an R2 space never goes to Drive. A contract-2 agent is told to
  // update before anything is prepared; the check always throws for an R2 space.
  if ((await spaceStorageBackendOf(service, operation.teamId, grant.actorId)) === 'r2')
    requireProcessUploadProducer(body, 'r2');
  if (
    operation.kind !== 'process' ||
    operation.state !== 'running' ||
    operation.destinationFolderId !== grant.destinationFolderId ||
    operation.toolId !== grant.toolId ||
    !operation.expectedName ||
    !operation.mimeType
  ) {
    throw new TeamFunctionError('WRONG_STATE', { retryable: false });
  }
  const destination = await destinationWithClient({
    request,
    service,
    teamId: operation.teamId,
    destinationFolderId: grant.destinationFolderId,
    actorId: grant.actorId,
    permission: 'process'
  });
  // 013 (B4): an overwrite run uploads onto the source file itself — the PATCH
  // keeps (or renames to) the expected name, and the finalize's
  // on-conflict-by-drive-file-id update refreshes the same material row, so
  // companions stay attached and the modified date moves.
  const launchRestitch =
    operation.toolId === 'restitch' &&
    (await rpcValue(service, 'service_is_launch_restitch_process', {
      p_operation: operationId,
      p_actor: grant.actorId
    })) === true;
  if (launchRestitch && operation.versionOfMaterialId)
    throw new TeamFunctionError('WRONG_STATE', { retryable: false });
  const protectedNewOutput = !launchRestitch && !operation.versionOfMaterialId;
  const producerChecksum = protectedNewOutput ? requireProcessUploadProducer(body) : null;
  let overwriteTarget: DriveFileMetadata | null = null;
  if (operation.versionOfMaterialId) {
    const context = await loadContext({
      service,
      teamId: operation.teamId,
      materialId: operation.versionOfMaterialId,
      actorId: grant.actorId,
      permission: 'process'
    });
    const client = await driveClient(service, context.credentialId, request);
    overwriteTarget = await proveContext(context, client);
  }
  if (launchRestitch) {
    await rpcValue(service, 'service_prepare_launch_process_upload', {
      p_operation: operationId,
      p_actor: grant.actorId
    });
  }
  await rpcValue(service, 'service_set_team_operation_intent', {
    p_operation: operationId,
    p_actor: grant.actorId,
    p_expected_name: operation.expectedName,
    p_mime_type: operation.mimeType,
    p_expected_size: sizeBytes,
    p_replace_material: null,
    p_version_of_material: operation.versionOfMaterialId,
    p_tool: operation.toolId,
    p_tool_contract_version: operation.toolContractVersion
  });
  if (launchRestitch) {
    // This durable transition must commit before any provider request.
    await rpcValue(service, 'service_start_launch_process_upload', {
      p_operation: operationId,
      p_actor: grant.actorId
    });
  }
  const session = protectedNewOutput
    ? await startOwnedProcessUpload({
        rpc: (name, args) => rpcValue(service, name, args),
        client: destination.client,
        operationId,
        actorId: grant.actorId,
        teamId: operation.teamId,
        connectionId: destination.context.connectionId,
        rootId: destination.context.rootFolderId,
        parentId: destination.live.id,
        name: operation.expectedName,
        mimeType: operation.mimeType,
        sizeBytes,
        checksum: producerChecksum!
      })
    : await destination.client.startResumableUpload({
        name: operation.expectedName,
        mimeType: operation.mimeType,
        sizeBytes,
        parentId: destination.live.id,
        existingFileId: overwriteTarget?.id ?? null,
        ...(launchRestitch
          ? { appProperties: { 'soty.launch.restitch.operation': operationId } }
          : {})
      });
  await transitionOperation({
    service,
    operationId,
    state: 'running',
    stage: 'uploading',
    progress: 75
  });
  return {
    operationId,
    sessionUri: session.sessionUri,
    expiresAt: session.expiresAt,
    ...('providerFileId' in session ? { providerFileId: session.providerFileId } : {}),
    chunkMultiple: UPLOAD_CHUNK_MULTIPLE_BYTES
  };
}

async function handleProcessOutputFinalize(
  request: Request,
  body: Record<string, unknown>,
  service: RpcClient
) {
  const operationId = requireUuid(body.operationId);
  const grant = await consumeOperationGrant(service, body.ticket, 'finalize');
  if (grant.operationId !== operationId) {
    throw new TeamFunctionError('PERMISSION_DENIED', { retryable: false });
  }
  // 012 (T004): the agent reports the source's decoded-audio fingerprint with a transcription.
  // Only this agent-ticketed path may carry it; a malformed one is dropped, never trusted.
  const audioFingerprint =
    typeof body.audioFingerprint === 'string' && /^[a-f0-9]{64}$/u.test(body.audioFingerprint)
      ? body.audioFingerprint
      : undefined;
  const finalized = await finalizeProcessOutput(
    () =>
      handleUploadFinalize(
        request,
        operationId,
        {
          driveFileId: body.driveFileId,
          idempotencyKey: `agent:${operationId}`,
          ...(audioFingerprint ? { audioFingerprint } : {})
        },
        service,
        grant.actorId
      ),
    () =>
      transitionOperation({
        service,
        operationId,
        state: 'failed',
        stage: 'failed',
        errorCode: 'SOURCE_CHANGED',
        retryable: false
      })
  );
  // 071: a re-stitch that had to read its source (a catalog round, a launch) reports what it
  // found, as a manual delivery stores it from the page. The database keeps it only for the
  // operation's own source at the Drive version the agent read; anything else is ignored.
  // Storing it is an optimisation for the next re-stitch, never a reason to fail this one.
  if (isRecord(body.restitchPrep) && isRecord(finalized) && finalized.state === 'succeeded') {
    await rpcValue(service, 'service_record_material_restitch_prep', {
      p_operation: operationId,
      p_prep: body.restitchPrep
    }).catch(() => undefined);
  }
  return finalized;
}

function parseRelayRange(value: string | null, expectedTotal: number) {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/u.exec(value ?? '');
  if (!match) throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = Number(match[3]);
  const length = end - start + 1;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    total !== expectedTotal ||
    start < 0 ||
    end < start ||
    end >= total ||
    start % UPLOAD_CHUNK_MULTIPLE_BYTES !== 0 ||
    length > RANGE_REQUEST_MAX_BYTES ||
    (end + 1 < total && length % UPLOAD_CHUNK_MULTIPLE_BYTES !== 0)
  ) {
    throw new TeamFunctionError(length > RANGE_REQUEST_MAX_BYTES ? 'TOO_LARGE' : 'INVALID_INPUT', {
      retryable: false
    });
  }
  return { start, end, total, length };
}

function boundedRequestBody(
  body: ReadableStream<Uint8Array> | null,
  expectedBytes: number
): ReadableStream<Uint8Array> {
  if (!body) throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  let received = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        received += chunk.byteLength;
        if (received > expectedBytes) {
          throw new TeamFunctionError('TOO_LARGE', { retryable: false });
        }
        controller.enqueue(chunk);
      },
      flush() {
        if (received !== expectedBytes) {
          throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
        }
      }
    })
  );
}

async function handleRelay(
  request: Request,
  operationId: string,
  service: RpcClient,
  actorId: string
) {
  const operation = await getOperation(service, operationId, actorId);
  // A null destination is the space root, which is not a material — refusing it
  // here would have made the relay the one place a root upload could not go.
  if (
    !['upload', 'new_version'].includes(operation.kind) ||
    operation.state !== 'running' ||
    operation.expectedSize === null
  ) {
    throw new TeamFunctionError('WRONG_STATE', { retryable: false });
  }
  const sessionUri = request.headers.get('x-wishly-upload-session');
  if (!sessionUri) throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  const range = parseRelayRange(request.headers.get('content-range'), operation.expectedSize);
  /**
   * `content-length` is a forbidden header in a browser: a tab cannot set it,
   * and a gateway may stream the body without one, so demanding that it match
   * refused every upload made from the app. The range still says how many bytes
   * are expected, and `boundedRequestBody` below holds the body to exactly that
   * — so the header is checked when it is there and trusted to nothing when it
   * is not.
   */
  const declaredLength = safeInteger(request.headers.get('content-length'));
  if (declaredLength !== null && declaredLength !== range.length) {
    throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  }
  const destination = await loadDestination({
    service,
    teamId: operation.teamId,
    actorId,
    permission: 'upload',
    destination: operation.destinationFolderId
  });
  const client = await driveClient(service, destination.credentialId, request);
  await proveDestination(destination, client);
  const response = await client.relayResumableChunk({
    sessionUri,
    contentRange: request.headers.get('content-range') ?? '',
    contentLength: range.length,
    body: boundedRequestBody(request.body, range.length),
    signal: request.signal
  });
  if (response.status === 308) {
    const received = response.headers.get('range');
    return { complete: false, receivedRange: received };
  }
  const payload: unknown = await response.json().catch(() => null);
  const driveFileId = isRecord(payload) ? stringValue(payload, 'id') : null;
  if (!driveFileId) throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
  return { complete: true, driveFileId };
}

/**
 * The space's own folder on the connected drive.
 *
 * The resolution order — cached id, then the mark, then create — lives in `workspace-folder.ts`
 * so it can be proved against a stubbed drive. What is here is what surrounds it: who may ask,
 * which connection answers, and recording the result.
 */
/**
 * Resolves the space's task-drop folder and makes sure the catalogue knows it.
 *
 * Both halves matter: Drive is where the bytes go, and the catalogue row is
 * what makes it a destination an upload may name — a folder created a second
 * ago has not been indexed yet, and every upload into it would be refused as
 * NOT_FOUND until the next index pass caught up.
 */
async function handleEnsureTaskDropFolder(
  request: Request,
  body: Record<string, unknown>,
  service: RpcClient,
  actorId: string
) {
  const teamId = requireUuid(body.teamId);
  /*
   * Two shapes, one route. Without a name this resolves the space's own drop
   * folder, made once and found by its mark. With a name it makes a folder
   * *inside* the drops — which is how a dropped folder keeps being a folder:
   * a landing is a tree of files that only works whole, so flattening it into
   * the drawer would deliver something that no longer opens.
   */
  const childName = body.name === undefined ? null : requireFolderName(body.name);
  const parentMaterialId =
    body.parentMaterialId === undefined ? null : requireUuid(body.parentMaterialId);
  const root = await rootDestination({ service, teamId, actorId, permission: 'upload' });
  const client = await driveClient(service, root.credentialId, request);

  const cacheId = await ensureDriveCacheRoot(client, teamId, root.rootFolderId);
  const drops = async () => {
    const resolved = await resolveTaskDropFolder({
      teamId,
      rootFolderId: cacheId,
      workspaceRootFolderId: root.rootFolderId,
      drive: client
    });
    const folder = await moveGeneratedFolderToCache(
      client,
      resolved.folder,
      root.rootFolderId,
      cacheId
    );
    return { ...resolved, folder };
  };

  if (childName) {
    const parent = parentMaterialId
      ? await loadDestination({
          service,
          teamId,
          actorId,
          permission: 'upload',
          destination: parentMaterialId
        })
      : null;
    const parentDriveId = parent ? parent.driveFolderId : (await drops()).folder.id;
    const created = await client.createFolder({ name: childName, parentId: parentDriveId });
    const committedChild = firstRecord(
      await rpcValue(service, 'service_commit_task_drop_folder', {
        p_team: teamId,
        p_connection: root.connectionId,
        p_parent_folder_id: parentDriveId,
        p_drive_folder_id: created.id,
        p_resource_key: created.resourceKey,
        p_name: created.name
      })
    );
    const childMaterialId = committedChild ? stringValue(committedChild, 'material_id') : null;
    if (!childMaterialId) throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
    return { folderId: created.id, materialId: childMaterialId, name: created.name, created: true };
  }

  const resolved = await drops();
  const committed = firstRecord(
    await rpcValue(service, 'service_commit_task_drop_folder', {
      p_team: teamId,
      p_connection: root.connectionId,
      p_parent_folder_id: cacheId,
      p_drive_folder_id: resolved.folder.id,
      p_resource_key: resolved.folder.resourceKey,
      p_name: resolved.folder.name
    })
  );
  const materialId = committed ? stringValue(committed, 'material_id') : null;
  if (!materialId) throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
  return {
    folderId: resolved.folder.id,
    materialId,
    name: resolved.folder.name,
    created: resolved.created
  };
}

/**
 * The folder, found by its mark, told to the database: the hourly sweep retires copies in it that
 * nothing refers to any more (a catalog re-created, a create that never finished). Best effort —
 * a copy made while this fails is swept the next time the folder is resolved.
 */
async function noteRestitchedFolder(service: RpcClient, teamId: string, folderId: string) {
  await rpcValue(service, 'service_note_restitched_folder', {
    p_team: teamId,
    p_drive_folder_id: folderId
  }).catch(() => undefined);
}

/** Give catalog creation the same cache destination as the automatic updater. */
async function handleEnsureRestitchedFolder(
  request: Request,
  body: Record<string, unknown>,
  service: RpcClient,
  actorId: string
) {
  const teamId = requireUuid(body.teamId);
  const root = await rootDestination({ service, teamId, actorId, permission: 'upload' });
  const drive = await driveClient(service, root.credentialId, request);
  const cacheId = await ensureDriveCacheRoot(drive, teamId, root.rootFolderId);
  const resolved = await resolveRestitchedFolder({
    teamId,
    rootFolderId: cacheId,
    legacyRootFolderId: root.rootFolderId,
    drive
  });
  const folder = await moveGeneratedFolderToCache(
    drive,
    resolved.folder,
    root.rootFolderId,
    cacheId
  );
  await noteRestitchedFolder(service, teamId, folder.id);
  const committed = firstRecord(
    await rpcValue(service, 'service_commit_task_drop_folder', {
      p_team: teamId,
      p_connection: root.connectionId,
      p_parent_folder_id: cacheId,
      p_drive_folder_id: folder.id,
      p_resource_key: folder.resourceKey,
      p_name: folder.name
    })
  );
  const materialId = committed ? stringValue(committed, 'material_id') : null;
  if (!materialId) throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
  return { folderId: folder.id, materialId, name: folder.name, created: resolved.created };
}

async function handleEnsureUploadFolder(
  request: Request,
  body: Record<string, unknown>,
  service: RpcClient,
  actorId: string
) {
  const teamId = requireUuid(body.teamId);
  const name = requireFolderName(body.name);
  const idempotencyKey =
    body.idempotencyKey === undefined
      ? crypto.randomUUID()
      : requireIdempotency(body.idempotencyKey);
  const parentMaterialId =
    body.parentMaterialId === undefined ? null : requireUuid(body.parentMaterialId);
  const root = await rootDestination({ service, teamId, actorId, permission: 'upload' });
  const parent = parentMaterialId
    ? await loadDestination({
        service,
        teamId,
        actorId,
        permission: 'upload',
        destination: parentMaterialId
      })
    : null;
  const claim = firstRecord(
    await rpcValue(service, 'service_claim_upload_folder', {
      p_team: teamId,
      p_actor: actorId,
      p_key: idempotencyKey,
      p_parent: parentMaterialId,
      p_name: name
    })
  );
  const operationId = claim ? stringValue(claim, 'operation_id') : null;
  if (!operationId || typeof claim?.claimed !== 'boolean') {
    throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
  }
  const client = await driveClient(service, root.credentialId, request);
  const parentDriveId = parent?.driveFolderId ?? root.rootFolderId;
  const { folder, created } = await resolveUploadFolder({
    drive: client,
    name,
    parentDriveId,
    driveId: root.driveId,
    idempotencyKey,
    allowCreate: claim.claimed
  });
  const committed = firstRecord(
    await rpcValue(service, 'service_commit_task_drop_folder', {
      p_team: teamId,
      p_connection: root.connectionId,
      p_parent_folder_id: parentDriveId,
      p_drive_folder_id: folder.id,
      p_resource_key: folder.resourceKey,
      p_name: folder.name
    })
  );
  const materialId = committed ? stringValue(committed, 'material_id') : null;
  if (!materialId) throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
  await transitionOperation({
    service,
    operationId,
    state: 'succeeded',
    resultMaterialId: materialId
  });
  return { folderId: folder.id, materialId, name: folder.name, created };
}

/** A folder name as Drive will take it: one line, and not a path. */
function requireFolderName(value: unknown): string {
  if (typeof value !== 'string') throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  const name = value.normalize('NFC').trim();
  if (
    name.length < 1 ||
    name.length > 200 ||
    name.includes('/') ||
    name.includes('\\') ||
    [...name].some(character => character.charCodeAt(0) < 32)
  ) {
    throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  }
  return name;
}

async function handleEnsureWorkspaceFolder(
  request: Request,
  body: Record<string, unknown>,
  service: RpcClient,
  actorId: string
) {
  const teamId = requireUuid(body.teamId);
  // Making the space's own folder is a change to the space, not to a material — the same
  // permission that lets somebody set the defaults it exists to serve.
  const root = await rootDestination({ service, teamId, actorId, permission: 'manage_metadata' });
  const client = await driveClient(service, root.credentialId, request);
  const cached = firstRecord(
    await rpcValue(service, 'service_get_workspace_folder', { p_team: teamId })
  );
  const cacheId = await ensureDriveCacheRoot(client, teamId, root.rootFolderId);
  await consolidateGeneratedFolders(client, teamId, root.rootFolderId, cacheId);
  const resolved = await resolveWorkspaceFolder({
    teamId,
    rootFolderId: cacheId,
    connectedRootFolderId: root.rootFolderId,
    drive: client,
    cachedFolderId: cached ? stringValue(cached, 'drive_folder_id') : null
  });
  await moveGeneratedFolderToCache(
    client,
    await client.getFile(resolved.folderId),
    root.rootFolderId,
    cacheId
  );
  // Written every time, not only when it changes: `verified_at` is the record of when the id
  // was last known to be that folder.
  await rpcValue(service, 'service_commit_workspace_folder', {
    p_team: teamId,
    p_drive_folder_id: resolved.folderId,
    p_marker: resolved.marker
  });
  return { folderId: resolved.folderId, created: resolved.created, name: resolved.name };
}

/** `list_material_product_catalogs` for a worker without a signed-in caller: the same
 * filters and order, read with the service client. */
/**
 * 057: a catalog of an R2 space is the same generator over the space's storage seam
 * (catalog-space-source.ts), with the space's own video authority when it re-stitches variations
 * (T096). The member's route and the cron lane that finishes a creation in the background (T107)
 * both come here; the cron reads the live catalogs with the service client (it has no caller).
 */
async function createSpaceProductCatalog(
  request: Request,
  configured: ReturnType<typeof clients>,
  catalogRequest: ReturnType<typeof parseCreateProductCatalogRequest>,
  actorId: string,
  overrides: Partial<ProductCatalogDeps> = {}
): Promise<unknown> {
  const spaceRequest = spaceCatalogRequest(catalogRequest);
  assertSpaceCatalogRequest(spaceRequest);
  // T096: re-stitched variations are the same feature flag as on Drive.
  const variations = spaceCatalogVariations(spaceRequest);
  // T102: a link published later is registered by the link; the feed's lane writes it when due.
  const scheduled = spaceCatalogScheduled(spaceRequest);
  // T104: a Launch's creatives keep the protocol; the authority only answers the plan's clock.
  const creatives = spaceCatalogCreatives(spaceRequest);
  if (
    variations &&
    !nativeRestitchEnabled({
      enabled: Deno.env.get('SOTY_CATALOG_VIDEO_VARIANTS'),
      environment: Deno.env.get('SOTY_ENVIRONMENT'),
      oauthMode: Deno.env.get('DRIVE_OAUTH_MODE'),
      siteUrl: Deno.env.get('WISHLY_SITE_URL')
    })
  )
    throw new TeamFunctionError('RESTITCH_CLIENT_OUTDATED');
  const feeds = catalogFeedStoreFromEnv(key => Deno.env.get(key));
  if (!feeds) throw new TeamFunctionError('STORAGE_UNAVAILABLE', { retryable: true });
  const rpc = spaceCatalogRpc(configured.service, mappedRpcError);
  const binding: SpaceVariantBinding = { setId: null };
  const space = spaceCatalogDeps({
    rpc,
    feeds,
    signal: request.signal,
    log: (message, detail) => console.error(message, detail),
    ...spaceVariantBindingSeam(binding),
    publicationKey: scheduled ? spaceRequest.idempotencyKey : null,
    publishCreativeImages: spaceCreativeImagePublisher(configured.service)
  });
  const created = createDurableProductCatalog(
    {
      ...productCatalogDeps(request, configured.caller, configured.service),
      ...overrides,
      ...space,
      ...(variations || scheduled || creatives
        ? {
            initialVideoAuthority: spaceCatalogVideoAuthority({
              rpc,
              teamId: spaceRequest.teamId,
              actorId: actorId,
              sourceMaterialId: spaceRequest.videoMaterialId,
              binding
            })
          }
        : {})
    },
    catalogIntentStore(
      configured.service,
      spaceRequest.teamId,
      spaceRequest.videoMaterialId,
      actorId,
      spaceRequest.idempotencyKey
    ),
    space.fullDriveFor,
    spaceRequest,
    actorId
  );
  // As on Drive: a resume racing another pass for the same key answers its progress.
  return variations
    ? await resumeOrReadInitialCatalog(created, () =>
        readSpaceCatalogVariants(configured.service, actorId, {
          teamId: spaceRequest.teamId,
          expectedActorId: actorId,
          idempotencyKey: spaceRequest.idempotencyKey
        })
      )
    : await created;
}

/** The cron's share: it runs every minute beside the other recovery lanes. */
const QUICK_CATALOG_RECOVERY_MS = 30_000;

function runQuickCatalogRecovery(
  request: Request,
  configured: ReturnType<typeof clients>,
  attemptId?: string,
  limit?: number,
  slot?: QuickCatalogClaimSlot
) {
  return runQuickCatalogRows(
    configured.service,
    async (catalogRequest, actorId, nameForCatalog) => {
      if (
        (await spaceStorageBackendOf(configured.service, catalogRequest.teamId, actorId)) === 'r2'
      ) {
        return createSpaceProductCatalog(request, configured, catalogRequest, actorId, {
          nameForCatalog,
          readLiveCatalogs: async () => []
        });
      }
      const catalog = productCatalogDeps(request, configured.caller, configured.service);
      const initialVideoAuthority =
        catalogRequest.catalogVideoProtocolVersion === 1
          ? await createCatalogInitialVideoAuthority(
              configured.service,
              {
                teamId: catalogRequest.teamId,
                actorId,
                sourceMaterialId: catalogRequest.videoMaterialId,
                initialCatalogKey: catalogRequest.idempotencyKey,
                expectedExecutorId: catalogRequest.expectedExecutorId,
                restitchEnabled: catalogRequest.restitchEnabled
              },
              catalog.fullDriveFor
            )
          : undefined;
      return createDurableProductCatalog(
        { ...catalog, nameForCatalog, readLiveCatalogs: async () => [], initialVideoAuthority },
        catalogIntentStore(
          configured.service,
          catalogRequest.teamId,
          catalogRequest.videoMaterialId,
          actorId,
          catalogRequest.idempotencyKey
        ),
        catalog.fullDriveFor,
        catalogRequest,
        actorId
      );
    },
    attemptId,
    limit,
    quickCatalogProductsInFlight(),
    slot
  );
}

/**
 * Every due quick catalog row, in the background with the full drain budget; what is left at
 * the end goes to a fresh invocation, and a row this one has no room for to another one now
 * (perf/catalog-many, 2026-12-07). `attemptId` keeps lanes waiting for that batch's rows that
 * stopped to wait (the admission's drain); without it the drain ends when nothing is due.
 */
function drainQuickCatalogsInBackground(
  request: Request,
  configured: ReturnType<typeof clients>,
  attemptId?: string
) {
  const runtime = (
    globalThis as typeof globalThis & {
      EdgeRuntime?: { waitUntil(task: Promise<unknown>): void };
    }
  ).EdgeRuntime;
  runtime?.waitUntil(
    (async () => {
      // A request of its own: the caller hanging up must not abort the rows being made.
      const backgroundRequest = new Request(request.url, { headers: request.headers });
      const drained = await drainQuickCatalogs(
        slot => runQuickCatalogRecovery(backgroundRequest, configured, attemptId, 1, slot),
        {
          follow: attemptId !== undefined,
          lanes: quickCatalogLanes(),
          productsPerInvocation: quickCatalogProductsPerInvocation(),
          fanOut: invocations =>
            wakeQuickCatalogs(configured.service, { fanOut: true, invocations })
        }
      );
      // Out of time or past its share with rows left: a fresh request goes on with them
      // now, instead of the minute cron (next, 2026-12-05: row 7 of 8 waited ~3 min).
      if (drained.unfinished) await wakeQuickCatalogs(configured.service);
    })().catch(error => {
      console.error('[quick catalogs] drain', mapUnknownError(error).code);
    })
  );
  return Boolean(runtime?.waitUntil);
}

async function serviceReadLiveCatalogs(
  service: ReturnType<typeof clients>['service'],
  teamId: string,
  videoId: string
): Promise<ExistingCatalog[]> {
  const materials = await service
    .from('team_materials')
    .select('id,name,drive_file_id')
    .eq('team_id', teamId)
    .eq('companion_of', videoId)
    .eq('companion_kind', 'product_catalog')
    .eq('lifecycle', 'active');
  if (materials.error || !Array.isArray(materials.data))
    throw new TeamFunctionError('PROCESS_RESULT_UNCERTAIN');
  if (materials.data.length === 0) return [];
  const records = await service
    .from('team_product_catalogs')
    .select('material_id,sheet_url,source_link,product_count,variant,created_at')
    .in(
      'material_id',
      materials.data.map(row => (row as { id: string }).id)
    );
  if (records.error || !Array.isArray(records.data))
    throw new TeamFunctionError('PROCESS_RESULT_UNCERTAIN');
  const byId = new Map(
    materials.data.map(row => [(row as { id: string }).id, row as Record<string, unknown>])
  );
  return records.data
    .flatMap(raw => {
      const record = raw as Record<string, unknown>;
      const sheet = byId.get(String(record.material_id));
      const catalog = sheet ? existingCatalogFrom({ ...record, ...sheet }) : null;
      return catalog ? [catalog] : [];
    })
    .sort(
      (a, b) =>
        (a.variant ?? 0) - (b.variant ?? 0) ||
        String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? ''))
    );
}

function existingCatalogFrom(row: Record<string, unknown> | null): ExistingCatalog | null {
  if (!row) return null;
  const materialId = stringValue(row, 'id') ?? stringValue(row, 'materialId');
  const name = stringValue(row, 'name');
  const sheetUrl = stringValue(row, 'sheet_url') ?? stringValue(row, 'sheetUrl');
  const sourceLink = stringValue(row, 'source_link') ?? stringValue(row, 'sourceLink');
  const productCount = safeInteger(row.product_count ?? row.productCount);
  if (!materialId || !name || !sheetUrl || !sourceLink || productCount === null) return null;
  return {
    materialId,
    driveFileId: stringValue(row, 'drive_file_id') ?? stringValue(row, 'driveFileId'),
    name,
    sheetUrl,
    sourceLink,
    productCount,
    variant: safeInteger(row.variant) ?? undefined,
    createdAt: stringValue(row, 'created_at') ?? stringValue(row, 'createdAt')
  };
}

/** 057 T115: a bulk launch learns which of its spaces is an R2 one (launch-batch.ts). */
function launchBatchDeps(service: ReturnType<typeof clients>['service']): LaunchBatchDeps {
  return {
    readNameTemplates: launchNameTemplateReader(service),
    spaceStorage: async (teamId, actorId) =>
      (await spaceStorageBackendOf(service, teamId, actorId)) === 'r2'
  };
}

/**
 * 057 T104/T115: the catalog step of an R2 space's Launch — the same executor over the space's
 * storage seam (catalog-space-source.ts) and video authority, the space's pictures publisher, and
 * the Launch's source proven in the space by content (launch-space-source.ts). Re-stitched, its
 * variations are the space's sets admitted with the Launch (one per video): the authority reads
 * them with the Launch's frozen settings, and the link binds every one.
 */
function spaceLaunchCatalogExecution(
  request: Request,
  configured: ReturnType<typeof clients>,
  teamId: string,
  actorId: string
): Parameters<typeof executeLaunchCatalog>[0] {
  const feeds = catalogFeedStoreFromEnv(key => Deno.env.get(key));
  if (!feeds) throw new TeamFunctionError('STORAGE_UNAVAILABLE', { retryable: true });
  const rpc = spaceCatalogRpc(configured.service, mappedRpcError);
  const binding: SpaceVariantBinding = { setId: null };
  const space = spaceCatalogDeps({
    rpc,
    feeds,
    signal: request.signal,
    log: (message, detail) => console.error(message, detail),
    ...spaceVariantBindingSeam(binding),
    publishCreativeImages: spaceCreativeImagePublisher(configured.service)
  });
  return {
    service: configured.service,
    readNameTemplates: launchNameTemplateReader(configured.service),
    spaceStorage: true,
    // Launch always creates a new reserved variation, never recreates an existing catalog.
    catalog: {
      ...productCatalogDeps(request, configured.caller, configured.service),
      ...space,
      readLiveCatalogs: async () => []
    },
    driveFor: space.fullDriveFor,
    createInitialVideoAuthority: async identity =>
      spaceCatalogVideoAuthority({
        rpc,
        teamId: identity.teamId,
        actorId: identity.actorId,
        sourceMaterialId: identity.sourceMaterialId,
        binding,
        ...(identity.frozenRestitchDefaults
          ? { frozenSettings: identity.frozenRestitchDefaults }
          : {})
      }),
    proveSource: async (_config, source) => {
      const parsed = parseLaunchSources(source);
      if (!parsed) throw new TeamFunctionError('SOURCE_CHANGED');
      await proveSpaceLaunchSource(rpc, teamId, actorId, parsed);
    },
    proveCatalog: async resource => {
      await proveSpaceLaunchMaterial(rpc, { teamId, actorId, materialId: resource.materialId });
    }
  };
}

/**
 * What the product catalog handler (022) needs from this file, bound to one request. The
 * handler itself lives in `product-catalog.ts` and never touches Deno, Supabase or Drive
 * directly, which is what lets its order of refusals and its rollback be tested.
 */
async function proveLaunchSource(
  request: Request,
  service: RpcClient,
  teamId: string,
  actor: string,
  materialId: string,
  expected?: LaunchSourceSnapshot
) {
  const context = await loadContext({
    service,
    teamId,
    materialId,
    actorId: actor,
    permission: 'view'
  });
  const drive = await driveClient(service, context.credentialId, request);
  const live = await proveContext(context, drive);
  if (live.id !== context.driveFileId || (expected && expected.materialDriveFileId !== live.id))
    throw new TeamFunctionError('SOURCE_CHANGED');
  const expectedIdentity = expected ? launchMaterialIdentity(expected) : null;
  const sameExpectedContent =
    expected !== undefined &&
    expectedIdentity !== null &&
    expectedIdentity ===
      launchMaterialIdentity({
        ...expected,
        materialDriveFileId: live.id,
        materialVersion: live.version,
        materialChecksum: live.checksum
      });
  if (live.version !== context.driveVersion || live.checksum !== context.checksum) {
    if (live.version)
      await rpcValue(service, 'service_refresh_material_revision', {
        p_material: materialId,
        p_drive_file_id: live.id,
        p_drive_version: live.version,
        p_checksum: live.checksum
      });
    if (expected && !sameExpectedContent) throw new TeamFunctionError('SOURCE_CHANGED');
  }
  if (expected && !sameExpectedContent) throw new TeamFunctionError('SOURCE_CHANGED');
  return live;
}

/** The targeted catalog cell writer for this stack (see targetedCatalogWriterEnabled). */
function catalogWriterEnabled(): boolean {
  return targetedCatalogWriterEnabled({
    enabled: Deno.env.get('CATALOG_NATIVE_SHEETS_BETA'),
    variants: Deno.env.get('SOTY_CATALOG_VIDEO_VARIANTS'),
    environment: Deno.env.get('SOTY_ENVIRONMENT'),
    oauthMode: Deno.env.get('DRIVE_OAUTH_MODE'),
    siteUrl: Deno.env.get('WISHLY_SITE_URL')
  });
}

/** One promise per key while it holds; a refusal is forgotten so the next caller retries. */
function memoizedByKey<T>(create: (key: string) => Promise<T>) {
  const known = new Map<string, Promise<T>>();
  return {
    get(key: string): Promise<T> {
      let value = known.get(key);
      if (!value) {
        value = create(key);
        known.set(key, value);
        value.catch(() => {
          if (known.get(key) === value) known.delete(key);
        });
      }
      return value;
    }
  };
}

function productCatalogDeps(request: Request, caller: RpcClient, service: RpcClient) {
  const contexts = new Map<string, MaterialOperationContext>();
  let destinationClient: GoogleDriveClient | null = null;
  const { driveFor: fullDriveFor, ancestorFor } = catalogDriveScope(credentialId =>
    driveClient(service, credentialId, request)
  );
  const imageRpc = (name: string, params: Record<string, unknown>) =>
    rpcValue(service, name, params);
  const creativeImageTokens = memoizedByKey(credential =>
    driveAccessToken(service, credential, request)
  );
  const creativeImageDrives = memoizedByKey(credential =>
    driveClient(service, credential, request)
  );
  const deps: ProductCatalogDeps = {
    nativeSpreadsheet: betaNativeCatalogSheets({
      enabled: Deno.env.get('CATALOG_NATIVE_SHEETS_BETA'),
      oauthMode: Deno.env.get('DRIVE_OAUTH_MODE'),
      siteUrl: Deno.env.get('WISHLY_SITE_URL'),
      requestOrigin: request.headers.get('origin')
    }),
    validateImageUses: async (team, attempt) => {
      await imageRpc('service_catalog_image_validate_uses_v3', {
        p_team: team,
        p_attempt: attempt
      });
    },
    assertImageContract: (team, version) => assertCatalogImageContract(imageRpc, team, version),
    // 050: the option on a create request needs the feature available and the catalog
    // settings permission; creation itself needs only `edit` on the video (R19).
    assertVideoR2Option: async (team, actor) => {
      const value = await rpcValue(service, 'service_catalog_video_r2_availability', {
        p_actor: actor,
        p_team: team
      });
      if (!isRecord(value) || value.canManage !== true)
        throw new TeamFunctionError('PERMISSION_DENIED', { retryable: false });
      if (value.available !== true)
        throw new TeamFunctionError(
          value.reason === 'VIDEO_R2_POLICY_PENDING'
            ? 'VIDEO_R2_POLICY_PENDING'
            : 'VIDEO_R2_DISABLED',
          { retryable: false }
        );
    },
    applyVideoR2Option: async ({ teamId: _team, actorId, catalogMaterialId, queueCopy }) => {
      await rpcValue(service, 'service_catalog_video_r2_apply_create_option', {
        p_actor: actorId,
        p_catalog: catalogMaterialId,
        p_enabled: true
      });
      // A published catalog's videos are copied by the publication that writes them.
      if (!queueCopy) return;
      // Queue the first copy from the indexed source row; the next update flips the link.
      await rpcValue(service, 'service_catalog_video_r2_resolve_current', {
        p_catalog: catalogMaterialId,
        p_source_material: null
      }).catch(() => undefined);
      await rpcValue(service, 'service_catalog_video_r2_kick', { p_route: 'claim' }).catch(
        () => undefined
      );
    },
    // 062: a Launch's image creatives — R2 `c1/` or Drive's own link, verified anonymously.
    publishCreativeImages: createCreativeImagePublisher({
      service,
      r2: creativeImageR2(),
      readMaterial: createCatalogImageDriveSources({
        context: async (team, actor, material) => {
          const raw = await rpcValue(service, 'service_get_material_operation_context', {
            p_team: team,
            p_actor: actor,
            p_material: material,
            p_permission: 'download',
            p_allow_trashed: false
          });
          return catalogImageObject(Array.isArray(raw) ? raw[0] : raw);
        },
        // One token and one client per credential for this pass, not three per image: the
        // images of a Launch share one space's credential and now run side by side.
        token: credential => creativeImageTokens.get(credential),
        drive: credential => creativeImageDrives.get(credential)
      }).readMaterial
    }),
    confirmCreativeImageUses: async (catalog, images) => {
      await rpcValue(service, 'service_confirm_launch_creative_image_uses', {
        p_catalog: catalog,
        p_images: images
      });
    },
    bindGlobalImageCatalog: async (team, intent, material) => {
      await imageRpc('service_catalog_global_bind_existing', {
        p_team: team,
        p_intent: intent,
        p_material: material
      });
    },
    finalizeImageUses: async (team, attempt, delivered) => {
      await imageRpc('service_catalog_image_finalize_uses_v3', {
        p_team: team,
        p_attempt: attempt,
        p_delivered: delivered
      });
    },
    async loadVideo({ teamId, videoId, actorId, permission }) {
      const context = await loadContext({
        service,
        teamId,
        materialId: videoId,
        actorId,
        permission
      });
      contexts.set(context.id, context);
      return {
        id: context.id,
        name: context.name,
        category: context.category,
        driveFileId: context.driveFileId,
        resourceKey: context.resourceKey,
        parentFolderId: context.parentFolderId,
        credentialId: context.credentialId
      };
    },
    async resolveRestitchedVideo({ teamId, videoId, actorId, operationId }) {
      const operation = firstRecord(
        await rpcValue(service, 'service_get_team_operation', {
          p_operation: operationId,
          p_actor: actorId
        })
      );
      if (
        !operation ||
        stringValue(operation, 'team_id') !== teamId ||
        stringValue(operation, 'source_material_id') !== videoId ||
        stringValue(operation, 'kind') !== 'process' ||
        stringValue(operation, 'tool_id') !== 'restitch' ||
        stringValue(operation, 'state') !== 'succeeded'
      ) {
        throw new TeamFunctionError('WRONG_STATE', { retryable: false });
      }
      const copyId = stringValue(operation, 'result_material_id');
      if (!copyId) throw new TeamFunctionError('WRONG_STATE', { retryable: false });
      return deps.loadVideo({ teamId, videoId: copyId, actorId, permission: 'view' });
    },
    async readSettings(teamId) {
      const row = firstRecord(
        await rpcValue(service, 'service_get_team_product_catalog_settings', { p_team: teamId })
      );
      if (!row) return null;
      const price = safeInteger(row.price);
      const priceMin = safeInteger(row.price_min) ?? price;
      const priceMax = safeInteger(row.price_max) ?? price;
      if (priceMin === null || priceMax === null) return null;
      return {
        title: stringValue(row, 'title'),
        description: stringValue(row, 'description'),
        imageLink: stringValue(row, 'image_link'),
        priceMin,
        priceMax
      };
    },
    async drawTexts(teamId, count) {
      const rows = await rpcValue(service, 'service_draw_product_catalog_texts', {
        p_team: teamId,
        p_count: count
      });
      return (Array.isArray(rows) ? rows : []).flatMap(row => {
        const record = isRecord(row) ? row : null;
        const title = record ? stringValue(record, 'title') : null;
        const description = record ? stringValue(record, 'description') : null;
        return title && description ? [{ title, description }] : [];
      });
    },
    async drawImages(teamId, count, options) {
      return drawCatalogImagePool(imageRpc, teamId, count, options);
    },
    async readLiveCatalogs(teamId, videoId) {
      const rows = await rpcValue(caller, 'list_material_product_catalogs', {
        p_team: teamId,
        p_video: videoId
      });
      return (Array.isArray(rows) ? rows : []).flatMap(row => {
        const catalog = existingCatalogFrom(isRecord(row) ? row : null);
        return catalog ? [catalog] : [];
      });
    },
    async nextVariant(teamId, videoId) {
      const value = safeInteger(
        await rpcValue(service, 'service_next_product_catalog_variant', {
          p_team: teamId,
          p_video: videoId
        })
      );
      if (value === null || value < 1) {
        throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
      }
      return value;
    },
    driveFor: fullDriveFor,
    async proveVideo(video, drive) {
      const context = contexts.get(video.id);
      if (!context) throw new TeamFunctionError('NOT_FOUND', { retryable: false });
      return proveContext(
        context,
        drive as GoogleDriveClient,
        false,
        ancestorFor(video.credentialId)
      );
    },
    async destination({ teamId, actorId, folderId }) {
      const found = await destinationWithClient({
        request,
        service,
        teamId,
        destinationFolderId: folderId,
        actorId,
        permission: 'upload',
        clientFor: fullDriveFor,
        ancestorFor
      });
      destinationClient = found.client;
      return { materialId: found.context.materialId, live: found.live };
    },
    async planName({
      teamId,
      destinationMaterialId,
      live,
      name,
      idempotencyKey,
      replacingDriveFileId
    }) {
      if (!destinationClient) throw new TeamFunctionError('WRONG_STATE', { retryable: false });
      // Drive ids, despite the field's name: a re-create keeps the name of the sheet it retires.
      const names = (
        await nameCandidates(destinationClient, live, 10, catalogConflictSearchPrefix(name))
      ).filter(candidate => candidate.materialId !== replacingDriveFileId);
      const plan = buildUploadConflictPlan(
        {
          teamId,
          destinationFolderId: destinationMaterialId,
          name: displayDriveName(name),
          mimeType: SPREADSHEET_MIME_TYPE,
          sizeBytes: 0,
          conflictMode: 'keep_both',
          replaceMaterialId: null,
          versionOfMaterialId: null,
          idempotencyKey
        },
        names
      );
      return { name: plan.name, reservationKey: plan.reservationKey };
    },
    startOperation({
      teamId,
      actorId,
      idempotencyKey,
      videoId,
      destinationMaterialId,
      reservationKey
    }) {
      return startSimpleOperation({
        service,
        teamId,
        actorId,
        kind: 'upload',
        idempotencyKey,
        sourceMaterialId: videoId,
        destinationFolderId: destinationMaterialId,
        reservedNameKey: reservationKey,
        bytesTotal: null
      });
    },
    bindIntent({ authority, actorId, name, sizeBytes }) {
      return bindIntent({
        service,
        authority,
        actorId,
        expectedName: name,
        mimeType: SPREADSHEET_MIME_TYPE,
        expectedSize: sizeBytes
      });
    },
    markRunning(operationId) {
      return transitionOperation({
        service,
        operationId,
        state: 'running',
        stage: 'preparing',
        progress: 0
      });
    },
    async failOperation(operationId, cause) {
      const mapped = mapUnknownError(cause);
      await rpcValue(service, 'service_transition_team_operation', {
        p_operation: operationId,
        p_state: 'failed',
        p_stage: 'failed',
        p_progress: 100,
        p_result_material: null,
        p_error_code: mapped.code,
        p_retryable: mapped.retryable
      }).catch(() => undefined);
    },
    async finalize({ operationId, actorId, metadata }) {
      const committed = await rpcValue(service, 'service_finalize_uploaded_material', {
        p_operation: operationId,
        p_actor: actorId,
        p_drive: driveResult(metadata)
      });
      const materialId = isRecord(committed) ? stringValue(committed, 'materialId') : null;
      if (!materialId) throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
      return { materialId };
    },
    async link({ teamId, videoId, companionId, replaces, record }) {
      const value = await rpcValue(
        service,
        typeof record.restitchOperationId === 'string'
          ? 'service_link_restitched_product_catalog_companion'
          : 'service_link_product_catalog_companion',
        {
          p_team: teamId,
          p_video: videoId,
          p_companion: companionId,
          p_replaces: replaces,
          p_record: record
        }
      );
      if (!isRecord(value)) throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
      if (value.linked === true) {
        const retired = Array.isArray(value.retired) ? value.retired : [];
        return {
          linked: true,
          variant: safeInteger(value.variant) ?? undefined,
          retired: retired.flatMap(entry => {
            if (!isRecord(entry)) return [];
            const driveFileId = stringValue(entry, 'driveFileId');
            return driveFileId
              ? [{ driveFileId, resourceKey: stringValue(entry, 'resourceKey') }]
              : [];
          })
        } satisfies CatalogLinkOutcome;
      }
      if (value.reason === 'EXISTS') {
        return {
          linked: false,
          reason: 'EXISTS',
          existing: existingCatalogFrom(isRecord(value.existing) ? value.existing : null)
        } satisfies CatalogLinkOutcome;
      }
      return { linked: false, reason: 'NOT_ELIGIBLE' } satisfies CatalogLinkOutcome;
    },
    log(message, detail) {
      console.error(message, detail);
    }
  };
  return { ...deps, fullDriveFor };
}

function updaterRestitchDeps(request: Request, service: RpcClient): UpdaterRestitchDeps {
  return {
    rpc: async (name, parameters) => {
      const credential = request.headers.get('x-team-recovery-credential');
      if (name === 'service_claim_restitch_job' && credential) {
        return rpcValue(service, 'service_recovery_claim_restitch', {
          ...parameters,
          p_hash: await recoveryTokenHash(credential)
        });
      }
      return rpcValue(service, name, parameters);
    },
    restitchedFolder: async (teamId, actorId) => {
      // A Drive folder must also be registered as a material before process-start can resolve it.
      const folder = await handleEnsureRestitchedFolder(request, { teamId }, service, actorId);
      return folder.folderId;
    },
    startProcess: async (actorId, body) => {
      const started = await handleProcessStart(request, body, service, actorId);
      return {
        operationId: started.operationId,
        sourceGrant: started.sourceGrant,
        finalizeGrant: started.finalizeGrant
      };
    },
    abandonOperation: async operationId => {
      // An operation that already finished refuses the transition; its name is released anyway.
      await transitionOperation({
        service,
        operationId,
        state: 'failed',
        stage: 'failed',
        errorCode: 'LEASE_EXPIRED'
      }).catch(() => undefined);
      await releaseNameReservation(service, operationId);
    },
    screenGrant: async (teamId, actorId, materialId) => {
      // The claimer's own download right, checked in SQL; then the same grant a video travels on.
      const rows = await rpcValue(service, 'service_restitch_screen_context', {
        p_team: teamId,
        p_actor: actorId,
        p_material: materialId
      });
      const context = Array.isArray(rows) && isRecord(rows[0]) ? rows[0] : null;
      const size = typeof context?.size_bytes === 'number' ? context.size_bytes : null;
      if (!context || size === null || size <= 0) {
        throw new TeamFunctionError('NOT_FOUND', { retryable: false });
      }
      const ticket = randomTicket();
      const expiresAt = new Date(Date.now() + 20 * 60 * 1000).toISOString();
      const maxUses = Math.min(Math.max(Math.ceil(size / RANGE_REQUEST_MAX_BYTES) + 4, 1), 10_000);
      await rpcValue(service, 'issue_team_transfer_grant', {
        p_token_hash: byteaHex(await sha256(ticket)),
        p_operation: null,
        p_team: teamId,
        p_actor: actorId,
        p_purpose: 'download_range',
        p_material: materialId,
        p_destination: null,
        p_tool: 'download:agent',
        p_max_range_bytes: RANGE_REQUEST_MAX_BYTES,
        p_expires_at: expiresAt,
        p_max_uses: maxUses
      });
      return {
        transferUrl: rangeEndpoint(request),
        grant: {
          ticket,
          purpose: 'download_range',
          expiresAt,
          maxRangeBytes: RANGE_REQUEST_MAX_BYTES,
          maxUses
        }
      };
    },
    hashHex: async value => byteaHex(await sha256(value)),
    randomToken: () => {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      return btoa(String.fromCharCode(...bytes))
        .replaceAll('+', '-')
        .replaceAll('/', '_')
        .replace(/=+$/u, '');
    },
    log: (message, detail) => console.error(message, detail)
  };
}

function routePath(url: URL) {
  const marker = '/drive-ops';
  const index = url.pathname.lastIndexOf(marker);
  return index < 0 ? '/' : url.pathname.slice(index + marker.length) || '/';
}

const noteBuild = restitchChoiceBuildNote('drive-ops');

Deno.serve(async request => {
  const preflight = corsPreflight(request);
  if (preflight) return preflight;
  const browserCors = corsHeadersForRequest(request);
  if (request.headers.has('origin') && !browserCors) return new Response(null, { status: 403 });
  const cors = browserCors ?? {};
  let path = '';

  try {
    const url = new URL(request.url);
    path = routePath(url);
    const configured = clients(request);
    if (request.method !== 'POST') {
      throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
    }
    void noteBuild((name, parameters) => rpcValue(configured.service, name, parameters));

    const foregroundRoute = /^\/catalog-video\/foreground\/([a-z_]+)$/u.exec(path);
    if (foregroundRoute) {
      if (
        !nativeRestitchEnabled({
          enabled: Deno.env.get('SOTY_CATALOG_VIDEO_VARIANTS'),
          environment: Deno.env.get('SOTY_ENVIRONMENT'),
          oauthMode: Deno.env.get('DRIVE_OAUTH_MODE'),
          siteUrl: Deno.env.get('WISHLY_SITE_URL')
        })
      )
        throw new TeamFunctionError('AUTH_REQUIRED');
      const parsed = await parseJsonBody(request);
      if (!parsed.ok) throw new TeamFunctionError('INVALID_INPUT');
      let value: unknown;
      try {
        value = await handleCatalogVideoForeground(
          configured.service,
          Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
          request,
          foregroundRoute[1]!,
          parsed.value,
          (native, child) =>
            admitCatalogVideoVariant(
              configured.service,
              {
                ...native,
                index: child.index,
                requestId: child.requestId
              },
              {
                restitchedFolder: async (teamId, actorId) =>
                  (
                    await handleEnsureRestitchedFolder(
                      request,
                      { teamId },
                      configured.service,
                      actorId
                    )
                  ).folderId,
                startProcess: async (actorId, body) => {
                  if (typeof body.expectedSourceVersion !== 'string')
                    throw new TeamFunctionError('INVALID_INPUT');
                  const started = await handleProcessStart(
                    request,
                    body,
                    configured.service,
                    actorId,
                    { sourceVersion: body.expectedSourceVersion }
                  );
                  return { operationId: started.operationId };
                },
                liveSource: (teamId, actorId, materialId) =>
                  liveSourceFor(request, configured.service, teamId, actorId, materialId)
              }
            )
        );
      } catch (error) {
        // Which step refused and with what code: the agent only ever sees the code.
        logCatalogVideoRefusal('foreground_' + foregroundRoute[1]!, null, error, {
          setId: parsed.value.setId
        });
        throw error;
      }
      return successResponse(value, cors);
    }

    if (
      path.startsWith('/restitch/control/') ||
      path.startsWith('/restitch/selection/') ||
      path === '/restitch/manual/accept' ||
      path === '/restitch/manual/read'
    ) {
      if (
        !nativeRestitchEnabled({
          enabled: Deno.env.get('SOTY_NATIVE_RESTITCH_CONTROL'),
          environment: Deno.env.get('SOTY_ENVIRONMENT'),
          oauthMode: Deno.env.get('DRIVE_OAUTH_MODE'),
          siteUrl: Deno.env.get('WISHLY_SITE_URL')
        })
      )
        throw new TeamFunctionError('RESTITCH_CLIENT_OUTDATED');
      const parsed = await parseJsonBody(request);
      if (!parsed.ok) throw new TeamFunctionError('INVALID_INPUT');
      const secret = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
      if (path === '/restitch/manual/accept' || path === '/restitch/manual/read') {
        if (parsed.value.protocolVersion !== 1)
          throw new TeamFunctionError('RESTITCH_CLIENT_OUTDATED');
        const { userId } = await authorizeRestitchNativeEnrollment(
          request,
          configured.service as unknown as CallerAuthClient
        );
        return successResponse(
          await (path.endsWith('/read') ? readManualRestitchRoot : acceptManualRestitchRoot)(
            configured.service,
            {
              teamId: parsed.value.teamId as string,
              actorId: userId,
              sourceMaterialId: parsed.value.sourceMaterialId as string,
              idempotencyKey: parsed.value.idempotencyKey as string,
              clientOperationId: parsed.value.clientOperationId as string
            }
          ),
          cors
        );
      }
      if (path.startsWith('/restitch/control/'))
        return successResponse(
          await handleRestitchNativeControl(
            request,
            path.slice('/restitch/control/'.length),
            parsed.value,
            {
              service: configured.service,
              secret,
              user: r =>
                authorizeRestitchNativeEnrollment(
                  r,
                  configured.service as unknown as CallerAuthClient
                )
            }
          ),
          cors
        );
      return successResponse(
        await handleRestitchNativeSelection(
          request,
          path.slice('/restitch/selection/'.length),
          parsed.value,
          { service: configured.service, secret }
        ),
        cors
      );
    }
    if (path === '/quick-catalogs/drain') {
      // 20261230310000: a hand-off or a fan-out of quick catalogs wakes only this, not the
      // whole recovery route. It answers at once; the rows are made in the background.
      await requireNamedWorkerSecret(request);
      return successResponse(
        { draining: drainQuickCatalogsInBackground(request, configured) },
        cors
      );
    }
    if (path === '/launches/recover') {
      await requireNamedWorkerSecret(request);
      // perf/catalog-many (2026-12-07): the three groups below share nothing but the database,
      // so they run at once. Before, they ran one after another: a quick catalog woken by its
      // copy waited behind every Launch catalog and creation of the pass, and the quick drain
      // got what was left of the clock.
      const launchLane = (async () => {
        const batchOther = await recoverLaunchBatchOther(
          configured.service,
          async (teamId, actorId, config, sources) => {
            // 057 T115: an R2 space's source is proven in the space by content, every creative.
            if ((await spaceStorageBackendOf(configured.service, teamId, actorId)) === 'r2')
              await proveSpaceLaunchSource(
                (name, parameters) => rpcValue(configured.service, name, parameters),
                teamId,
                actorId,
                sources
              );
            else
              await proveLaunchSource(
                request,
                configured.service,
                teamId,
                actorId,
                config.materialId,
                sources
              );
          },
          launchBatchDeps(configured.service)
        ).catch(error => ({ pending: true, errorCode: launchFailure(error).code }));
        const recovered = await runLaunchCatalogRecovery(
          configured.service,
          async (teamId, generationId, actorId) => {
            // 057 T104: an R2 space's Launch runs over the space's seam; a Drive one as before.
            if ((await spaceStorageBackendOf(configured.service, teamId, actorId)) === 'r2')
              return executeLaunchCatalog(
                spaceLaunchCatalogExecution(request, configured, teamId, actorId),
                teamId,
                generationId,
                actorId
              );
            const catalog = productCatalogDeps(request, configured.caller, configured.service);
            // Launch always creates a new reserved variation, never recreates an existing catalog.
            return executeLaunchCatalog(
              {
                service: configured.service,
                readNameTemplates: launchNameTemplateReader(configured.service),
                catalog: { ...catalog, readLiveCatalogs: async () => [] },
                readCatalogVideoFailure: scope =>
                  readCatalogVideoFailure(configured.service, scope, async ids => {
                    const result = await configured.service
                      .from('team_operations')
                      .select(
                        'id,team_id,actor_id,kind,state,source_material_id,idempotency_key,error_code'
                      )
                      .in('id', [...ids])
                      .eq('team_id', scope.teamId)
                      .eq('actor_id', scope.actorId)
                      .eq('source_material_id', scope.sourceMaterialId)
                      .eq('kind', 'process')
                      .eq('state', 'failed')
                      .limit(8);
                    if (result.error) return null;
                    return result.data;
                  }),
                driveFor: catalog.fullDriveFor,
                createInitialVideoAuthority: identity =>
                  createCatalogInitialVideoAuthority(
                    configured.service,
                    { ...identity, targetedWriterEnabled: catalogWriterEnabled() },
                    catalog.fullDriveFor
                  ),
                proveSource: async (config, source) => {
                  const parsed = parseLaunchSources(source);
                  if (!parsed) throw new TeamFunctionError('SOURCE_CHANGED');
                  await proveLaunchSource(
                    request,
                    configured.service,
                    teamId,
                    actorId,
                    config.materialId,
                    parsed
                  );
                },
                proveCatalog: async resource => {
                  await proveLaunchSource(
                    request,
                    configured.service,
                    teamId,
                    actorId,
                    resource.materialId
                  );
                }
              },
              teamId,
              generationId,
              actorId
            );
          },
          {
            lanes: launchCatalogLanes(),
            stopping: workerShutdownAnnounced,
            // A backlog larger than this pass's lanes gets a second pass beside it now.
            fanOut: () => wakeLaunchRecovery(configured.service, { fanOut: true })
          }
        )
          .then(async drained => ({
            ...drained,
            // A bulk launch's other catalogs go on in a fresh pass now, not at the next minute.
            handedOff: drained.unfinished ? await wakeLaunchRecovery(configured.service) : false
          }))
          .catch(error => ({ pending: true, errorCode: launchFailure(error).code }));
        return { batchOther, recovered };
      })();
      const creationLane = (async () => {
        const initialCatalogs = await runInitialCatalogRecovery(configured.service, {
          enabled: nativeRestitchEnabled({
            enabled: Deno.env.get('SOTY_CATALOG_VIDEO_VARIANTS'),
            environment: Deno.env.get('SOTY_ENVIRONMENT'),
            oauthMode: Deno.env.get('DRIVE_OAUTH_MODE'),
            siteUrl: Deno.env.get('WISHLY_SITE_URL')
          }),
          executeFrozen: async (frozenBody, actorId) => {
            const catalogRequest = parseCreateProductCatalogRequest(frozenBody);
            const catalog = {
              ...productCatalogDeps(request, configured.caller, configured.service),
              // A cron pass has no signed-in caller, so the caller-scoped list RPC
              // (auth.uid()) failed and every resumed catalog stopped at
              // INVALID_RESPONSE. Read the same rows with the service client; the
              // actor's view/upload rights were checked when the intent was listed.
              readLiveCatalogs: (teamId: string, videoId: string) =>
                serviceReadLiveCatalogs(configured.service, teamId, videoId)
            };
            const initialVideoAuthority = await createCatalogInitialVideoAuthority(
              configured.service,
              {
                teamId: catalogRequest.teamId,
                actorId,
                sourceMaterialId: catalogRequest.videoMaterialId,
                initialCatalogKey: catalogRequest.idempotencyKey,
                expectedExecutorId: catalogRequest.expectedExecutorId,
                foregroundExecutor: catalogRequest.foregroundExecutor,
                restitchEnabled: catalogRequest.restitchEnabled,
                targetedWriterEnabled: catalogWriterEnabled()
              },
              catalog.fullDriveFor
            );
            return createDurableProductCatalog(
              { ...catalog, initialVideoAuthority },
              catalogIntentStore(
                configured.service,
                catalogRequest.teamId,
                catalogRequest.videoMaterialId,
                actorId,
                catalogRequest.idempotencyKey
              ),
              catalog.fullDriveFor,
              catalogRequest,
              actorId
            );
          }
        }).catch(error => ({ pending: true, errorCode: mapUnknownError(error).code }));
        // 057 T107: an R2 space's creations whose variations the background agent made are
        // finished here, as the Drive ones above are (same pacing, same frozen request).
        const spaceCatalogs = await runInitialCatalogRecovery(configured.service, {
          enabled: nativeRestitchEnabled({
            enabled: Deno.env.get('SOTY_CATALOG_VIDEO_VARIANTS'),
            environment: Deno.env.get('SOTY_ENVIRONMENT'),
            oauthMode: Deno.env.get('DRIVE_OAUTH_MODE'),
            siteUrl: Deno.env.get('WISHLY_SITE_URL')
          }),
          listing: 'service_list_space_catalog_completions',
          executeFrozen: (frozenBody, actorId) =>
            createSpaceProductCatalog(
              request,
              configured,
              parseCreateProductCatalogRequest(frozenBody),
              actorId,
              {
                readLiveCatalogs: (teamId: string, videoId: string) =>
                  serviceReadLiveCatalogs(configured.service, teamId, videoId)
              }
            )
        }).catch(error => ({ pending: true, errorCode: mapUnknownError(error).code }));
        // An R2 creation without variations that nobody reopens is finished here too: until
        // 20261226410000 only its dialog read continued it. It needs no re-stitch flag.
        const spaceCreations = await runInitialCatalogRecovery(configured.service, {
          enabled: true,
          listing: 'service_list_space_catalog_creations',
          executeFrozen: (frozenBody, actorId) =>
            createSpaceProductCatalog(
              request,
              configured,
              parseCreateProductCatalogRequest(frozenBody),
              actorId,
              {
                readLiveCatalogs: (teamId: string, videoId: string) =>
                  serviceReadLiveCatalogs(configured.service, teamId, videoId)
              }
            )
        }).catch(error => ({ pending: true, errorCode: mapUnknownError(error).code }));
        return { initialCatalogs, spaceCatalogs, spaceCreations };
      })();
      // Everything due, several rows at a time, not four a minute: a batch past the first
      // request's budget, or opened when no request was running, is finished here.
      const quickLane = drainQuickCatalogs(
        slot => runQuickCatalogRecovery(request, configured, undefined, 1, slot),
        {
          budgetMs: QUICK_CATALOG_RECOVERY_MS,
          lanes: quickCatalogLanes(),
          productsPerInvocation: quickCatalogProductsPerInvocation(),
          fanOut: invocations =>
            wakeQuickCatalogs(configured.service, { fanOut: true, invocations })
        }
      )
        .then(async drained => ({
          ...drained,
          // The rest goes on in the next request now, not at the next minute.
          handedOff: drained.unfinished ? await wakeQuickCatalogs(configured.service) : false
        }))
        .catch(error => ({
          pending: true,
          errorCode: mapUnknownError(error).code
        }));
      const [
        { batchOther, recovered },
        { initialCatalogs, spaceCatalogs, spaceCreations },
        quickCatalogs
      ] = await Promise.all([launchLane, creationLane, quickLane]);
      const quickCatalogCleanup = await rpcValue(
        configured.service,
        'service_clean_canceled_quick_r2_catalogs',
        {}
      ).catch(error => ({ pending: true, errorCode: mapUnknownError(error).code }));
      const catalogRenames = await recoverCatalogRenames(
        catalogRenameDeps(request, configured.service)
      ).catch(error => ({ pending: true, errorCode: mapUnknownError(error).code }));
      return successResponse(
        {
          ...recovered,
          initialCatalogs,
          spaceCatalogs,
          spaceCreations,
          quickCatalogs,
          quickCatalogCleanup,
          batchOther,
          catalogRenames
        },
        cors
      );
    }

    if (
      path === '/process/output/start' ||
      path === '/process/output/finalize' ||
      path === '/process/output/quiesced'
    ) {
      const parsed = await parseJsonBody(request);
      if (!parsed.ok) throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
      const value =
        path === '/process/output/start'
          ? await handleProcessOutputStart(request, parsed.value, configured.service)
          : path === '/process/output/finalize'
            ? await handleProcessOutputFinalize(request, parsed.value, configured.service)
            : await handleProcessOutputQuiesced(request, parsed.value, configured.service);
      return successResponse(value, cors, path.endsWith('/start') ? 202 : 200);
    }

    if (path === '/updater/variant_admit') {
      const credential = request.headers.get('x-team-recovery-credential');
      if (
        request.headers.has('origin') ||
        !credential ||
        !/^[A-Za-z0-9_-]{43}$/u.test(credential) ||
        !nativeRestitchEnabled({
          enabled: Deno.env.get('SOTY_CATALOG_VIDEO_VARIANTS'),
          environment: Deno.env.get('SOTY_ENVIRONMENT'),
          oauthMode: Deno.env.get('DRIVE_OAUTH_MODE'),
          siteUrl: Deno.env.get('WISHLY_SITE_URL')
        })
      )
        throw new TeamFunctionError('AUTH_REQUIRED');
      const parsed = await parseJsonBody(request);
      if (!parsed.ok) throw new TeamFunctionError('INVALID_INPUT');
      const raw = parsed.value;
      if (
        raw.protocolVersion !== 1 ||
        !Number.isSafeInteger(raw.index) ||
        Number(raw.index) < 0 ||
        Number(raw.index) > 399
      )
        throw new TeamFunctionError('INVALID_INPUT');
      await foregroundRpc(configured.service, 'service_require_catalog_video_audience', {
        p_set: requireUuid(raw.setId),
        p_hash: await recoveryTokenHash(credential),
        p_kind: 'recovery'
      });
      const admitted = await admitCatalogVideoVariant(
        configured.service,
        {
          setId: requireUuid(raw.setId),
          nativeInstanceId: requireUuid(raw.nativeInstanceId),
          requestId: requireUuid(raw.requestId),
          index: Number(raw.index),
          protocolVersion: 1,
          claimHash: await recoveryTokenHash(credential)
        },
        {
          restitchedFolder: async (teamId, actorId) =>
            (await handleEnsureRestitchedFolder(request, { teamId }, configured.service, actorId))
              .folderId,
          startProcess: async (actorId, body) => {
            if (typeof body.expectedSourceVersion !== 'string')
              throw new TeamFunctionError('INVALID_INPUT');
            const started = await handleProcessStart(request, body, configured.service, actorId, {
              sourceVersion: body.expectedSourceVersion
            });
            return { operationId: started.operationId };
          },
          liveSource: (teamId, actorId, materialId) =>
            liveSourceFor(request, configured.service, teamId, actorId, materialId)
        }
      );
      return successResponse(admitted, cors);
    }

    let userId: string;
    let recoveryBody: Record<string, unknown> | undefined;
    const recoveryCredential = request.headers.get('x-team-recovery-credential');
    if (recoveryCredential !== null) {
      // This credential cannot authorize any ordinary user or provider route.
      if (
        request.headers.has('origin') ||
        !['/updater/claim', '/updater/heartbeat', '/updater/complete'].includes(path) ||
        !/^[A-Za-z0-9_-]{43}$/u.test(recoveryCredential)
      )
        throw new TeamFunctionError('AUTH_REQUIRED');
      const scoped = await parseJsonBody(request);
      if (!scoped.ok) throw new TeamFunctionError('INVALID_INPUT');
      recoveryBody = scoped.value;
      const context = await rpcValue(configured.service, 'service_team_recovery', {
        p_action: path === '/updater/claim' ? 'authorize_claim' : 'authorize_execute',
        p_hash: await recoveryTokenHash(recoveryCredential),
        p_input: path === '/updater/claim' ? {} : { jobId: scoped.value.jobId }
      });
      if (
        !isRecord(context) ||
        typeof context.actorId !== 'string' ||
        (path === '/updater/claim' && scoped.value.teamId !== context.teamId)
      )
        throw new TeamFunctionError('PERMISSION_DENIED');
      userId = context.actorId;
    } else {
      userId = (await authorizeCaller(request, configured.service)).userId;
    }
    const relay = /^\/uploads\/([0-9a-f-]{36})\/relay$/iu.exec(path);
    if (relay) {
      const value = await handleRelay(request, requireUuid(relay[1]), configured.service, userId);
      return successResponse(value, cors);
    }

    const parsed = recoveryBody
      ? { ok: true as const, value: recoveryBody }
      : await parseJsonBody(request);
    if (!parsed.ok) throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
    const body = parsed.value;
    if (path === '/quick-catalogs/admit') {
      assertExpectedMutationActor(body.expectedActorId, userId);
      const receipt = await admitQuickCatalogs(configured.service, userId, body);
      if (isRecord(receipt) && receipt.canceled === false && typeof receipt.id === 'string') {
        // Every row of the batch, several at a time, and the ones that stop to wait are
        // picked up again here rather than by the minute cron (quick-catalogs.ts).
        drainQuickCatalogsInBackground(request, configured, receipt.id);
      }
      return successResponse(receipt, cors);
    }
    if (path === '/launches/batch')
      return successResponse(
        await acceptLaunchBatch(
          configured.service,
          userId,
          body,
          launchBatchDeps(configured.service)
        ),
        cors
      );
    if (
      path === '/catalog-publication/action' ||
      path === '/catalog-publication/read' ||
      path === '/catalog-publication/save' ||
      path === '/catalog-publication/verify' ||
      path === '/catalog-publication/verify/read'
    ) {
      if (
        !nativeRestitchEnabled({
          enabled: Deno.env.get('SOTY_NATIVE_RESTITCH_CONTROL'),
          environment: Deno.env.get('SOTY_ENVIRONMENT'),
          oauthMode: Deno.env.get('DRIVE_OAUTH_MODE'),
          siteUrl: Deno.env.get('WISHLY_SITE_URL')
        })
      )
        throw new TeamFunctionError('RESTITCH_CLIENT_OUTDATED');
      const targetedWriterEnabled = catalogWriterEnabled();
      if (path === '/catalog-publication/action')
        return successResponse(
          withCatalogPublicationWriter(
            await handleCatalogPublicationAction(configured.service, userId, body),
            targetedWriterEnabled
          ),
          cors
        );
      if (path === '/catalog-publication/verify' || path === '/catalog-publication/verify/read') {
        const verified = path.endsWith('/read')
          ? await handleCatalogPublicationVerifyRead(configured.service, userId, body)
          : await handleCatalogPublicationVerify(configured.service, userId, body, credentialId =>
              driveClient(configured.service, credentialId, request)
            );
        return successResponse(verified, cors);
      }
      const publication = path.endsWith('/read')
        ? await handleCatalogPublicationRead(configured.service, userId, body)
        : await handleCatalogPublicationSave(configured.service, userId, body);
      return successResponse(
        withCatalogPublicationWriter(publication, targetedWriterEnabled),
        cors
      );
    }
    if (path === '/launches/catalog-video/read' || path === '/launches/catalog-video/cancel') {
      if (
        !nativeRestitchEnabled({
          enabled: Deno.env.get('SOTY_CATALOG_VIDEO_VARIANTS'),
          environment: Deno.env.get('SOTY_ENVIRONMENT'),
          oauthMode: Deno.env.get('DRIVE_OAUTH_MODE'),
          siteUrl: Deno.env.get('WISHLY_SITE_URL')
        })
      )
        throw new TeamFunctionError('RESTITCH_CLIENT_OUTDATED');
      const snapshot = path.endsWith('/cancel')
        ? await cancelLaunchCatalogVideo(configured.service, userId, body)
        : await readLaunchCatalogVideo(configured.service, userId, body);
      return successResponse(snapshot, cors);
    }
    if (
      path === '/updater/variants' ||
      path === '/updater/variants/read' ||
      path === '/updater/variants/cancel' ||
      path === '/updater/variants/resume'
    ) {
      if (
        !nativeRestitchEnabled({
          enabled: Deno.env.get('SOTY_CATALOG_VIDEO_VARIANTS'),
          environment: Deno.env.get('SOTY_ENVIRONMENT'),
          oauthMode: Deno.env.get('DRIVE_OAUTH_MODE'),
          siteUrl: Deno.env.get('WISHLY_SITE_URL')
        })
      )
        throw new TeamFunctionError('RESTITCH_CLIENT_OUTDATED');
      assertExpectedMutationActor(body.expectedActorId, userId);
      const foregroundExecutor =
        body.foregroundExecutor === undefined
          ? undefined
          : parseCatalogVideoForegroundExecutor(body.foregroundExecutor);
      if (
        foregroundExecutor === null ||
        (foregroundExecutor && body.expectedExecutorId !== undefined) ||
        (foregroundExecutor && path !== '/updater/variants')
      )
        throw new TeamFunctionError('INVALID_INPUT');
      if (foregroundExecutor) {
        if (
          !Number.isSafeInteger(body.profileVersion) ||
          Number(body.profileVersion) < 1 ||
          !Number.isSafeInteger(body.requestedCount) ||
          Number(body.requestedCount) < 1 ||
          Number(body.requestedCount) > 400
        )
          throw new TeamFunctionError('INVALID_INPUT');
        const verified = await authorizeRestitchNativeEnrollment(request, configured.service);
        if (verified.userId !== userId) throw new TeamFunctionError('PERMISSION_DENIED');
        const trusted = await foregroundRpc(
          configured.service,
          'service_catalog_foreground_updater_scope',
          {
            p_team: requireUuid(body.teamId),
            p_actor: userId,
            p_catalog: requireUuid(body.catalogMaterialId),
            p_version: Number(body.profileVersion)
          }
        );
        if (!isRecord(trusted) || typeof trusted.sourceMaterialId !== 'string')
          throw new TeamFunctionError('INVALID_RESPONSE');
        await prepareCatalogVideoForeground(
          configured.service,
          Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
          {
            teamId: requireUuid(body.teamId),
            actorId: userId,
            sessionId: verified.sessionId,
            sourceMaterialId: requireUuid(trusted.sourceMaterialId),
            consumerKind: 'updater',
            requestKey: requireUuid(body.requestId),
            expectedVersion: String(body.profileVersion)
          },
          foregroundExecutor
        );
      }
      const identity = {
        ...(foregroundExecutor ? { foregroundExecutor } : {}),
        teamId: requireUuid(body.teamId),
        actorId: userId,
        catalogMaterialId: requireUuid(body.catalogMaterialId),
        ...(body.requestId === undefined ? {} : { requestId: requireUuid(body.requestId) }),
        ...(body.expectedExecutorId === undefined
          ? {}
          : { expectedExecutorId: requireUuid(body.expectedExecutorId) })
      };
      const variantResult = path.endsWith('/resume')
        ? await resumeCatalogUpdaterVariants(
            configured.service,
            { ...identity, requestId: requireUuid(body.requestId) },
            credential => driveClient(configured.service, credential, request)
          )
        : path.endsWith('/read')
          ? await readCatalogUpdaterVariants(configured.service, identity)
          : path.endsWith('/cancel')
            ? await cancelCatalogUpdaterVariants(configured.service, identity)
            : await startCatalogUpdaterVariants(
                configured.service,
                {
                  ...identity,
                  requestId: requireUuid(body.requestId),
                  requestedCount: body.requestedCount as number,
                  profileVersion: body.profileVersion as number
                },
                credential => driveClient(configured.service, credential, request)
              );
      return successResponse(variantResult, cors);
    }
    if (path === '/product-catalog/video/read' || path === '/product-catalog/video/cancel') {
      if (
        !nativeRestitchEnabled({
          enabled: Deno.env.get('SOTY_CATALOG_VIDEO_VARIANTS'),
          environment: Deno.env.get('SOTY_ENVIRONMENT'),
          oauthMode: Deno.env.get('DRIVE_OAUTH_MODE'),
          siteUrl: Deno.env.get('WISHLY_SITE_URL')
        })
      )
        throw new TeamFunctionError('RESTITCH_CLIENT_OUTDATED');
      // 057 T096: an R2 space's creation has no Drive set. Its read is asked only when the Drive
      // read found nothing (a Drive space then answers null at once); its cancel goes by backend.
      // T041: a creation whose answer was lost is found by its key and, left unfinished,
      // continued from its frozen request under that key, as Drive's resume does.
      const progress = path.endsWith('/read')
        ? ((await readCatalogInitialVideoProgress(configured.service, userId, body)) ??
          (await readSpaceCatalogCreation(configured.service, userId, body, frozen =>
            createSpaceProductCatalog(
              request,
              configured,
              parseCreateProductCatalogRequest(frozen),
              userId
            )
          )))
        : isRecord(body) &&
            typeof body.teamId === 'string' &&
            (await spaceStorageBackendOf(configured.service, body.teamId, userId)) === 'r2'
          ? await cancelSpaceCatalogVariants(configured.service, userId, body)
          : await cancelCatalogInitialVideo(configured.service, userId, body);
      return successResponse(withCatalogVideoWriter(progress, catalogWriterEnabled()), cors);
    }
    let value: unknown;
    let status = 200;
    const finalize = /^\/uploads\/([0-9a-f-]{36})\/finalize$/iu.exec(path);
    if (path === '/launches/sources/refresh') {
      const teamId = requireUuid(body.teamId);
      if (!isRecord(body.config)) throw new TeamFunctionError('INVALID_INPUT');
      const source = parseLaunchSources(
        await rpcValue(configured.caller, 'resolve_launch_selection', {
          p_team: teamId,
          p_config: body.config
        })
      );
      if (!source) throw new TeamFunctionError('SOURCE_CHANGED');
      // 057 T104: an R2 space's file is proven in the space; there is no Drive to ask.
      if ((await spaceStorageBackendOf(configured.service, teamId, userId)) === 'r2')
        await proveSpaceLaunchMaterial(
          (name, parameters) => rpcValue(configured.service, name, parameters),
          { teamId, actorId: userId, materialId: source.materialId }
        );
      else await proveLaunchSource(request, configured.service, teamId, userId, source.materialId);
      value = await rpcValue(configured.caller, 'resolve_launch_selection', {
        p_team: teamId,
        p_config: body.config
      });
    } else if (path === '/launches/generate') {
      // 057 T104: an R2 space's Launch: refused what its catalog cannot make there, its source
      // proven in the space by content. A Drive space's Launch is generated exactly as before.
      // A malformed space id is generateLaunch's to refuse (INVALID_INPUT), as before.
      const spaceLaunch =
        typeof body.teamId === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(body.teamId) &&
        (await spaceStorageBackendOf(configured.service, body.teamId, userId)) === 'r2';
      const spaceRpc = (name: string, parameters: Record<string, unknown>) =>
        rpcValue(configured.service, name, parameters);
      value = await generateLaunch(
        {
          caller: configured.caller,
          service: configured.service,
          // The recovery route makes what this request does not, now rather than at the cron.
          wakeRecovery: () => wakeLaunchRecovery(configured.service, { accepted: true }),
          readNameTemplates: launchNameTemplateReader(configured.service),
          prepareForeground: async input => {
            const verified = await authorizeRestitchNativeEnrollment(request, configured.service);
            if (verified.userId !== input.actorId || verified.userId !== userId)
              throw new TeamFunctionError('PERMISSION_DENIED');
            await prepareCatalogVideoForeground(
              configured.service,
              Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
              {
                teamId: input.teamId,
                actorId: input.actorId,
                sessionId: verified.sessionId,
                sourceMaterialId: input.sourceMaterialId,
                consumerKind: 'launch',
                requestKey: input.requestKey,
                expectedVersion: input.expectedVersion
              },
              input.receipt
            );
            if (input.retireUnused)
              await foregroundRpc(
                configured.service,
                'service_retire_unused_catalog_video_foreground',
                {
                  p_enrollment: input.receipt.enrollmentId,
                  p_team: input.teamId,
                  p_actor: input.actorId
                }
              );
          },
          catalogReady: async () => {
            const ready = await rpcValue(configured.service, 'service_launch_worker_ready', {});
            if (ready !== true) throw new TeamFunctionError('NO_WORK');
          },
          proveSource: async (teamId, actor, config: LaunchConfig, source) => {
            await proveLaunchSource(
              request,
              configured.service,
              teamId,
              actor,
              config.materialId,
              source
            );
            // 062: every other creative is proven against its own frozen identity too.
            for (const other of launchOtherMaterialSnapshots(source))
              await proveLaunchSource(
                request,
                configured.service,
                teamId,
                actor,
                other.materialId,
                other
              );
            if (config.method === 'catalog') {
              const catalog = productCatalogDeps(request, configured.caller, configured.service);
              const video = await catalog.loadVideo({
                teamId,
                videoId: config.materialId,
                actorId: actor,
                permission: 'view'
              });
              if (video.category !== (config.creativeKind ?? 'video'))
                throw new TeamFunctionError('WRONG_STATE');
              // Launch preparation freezes saved defaults or derives its own end
              // frame. Selecting restitch does not require saving workspace settings.
              await catalog.destination({ teamId, actorId: actor, folderId: video.parentFolderId });
            }
          },
          ...(spaceLaunch
            ? {
                spaceStorage: true,
                dispatchCatalog: (teamId: string, generationId: string, actor: string) => {
                  const runtime = (
                    globalThis as typeof globalThis & {
                      EdgeRuntime?: { waitUntil(task: Promise<unknown>): void };
                    }
                  ).EdgeRuntime;
                  if (!runtime?.waitUntil) return;
                  // The generation is already durable. The normal fenced recovery pass
                  // can pick it up if this worker stops.
                  runtime.waitUntil(
                    Promise.resolve()
                      .then(() =>
                        executeLaunchCatalog(
                          spaceLaunchCatalogExecution(
                            new Request(request.url, { headers: request.headers }),
                            configured,
                            teamId,
                            actor
                          ),
                          teamId,
                          generationId,
                          actor
                        )
                      )
                      .catch(() => undefined)
                  );
                },
                proveSource: (
                  teamId: string,
                  actor: string,
                  config: LaunchConfig,
                  source: LaunchSourceSnapshot
                ) => proveSpaceLaunch(spaceRpc, teamId, actor, config, source)
              }
            : {})
        },
        body,
        userId
      );
    } else if (path === '/uploads/start') {
      value = await handleUploadStart(request, body, configured.service, userId);
      status = 202;
    } else if (finalize) {
      // A browser finalize never speaks for the audio: that is the agent's measurement (012).
      const browserBody = { ...body };
      delete browserBody.audioFingerprint;
      value = await handleUploadFinalize(
        request,
        requireUuid(finalize[1]),
        browserBody,
        configured.service,
        userId
      );
    } else if (
      path === '/catalogs/rename-context' ||
      path === '/catalogs/rename' ||
      path === '/catalogs/rename-status'
    ) {
      value = await handleCatalogRename(
        path === '/catalogs/rename-context'
          ? 'context'
          : path === '/catalogs/rename'
            ? 'apply'
            : 'status',
        body,
        userId,
        catalogRenameDeps(request, configured.service)
      );
    } else if (
      path === '/catalogs/sheet' ||
      path === '/catalogs/sheet/save' ||
      path === '/catalogs/sheet/status'
    ) {
      // 081: the catalog sheet editor (catalog-sheet.ts).
      const service = configured.service;
      value = await handleCatalogSheet(
        path === '/catalogs/sheet' ? 'read' : path.endsWith('/save') ? 'save' : 'status',
        body,
        userId,
        {
          service,
          feeds: catalogFeedStoreFromEnv(key => Deno.env.get(key)),
          driveFor: credentialId => driveClient(service, credentialId, request)
        }
      );
    } else if (
      path === '/catalogs/content/preview' ||
      path === '/catalogs/content/apply' ||
      path === '/catalogs/content/undo' ||
      path === '/catalogs/content/status'
    ) {
      // 091 wave 5: «Change a catalog's content» (catalog-content.ts), R2 spaces.
      value = await handleCatalogContent(
        path.slice('/catalogs/content/'.length) as 'preview' | 'apply' | 'undo' | 'status',
        body,
        userId,
        {
          service: configured.service,
          feeds: catalogFeedStoreFromEnv(key => Deno.env.get(key))
        }
      );
    } else if (
      [
        '/catalogs/video-replacement-context',
        '/catalogs/replace-video',
        '/catalogs/video-replacement-status'
      ].includes(path)
    ) {
      value = await handleCatalogVideoReplacement(
        configured.service,
        userId,
        path === '/catalogs/replace-video'
          ? 'submit'
          : path.endsWith('-context')
            ? 'context'
            : 'status',
        body
      );
    } else if (path === '/rename') {
      value = await handleRename(request, body, configured.service, userId);
    } else if (path === '/copy') {
      value = await handleCopy(request, body, configured.service, userId);
    } else if (path === '/move') {
      value = await handleMove(request, body, configured.service, userId);
    } else if (path === '/trash-as-actor' || path === '/restore-as-actor') {
      assertExpectedMutationActor(body.expectedActorId, userId);
      value = await handleTrashRestore(
        request,
        body,
        configured.service,
        userId,
        path === '/trash-as-actor' ? 'trash' : 'restore'
      );
    } else if (path === '/trash') {
      value = await handleTrashRestore(request, body, configured.service, userId, 'trash');
    } else if (path === '/restore') {
      value = await handleTrashRestore(request, body, configured.service, userId, 'restore');
    } else if (path === '/text-edit') {
      value = await handleTextEdit(request, body, configured.service, userId);
    } else if (path === '/ensure-workspace-folder') {
      value = await handleEnsureWorkspaceFolder(request, body, configured.service, userId);
    } else if (path === '/ensure-task-drop-folder') {
      value = await handleEnsureTaskDropFolder(request, body, configured.service, userId);
    } else if (path === '/ensure-restitched-folder') {
      value = await handleEnsureRestitchedFolder(request, body, configured.service, userId);
    } else if (path === '/ensure-upload-folder') {
      value = await handleEnsureUploadFolder(request, body, configured.service, userId);
    } else if (path === '/product-catalog/create' || path === '/product-catalog/video/resume') {
      const acceptedBody = path.endsWith('/resume')
        ? await readAcceptedInitialCatalogRequest(configured.service, userId, body)
        : body;
      if (acceptedBody.catalogVideoProtocolVersion === 1)
        assertExpectedMutationActor(body.expectedActorId, userId);
      let catalogBody = { ...acceptedBody };
      if (catalogBody.catalogVideoProtocolVersion === 1) delete catalogBody.expectedActorId;
      // 20261229600000: a Drive space makes at most 400 products; a resume keeps what was accepted.
      if (!path.endsWith('/resume'))
        catalogBody = await cappedCatalogRequest(configured.service, userId, catalogBody);
      const catalogRequest = parseCreateProductCatalogRequest(catalogBody);
      if (catalogRequest.catalogVideoProtocolVersion === 1)
        assertExpectedMutationActor(body.expectedActorId, userId);
      // 057: a catalog of an R2 space is the same generator over the space's storage seam
      // (catalog-space-source.ts). A Drive space never enters this branch.
      const backend =
        catalogRequest.idempotencyKey.startsWith('launch:') ||
        (await spaceStorageBackendOf(configured.service, catalogRequest.teamId, userId)) !== 'r2'
          ? 'drive'
          : 'r2';
      if (backend === 'r2') {
        // Its videos' public R2 copies still being made stops the step without failing it;
        // the dialog keeps polling on GROUP_RECONCILING and resumes once they are ready.
        value = await createSpaceProductCatalog(request, configured, catalogRequest, userId).catch(
          (error: unknown) => {
            if (error instanceof CatalogStepYield)
              throw new TeamFunctionError('GROUP_RECONCILING', { retryable: true });
            throw error;
          }
        );
      } else {
        if (
          catalogRequest.catalogVideoProtocolVersion === 1 &&
          !nativeRestitchEnabled({
            enabled: Deno.env.get('SOTY_CATALOG_VIDEO_VARIANTS'),
            environment: Deno.env.get('SOTY_ENVIRONMENT'),
            oauthMode: Deno.env.get('DRIVE_OAUTH_MODE'),
            siteUrl: Deno.env.get('WISHLY_SITE_URL')
          })
        )
          throw new TeamFunctionError('RESTITCH_CLIENT_OUTDATED');
        if (catalogRequest.idempotencyKey.startsWith('launch:'))
          throw new TeamFunctionError('INVALID_INPUT');
        const deps: ReturnType<typeof productCatalogDeps> &
          Pick<ProductCatalogDeps, 'initialVideoAuthority'> = productCatalogDeps(
          request,
          configured.caller,
          configured.service
        );
        if (catalogRequest.catalogVideoProtocolVersion === 1) {
          deps.initialVideoAuthority = await createCatalogInitialVideoAuthority(
            configured.service,
            {
              teamId: catalogRequest.teamId,
              actorId: userId,
              sourceMaterialId: catalogRequest.videoMaterialId,
              initialCatalogKey: catalogRequest.idempotencyKey,
              expectedExecutorId: catalogRequest.expectedExecutorId,
              foregroundExecutor: catalogRequest.foregroundExecutor,
              ...(catalogRequest.foregroundExecutor
                ? {
                    foregroundScope: {
                      teamId: catalogRequest.teamId,
                      actorId: userId,
                      sessionId: (
                        await authorizeRestitchNativeEnrollment(request, configured.service)
                      ).sessionId,
                      sourceMaterialId: catalogRequest.videoMaterialId,
                      consumerKind: 'create' as const,
                      requestKey: catalogRequest.idempotencyKey,
                      expectedVersion: null
                    },
                    foregroundSecret: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
                  }
                : {}),
              restitchEnabled: catalogRequest.restitchEnabled,
              targetedWriterEnabled: catalogWriterEnabled()
            },
            deps.fullDriveFor
          );
        }
        const created = createDurableProductCatalog(
          deps,
          catalogIntentStore(
            configured.service,
            catalogRequest.teamId,
            catalogRequest.videoMaterialId,
            userId,
            catalogRequest.idempotencyKey
          ),
          deps.fullDriveFor,
          catalogRequest,
          userId
        );
        // A create can race the background recovery pass for the same key, which then
        // holds the lease: answer with its progress, as resume does, rather than a 409
        // the dialog showed as an error for a minute while the pass built the table (1.4.3).
        value = withCatalogVideoWriter(
          catalogRequest.catalogVideoProtocolVersion === 1 || path.endsWith('/resume')
            ? await resumeOrReadInitialCatalog(created, () =>
                readCatalogInitialVideoProgress(configured.service, userId, {
                  teamId: catalogRequest.teamId,
                  expectedActorId: userId,
                  idempotencyKey: catalogRequest.idempotencyKey
                })
              )
            : await created,
          catalogWriterEnabled()
        );
      }
    } else if (path === '/updater/claim-as-actor' || path === '/updater/claim') {
      if (path === '/updater/claim-as-actor')
        assertExpectedMutationActor(body.expectedActorId, userId);
      // 20261227200000: an R2 space's spare is made through space-storage by the member's
      // background Soty (team-recovery). This Drive claim would take the job from the queue only
      // to hand it back failed — its run cannot start without a Drive connection.
      value =
        typeof body.teamId === 'string' &&
        (await spaceStorageBackendOf(configured.service, body.teamId, userId)) === 'r2'
          ? { job: null }
          : await claimRestitchJob(updaterRestitchDeps(request, configured.service), userId, body);
    } else if (path === '/updater/heartbeat') {
      value = await heartbeatRestitchJob(
        updaterRestitchDeps(request, configured.service),
        userId,
        body
      );
    } else if (path === '/updater/complete') {
      value = await completeRestitchJob(
        updaterRestitchDeps(request, configured.service),
        userId,
        body
      );
    } else if (path === '/process/start') {
      value = await handleProcessStart(request, body, configured.service, userId);
      status = 202;
    } else {
      throw new TeamFunctionError('NOT_FOUND', { retryable: false });
    }
    return successResponse(value, cors, status);
  } catch (error) {
    return errorResponse(
      path.startsWith('/launches/') ? launchFailure(error) : mapUnknownError(error),
      cors
    );
  }
});
