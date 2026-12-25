import { rememberRecoveryInstallation } from './recovery-installation';
import {
  AGENT_TOOL_CONTRACTS,
  RESTITCH_SCREEN_REFUSAL_LIMIT,
  type AgentEntitlementStatus,
  type AgentHostPlatform,
  type HealthResponse,
  type ImageSlot,
  type LandingPreviewRenderSettings,
  type LandingPreviewState,
  type LandingState,
  type PowerState,
  type LibraryJobKind,
  type QueueState,
  type SelectionResponse,
  type SelectionWarning,
  type ToolContracts,
  type TranscriptionDocument,
  type TranscriptionMediaPreview,
  type TranscriptionQualityMode,
  type TranscriptionSettings,
  type TranscriptionState,
  type TeamAgentProcessRequest,
  type TeamAgentPreviewResult,
  type TeamFileOperationResult,
  type TeamLandingAgentRenderResult,
  type TeamLandingPreviewCatalogRequest,
  type TeamLandingRenderJob,
  type TeamTransferGrant,
  type TeamRestitchDefaults,
  type NativeDirectoryIntakeResult,
  NATIVE_DIRECTORY_READ_MAX_BYTES,
  isLocalManifestRelativePath,
  isNativeDirectoryIntakeResult,
  parseMaterialRestitchPrep,
  type MaterialRestitchPrep,
  normalizeToolContracts,
  parseTeamAgentPreviewResult,
  parseTeamFileOperationResult,
  restitchSourcesSupported,
  type RestitchScreen,
  teamPosterFrameSupported,
  teamProcessPauseSupported,
  teamRestitchParallelSupported,
  toolContractCompatible,
  cleanDeliverySupported,
  isMetadataBearingFileName,
  spaceStorageAgentSupported,
  insertsExportSupported,
  TEAM_LANDING_RENDER_CONTRACT
} from '@video-compressor/shared';
import { isSpaceRun, spaceStorageAgentEndpoints } from './space-operations';
import type { SpaceDerivativeJob } from './space-storage';
import { agentFetchOptions, pairingPath, probeAgent, versionState } from '../connection';
import { configuredAgentOrigin, publicConfig, servedByAgent } from '../lib/config';
import { pairingToken } from './pairing-token';
import { reportRequestFailure } from './request-failures';
import type { DroppedFolderSample } from '../components/DropZone';
import type { AgentDiagnosticsResponse } from '../support/diagnostics-bundle';
import {
  imageContentPath,
  landingPreviewPath,
  subresourceTicket,
  transcriptionMediaPath
} from './subresource-paths';

export { imageContentPath, landingPreviewPath, transcriptionMediaPath };

export const agentUrl = servedByAgent() ? location.origin : configuredAgentOrigin();
const privateNetworkInit = agentFetchOptions(agentUrl, location.origin);

// Storage, arrival and the re-pairing budget live in api/pairing-token: the token
// reaches the browser before authentication does, so it cannot wait for this
// module. Re-exported here because this is where the rest of the app expects it.
export {
  agentInstallAwaitingPairing,
  agentKnown,
  claimAutomaticPairing,
  consumePairingToken,
  hasPairingToken,
  markAgentInstallStarted,
  markAgentSeen,
  onPairingToken,
  releaseAutomaticPairing,
  verifyPairingToken
} from './pairing-token';

/**
 * The Agent's own copy of the app, carrying the page the user was trying to reach.
 *
 * Every screen that says "we cannot reach Soty" offers this link, and for the
 * browsers that block loopback outright it is the only way through. Landing on
 * the Agent's home screen instead of the tool that was asked for turns one
 * click into three, so the destination travels in `?to=`; the Agent redirects
 * through it on the way to handing back a pairing token.
 *
 * Older Agents ignore the parameter and open their home screen, which is
 * exactly what they did before — the link never has to know which build is
 * installed.
 *
 * Only a same-origin path is ever forwarded. The Agent validates this again on
 * its side; a caller cannot be the only thing standing between a crafted URL
 * and a redirect.
 */
export function agentLocalUrl(to: string = location.pathname + location.search) {
  const internal = to.startsWith('/') && !to.startsWith('//') && !to.includes('#');
  return internal && to !== '/'
    ? `${agentUrl}/local?to=${encodeURIComponent(to)}`
    : `${agentUrl}/local`;
}

/**
 * Pairing is needed before the Agent will answer.
 *
 * `agentAlive` records whether the Agent proved it is running while we found
 * out — a 401 is an answer, and so is a successful unauthenticated health
 * probe. The distinction decides whether re-pairing may happen on its own:
 * navigating to the pairing endpoint of an Agent that is not there replaces a
 * useful page with a dead loopback URL, which is why it is not done blind.
 *
 * The message stays `PAIRING_REQUIRED` so every existing `error.message`
 * comparison keeps working.
 */
export class PairingRequiredError extends Error {
  readonly agentAlive: boolean;
  constructor(agentAlive: boolean) {
    super('PAIRING_REQUIRED');
    this.name = 'PairingRequiredError';
    this.agentAlive = agentAlive;
  }
}

/** True when the Agent proved it is running as this failure was produced. */
export function agentProvenAlive(error: unknown) {
  // The Agent serves its own copy of this page, so reaching it proves as much.
  return servedByAgent() || (error instanceof PairingRequiredError && error.agentAlive);
}

export function pairWithAgent() {
  location.assign(`${agentUrl}${pairingPath(agentUrl, location.origin)}`);
}

/**
 * What a failed request says about the connection, for the owner of the connection state.
 *
 * A page that was told "connected" and then sees its request refused is the one signal
 * that the two have come apart (032 FR-026): the stream may be open against a process
 * whose token or entitlement no longer matches, or the agent may have gone while the
 * stream had not yet noticed. The owner hears about it here and re-checks.
 */
export { onRequestFailure } from './request-failures';
export type { RequestFailureKind } from './request-failures';

