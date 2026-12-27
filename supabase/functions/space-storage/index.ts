import { createClient } from 'npm:@supabase/supabase-js@2';
import { AwsClient } from 'npm:aws4fetch@1.0.20';
import { BUILD_ID } from '../../../packages/shared/dist/release.js';
import { authorizeCaller } from '../_shared/auth.ts';
import { allowedBrowserOrigins, corsHeadersForRequest, corsPreflight } from '../_shared/cors.ts';
import {
  errorResponse,
  mapUnknownError,
  successResponse,
  TeamFunctionError
} from '../_shared/errors.ts';
import { readSpaceR2Config, SpaceR2, TailPoolR2 } from '../_shared/r2-space.ts';
import { writeSpaceStorageJournal } from '../_shared/space-storage-journal.ts';
import { restitchChoiceBuildNote } from '../_shared/restitch-choice-build.ts';
import { parseJsonBody } from '../_shared/validation.ts';
import { parseCatalogVariantRunCommand, runCatalogVariant } from './catalog-variants.ts';
import {
  catalogReinsertRoute,
  CATALOG_REINSERT_ROUTES,
  type CatalogReinsertRoute
} from './catalog-reinsert.ts';
import { tailPoolRoute, TAIL_POOL_ROUTES, type TailPoolRoute } from './tail-pool.ts';
import {
  claimSpriteRebuild,
  finishSpriteRebuild,
  rebuiltSprites,
  stageSpriteRebuild
} from './sprite-rebuild.ts';
import {
  claimPageUpdaterSpare,
  completePageUpdaterSpare,
  heartbeatPageUpdaterSpare
} from './updater-spare-page.ts';
import { publicFunctionEndpoint } from '../_shared/function-endpoints.ts';
import {
  claimDerivativeJob,
  finishAgentDerivative,
  parseDeclareCommand,
  stageAgentDerivatives
} from './derivatives.ts';
import { createSpace } from './create.ts';
import {
  localEpochReader,
  localShareResolver,
  localSpaceReadPrefix,
  parseEpoch,
  readLocalSpaceReadConfig,
  serveLocalSpaceRead,
  spaceReadBucket,
  type LocalSpaceReadConfig
} from './files.ts';
import {
  parseCreateSpaceCommand,
  requireSpaceStorageClient,
  spaceRpcError,
  spaceStorageClient,
  spaceStorageRouteMatch,
  spaceStorageRoutePath,
  SPACE_STORAGE_TICKET_ROUTES
} from './handler.ts';
import {
  emptyTrash,
  mutateMaterials,
  parseMutateCommand,
  parseReadMaterialsCommand,
  parseTrashEmptyCommand,
  readMaterials
} from './mutate.ts';
import {
  acknowledgeProcessQuiesced,
  agentSource,
  copyProcessOutputParts,
  finalizeProcessOutput,
  issueAgentDownloadGrant,
  parseProcessStartCommand,
  signProcessOutputParts,
  startProcessOutput,
  startSpaceProcess,
  type ProcessDeps
} from './process.ts';
import {
  agentTail,
  agentTailDemand,
  drawGlobalTailVideo,
  issueTailTicket,
  readTailRange,
  tailRangeResponse
} from './tail.ts';
import {
  issueReadGrant,
  issueShareLink,
  readSpaceReadGrantConfig,
  type SpaceReadGrantConfig
} from './read.ts';
import {
  abortUpload,
  admitUpload,
  completeUpload,
  declareDerivatives,
  parseAdmitCommand,
  parseCompleteCommand,
  parsePartsCommand,
  parseShareLinkCommand,
  parseTeamCommand,
  signUploadParts
} from './uploads.ts';