export async function connect(signal?: AbortSignal): Promise<{
  state: QueueState | null;
  version: string;
  buildId: string;
  /** Identifies this run of the agent; changes on every restart. */
  instanceId: string;
  /** The host OS as the agent reports it (031 FR-053); null from an agent older than 031. */
  platform: AgentHostPlatform | null;
  architecture: 'arm64' | 'x64' | 'unknown';
  packageTarget: NonNullable<HealthResponse['packageTarget']>;
  nativeStartupId: string | null;
  nativeAppUpdateStatus?: HealthResponse['nativeAppUpdateStatus'];
  channel: string;
  apiVersion: number;
  capabilities: string[];
  toolContracts: ToolContracts;
  entitlement: AgentEntitlementStatus | null;
  /** The agent's heartbeat period, when it says; the stream watchdog is derived from it. */
  heartbeatMs: number | null;
  /** Whether the agent is draining for an update, when it says. */
  update: HealthResponse['update'] | null;
}> {
  if (!pairingToken()) {
    // Health answered, so the Agent is running and only the token is missing.
    await probeAgent(agentUrl, location.origin, signal);
    throw new PairingRequiredError(true);
  }
  const health = await request<Partial<HealthResponse> & { version: string }>(
    '/api/health',
    'GET',
    signal
  );
  // A health answer without a protocol version is not an old agent, it is not an agent:
  // a proxy, a stale cache, some other service on the port. Reading it as "update the
  // local app" sent people to download what they already had (032 W10).
  if (!Number.isInteger(health.apiVersion) || typeof health.version !== 'string') {
    throw new Error('CONNECTION_FAILED', {
      cause: new Error('Agent health answer carried no protocol version')
    });
  }
  const apiVersion = health.apiVersion as number;
  const capabilities = Array.isArray(health.capabilities) ? health.capabilities : [];
  const toolContracts = normalizeToolContracts(health.toolContracts, capabilities, apiVersion);
  const entitlement = health.entitlement ?? null;
  rememberRecoveryInstallation(health.recoveryInstallationId);
  // An enforced agent without a valid token rejects every tool route, so the
  // caller must submit an entitlement token first and reconnect.
  const state =
    versionState(apiVersion) === 'connected' && !(entitlement?.enforced && !entitlement.entitled)
      ? await request<QueueState>('/api/queue', 'GET', signal)
      : null;
  return {
    state,
    version: health.version,
    buildId: health.buildId ?? '',
    instanceId: health.instanceId ?? health.buildId ?? '',
    platform:
      health.platform === 'macos' || health.platform === 'windows' || health.platform === 'linux'
        ? health.platform
        : null,
    architecture:
      health.architecture === 'arm64' || health.architecture === 'x64'
        ? health.architecture
        : 'unknown',
    packageTarget:
      health.packageTarget === 'macos-arm64' ||
      health.packageTarget === 'macos-x64' ||
      health.packageTarget === 'windows-x64'
        ? health.packageTarget
        : 'unknown',
    nativeAppUpdateStatus:
      health.nativeAppUpdateStatus === 'available' ||
      health.nativeAppUpdateStatus === 'recovery_required'
        ? health.nativeAppUpdateStatus
        : 'unsupported',
    nativeStartupId:
      typeof health.nativeStartupId === 'string' &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(
        health.nativeStartupId
      )
        ? health.nativeStartupId
        : null,
    channel: health.channel ?? 'unknown',
    apiVersion,
    capabilities,
    toolContracts,
    entitlement,
    heartbeatMs:
      typeof health.heartbeatMs === 'number' && health.heartbeatMs > 0 ? health.heartbeatMs : null,
    update: health.update ?? null
  };
}
export async function entitlementPublicationRevision(signal?: AbortSignal): Promise<string | null> {
  const health = await request<Partial<HealthResponse>>('/api/health', 'GET', signal);
  const revision = health.entitlementRevision;
  if (typeof revision === 'string' && /^[0-9a-f-]{36}$/iu.test(revision)) return revision;
  if (revision !== undefined) throw new Error('INVALID_RESPONSE');
  if (health.capabilities?.includes('team-background-recovery-actor-bound'))
    throw new Error('AGENT_UPDATE_REQUIRED');
  return null;
}
export function submitEntitlementToken(
  entitlementToken: string,
  revision: string | null,
  signal?: AbortSignal
): Promise<AgentEntitlementStatus> {
  return requestBody<AgentEntitlementStatus>(
    '/api/entitlement',
    { token: entitlementToken, ...(revision === null ? {} : { revision }) },
    'POST',
    signal
  );
}
/**
 * The per-tool live-update endpoints, kept as the fallback for an agent that does not
 * advertise `event-stream`.
 *
 * One builder, not seven. Every one of these carries the session token as a **query
 * parameter**, which is the one place a secret must never be — it lands in server logs, in a
 * `Referer`, and in whatever the browser remembers about the page. That is precisely why the
 * multiplexed stream sends it as a header instead, and why this shape is worth keeping in a
 * single place while it lasts rather than repeated at seven call sites.
 */
const TOOL_EVENT_PATHS = {
  compressor: '/api/events',
  landing: '/api/landing/events',
  'landing-preview': '/api/landing-preview/events',
  transcription: '/api/transcription/events',
  stitcher: '/api/stitcher/events',
  team: '/api/team/events',
  'team-landings': '/api/team/landings/events',
  power: '/api/power/events'
} as const;

export type ToolEventChannel = keyof typeof TOOL_EVENT_PATHS;

export function toolEventUrl(channel: ToolEventChannel): string {
  return `${agentUrl}${TOOL_EVENT_PATHS[channel]}?token=${encodeURIComponent(pairingToken())}`;
}

/* ── Local resource budget ────────────────────────────────────────────────── */

export function fetchPowerState(signal?: AbortSignal): Promise<PowerState> {
  return request<PowerState>('/api/power', 'GET', signal);
}

/**
 * Sets the ceiling. The returned state is authoritative — an out-of-range value
 * comes back clamped, which is how the lever corrects itself without the client
 * needing to know the bounds.
 */
export function setPowerLimit(limitPercent: number): Promise<PowerState> {
  return requestBody<PowerState>('/api/power/limit', { limitPercent });
}

/**
 * The person's choice to keep the computer awake while Soty works. Only asked of a local app
 * whose state carries `keepAwake`; the answer is the whole state, authoritative as above.
 */
export function setPowerKeepAwake(enabled: boolean): Promise<PowerState> {
  return requestBody<PowerState>('/api/power/keep-awake', { enabled });
}

/* ── Start at sign-in ─────────────────────────────────────────────────────── */

/**
 * Whether Soty starts when the person signs in to this computer. Only asked of a local app
 * that advertises `login-item-v1`. Unparsed here: the lazy row narrows it
 * (`parseLoginItemState`), so the parser stays out of the first screen.
 */
export function fetchLoginItemState(signal?: AbortSignal): Promise<unknown> {
  return request<unknown>('/api/login-item', 'GET', signal);
}

/** The person's choice; the answer is the state after the host applied it (or `pending`). */
export function setLoginItemEnabled(enabled: boolean): Promise<unknown> {
  return requestBody<unknown>('/api/login-item', { enabled });
}

/* ── Diagnostics journal (031 FR-054) ─────────────────────────────────────── */

/**
 * One page of the agent's bounded journal, `since` a cursor and at most `limit`
 * records. The caller reads the answer defensively: an older agent answers
 * without the `log` fields at all.
 */
export function fetchAgentDiagnostics(
  since: number,
  limit: number,
  signal?: AbortSignal,
  boundHistory = false
): Promise<AgentDiagnosticsResponse> {
  const query = new URLSearchParams({ since: String(since), limit: String(limit) });
  if (boundHistory) query.set('journal', 'bound-v1');
  return request<AgentDiagnosticsResponse>(`/api/diagnostics?${query}`, 'GET', signal);
}