/**
 * space-storage (057): the storage of Soty spaces on R2. POST only, routed by path as
 * `drive-ops` is. The handler verifies the caller's JWT itself; the client never names a bucket,
 * a key or a storage URL. Routes: `/spaces/create` (T015), `/uploads/*` (T023),
 * `/materials/mutate` and `/trash/empty` (T025), `/uploads/{id}/derivatives` and
 * `/derivatives/claim` (T047), `/read-grant` (T027), and a tool run:
 * `/process/start` and `/catalog-variants/run` (T094) for a member, `/agent/source` and
 * `/process/output/*` for the desktop agent with its operation ticket (T033/T035) — those five
 * never see a member's session.
 * On beta and dev only, `GET|HEAD /files/…` serves space reads in place of the Worker
 * (`files.ts`); under a production config that path does not exist.
 */

interface RpcCapable {
  rpc: (
    name: string,
    args: Record<string, unknown>
  ) => PromiseLike<{ data: unknown; error: { message?: string; code?: string } | null }>;
}

function serviceClient() {
  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceKey) throw new TeamFunctionError('STORAGE_UNAVAILABLE');
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
}

/** The bucket of this environment, or null until R2_SPACE_* are provisioned (T002). */
function spaceBucket(): SpaceR2 | null {
  const config = readSpaceR2Config(key => Deno.env.get(key));
  if (!config) return null;
  return new SpaceR2(
    config,
    new AwsClient({
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      service: 's3',
      region: 'auto'
    }),
    (input, init) => fetch(input, init)
  );
}

/** The same bucket for the shared tail pool's uploads: only `tail/v1/<id>` keys. */
function tailPoolBucket(): TailPoolR2 | null {
  const config = readSpaceR2Config(key => Deno.env.get(key));
  if (!config) return null;
  return new TailPoolR2(
    config,
    new AwsClient({
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      service: 's3',
      region: 'auto'
    }),
    (input, init) => fetch(input, init)
  );
}

/** A client that calls the database as the signed-in person, so it decides what they may do. */
function userRpc(jwt: string) {
  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  if (!url || !anonKey) throw new TeamFunctionError('STORAGE_UNAVAILABLE');
  const asUser = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { authorization: `Bearer ${jwt}` } }
  });
  return async (name: string, args: Record<string, unknown>) => {
    const { data, error } = await (asUser as unknown as RpcCapable).rpc(name, args);
    if (error) throw spaceRpcError(error, name);
    return data;
  };
}

let grantConfig: Promise<SpaceReadGrantConfig | null> | null = null;
let localReadConfig: Promise<LocalSpaceReadConfig | null> | null = null;
let localShare: ReturnType<typeof localShareResolver> | null = null;
let localEpoch: ((teamId: string) => Promise<bigint | null>) | null = null;

/** The beta read route (`files.ts`). Its answers are the Worker's, CORS included. */
async function localSpaceRead(request: Request, prefix: string): Promise<Response> {
  localReadConfig ??= readLocalSpaceReadConfig(key => Deno.env.get(key));
  const config = await localReadConfig;
  const r2 = config ? spaceBucket() : null;
  localEpoch ??= localEpochReader(async teamId => {
    const { data, error } = await (serviceClient() as unknown as RpcCapable).rpc(
      'service_space_read_epoch',
      { p_team: teamId }
    );
    if (error) throw new Error('Epoch lookup failed');
    return parseEpoch(data);
  });
  localShare ??= localShareResolver(async token => {
    const { data, error } = await (serviceClient() as unknown as RpcCapable).rpc(
      'service_space_share_open',
      { p_token: token }
    );
    if (error) throw new Error('Share lookup failed');
    return data;
  });
  return serveLocalSpaceRead(request, prefix, {
    shareResolve: localShare,
    config,
    bucket: r2 ? spaceReadBucket(r2, request.signal) : null,
    epoch: localEpoch,
    allowedOrigins: [...allowedBrowserOrigins()],
    nowSeconds: () => Math.floor(Date.now() / 1000)
  });
}

/**
 * `/agent/tail` (086): the shared tail pool's `/agent/source`. `POST` trades the ticket for the
 * address (this route); `GET ?ticket=` with a `Range` reads the bytes for the agent, because no
 * member's read grant opens a `tail/v1/` key. A ticket that ran out is a 401 on the read, which
 * is what sends the agent back to trade (as the files host's 401 does for a space's file).
 */