export async function request<T>(url: string, method = 'GET', signal?: AbortSignal): Promise<T> {
  if (!pairingToken()) throw new PairingRequiredError(false);
  let response: Response;
  try {
    response = await fetch(agentUrl + url, {
      method,
      signal,
      cache: 'no-store',
      headers: { 'x-session-token': pairingToken() },
      ...privateNetworkInit
    });
  } catch (error) {
    if (signal?.aborted) throw new Error('TIMEOUT', { cause: error });
    reportRequestFailure('connection_failed');
    throw new Error('CONNECTION_FAILED', { cause: error });
  }
  return assertOk(response) as Promise<T>;
}
export async function requestBody<T>(
  url: string,
  body: unknown,
  method = 'POST',
  signal?: AbortSignal
): Promise<T> {
  if (!pairingToken()) throw new PairingRequiredError(false);
  let response: Response;
  try {
    response = await fetch(agentUrl + url, {
      method,
      headers: { 'x-session-token': pairingToken(), 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
      cache: 'no-store',
      ...privateNetworkInit
    });
  } catch (error) {
    if (signal?.aborted) throw new Error('TIMEOUT', { cause: error });
    reportRequestFailure('connection_failed');
    throw new Error('CONNECTION_FAILED', { cause: error });
  }
  return assertOk(response) as Promise<T>;
}

/** Native fallback is opt-in only after the agent advertises its scoped routes. */
export async function selectNativeDirectory(
  signal?: AbortSignal
): Promise<NativeDirectoryIntakeResult> {
  const health = await request<Partial<HealthResponse>>('/api/health', 'GET', signal);
  if (!health.capabilities?.includes('directory-intake'))
    throw new Error('DIRECTORY_INTAKE_UNAVAILABLE');
  const result: unknown = await requestBody(
    '/api/team/directory-intake/select',
    {},
    'POST',
    signal
  );
  if (!isNativeDirectoryIntakeResult(result)) throw new Error('INVALID_RESPONSE');
  return result;
}

/** Read one bounded chunk from a picker-granted relative file, never an absolute path. */
export async function readNativeDirectoryChunk(input: {
  grantId: string;
  relativePath: string;
  offset: number;
  length: number;
  signal?: AbortSignal;
}): Promise<Blob> {
  if (
    !isLocalManifestRelativePath(input.relativePath) ||
    !Number.isSafeInteger(input.offset) ||
    input.offset < 0 ||
    !Number.isSafeInteger(input.length) ||
    input.length < 1 ||
    input.length > NATIVE_DIRECTORY_READ_MAX_BYTES
  )
    throw new Error('INVALID_INPUT');
  const token = pairingToken();
  if (!token) throw new PairingRequiredError(false);
  const response = await fetch(agentUrl + '/api/team/directory-intake/read', {
    method: 'POST',
    headers: { 'x-session-token': token, 'content-type': 'application/json' },
    body: JSON.stringify({
      grantId: input.grantId,
      relativePath: input.relativePath,
      offset: input.offset,
      length: input.length
    }),
    signal: input.signal,
    cache: 'no-store',
    ...privateNetworkInit
  });
  if (!response.ok) await assertOk(response);
  const blob = await response.blob();
  if (blob.size > input.length) throw new Error('INVALID_RESPONSE');
  return blob;
}
export async function uploadFile(file: File): Promise<SelectionResponse> {
  const body = new FormData();
  body.append('signature', `${file.name}:${file.size}:${file.lastModified}`);
  body.append('size', String(file.size));
  body.append('lastModified', String(file.lastModified));
  body.append('file', file, file.name);
  let response: Response;
  try {
    response = await fetch(agentUrl + '/api/files/upload', {
      method: 'POST',
      headers: { 'x-session-token': pairingToken() },
      body,
      ...privateNetworkInit
    });
  } catch (error) {
    reportRequestFailure('connection_failed');
    throw new Error('CONNECTION_FAILED', { cause: error });
  }
  return assertOk(response) as Promise<SelectionResponse>;
}
export function addLocalFiles(paths: string[]): Promise<SelectionResponse> {
  return requestBody<SelectionResponse>(
    '/api/files/add',
    { paths },
    'POST',
    AbortSignal.timeout(10_000)
  );
}
export async function uploadImage(slot: ImageSlot, file: File): Promise<QueueState> {
  const body = new FormData();
  body.append('file', file, file.name);
  let response: Response;
  try {
    response = await fetch(`${agentUrl}/api/images/${slot}`, {
      method: 'POST',
      headers: { 'x-session-token': pairingToken() },
      body,
      ...privateNetworkInit
    });
  } catch (error) {
    reportRequestFailure('connection_failed');
    throw new Error('CONNECTION_FAILED', { cause: error });
  }
  return assertOk(response) as Promise<QueueState>;
}

/** 086: one video for the final frame; the agent answers with the whole queue state, like a picture. */
export async function uploadEndVideo(file: File): Promise<QueueState> {
  const body = new FormData();
  body.append('file', file, file.name);
  let response: Response;
  try {
    response = await fetch(`${agentUrl}/api/end-videos`, {
      method: 'POST',
      headers: { 'x-session-token': pairingToken() },
      body,
      ...privateNetworkInit
    });
  } catch (error) {
    reportRequestFailure('connection_failed');
    throw new Error('CONNECTION_FAILED', { cause: error });
  }
  return assertOk(response) as Promise<QueueState>;
}

export async function importTeamRestitchImage(
  slot: ImageSlot,
  id: string,
  file: File
): Promise<QueueState> {
  const body = new FormData();
  body.append('file', file, file.name);
  let response: Response;
  try {
    response = await fetch(
      `${agentUrl}/api/team/restitch-images/${slot}/${encodeURIComponent(id)}`,
      {
        method: 'POST',
        headers: { 'x-session-token': pairingToken() },
        body,
        ...privateNetworkInit
      }
    );
  } catch (error) {
    reportRequestFailure('connection_failed');
    throw new Error('CONNECTION_FAILED', { cause: error });
  }
  return assertOk(response) as Promise<QueueState>;
}

/** Builds a subresource URL carrying a ticket, or null when none could be had. */
export async function ticketedUrl(
  path: string,
  extra: Record<string, string> = {}
): Promise<string | null> {
  const ticket = await subresourceTicket(agentUrl, pairingToken(), path);
  if (!ticket) return null;
  const query = new URLSearchParams({ ...extra, ticket });
  return `${agentUrl}${path}?${query.toString()}`;
}

export async function imageContentUrl(id: string): Promise<string | null> {
  return ticketedUrl(imageContentPath(id));
}
export function landingPreviewUrl(
  jobId: string,
  assetId: string,
  side: 'before' | 'after',
  variant: 'full' | 'thumbnail' = 'full'
): Promise<string | null> {
  const path = `/api/landing/jobs/${encodeURIComponent(jobId)}/assets/${encodeURIComponent(
    assetId
  )}/preview/${side}`;
  return ticketedUrl(path, { variant });
}

export function landingGalleryImageUrl(
  landingId: string,
  revision: number | null,
  segment = 0
): Promise<string | null> {
  const path = `/api/landing-preview/landings/${encodeURIComponent(landingId)}/image`;
  return ticketedUrl(path, {
    segment: String(segment),
    ...(revision ? { v: String(revision) } : {})
  });
}

/** The grid's small picture of a landing: the same route and ticket, the `thumb` slice. */
export function landingGalleryThumbnailUrl(
  landingId: string,
  revision: number | null
): Promise<string | null> {
  const path = `/api/landing-preview/landings/${encodeURIComponent(landingId)}/image`;
  return ticketedUrl(path, { segment: 'thumb', ...(revision ? { v: String(revision) } : {}) });
}

function teamTransferRangeUrl() {
  if (!publicConfig.ok) throw new Error('SUPABASE_CONFIGURATION_MISSING');
  return `${publicConfig.value.supabaseUrl}/functions/v1/drive-transfer/range`;
}

function teamCloudBaseUrl() {
  if (!publicConfig.ok) throw new Error('SUPABASE_CONFIGURATION_MISSING');
  return `${publicConfig.value.supabaseUrl}/functions/v1/drive-ops`;
}

/** 057: where the agent reads and writes an R2 space (space-storage), as the two above for Drive. */
export function spaceAgentEndpoints(): { transferUrl: string; cloudBaseUrl: string } {
  if (!publicConfig.ok) throw new Error('SUPABASE_CONFIGURATION_MISSING');
  return spaceStorageAgentEndpoints(publicConfig.value.supabaseUrl);
}

export interface TeamAgentPreviewRequest {
  operationId: string;
  transferGrant: TeamTransferGrant;
}

async function openTeamAgentPreview(
  kind: 'archive' | 'landing',
  input: TeamAgentPreviewRequest
): Promise<TeamAgentPreviewResult> {
  const health = await request<Partial<HealthResponse>>('/api/health', 'GET');
  if (!toolContractCompatible('teamWorkspace', health.toolContracts ?? {})) {
    throw new Error('AGENT_UPDATE_REQUIRED');
  }
  const value: unknown = await requestBody(`/api/team/preview/${kind}`, {
    operationId: input.operationId,
    transferGrant: input.transferGrant,
    transferUrl: teamTransferRangeUrl()
  });
  const parsed = parseTeamAgentPreviewResult(value);
  if (!parsed) throw new Error('INVALID_RESPONSE');
  return parsed;
}

export function openTeamArchivePreview(
  input: TeamAgentPreviewRequest
): Promise<TeamAgentPreviewResult> {
  return openTeamAgentPreview('archive', input);
}

export function openTeamLandingPreview(
  input: TeamAgentPreviewRequest
): Promise<TeamAgentPreviewResult> {
  return openTeamAgentPreview('landing', input);
}

export function teamLandingScreenshotUrl(operationId: string, segment = 0) {
  return `${agentUrl}/api/team/preview/${encodeURIComponent(
    operationId
  )}/screenshot?token=${encodeURIComponent(pairingToken())}&segment=${encodeURIComponent(segment)}`;
}

export async function closeTeamPreview(operationId: string): Promise<boolean> {
  const value = await request<{ closed?: unknown }>(
    `/api/team/preview/${encodeURIComponent(operationId)}`,
    'DELETE'
  );
  return value.closed === true;
}

export async function renderTeamLanding(
  input: TeamLandingRenderJob,
  signal?: AbortSignal
): Promise<TeamLandingAgentRenderResult> {
  const health = await request<Partial<HealthResponse>>('/api/health', 'GET', signal);
  if ((health.toolContracts?.teamWorkspace ?? 0) < TEAM_LANDING_RENDER_CONTRACT) {
    throw new Error('AGENT_UPDATE_REQUIRED');
  }
  const value = await requestBody<Partial<TeamLandingAgentRenderResult>>(
    '/api/team/landings/render',
    input,
    'POST',
    signal
  );
  if (
    value.renderId !== input.renderId ||
    value.state !== 'ready' ||
    typeof value.segmentCount !== 'number' ||
    !Number.isInteger(value.segmentCount) ||
    value.segmentCount < 1 ||
    typeof value.fingerprint !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(value.fingerprint)
  ) {
    throw new Error('INVALID_RESPONSE');
  }
  return value as TeamLandingAgentRenderResult;
}

export async function cancelTeamLandingRender(operationId: string): Promise<boolean> {
  const value = await requestBody<{ canceled?: unknown }>(
    `/api/team/landings/render/${encodeURIComponent(operationId)}/cancel`,
    {}
  );
  return value.canceled === true;
}

export async function downloadTeamFileWithAgent(input: {
  operationId?: string;
  transferUrl: string;
  transferGrant: TeamTransferGrant;
  fileName: string;
  /** A folder already chosen for this space; without it the agent opens its picker. */
  destination?: string | null;
  /** 013 (B5): compress after downloading, before saving locally. */
  compress?: { embed: boolean; suffix: string };
  /** Show the saved file in the file manager; a batch asks for it once. Defaults to yes. */
  reveal?: boolean;
  /**
   * 073: `clean` (the default) saves a picture or video without metadata; `original` is
   * "Download with metadata", byte for byte.
   */
  metadata?: 'clean' | 'original';
  folders?: string[];
  /** See `TeamAgentProcessRequest.retryOf`. */
  retryOf?: string | null;
  /** 015: re-stitch after downloading, with the space's defaults. */
  process?:
    | { tool: 'compressor'; embed: boolean; suffix: string }
    | {
        tool: 'restitch';
        defaults: TeamRestitchDefaults;
        prepared?: MaterialRestitchPrep | null;
        /** The pictures the server drew from the space's pools, with their grants (030). */
        screens?: RestitchScreen[];
        /** Whose pictures they are; the agent keeps each space's cache apart. */
        teamId?: string;
        suffix?: string;
      };
}): Promise<{
  saved: true;
  fileName: string;
  sizeBytes: number;
  /** The folder it landed in, so the caller can stop asking. */
  destination: string | null;
  /** What the run had to work out for itself, when nobody had prepared this material. */
  discovered?: unknown;
}> {
  const health = await request<Partial<HealthResponse>>('/api/health', 'GET');
  if (!toolContractCompatible('teamWorkspace', health.toolContracts ?? {})) {
    throw new Error('AGENT_UPDATE_REQUIRED');
  }
  if (
    input.process?.tool === 'restitch' &&
    !toolContractCompatible('stitcher', health.toolContracts ?? {})
  ) {
    throw new Error('AGENT_UPDATE_REQUIRED');
  }
  // 057: a file of an R2 space is read through space-storage, which an agent before contract 3
  // does not know; it would refuse the address rather than save anything.
  if (
    publicConfig.ok &&
    input.transferUrl === spaceAgentEndpoints().transferUrl &&
    !spaceStorageAgentSupported(health.toolContracts ?? {})
  ) {
    throw new Error('AGENT_UPDATE_REQUIRED');
  }
  if (
    (input.compress || input.process?.tool === 'compressor') &&
    !localCompressSupported(health.toolContracts ?? {})
  ) {
    // An app that predates the step ignores it and saves the untouched original under the
    // original's name — a "compressed" file that is not. Refused here instead.
    throw new Error('AGENT_UPDATE_REQUIRED');
  }
  if (
    input.metadata !== 'original' &&
    !cleanDeliverySupported(health.toolContracts ?? {}) &&
    (input.process || input.compress || isMetadataBearingFileName(input.fileName))
  ) {
    // The same reasoning for 073: an older app would save the picture with its camera,
    // place and date still in it. "Download with metadata" still works with it.
    throw new Error('AGENT_UPDATE_REQUIRED');
  }
  if (input.folders?.length && (health.toolContracts?.teamFolderDelivery ?? 0) < 1)
    throw new Error('AGENT_UPDATE_REQUIRED');
  const value = await requestBody<{
    saved?: unknown;
    fileName?: unknown;
    sizeBytes?: unknown;
    destination?: unknown;
    discovered?: unknown;
  }>('/api/team/download', {
    operationId: input.operationId ?? crypto.randomUUID(),
    transferUrl: input.transferUrl,
    transferGrant: input.transferGrant,
    fileName: input.fileName,
    ...(input.destination ? { destination: input.destination } : {}),
    ...(input.folders?.length ? { folders: input.folders } : {}),
    ...(input.process ? { process: input.process } : {}),
    ...(input.compress ? { compress: input.compress } : {}),
    ...(input.reveal === false ? { reveal: false } : {}),
    ...(input.retryOf === undefined ? {} : { retryOf: input.retryOf }),
    metadata: input.metadata === 'original' ? 'keep' : 'strip'
  });
  if (
    value.saved !== true ||
    typeof value.fileName !== 'string' ||
    typeof value.sizeBytes !== 'number' ||
    !Number.isSafeInteger(value.sizeBytes) ||
    value.sizeBytes < 0
  ) {
    throw new Error('INVALID_RESPONSE');
  }
  return {
    saved: true,
    fileName: value.fileName,
    sizeBytes: value.sizeBytes,
    destination: typeof value.destination === 'string' ? value.destination : null,
    // Passed through untouched: the caller narrows it before storing, and a run that had
    // nothing to work out returns nothing here.
    ...(value.discovered === undefined ? {} : { discovered: value.discovered })
  };
}

/**
 * Preparing a whole space's materials, so no later download pays for the looking.
 *
 * Answers as soon as the agent has accepted the list. Progress and findings are read back with
 * `readTeamRestitchPreparation` — the run outlives the request on purpose, so a reload does not
 * abandon minutes of work.
 */
export async function prepareTeamRestitchMaterials(input: {
  operationId: string;
  teamId: string;
  transferUrl: string;
  materials: {
    materialId: string;
    driveVersion: string;
    fileName: string;
    transferGrant: TeamTransferGrant;
  }[];
  audio?: { sampleRate: number; channels: number } | null;
}): Promise<{ accepted: true }> {
  const health = await request<Partial<HealthResponse>>('/api/health', 'GET');
  const contracts = health.toolContracts ?? {};
  if (
    !toolContractCompatible('teamWorkspace', contracts) ||
    !toolContractCompatible('stitcher', contracts)
  ) {
    throw new Error('AGENT_UPDATE_REQUIRED');
  }
  const value = await requestBody<{ accepted?: unknown }>('/api/team/restitch/prepare', {
    operationId: input.operationId,
    teamId: input.teamId,
    transferUrl: input.transferUrl,
    materials: input.materials,
    ...(input.audio ? { audio: input.audio } : {})
  });
  if (value.accepted !== true) throw new Error('INVALID_RESPONSE');
  return { accepted: true };
}

export type TeamRestitchPreparationPhase =
  'downloading' | 'inspecting' | 'converting' | 'verifying';

export interface TeamRestitchPreparationReport {
  state: 'running' | 'finished' | 'canceled';
  done: number;
  total: number;
  current: string | null;
  phase?: TeamRestitchPreparationPhase | null;
  currentProgress?: number;
  /** 071: how much of the file in hand has arrived (an older app reports none). */
  currentBytes?: number;
  currentBytesTotal?: number | null;
  findings: {
    materialId: string;
    state: 'inspecting' | 'prepared' | 'unsupported' | 'failed';
    prep: MaterialRestitchPrep | null;
    reason: string | null;
  }[];
}

/** What a preparation run has found so far; `null` when the agent has never heard of it. */
export async function readTeamRestitchPreparation(
  operationId: string
): Promise<TeamRestitchPreparationReport | null> {
  let value: Record<string, unknown>;
  try {
    value = await request<Record<string, unknown>>(
      `/api/team/restitch/prepare/${encodeURIComponent(operationId)}`,
      'GET'
    );
  } catch {
    // A run the agent has forgotten, or an agent that is no longer there: the page stops
    // waiting rather than treating it as a failure of the materials.
    return null;
  }
  const state = value.state;
  if (
    (state !== 'running' && state !== 'finished' && state !== 'canceled') ||
    typeof value.done !== 'number' ||
    typeof value.total !== 'number' ||
    !Array.isArray(value.findings)
  ) {
    throw new Error('INVALID_RESPONSE');
  }
  const findings: TeamRestitchPreparationReport['findings'] = [];
  for (const entry of value.findings) {
    if (typeof entry !== 'object' || entry === null) continue;
    const finding = entry as Record<string, unknown>;
    const reported = finding.state;
    if (
      typeof finding.materialId !== 'string' ||
      (reported !== 'inspecting' &&
        reported !== 'prepared' &&
        reported !== 'unsupported' &&
        reported !== 'failed')
    ) {
      continue;
    }
    const prep = parseMaterialRestitchPrep(finding.prep);
    findings.push({
      materialId: finding.materialId,
      state: reported,
      // An unreadable record is reported as no record: the material simply stays unprepared,
      // which is slower and always correct.
      prep: prep.ok ? prep.value : null,
      reason: typeof finding.reason === 'string' ? finding.reason : null
    });
  }
  return {
    state,
    done: value.done,
    total: value.total,
    current: typeof value.current === 'string' ? value.current : null,
    phase:
      value.phase === 'converting' ||
      value.phase === 'verifying' ||
      value.phase === 'inspecting' ||
      value.phase === 'downloading'
        ? value.phase
        : null,
    currentProgress:
      typeof value.currentProgress === 'number' && Number.isFinite(value.currentProgress)
        ? Math.max(0, Math.min(1, value.currentProgress))
        : 0,
    currentBytes:
      typeof value.currentBytes === 'number' &&
      Number.isFinite(value.currentBytes) &&
      value.currentBytes >= 0
        ? value.currentBytes
        : 0,
    currentBytesTotal:
      typeof value.currentBytesTotal === 'number' &&
      Number.isFinite(value.currentBytesTotal) &&
      value.currentBytesTotal > 0
        ? value.currentBytesTotal
        : null,
    findings
  };
}

export async function cancelTeamRestitchPreparation(operationId: string): Promise<boolean> {
  const value = await requestBody<{ canceled?: unknown }>(
    `/api/team/restitch/prepare/${encodeURIComponent(operationId)}/cancel`,
    {}
  );
  return value.canceled === true;
}

/**
 * Can the agent on this machine re-stitch at all?
 *
 * Asked before the choice is offered, so an agent that predates the tool says so instead of
 * failing halfway through a download. This is the *live* contract from `/api/health` — nothing
 * here touches `WEB_TOOL_REQUIREMENTS`, which is compared byte-for-byte with the signed
 * manifest and therefore cannot gain an entry until the release that ships the agent.
 */
/**
 * Whether the local app can re-stitch — and, when it cannot, which of the two reasons it is.
 *
 * The two used to be one `false`, and the caller said the same sentence for both: "the Soty
 * app on this computer is too old". That is a lie for the commonest case by far — an app
 * that restarted and left this page holding a stale pairing token, which answers 401 and is
 * not old at all. Being told to update an app that is already current is a dead end; being
 * told the app needs to be running is a door.
 */
export type RestitchCapability = 'yes' | 'too-old' | 'unreachable';

/**
 * Whether the app on this computer can take its re-stitch pictures from the space's Drive
 * pools (030) — a capability read from the contract, like the poster frame.
 */
export async function getRestitchScreenRefusals(
  teamId: string,
  scope: string
): Promise<
  Array<Pick<RestitchScreen, 'slot' | 'materialId' | 'checksum'> & { settingsRevision?: string }>
> {
  let value: unknown;
  try {
    value = await request<unknown>(
      `/api/team/restitch/screen-refusals?${new URLSearchParams({ teamId, scope })}`,
      'GET'
    );
  } catch (error) {
    if (
      error instanceof Error &&
      'status' in error &&
      (error.status === 404 || error.status === 501)
    )
      return [];
    throw error;
  }
  if (
    typeof value !== 'object' ||
    value === null ||
    !('refusals' in value) ||
    !Array.isArray(value.refusals)
  )
    throw new Error('INVALID_RESPONSE');
  const result: Array<
    Pick<RestitchScreen, 'slot' | 'materialId' | 'checksum'> & { settingsRevision?: string }
  > = [];
  const counts = new Map<string, number>();
  for (const item of value.refusals) {
    if (
      typeof item !== 'object' ||
      item === null ||
      (item.slot !== 'start' && item.slot !== 'end') ||
      typeof item.materialId !== 'string' ||
      !/^[0-9a-f-]{36}$/iu.test(item.materialId) ||
      typeof item.checksum !== 'string' ||
      !/^[0-9a-f]{32}$/iu.test(item.checksum) ||
      ('settingsRevision' in item &&
        (typeof item.settingsRevision !== 'string' || item.settingsRevision.length > 128))
    )
      throw new Error('INVALID_RESPONSE');
    const key = JSON.stringify([item.settingsRevision ?? scope, item.slot]);
    const count = (counts.get(key) ?? 0) + 1;
    if (count > RESTITCH_SCREEN_REFUSAL_LIMIT) throw new Error('INVALID_RESPONSE');
    counts.set(key, count);
    result.push({
      slot: item.slot,
      materialId: item.materialId,
      checksum: item.checksum,
      ...(typeof item.settingsRevision === 'string' && item.settingsRevision.length <= 128
        ? { settingsRevision: item.settingsRevision }
        : {})
    });
  }
  return result;
}

/** Probe this installation before a cloud lease, rather than claiming with the page's version. */
export async function agentRestitchContractVersion(): Promise<number> {
  const health = await request<Partial<HealthResponse>>('/api/health', 'GET');
  const contracts = normalizeToolContracts(health.toolContracts);
  if (
    !toolContractCompatible('teamWorkspace', contracts) ||
    !toolContractCompatible('stitcher', contracts)
  )
    throw new Error('AGENT_UPDATE_REQUIRED');
  const reported = health.toolContracts?.teamRestitchSources;
  const version = reported === undefined ? 1 : reported;
  if (!Number.isSafeInteger(version) || version < 1) throw new Error('AGENT_UPDATE_REQUIRED');
  // A newer installed protocol does not teach this page how to speak it.
  return Math.min(version, AGENT_TOOL_CONTRACTS.teamRestitchSources);
}

export async function agentCanRestitchFromSpace(): Promise<RestitchCapability> {
  try {
    const health = await request<Partial<HealthResponse>>('/api/health', 'GET');
    const contracts = health.toolContracts ?? {};
    return toolContractCompatible('teamWorkspace', contracts) &&
      toolContractCompatible('stitcher', contracts) &&
      restitchSourcesSupported(contracts)
      ? 'yes'
      : 'too-old';
  } catch {
    return 'unreachable';
  }
}

/**
 * Whether the app compresses a downloaded file before saving it (013 B5).
 *
 * No contract of its own: the step shipped in 1.1.0, the same release that first declared
 * the stitcher contract, and every app since carries both. An app before that would ignore
 * the step and save the original untouched, so the stitcher contract is the honest marker.
 */
export function localCompressSupported(contracts: ToolContracts): boolean {
  return toolContractCompatible('teamWorkspace', contracts) && (contracts.stitcher ?? 0) >= 1;
}

export async function agentCanRestitch(automaticEndFrame = false): Promise<RestitchCapability> {
  try {
    const health = await request<Partial<HealthResponse>>('/api/health', 'GET');
    const contracts = health.toolContracts ?? {};
    return toolContractCompatible('teamWorkspace', contracts) &&
      toolContractCompatible('stitcher', contracts) &&
      (!automaticEndFrame || (contracts.teamRestitchAutomaticFrame ?? 0) >= 1)
      ? 'yes'
      : 'too-old';
  } catch {
    // Not running, not reachable, or not paired with this page: whichever it is, the app
    // never answered, so nothing is known about its age.
    return 'unreachable';
  }
}

/**
 * 057 T119: whether Soty on this computer can make an R2 space's re-stitched variations now —
 * reachable, a stitcher, and speaking the space's storage (team workspace contract 3), which is
 * how its runs read the source and write the output.
 */
export async function agentCanRunSpaceVariants(): Promise<RestitchCapability> {
  return (await spaceVariantAgent()).restitch;
}

export interface SpaceVariantAgent {
  restitch: RestitchCapability;
  /**
   * Whether it can be handed several variations at once. An agent from before
   * `teamRestitchParallel` kept one slot of findings for all its runs, so it is handed one
   * variation at a time, as it always was.
   */
  together: boolean;
  /** 086: whether it can cut a video tail from candidates handed with a run. */
  tailVideo?: boolean;
}

/** `agentCanRunSpaceVariants`, and how the variations may be handed over — from one answer. */
export async function spaceVariantAgent(): Promise<SpaceVariantAgent> {
  try {
    const health = await request<Partial<HealthResponse>>('/api/health', 'GET');
    const contracts = health.toolContracts ?? {};
    const able =
      toolContractCompatible('teamWorkspace', contracts) &&
      toolContractCompatible('stitcher', contracts) &&
      spaceStorageAgentSupported(contracts);
    return {
      restitch: able ? 'yes' : 'too-old',
      together: able && teamRestitchParallelSupported(contracts),
      tailVideo:
        able &&
        Array.isArray(health.capabilities) &&
        health.capabilities.includes('restitch-tail-video-v1')
    };
  } catch {
    return { restitch: 'unreachable', together: false, tailVideo: false };
  }
}

export async function startTeamAgentProcess(
  input: TeamAgentProcessRequest
): Promise<TeamFileOperationResult> {
  if (input.toolId === 'translation') throw new Error('FEATURE_RETIRED');

  const health = await request<Partial<HealthResponse>>('/api/health', 'GET');
  if (!toolContractCompatible('teamWorkspace', health.toolContracts ?? {})) {
    throw new Error('AGENT_UPDATE_REQUIRED');
  }
  // The inserts export is a capability of its own (`inserts`), not a tool page's contract.
  if (input.toolId === 'inserts' && !insertsExportSupported(health.toolContracts ?? {})) {
    throw new Error('AGENT_UPDATE_REQUIRED');
  }
  const tool =
    input.toolId === 'inserts'
      ? 'teamWorkspace'
      : input.toolId === 'landingOptimizer'
        ? 'landingOptimizer'
        : input.toolId === 'transcription'
          ? 'transcription'
          : input.toolId === 'restitch'
            ? 'stitcher'
            : 'compressor';
  if (!toolContractCompatible(tool, health.toolContracts ?? {})) {
    throw new Error('AGENT_UPDATE_REQUIRED');
  }
  // 057: a run opened in an R2 space reads and writes through space-storage, and only an agent
  // that speaks R2 (team workspace contract 3) is handed it.
  const space = isSpaceRun(input.operationId);
  if (space && !spaceStorageAgentSupported(health.toolContracts ?? {})) {
    throw new Error('AGENT_UPDATE_REQUIRED');
  }
  const value: unknown = await requestBody('/api/team/process', {
    ...input,
    ...(space
      ? spaceAgentEndpoints()
      : { transferUrl: teamTransferRangeUrl(), cloudBaseUrl: teamCloudBaseUrl() })
  });
  const parsed = parseTeamFileOperationResult(value);
  if (!parsed) throw new Error('INVALID_RESPONSE');
  return parsed;
}

export interface TeamLibraryAgentProcessRequest {
  operationId: string;
  teamId: string;
  requirementId: string;
  attemptId: string;
  agentInstanceId: string;
  kind: LibraryJobKind;
  variant: string;
  sourceVersion: string;
  leaseToken: string;
  sourceGrant: TeamTransferGrant;
  finalizeGrant: TeamTransferGrant;
  options: unknown;
}

export async function startTeamLibraryAgentProcess(
  input: TeamLibraryAgentProcessRequest
): Promise<TeamFileOperationResult> {
  const health = await request<Partial<HealthResponse>>('/api/health', 'GET');
  if (!toolContractCompatible('teamWorkspace', health.toolContracts ?? {})) {
    throw new Error('AGENT_UPDATE_REQUIRED');
  }
  const tool = input.kind === 'landing_optimization' ? 'landingOptimizer' : 'transcription';
  if (!toolContractCompatible(tool, health.toolContracts ?? {})) {
    throw new Error('AGENT_UPDATE_REQUIRED');
  }
  const value: unknown = await requestBody('/api/team/library/process', {
    ...input,
    transferUrl: teamTransferRangeUrl(),
    cloudBaseUrl: teamCloudBaseUrl()
  });
  const parsed = parseTeamFileOperationResult(value);
  if (!parsed) throw new Error('INVALID_RESPONSE');
  return parsed;
}

export async function cancelTeamLibraryAgentProcess(attemptId: string): Promise<boolean> {
  const value = await requestBody<{ canceled?: unknown }>(
    `/api/team/library/process/${encodeURIComponent(attemptId)}/cancel`,
    {}
  );
  return value.canceled === true;
}

/**
 * Asks the local app for a poster frame of a video Drive has no thumbnail for.
 *
 * Resolves false when this build cannot make one — the tile then keeps the kind
 * glyph, which is where it was before. The grant is the one minted for reading
 * the file; the agent hands the picture straight to the cloud with it.
 */
export async function requestTeamPosterFrame(input: {
  materialId: string;
  grant: TeamTransferGrant;
}): Promise<boolean> {
  const health = await request<Partial<HealthResponse>>('/api/health', 'GET');
  if (!teamPosterFrameSupported(health.toolContracts ?? {})) return false;
  try {
    const value = await requestBody<{ stored?: unknown }>('/api/team/poster', {
      ...input,
      transferUrl: teamTransferRangeUrl(),
      // The picture goes back to the transfer function, which owns the cache
      // the whole interface already reads.
      cloudBaseUrl: teamTransferRangeUrl().replace(/\/range$/u, '')
    });
    return value.stored === true;
  } catch {
    // A video whose first second will not decode, a file that vanished, an
    // agent that went away: none of them is worth surfacing over a picture.
    return false;
  }
}

/**
 * 057 T047: one picture job of an R2 space for this computer's Soty — a format the uploading
 * browser could not read (HEVC, PDF…), or a video's codec and frame rate. The agent reads the
 * file with the job's source ticket, makes what is missing with its ffmpeg under the power
 * governor, and hands it to space-storage itself; the page only passes the job on. False when
 * this Soty cannot (older contract, busy, gone) — the job's lease then simply runs out.
 */
export async function requestSpaceDerivatives(job: SpaceDerivativeJob): Promise<boolean> {
  try {
    const value = await requestBody<{ state?: unknown }>('/api/team/space/derivatives', {
      job,
      ...spaceAgentEndpoints()
    });
    return typeof value.state === 'string';
  } catch {
    return false;
  }
}

/** Whether this computer's Soty can take R2 picture jobs: asked before one is claimed. */
export async function spaceDerivativesAgentReady(): Promise<boolean> {
  try {
    const health = await request<Partial<HealthResponse>>('/api/health', 'GET');
    return spaceStorageAgentSupported(health.toolContracts ?? {});
  } catch {
    return false;
  }
}

/**
 * Whether this computer's Soty is here, paired and able to carry the parts of an R2 upload the
 * browser could not send (agent `team-bridge/space-part-relay.ts`). Asked at the moment the
 * browser has failed to reach R2; a few seconds at most, never an error.
 */
export async function spacePartRelayReady(): Promise<boolean> {
  try {
    const health = await request<Partial<HealthResponse>>(
      '/api/health',
      'GET',
      AbortSignal.timeout(3_000)
    );
    return health.capabilities?.includes('space-part-relay') === true;
  } catch {
    return false;
  }
}

/** Parts this page hands the agent at once: what the agent carries (it refuses more with 429). */
const SPACE_PART_RELAY_SLOTS = 4;
let spacePartRelayBusy = 0;
const spacePartRelayWaiting: Array<() => void> = [];

/**
 * One part of an R2 upload, sent by this computer's Soty to the URL the server signed for the
 * member's own upload. R2's answer comes back as it was; `null` when R2 never answered the agent
 * either. Throws when the agent itself could not be asked.
 */
export async function relaySpacePart(input: {
  url: string;
  contentMd5: string;
  body: Blob;
  signal?: AbortSignal;
}): Promise<{ status: number; etag: string | null } | null> {
  if (!pairingToken()) throw new PairingRequiredError(false);
  if (spacePartRelayBusy >= SPACE_PART_RELAY_SLOTS)
    await new Promise<void>(resolve => spacePartRelayWaiting.push(resolve));
  else spacePartRelayBusy += 1;
  try {
    input.signal?.throwIfAborted();
    // The fields go first: the agent reads them before the part's bytes.
    const body = new FormData();
    body.append('url', input.url);
    body.append('contentMd5', input.contentMd5);
    body.append('part', input.body, 'part');
    let response: Response;
    try {
      response = await fetch(agentUrl + '/api/team/space/part', {
        method: 'POST',
        headers: { 'x-session-token': pairingToken() },
        body,
        cache: 'no-store',
        ...(input.signal ? { signal: input.signal } : {}),
        ...privateNetworkInit
      });
    } catch (error) {
      // The person stopped the upload: nothing was wrong with the link.
      input.signal?.throwIfAborted();
      reportRequestFailure('connection_failed');
      throw new Error('CONNECTION_FAILED', { cause: error });
    }
    if (response.status === 502) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    const value = (await assertOk(response)) as { status?: unknown; etag?: unknown };
    if (typeof value.status !== 'number') throw new Error('INVALID_RESPONSE');
    return { status: value.status, etag: typeof value.etag === 'string' ? value.etag : null };
  } finally {
    // The slot passes straight to the next part waiting for it.
    const next = spacePartRelayWaiting.shift();
    if (next) next();
    else spacePartRelayBusy -= 1;
  }
}

/** Stops a download the app is running, transfer and local work together. */
export async function cancelTeamDownload(operationId: string): Promise<boolean> {
  const value = await requestBody<{ canceled?: unknown }>(
    `/api/team/download/${encodeURIComponent(operationId)}/cancel`,
    {}
  );
  return value.canceled === true;
}

export async function cancelTeamAgentProcess(operationId: string): Promise<boolean> {
  const value = await requestBody<{ canceled?: unknown }>(
    `/api/team/process/${encodeURIComponent(operationId)}/cancel`,
    {}
  );
  return value.canceled === true;
}

/**
 * Holds the local half of a running team operation, or lets it go again.
 *
 * Resolves false when this build of the local app cannot hold anything — an
 * older agent, a transfer rather than an encode, a moment between two children.
 * The caller keeps its queue paused either way; what changes is only what it
 * can honestly say about the file already in flight.
 */
export async function pauseTeamAgentProcess(
  operationId: string,
  paused: boolean
): Promise<boolean> {
  const health = await request<Partial<HealthResponse>>('/api/health', 'GET');
  if (!teamProcessPauseSupported(health.toolContracts ?? {})) return false;
  try {
    const value = await requestBody<{ paused?: unknown }>(
      `/api/team/process/${encodeURIComponent(operationId)}/pause`,
      { paused }
    );
    return value.paused === paused;
  } catch {
    // NOT_PAUSABLE (409) and a vanished operation (404) are both answers, not
    // failures: the queue's own pause stands regardless.
    return false;
  }
}

export function landingGallerySelect(): Promise<LandingPreviewState> {
  return request<LandingPreviewState>('/api/landing-preview/select', 'POST');
}

export function landingGalleryOpen(paths: string[]): Promise<LandingPreviewState> {
  return requestBody<LandingPreviewState>('/api/landing-preview/open', { paths });
}

/**
 * Recover a dropped folder's local path from a sample file inside it (browsers hide the path). The
 * caller opens the returned path through {@link landingGalleryOpen}, so drag-and-drop lands on the
 * same catalogue the picker would. Resolves to `null` when the folder can't be located on disk.
 */
export function landingGalleryResolveDrop(sample: DroppedFolderSample): Promise<string | null> {
  return requestBody<{ path: string | null }>('/api/landing-preview/resolve-drop', sample).then(
    result => result.path
  );
}

export async function landingGalleryOpenTeamSpace(
  snapshot: TeamLandingPreviewCatalogRequest
): Promise<LandingPreviewState> {
  const health = await request<Partial<HealthResponse>>('/api/health', 'GET');
  if ((health.toolContracts?.teamWorkspace ?? 0) < TEAM_LANDING_RENDER_CONTRACT) {
    throw new Error('AGENT_UPDATE_REQUIRED');
  }
  return requestBody<LandingPreviewState>('/api/landing-preview/team-space', snapshot);
}

export function landingGalleryActivate(catalogId: string): Promise<LandingPreviewState> {
  return request<LandingPreviewState>(
    `/api/landing-preview/catalogs/${encodeURIComponent(catalogId)}/activate`,
    'POST'
  );
}

export function landingGalleryRefresh(
  mode: 'changed' | 'all' | 'current',
  landingId?: string
): Promise<LandingPreviewState> {
  return requestBody<LandingPreviewState>('/api/landing-preview/refresh', {
    mode,
    ...(landingId ? { landingId } : {})
  });
}

export function landingGalleryCancel(): Promise<LandingPreviewState> {
  return request<LandingPreviewState>('/api/landing-preview/cancel', 'POST');
}

export function landingGalleryReveal(landingId: string): Promise<LandingPreviewState> {
  return request<LandingPreviewState>(
    `/api/landing-preview/landings/${encodeURIComponent(landingId)}/reveal`,
    'POST'
  );
}

export function landingGalleryOpenExtracted(landingId: string): Promise<LandingPreviewState> {
  return request<LandingPreviewState>(
    `/api/landing-preview/landings/${encodeURIComponent(landingId)}/open-extracted`,
    'POST'
  );
}

export function landingGalleryClearCache(): Promise<LandingPreviewState> {
  return request<LandingPreviewState>('/api/landing-preview/cache', 'DELETE');
}

export function landingGalleryRemoveCatalog(catalogId: string): Promise<LandingPreviewState> {
  return request<LandingPreviewState>(
    `/api/landing-preview/catalogs/${encodeURIComponent(catalogId)}`,
    'DELETE'
  );
}

export function landingGallerySettings(
  partial: Partial<LandingPreviewRenderSettings>
): Promise<LandingPreviewState> {
  return requestBody<LandingPreviewState>('/api/landing-preview/settings', partial);
}
export async function uploadForm<T>(url: string, body: FormData): Promise<T> {
  let response: Response;
  try {
    response = await fetch(agentUrl + url, {
      method: 'POST',
      headers: { 'x-session-token': pairingToken() },
      body,
      ...privateNetworkInit
    });
  } catch (error) {
    reportRequestFailure('connection_failed');
    throw new Error('CONNECTION_FAILED', { cause: error });
  }
  return assertOk(response) as Promise<T>;
}
export async function trimVideoForUpload(
  file: File,
  defaults: import('@video-compressor/shared').TeamRestitchDefaults,
  signal?: AbortSignal
): Promise<File> {
  if (!pairingToken()) throw new PairingRequiredError(false);
  const body = new FormData();
  body.append('options', JSON.stringify({ defaults }));
  body.append('file', file);
  const response = await fetch(agentUrl + '/api/team/uploads/trim', {
    method: 'POST',
    headers: { 'x-session-token': pairingToken() },
    body,
    signal,
    ...privateNetworkInit
  });
  if (response.status === 404) throw new Error('AGENT_UPDATE_REQUIRED');
  if (!response.ok) await assertOk(response);
  const trimmed = await response.blob();
  if (trimmed.size === 0 || trimmed.type !== 'video/mp4') throw new Error('PROCESS_FAILED');
  return new File([trimmed], file.name, { type: trimmed.type });
}

export async function uploadLandingZip(file: File): Promise<LandingState> {
  const body = new FormData();
  // Size/lastModified let the agent match the dropped archive back to the
  // original on disk (findDroppedSource) so the optimized result lands next to
  // it, mirroring the video compressor's "next to originals" behavior.
  body.append('signature', `${file.name}:${file.size}:${file.lastModified}`);
  body.append('size', String(file.size));
  body.append('lastModified', String(file.lastModified));
  body.append('file', file, file.name);
  return uploadForm<LandingState>('/api/landing/upload/zip', body);
}
export async function landingFolderBegin(name: string): Promise<LandingState> {
  return requestBody<LandingState>('/api/landing/upload/folder/begin', { name });
}
export async function landingFolderFile(relPath: string, file: File): Promise<{ ok: boolean }> {
  const body = new FormData();
  body.append('relPath', relPath);
  body.append('file', file, file.name);
  return uploadForm<{ ok: boolean }>('/api/landing/upload/folder/file', body);
}
export async function landingFolderFinish(): Promise<LandingState> {
  return request<LandingState>('/api/landing/upload/folder/finish', 'POST');
}

export interface TranscriptionSelectionResponse {
  state: TranscriptionState;
  warnings: SelectionWarning[];
}
export function transcriptionSettings(
  patch: Partial<TranscriptionSettings>
): Promise<TranscriptionState> {
  return requestBody<TranscriptionState>('/api/transcription/settings', patch);
}
export function transcriptionSelect(): Promise<TranscriptionSelectionResponse> {
  return request<TranscriptionSelectionResponse>('/api/transcription/select', 'POST');
}
export function transcriptionAddLocalFiles(
  paths: string[]
): Promise<TranscriptionSelectionResponse> {
  return requestBody<TranscriptionSelectionResponse>(
    '/api/transcription/files/add',
    { paths },
    'POST',
    AbortSignal.timeout(10_000)
  );
}
export async function transcriptionUpload(file: File): Promise<TranscriptionSelectionResponse> {
  const body = new FormData();
  body.append('signature', `${file.name}:${file.size}:${file.lastModified}`);
  body.append('size', String(file.size));
  body.append('lastModified', String(file.lastModified));
  body.append('file', file, file.name);
  return uploadForm<TranscriptionSelectionResponse>('/api/transcription/files/upload', body);
}
export function transcriptionStart(
  ids: string[],
  quality?: TranscriptionQualityMode
): Promise<TranscriptionState> {
  return requestBody<TranscriptionState>('/api/transcription/start', {
    ids,
    ...(quality ? { quality } : {})
  });
}
export function transcriptionModelDownload(
  options: { quality?: TranscriptionQualityMode; speechOnly?: boolean } = {}
): Promise<TranscriptionState> {
  return requestBody<TranscriptionState>('/api/transcription/model/download', options);
}
export function transcriptionPause(id: string, paused: boolean): Promise<TranscriptionState> {
  return requestBody<TranscriptionState>(
    `/api/transcription/jobs/${encodeURIComponent(id)}/pause`,
    { paused }
  );
}
export function transcriptionModelCancel(): Promise<TranscriptionState> {
  return request<TranscriptionState>('/api/transcription/model/cancel', 'POST');
}
export function transcriptionCancel(id: string): Promise<TranscriptionState> {
  return request<TranscriptionState>(
    `/api/transcription/jobs/${encodeURIComponent(id)}/cancel`,
    'POST'
  );
}
export function transcriptionCancelAll(): Promise<TranscriptionState> {
  return request<TranscriptionState>('/api/transcription/cancel-all', 'POST');
}
/** Names the spoken language of one file by hand; `auto` hands the question back. */
export function transcriptionJobLanguage(
  id: string,
  language: string
): Promise<TranscriptionState> {
  return requestBody<TranscriptionState>(
    `/api/transcription/jobs/${encodeURIComponent(id)}/language`,
    { language }
  );
}
export function transcriptionRetry(id: string): Promise<TranscriptionState> {
  return request<TranscriptionState>(
    `/api/transcription/jobs/${encodeURIComponent(id)}/retry`,
    'POST'
  );
}
export function transcriptionRemove(id: string): Promise<TranscriptionState> {
  return request<TranscriptionState>(`/api/transcription/jobs/${encodeURIComponent(id)}`, 'DELETE');
}
export function transcriptionRemoveMany(ids: string[]): Promise<TranscriptionState> {
  return requestBody<TranscriptionState>('/api/transcription/jobs/remove', { ids });
}
export function transcriptionClearFinished(): Promise<TranscriptionState> {
  return request<TranscriptionState>('/api/transcription/completed', 'DELETE');
}
export function transcriptionReveal(id: string): Promise<TranscriptionState> {
  return request<TranscriptionState>(
    `/api/transcription/jobs/${encodeURIComponent(id)}/reveal`,
    'POST'
  );
}
export function transcriptionDocument(
  id: string,
  signal?: AbortSignal
): Promise<TranscriptionDocument> {
  return request<TranscriptionDocument>(
    `/api/transcription/jobs/${encodeURIComponent(id)}/document`,
    'GET',
    signal
  );
}
export function transcriptionMediaStatus(
  id: string,
  signal?: AbortSignal
): Promise<TranscriptionMediaPreview> {
  return request<TranscriptionMediaPreview>(
    `/api/transcription/jobs/${encodeURIComponent(id)}/media/status`,
    'GET',
    signal
  );
}
export function transcriptionMediaPrepare(id: string): Promise<TranscriptionMediaPreview> {
  return request<TranscriptionMediaPreview>(
    `/api/transcription/jobs/${encodeURIComponent(id)}/media/prepare`,
    'POST'
  );
}
export function transcriptionMediaCancel(id: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    `/api/transcription/jobs/${encodeURIComponent(id)}/media/cancel`,
    'POST'
  );
}

async function assertOk(response: Response) {
  // Decided before the body is read: a 401 came *from* the Agent, so it is
  // running and only this token is stale — the normal state after a restart
  // minted a new one. Parsing first would turn an unparseable 401 body into a
  // generic failure and cost us that fact.
  if (response.status === 401) {
    reportRequestFailure('unauthorized');
    throw new PairingRequiredError(true);
  }
  const body = await response.json();
  if (!response.ok) {
    if (response.status === 403 && body?.error === 'ENTITLEMENT_REQUIRED')
      reportRequestFailure('forbidden');
    const error = Object.assign(new Error(body.error || 'AGENT_ERROR'), {
      status: response.status
    });
    // A refusal can say which of its reasons it was — "this file has a variable
    // frame rate" rather than "this file type is not supported". The reason
    // travels beside the code so a caller can say the true sentence.
    if (typeof body.reason === 'string') Object.assign(error, { reason: body.reason });
    throw error;
  }
  return body;
}