async function serveAgentTail(request: Request, cors: Record<string, string>): Promise<Response> {
  const service = serviceClient();
  const rpc = async (name: string, args: Record<string, unknown>) => {
    const { data, error } = await (service as unknown as RpcCapable).rpc(name, args);
    if (error) throw spaceRpcError(error, name);
    return data;
  };
  if (request.method === 'GET') {
    try {
      const bucket = spaceBucket();
      if (!bucket) throw new TeamFunctionError('STORAGE_UNAVAILABLE');
      const read = await readTailRange(
        {
          ticket: new URL(request.url).searchParams.get('ticket'),
          range: request.headers.get('range'),
          copy: new URL(request.url).searchParams.get('copy')
        },
        { rpc, bucket, signal: request.signal }
      );
      return tailRangeResponse(read, cors);
    } catch (error) {
      if (error instanceof TeamFunctionError && error.code === 'EXPIRED') {
        const answer = errorResponse(error, cors);
        return new Response(answer.body, { status: 401, headers: answer.headers });
      }
      throw error;
    }
  }
  if (request.method !== 'POST') throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  requireSpaceStorageClient(request.headers);
  const body = await parseJsonBody(request);
  if (!body.ok) throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  // 19.12: the same ticket reports a shape the agent had to encode because no copy existed.
  if (spaceStorageRoutePath(new URL(request.url)) === '/agent/tail-demand')
    return successResponse(await agentTailDemand(body.value, { rpc }), cors);
  return successResponse(
    await agentTail(
      body.value,
      { rpc },
      publicFunctionEndpoint(request, 'space-storage/agent/tail')
    ),
    cors
  );
}

const noteBuild = restitchChoiceBuildNote('space-storage');

Deno.serve(async request => {
  const preflight = corsPreflight(request);
  if (preflight) return preflight;
  if (request.method === 'GET' || request.method === 'HEAD') {
    const prefix = localSpaceReadPrefix(new URL(request.url));
    if (prefix !== null) return localSpaceRead(request, prefix);
  }
  const browserCors = corsHeadersForRequest(request);
  if (request.headers.has('origin') && !browserCors) return new Response(null, { status: 403 });
  const cors = browserCors ?? {};

  try {
    const ticketPath = spaceStorageRoutePath(new URL(request.url));
    if (ticketPath === '/agent/tail' || ticketPath === '/agent/tail-demand')
      return await serveAgentTail(request, cors);
    if (request.method !== 'POST')
      throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
    const { route, uploadId } = spaceStorageRouteMatch(spaceStorageRoutePath(new URL(request.url)));
    requireSpaceStorageClient(request.headers);
    const body = await parseJsonBody(request);
    if (!body.ok) throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
    const service = serviceClient();
    const rpc = async (name: string, args: Record<string, unknown>) => {
      const { data, error } = await (service as unknown as RpcCapable).rpc(name, args);
      if (error) throw spaceRpcError(error, name);
      return data;
    };
    void noteBuild(rpc);
    const client = spaceStorageClient(request.headers, BUILD_ID);
    const journal = (entry: unknown) => writeSpaceStorageJournal(service, entry);
    const readGrantConfig = async () => {
      grantConfig ??= readSpaceReadGrantConfig(key => Deno.env.get(key));
      return grantConfig;
    };

    if (route === '/agent/derivatives/stage' || route === '/agent/derivatives/finish') {
      // The agent's derivative backfill (T047): the lease token is the authority.
      const bucket = spaceBucket();
      if (!bucket) throw new TeamFunctionError('STORAGE_UNAVAILABLE');
      const lease = {
        actorId: null,
        rpc,
        bucket,
        journal,
        operationId: crypto.randomUUID(),
        client,
        signal: request.signal
      };
      return successResponse(
        route === '/agent/derivatives/stage'
          ? await stageAgentDerivatives(body.value, lease)
          : await finishAgentDerivative(body.value, lease),
        cors
      );
    }

    if (SPACE_STORAGE_TICKET_ROUTES.has(route)) {
      // The agent: its ticket is the authority, checked by the database when it is spent.
      const agent: ProcessDeps = {
        actorId: null,
        rpc,
        bucket: route === '/agent/source' ? null : spaceBucket(),
        readGrant: route === '/agent/source' ? await readGrantConfig() : null,
        journal,
        operationId: crypto.randomUUID(),
        client,
        signal: request.signal
      };
      if (route === '/agent/source')
        return successResponse(await agentSource(body.value, agent), cors);
      if (!agent.bucket) throw new TeamFunctionError('STORAGE_UNAVAILABLE');
      if (route === '/process/output/start')
        return successResponse(await startProcessOutput(body.value, agent), cors);
      if (route === '/process/output/parts')
        return successResponse(await signProcessOutputParts(body.value, agent), cors);
      if (route === '/process/output/copy')
        return successResponse(await copyProcessOutputParts(body.value, agent), cors);
      if (route === '/process/output/finalize')
        return successResponse(await finalizeProcessOutput(body.value, agent), cors);
      return successResponse(await acknowledgeProcessQuiesced(body.value, agent), cors);
    }

    const { jwt, userId } = await authorizeCaller(request, service);

    if (route === '/spaces/create') {
      const created = await createSpace(parseCreateSpaceCommand(body.value), {
        actorId: userId,
        rpc,
        journal,
        operationId: crypto.randomUUID(),
        client
      });
      return successResponse(created, cors);
    }
    const base = { actorId: userId, rpc, journal, operationId: crypto.randomUUID(), client };
    if (route === '/materials/mutate')
      return successResponse(await mutateMaterials(parseMutateCommand(body.value), base), cors);
    if (route === '/materials/read')
      return successResponse(
        await readMaterials(parseReadMaterialsCommand(body.value), base),
        cors
      );
    if (route === '/trash/empty')
      return successResponse(await emptyTrash(parseTrashEmptyCommand(body.value), base), cors);
    if (route === '/process/start')
      return successResponse(
        await startSpaceProcess(parseProcessStartCommand(body.value), {
          ...base,
          bucket: null,
          readGrant: null
        }),
        cors
      );
    if (route === '/catalog-variants/run')
      return successResponse(
        await runCatalogVariant(parseCatalogVariantRunCommand(body.value), {
          ...base,
          bucket: null,
          readGrant: null,
          sourceUrl: publicFunctionEndpoint(request, 'space-storage/agent/source'),
          tailUrl: publicFunctionEndpoint(request, 'space-storage/agent/tail')
        }),
        cors
      );
    if ((CATALOG_REINSERT_ROUTES as readonly string[]).includes(route))
      return successResponse(
        await catalogReinsertRoute(route as CatalogReinsertRoute, body.value, base),
        cors
      );
    if (
      route === '/updater/claim' ||
      route === '/updater/heartbeat' ||
      route === '/updater/complete'
    ) {
      const spare = {
        ...base,
        actorId: userId,
        bucket: null,
        readGrant: null,
        signal: request.signal,
        sourceUrl: publicFunctionEndpoint(request, 'space-storage/agent/source'),
        randomToken: () =>
          btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
            .replaceAll('+', '-')
            .replaceAll('/', '_')
            .replace(/=+$/u, '')
      };
      return successResponse(
        route === '/updater/claim'
          ? await claimPageUpdaterSpare(spare, body.value)
          : route === '/updater/heartbeat'
            ? await heartbeatPageUpdaterSpare(spare, body.value)
            : await completePageUpdaterSpare(spare, body.value),
        cors
      );
    }
    if (route === '/agent/tail-global')
      return successResponse(
        await drawGlobalTailVideo({
          rpc,
          actorId: userId,
          tailUrl: publicFunctionEndpoint(request, 'space-storage/agent/tail')
        }),
        cors
      );
    if (route === '/materials/agent-grant')
      return successResponse(
        await issueAgentDownloadGrant(body.value, { ...base, bucket: null, readGrant: null }),
        cors
      );
    if ((TAIL_POOL_ROUTES as readonly string[]).includes(route)) {
      const asUser = userRpc(jwt);
      return successResponse(
        await tailPoolRoute(route as TailPoolRoute, body.value, {
          authorize: async () => {
            await asUser('admin_tail_pool', { p_action: 'authorize', p_payload: {} });
          },
          rpc,
          bucket: tailPoolBucket(),
          signal: request.signal,
          actorId: userId,
          // The administrator's agent reads the pool video it makes copies of like any agent.
          sourceGrant: (videoId: string) =>
            issueTailTicket({ rpc, actorId: userId }, null, videoId),
          tailUrl: publicFunctionEndpoint(request, 'space-storage/agent/tail')
        }),
        cors
      );
    }
    if (route === '/share-link') {
      // Called AS THE USER: the database decides who may share which file.
      const url = Deno.env.get('SUPABASE_URL');
      const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
      if (!url || !anonKey) throw new TeamFunctionError('STORAGE_UNAVAILABLE');
      const asUser = createClient(url, anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { headers: { authorization: `Bearer ${jwt}` } }
      });
      const userRpc = async (name: string, args: Record<string, unknown>) => {
        const { data, error } = await (asUser as unknown as RpcCapable).rpc(name, args);
        if (error) throw spaceRpcError(error, name);
        return data;
      };
      return successResponse(
        await issueShareLink(parseShareLinkCommand(body.value), {
          ...base,
          userRpc,
          config: await readGrantConfig()
        }),
        cors
      );
    }
    if (route === '/read-grant') {
      const config = await readGrantConfig();
      return successResponse(
        await issueReadGrant(parseTeamCommand(body.value), { ...base, config }),
        cors
      );
    }
    const bucket = spaceBucket();
    if (!bucket) throw new TeamFunctionError('STORAGE_UNAVAILABLE');
    const upload = { ...base, bucket, signal: request.signal };
    if (route === '/uploads/admit')
      return successResponse(await admitUpload(parseAdmitCommand(body.value), upload), cors);
    if (uploadId && route === '/uploads/{id}/parts')
      return successResponse(
        await signUploadParts(uploadId, parsePartsCommand(body.value), upload),
        cors
      );
    if (uploadId && route === '/uploads/{id}/complete')
      return successResponse(
        await completeUpload(uploadId, parseCompleteCommand(body.value), upload),
        cors
      );
    if (uploadId && route === '/uploads/{id}/derivatives')
      return successResponse(
        await declareDerivatives(uploadId, parseDeclareCommand(body.value), upload),
        cors
      );
    if (route === '/derivatives/claim')
      return successResponse(await claimDerivativeJob(body.value, upload), cors);
    if (route === '/sprites/claim')
      return successResponse(await claimSpriteRebuild(body.value, upload), cors);
    if (route === '/sprites/stage')
      return successResponse(await stageSpriteRebuild(body.value, upload), cors);
    if (route === '/sprites/finish')
      return successResponse(await finishSpriteRebuild(body.value, upload), cors);
    if (route === '/sprites/rebuilt')
      return successResponse(await rebuiltSprites(body.value, upload), cors);
    if (uploadId && route === '/uploads/{id}/abort')
      return successResponse(
        await abortUpload(uploadId, parseTeamCommand(body.value), upload),
        cors
      );
    throw new TeamFunctionError('NOT_FOUND', { retryable: false });
  } catch (error) {
    if (error instanceof TeamFunctionError) return errorResponse(error, cors);
    // Logged redacted by mapUnknownError; answered as this function's own retryable 503, not
    // as Drive being unavailable.
    mapUnknownError(error);
    return errorResponse(new TeamFunctionError('STORAGE_UNAVAILABLE'), cors);
  }
});
