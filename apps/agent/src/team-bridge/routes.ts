import type { CatalogVideoForegroundController } from './catalog-video-foreground.js';
import type { NativeRestitchController } from './native-restitch-controller.js';
import type { TeamScreenCache } from './screen-cache.js';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { MAX_MEDIA_UPLOAD_BYTES } from '../server/upload-limits.js';
import { recordRetiredCommand } from '../transcription/diagnostics.js';
import path from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  INSERTS_RUN_MAX_BODY_BYTES,
  LIBRARY_JOB_KINDS,
  PROCESS_INTERRUPTED,
  STITCH_ERROR_CODES,
  TEAM_ERROR_CODES,
  parseTeamTransferGrant,
  type TeamLandingRenderJob
} from '@video-compressor/shared';
import type { EventChannel } from '../server/sse.js';
import type {
  TeamAgentDownloadProcess,
  TeamAgentDownloadRequest,
  TeamDownloadBridge
} from './download.js';
import type { TeamOperationEvent } from './events.js';
import { TeamLandingRenderError, type TeamLandingRenderBridge } from './landing-gallery.js';
import type { CreativeLibraryProcessBridge, CreativeLibraryProcessRequest } from './library.js';
import type { TeamPreviewBridge, TeamPreviewTransferRequest } from './preview.js';
import type { TeamProcessBridge, TeamProcessDelegate, TeamProcessRequest } from './process.js';
import type { RestitchPrepareBridge, RestitchPrepareRequest } from './restitch-prepare.js';
import type { TeamPosterBridge, TeamPosterRequest } from './poster.js';
import { spaceDerivativeRequest, type SpaceDerivativeBridge } from './r2-derivatives.js';
import {
  relaySpacePart,
  SPACE_PART_RELAY_CONCURRENCY,
  SPACE_PART_RELAY_MAX_BYTES,
  SPACE_PART_RELAY_PATH,
  spacePartRelayMd5,
  spacePartRelayUrl
} from './space-part-relay.js';

export interface TeamBridgeRoutesDeps {
  screenCache?: TeamScreenCache;
  nativeRestitch?: NativeRestitchController;
  catalogForeground?: CatalogVideoForegroundController;
  preview: TeamPreviewBridge;
  process: TeamProcessBridge;
  poster: TeamPosterBridge;
  /** 057 T047: an R2 space's pictures the uploading browser could not make. */
  spaceDerivatives?: SpaceDerivativeBridge;
  download: TeamDownloadBridge;
  landings: TeamLandingRenderBridge;
  library: CreativeLibraryProcessBridge;
  restitch: RestitchPrepareBridge;
  trimUpload?: TeamProcessDelegate;
  /** How a relayed R2 part is sent (`space-part-relay.ts`); tests replace it. */
  spacePartFetch?: typeof fetch;
  events: EventChannel<TeamOperationEvent>;
  acceptingNewTasks: () => boolean;
}

export function registerTeamBridgeRoutes(
  app: FastifyInstance,
  {
    screenCache,
    nativeRestitch,
    catalogForeground,
    preview,
    process,
    poster,
    spaceDerivatives,
    download,
    landings,
    library,
    restitch,
    trimUpload,
    spacePartFetch,
    events,
    acceptingNewTasks
  }: TeamBridgeRoutesDeps
) {
  let trimmingUploads = 0;
  app.post('/api/team/uploads/trim', async (request, reply) => {
    if (!trimUpload) return reply.code(501).send({ error: 'AGENT_UPDATE_REQUIRED' });
    if (!acceptingNewTasks() || trimmingUploads >= 3)
      return reply.code(409).send({ error: 'WRONG_STATE' });
    trimmingUploads += 1;
    const controller = new AbortController();
    const disconnected = () => controller.abort();
    reply.raw.once('close', disconnected);
    let workspace: string | undefined;
    let disposeResult: (() => Promise<void>) | undefined;
    const cleanup = async () => {
      reply.raw.off('close', disconnected);
      try {
        await disposeResult?.();
      } finally {
        try {
          if (workspace) await rm(workspace, { recursive: true, force: true });
        } finally {
          trimmingUploads -= 1;
        }
      }
    };
    try {
      const part = await request.file({ limits: { files: 1, fileSize: MAX_MEDIA_UPLOAD_BYTES } });
      if (!part || part.fieldname !== 'file') throw new Error('INVALID_INPUT');
      const fields = part.fields.options;
      const options =
        fields && !Array.isArray(fields) && 'value' in fields && typeof fields.value === 'string'
          ? JSON.parse(fields.value)
          : null;
      if (options?.defaults?.operation !== 'unstitch') throw new Error('INVALID_INPUT');
      workspace = await mkdtemp(path.join(tmpdir(), 'soty-trim-upload-'));
      const sourceFile = path.join(workspace, 'source' + safeTrimExtension(part.filename));
      await pipeline(part.file, createWriteStream(sourceFile), { signal: controller.signal });
      if (part.file.truncated) throw new Error('LIMIT_EXCEEDED');
      const result = await trimUpload({
        operationId: randomUUID(),
        workspace,
        sourceFile,
        sourceSizeBytes: (await stat(sourceFile)).size,
        sourceVersion: null,
        sourceChecksum: null,
        options: { defaults: options.defaults },
        signal: controller.signal,
        onProgress: () => {},
        pausable: () => {}
      });
      disposeResult = result.cleanup;
      controller.signal.throwIfAborted();
      const output = createReadStream(result.file);
      output.once('close', () => void cleanup().catch(() => undefined));
      reply.raw.once('close', () => output.destroy());
      return reply.type(result.mimeType).header('Content-Length', result.sizeBytes).send(output);
    } catch (error) {
      await cleanup().catch(() => undefined);
      // The reason tells the page "nothing to cut" (upload the original) from a failed cut.
      const reason = refusalReason(error);
      return reply
        .code(422)
        .send({ error: safeErrorCode(error, 'PROCESS_FAILED'), ...(reason ? { reason } : {}) });
    }
  });
  app.get('/api/team/catalog-video/foreground/capabilities', async () => ({
    protocolVersion: catalogForeground ? 1 : 0,
    available: Boolean(catalogForeground)
  }));
  for (const action of ['prepare', 'attach'] as const)
    app.post<{ Body: unknown }>(
      '/api/team/catalog-video/foreground/' + action,
      async (request, reply) => {
        if (!catalogForeground) return reply.code(501).send({ error: 'AGENT_UPDATE_REQUIRED' });
        if (!acceptingNewTasks()) return reply.code(409).send({ error: 'UPDATE_PENDING' });
        try {
          const result = await catalogForeground[action](request.body);
          return reply.code(action === 'attach' ? 202 : 200).send(result);
        } catch (error) {
          const code =
            error instanceof Error &&
            [
              'INVALID_INPUT',
              'PERMISSION_DENIED',
              'REQUEST_REUSE_CONFLICT',
              'WRONG_STATE',
              'PROCESS_RESULT_UNCERTAIN',
              'INVALID_RESPONSE'
            ].includes(error.message)
              ? error.message
              : 'PROCESS_RESULT_UNCERTAIN';
          return reply.code(409).send({ error: code });
        }
      }
    );
  app.get<{ Querystring: { teamId?: unknown; scope?: unknown } }>(
    '/api/team/restitch/screen-refusals',
    async (request, reply) => {
      if (!screenCache) return reply.code(501).send({ error: 'AGENT_UPDATE_REQUIRED' });
      const { teamId, scope } = request.query;
      if (
        typeof teamId !== 'string' ||
        !/^[0-9a-f-]{36}$/iu.test(teamId) ||
        typeof scope !== 'string' ||
        scope.length > 128
      )
        return reply.code(400).send({ error: 'INVALID_INPUT' });
      return {
        refusals:
          scope === '*'
            ? await screenCache.refusalHistory(teamId)
            : await screenCache.refused(teamId, scope)
      };
    }
  );
  app.get('/api/team/restitch/native/capabilities', async () => ({
    protocolVersion: nativeRestitch ? 1 : 0,
    available: Boolean(nativeRestitch)
  }));
  app.post<{ Body?: unknown }>('/api/team/restitch/native/prepare', async (request, reply) => {
    if (!nativeRestitch) return reply.code(501).send({ error: 'AGENT_UPDATE_REQUIRED' });
    if (!acceptingNewTasks()) return reply.code(409).send({ error: 'UPDATE_PENDING' });
    const body = request.body;
    if (
      !record(body) ||
      typeof body.rootOperationId !== 'string' ||
      typeof body.teamId !== 'string'
    )
      return reply.code(400).send({ error: 'INVALID_INPUT' });
    try {
      return await nativeRestitch.prepare({
        rootOperationId: body.rootOperationId,
        teamId: body.teamId
      });
    } catch (error) {
      return routeFailure(reply, error, 'PROCESS_FAILED');
    }
  });
  app.post<{ Body?: unknown }>('/api/team/restitch/native/redeem', async (request, reply) => {
    if (!nativeRestitch) return reply.code(501).send({ error: 'AGENT_UPDATE_REQUIRED' });
    if (!acceptingNewTasks()) return reply.code(409).send({ error: 'UPDATE_PENDING' });
    const body = request.body;
    if (!record(body) || typeof body.enrollmentId !== 'string')
      return reply.code(400).send({ error: 'INVALID_INPUT' });
    try {
      await nativeRestitch.redeem(body.enrollmentId);
      return { ready: true };
    } catch (error) {
      return routeFailure(reply, error, 'PROCESS_FAILED');
    }
  });
  app.post<{ Body?: unknown }>('/api/team/restitch/native/download', async (request, reply) => {
    if (!nativeRestitch) return reply.code(501).send({ error: 'AGENT_UPDATE_REQUIRED' });
    if (!acceptingNewTasks()) return reply.code(409).send({ error: 'UPDATE_PENDING' });
    const body = request.body;
    if (!record(body) || typeof body.enrollmentId !== 'string')
      return reply.code(400).send({ error: 'INVALID_INPUT' });
    const input = downloadRequest(body.request);
    if (!input) return reply.code(400).send({ error: 'INVALID_INPUT' });
    try {
      return await nativeRestitch.download(body.enrollmentId, input);
    } catch (error) {
      return routeFailure(reply, error, 'DOWNLOAD_FAILED');
    }
  });
  app.post<{ Body?: unknown }>('/api/team/restitch/native/reconcile', async (request, reply) => {
    if (!nativeRestitch) return reply.code(501).send({ error: 'AGENT_UPDATE_REQUIRED' });
    const body = request.body;
    if (!record(body) || typeof body.enrollmentId !== 'string')
      return reply.code(400).send({ error: 'INVALID_INPUT' });
    try {
      return await nativeRestitch.reconcile(body.enrollmentId);
    } catch (error) {
      return routeFailure(reply, error, 'PROCESS_FAILED');
    }
  });
  app.get('/api/team/events', events.handler);
  app.get('/api/team/landings/events', events.handler);

  app.post<{ Body?: unknown }>('/api/team/landings/render', async (request, reply) => {
    if (!acceptingNewTasks()) return reply.code(409).send({ error: 'UPDATE_PENDING' });
    const input = landingRenderJob(request.body);
    if (!input) return reply.code(400).send({ error: 'INVALID_INPUT' });
    try {
      return await landings.render(input);
    } catch (error) {
      if (error instanceof TeamLandingRenderError) {
        return reply.code(409).send({ error: 'RENDER_FAILED', reason: error.reason });
      }
      return routeFailure(reply, error, 'RENDER_FAILED');
    }
  });

  app.post<{ Params: { operationId: string } }>(
    '/api/team/landings/render/:operationId/cancel',
    async (request, reply) => {
      const canceled = landings.cancel(request.params.operationId);
      if (!canceled) return reply.code(404).send({ error: 'NOT_FOUND' });
      return { canceled: true };
    }
  );

  app.post<{ Body?: unknown }>('/api/team/download', async (request, reply) => {
    if (!acceptingNewTasks()) return reply.code(409).send({ error: 'UPDATE_PENDING' });
    const input = downloadRequest(request.body);
    if (!input) return reply.code(400).send({ error: 'INVALID_INPUT' });
    try {
      return await download.download(input);
    } catch (error) {
      return routeFailure(reply, error, 'DOWNLOAD_FAILED');
    }
  });

  app.post<{ Params: { operationId: string } }>(
    '/api/team/download/:operationId/cancel',
    async (request, reply) => {
      if (nativeRestitch?.cancelOperation(request.params.operationId)) {
        await nativeRestitch.waitOperation(request.params.operationId);
        return { canceled: true };
      }
      const canceled = download.cancel(request.params.operationId);
      if (!canceled) return reply.code(404).send({ error: 'NOT_FOUND' });
      return { canceled: true };
    }
  );

  /*
   * Preparation answers at once and works afterwards.
   *
   * A space of fifty videos is minutes of reading, which outlives any page's patience for a
   * pending request and must survive a reload; so the run is named by its operation id, every
   * finding arrives on the event channel, and the same id stops it.
   */
  app.post<{ Body?: unknown }>('/api/team/restitch/prepare', async (request, reply) => {
    if (!acceptingNewTasks()) return reply.code(409).send({ error: 'UPDATE_PENDING' });
    const input = restitchPrepareRequest(request.body);
    if (!input) return reply.code(400).send({ error: 'INVALID_INPUT' });
    try {
      restitch.start(input);
      return reply.code(202).send({ accepted: true });
    } catch (error) {
      return routeFailure(reply, error, 'PREPARE_FAILED');
    }
  });

  /*
   * What the run found, read rather than pushed.
   *
   * A finding names a file and describes its shape, and the event channel next door is a
   * broadcast that carries no content on purpose — so the channel says how far along the run
   * is and this says what it learned.
   */
  app.get<{ Params: { operationId: string } }>(
    '/api/team/restitch/prepare/:operationId',
    async (request, reply) => {
      const report = restitch.report(request.params.operationId);
      if (!report) return reply.code(404).send({ error: 'NOT_FOUND' });
      return report;
    }
  );

  app.post<{ Params: { operationId: string } }>(
    '/api/team/restitch/prepare/:operationId/cancel',
    async (request, reply) => {
      const canceled = restitch.cancel(request.params.operationId);
      if (!canceled) return reply.code(404).send({ error: 'NOT_FOUND' });
      return { canceled: true };
    }
  );

  /*
   * Larger than the server's default: an inserts export names every clip its timeline plays,
   * each with its own download ticket (`InsertsRunOptions`). Every other tool sends a few
   * hundred bytes and is unchanged by the larger ceiling.
   */
  app.post<{ Body?: unknown }>(
    '/api/team/process',
    { bodyLimit: INSERTS_RUN_MAX_BODY_BYTES },
    async (request, reply) => {
      if (!acceptingNewTasks()) return reply.code(409).send({ error: 'UPDATE_PENDING' });
      if (record(request.body) && request.body.toolId === 'translation')
        return retiredCommand(reply);
      const input = processRequest(request.body);
      if (!input) return reply.code(400).send({ error: 'INVALID_INPUT' });
      /*
       * The run outlives its page on purpose — the agent uploads the result
       * itself, so a reload costs nobody their work. A *pause* must not outlive
       * it: the page that pressed it is the only thing that would ever lift it,
       * and a stopped child with nothing left to resume it would sit on the
       * machine's memory until the app is quit.
       */
      request.raw.once('close', () => process.resume(input.operationId));
      try {
        return await process.process(input, { page: true });
      } catch (error) {
        return routeFailure(reply, error, 'PROCESS_FAILED');
      }
    }
  );

  app.post<{ Body?: unknown }>('/api/team/poster', async (request, reply) => {
    if (!acceptingNewTasks()) return reply.code(409).send({ error: 'UPDATE_PENDING' });
    const input = posterRequest(request.body);
    if (!input) return reply.code(400).send({ error: 'INVALID_INPUT' });
    try {
      return await poster.render(input);
    } catch (error) {
      return routeFailure(reply, error, 'POSTER_FAILED');
    }
  });

  app.post<{ Body?: unknown }>('/api/team/space/derivatives', async (request, reply) => {
    if (!acceptingNewTasks()) return reply.code(409).send({ error: 'UPDATE_PENDING' });
    if (!spaceDerivatives) return reply.code(404).send({ error: 'NOT_FOUND' });
    const input = spaceDerivativeRequest(request.body);
    if (!input) return reply.code(400).send({ error: 'INVALID_INPUT' });
    if (spaceDerivatives.busy()) return reply.code(409).send({ error: 'WRONG_STATE' });
    try {
      return await spaceDerivatives.run(input);
    } catch (error) {
      return routeFailure(reply, error, 'POSTER_FAILED');
    }
  });

  /*
   * One part of the page's own R2 upload that the browser could not send (space-part-relay.ts):
   * the bytes go to the URL the server signed for that upload, and R2's answer comes back.
   */
  let relayingParts = 0;
  app.post(SPACE_PART_RELAY_PATH, async (request, reply) => {
    if (relayingParts >= SPACE_PART_RELAY_CONCURRENCY)
      return reply.code(429).send({ error: 'RATE_LIMITED' });
    relayingParts += 1;
    const controller = new AbortController();
    const disconnected = () => controller.abort();
    reply.raw.once('close', disconnected);
    try {
      const part = await request.file({
        limits: { files: 1, fields: 2, fileSize: SPACE_PART_RELAY_MAX_BYTES }
      });
      const field = (name: string) => {
        const value = part?.fields[name];
        return value && !Array.isArray(value) && 'value' in value ? value.value : null;
      };
      const url = spacePartRelayUrl(field('url'));
      const contentMd5 = spacePartRelayMd5(field('contentMd5'));
      if (!part || part.fieldname !== 'part' || !url || !contentMd5) {
        part?.file.resume();
        return reply.code(400).send({ error: 'INVALID_INPUT' });
      }
      const body = await part.toBuffer();
      if (part.file.truncated) return reply.code(413).send({ error: 'TOO_LARGE' });
      const answer = await relaySpacePart(
        { url, contentMd5, body, signal: controller.signal },
        spacePartFetch
      );
      if (answer.kind === 'unreachable')
        return reply.code(502).send({ error: 'STORAGE_UNREACHABLE' });
      return { status: answer.status, etag: answer.etag };
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (code === 'FST_REQ_FILE_TOO_LARGE') return reply.code(413).send({ error: 'TOO_LARGE' });
      // Not a multipart this route reads: the page's own mistake, not the storage's.
      if (typeof code === 'string' && code.startsWith('FST_'))
        return reply.code(400).send({ error: 'INVALID_INPUT' });
      return reply.code(502).send({ error: 'STORAGE_UNREACHABLE' });
    } finally {
      reply.raw.off('close', disconnected);
      relayingParts -= 1;
    }
  });

  app.post<{ Body?: unknown }>('/api/team/library/process', async (request, reply) => {
    if (!acceptingNewTasks()) return reply.code(409).send({ error: 'UPDATE_PENDING' });
    if (record(request.body) && request.body.kind === 'translation') return retiredCommand(reply);
    const input = libraryProcessRequest(request.body);
    if (!input) return reply.code(400).send({ error: 'INVALID_INPUT' });
    try {
      return await library.process(input);
    } catch (error) {
      return routeFailure(reply, error, 'PROCESS_FAILED');
    }
  });

  app.post<{ Params: { attemptId: string } }>(
    '/api/team/library/process/:attemptId/cancel',
    async (request, reply) => {
      const canceled = library.cancel(request.params.attemptId);
      if (!canceled) return reply.code(404).send({ error: 'NOT_FOUND' });
      return { canceled: true };
    }
  );

  app.post<{ Params: { operationId: string } }>(
    '/api/team/process/:operationId/cancel',
    async (request, reply) => {
      const canceled = process.cancel(request.params.operationId);
      if (!canceled) return reply.code(404).send({ error: 'NOT_FOUND' });
      return { canceled: true };
    }
  );

  /**
   * Holds one running operation's local work, or lets it go again.
   *
   * `409 NOT_PAUSABLE` rather than a quiet success when there is nothing to
   * hold — a transfer, a landing optimization, a moment between two children:
   * the interface has to be able to tell "paused" from "asked, and nothing
   * happened", because the difference is whether the machine is still busy.
   */
  app.post<{ Params: { operationId: string }; Body?: { paused?: unknown } }>(
    '/api/team/process/:operationId/pause',
    async (request, reply) => {
      const paused = request.body?.paused !== false;
      const outcome = process.setPaused(request.params.operationId, paused);
      if (outcome === 'not-found') return reply.code(404).send({ error: 'NOT_FOUND' });
      if (outcome === 'unsupported') return reply.code(409).send({ error: 'NOT_PAUSABLE' });
      return { paused };
    }
  );

  app.post<{ Body?: unknown }>('/api/team/preview/archive', async (request, reply) => {
    if (!acceptingNewTasks()) return reply.code(409).send({ error: 'UPDATE_PENDING' });
    const input = previewRequest(request.body);
    if (!input) return reply.code(400).send({ error: 'INVALID_INPUT' });
    try {
      return await preview.previewArchive(input);
    } catch (error) {
      return routeFailure(reply, error, 'PREVIEW_FAILED');
    }
  });

  app.post<{ Body?: unknown }>('/api/team/preview/landing', async (request, reply) => {
    if (!acceptingNewTasks()) return reply.code(409).send({ error: 'UPDATE_PENDING' });
    const input = previewRequest(request.body);
    if (!input) return reply.code(400).send({ error: 'INVALID_INPUT' });
    try {
      return await preview.previewLanding(input);
    } catch (error) {
      return routeFailure(reply, error, 'PREVIEW_FAILED');
    }
  });

  app.get<{ Params: { operationId: string }; Querystring: { segment?: string } }>(
    '/api/team/preview/:operationId/screenshot',
    async (request, reply) => {
      const segment = request.query.segment === undefined ? 0 : Number(request.query.segment);
      if (!Number.isInteger(segment) || segment < 0 || segment > 100) {
        return reply.code(400).send({ error: 'INVALID_INPUT' });
      }
      const screenshot = preview.screenshotPath(request.params.operationId, segment);
      if (!screenshot) return reply.code(404).send({ error: 'NOT_FOUND' });
      return reply
        .header('Cache-Control', 'no-store')
        .header('Referrer-Policy', 'no-referrer')
        .type('image/webp')
        .send(createReadStream(screenshot));
    }
  );

  app.delete<{ Params: { operationId: string } }>(
    '/api/team/preview/:operationId',
    async (request, _reply) => ({
      closed: await preview.close(request.params.operationId)
    })
  );

  app.post<{ Params: { operationId: string } }>(
    '/api/team/preview/:operationId/cancel',
    async (request, _reply) => ({
      closed: await preview.close(request.params.operationId)
    })
  );
  return () => trimmingUploads > 0;
}

function previewRequest(value: unknown): TeamPreviewTransferRequest | null {
  if (!record(value)) return null;
  const grant = parseTeamTransferGrant(value.transferGrant);
  if (typeof value.operationId !== 'string' || typeof value.transferUrl !== 'string' || !grant) {
    return null;
  }
  if (grant.purpose !== 'preview_range') return null;
  return {
    operationId: value.operationId,
    transferUrl: value.transferUrl,
    transferGrant: grant
  };
}

function landingRenderJob(value: unknown): TeamLandingRenderJob | null {
  if (!record(value)) return null;
  const sourceGrant = parseTeamTransferGrant(value.sourceGrant);
  const artifactGrant = parseTeamTransferGrant(value.artifactGrant);
  const strings = [
    value.operationId,
    value.renderId,
    value.teamId,
    value.materialId,
    value.preset,
    value.transferUrl,
    value.artifactUploadUrl
  ];
  if (
    strings.some(entry => typeof entry !== 'string') ||
    sourceGrant?.purpose !== 'preview_range' ||
    artifactGrant?.purpose !== 'preview_range'
  ) {
    return null;
  }
  return {
    operationId: value.operationId as string,
    renderId: value.renderId as string,
    teamId: value.teamId as string,
    materialId: value.materialId as string,
    preset: value.preset as string,
    transferUrl: value.transferUrl as string,
    artifactUploadUrl: value.artifactUploadUrl as string,
    sourceGrant,
    artifactGrant
  };
}

function posterRequest(value: unknown): TeamPosterRequest | null {
  if (!record(value)) return null;
  const grant = parseTeamTransferGrant(value.grant);
  if (
    typeof value.materialId !== 'string' ||
    typeof value.transferUrl !== 'string' ||
    typeof value.cloudBaseUrl !== 'string' ||
    !grant
  ) {
    return null;
  }
  return {
    materialId: value.materialId,
    transferUrl: value.transferUrl,
    cloudBaseUrl: value.cloudBaseUrl,
    grant
  };
}

function processRequest(value: unknown): TeamProcessRequest | null {
  if (!record(value)) return null;
  const sourceGrant = parseTeamTransferGrant(value.sourceGrant);
  const finalizeGrant = parseTeamTransferGrant(value.finalizeGrant);
  if (
    typeof value.operationId !== 'string' ||
    typeof value.toolId !== 'string' ||
    typeof value.transferUrl !== 'string' ||
    typeof value.cloudBaseUrl !== 'string' ||
    !sourceGrant ||
    sourceGrant.purpose !== 'process_input' ||
    !finalizeGrant ||
    finalizeGrant.purpose !== 'finalize'
  ) {
    return null;
  }
  return {
    operationId: value.operationId,
    toolId: value.toolId,
    options: value.options ?? {},
    transferUrl: value.transferUrl,
    cloudBaseUrl: value.cloudBaseUrl,
    sourceGrant,
    finalizeGrant,
    ...retryOf(value)
  };
}

/** Absent, null (a first run) or the run this one repeats; anything else reads as absent. */
function retryOf(value: Record<string, unknown>): { retryOf?: string | null } {
  return value.retryOf === null || typeof value.retryOf === 'string'
    ? { retryOf: value.retryOf }
    : {};
}

function libraryProcessRequest(value: unknown): CreativeLibraryProcessRequest | null {
  if (!record(value)) return null;
  const sourceGrant = parseTeamTransferGrant(value.sourceGrant);
  const finalizeGrant = parseTeamTransferGrant(value.finalizeGrant);
  const requiredStrings = [
    value.operationId,
    value.teamId,
    value.requirementId,
    value.attemptId,
    value.agentInstanceId,
    value.variant,
    value.sourceVersion,
    value.leaseToken,
    value.transferUrl,
    value.cloudBaseUrl
  ];
  if (
    requiredStrings.some(entry => typeof entry !== 'string') ||
    typeof value.kind !== 'string' ||
    !(LIBRARY_JOB_KINDS as readonly string[]).includes(value.kind) ||
    (value.leaseToken as string).length < 24 ||
    sourceGrant?.purpose !== 'process_input' ||
    finalizeGrant?.purpose !== 'finalize'
  ) {
    return null;
  }
  return {
    operationId: value.operationId as string,
    teamId: value.teamId as string,
    requirementId: value.requirementId as string,
    attemptId: value.attemptId as string,
    agentInstanceId: value.agentInstanceId as string,
    kind: value.kind as CreativeLibraryProcessRequest['kind'],
    variant: value.variant as string,
    sourceVersion: value.sourceVersion as string,
    leaseToken: value.leaseToken as string,
    transferUrl: value.transferUrl as string,
    cloudBaseUrl: value.cloudBaseUrl as string,
    sourceGrant,
    finalizeGrant,
    options: value.options ?? {}
  };
}

function downloadRequest(value: unknown): TeamAgentDownloadRequest | null {
  if (!record(value)) return null;
  const transferGrant = parseTeamTransferGrant(value.transferGrant);
  if (
    typeof value.operationId !== 'string' ||
    typeof value.transferUrl !== 'string' ||
    typeof value.fileName !== 'string' ||
    transferGrant?.purpose !== 'download_range'
  ) {
    return null;
  }
  let compress: { embed: boolean; suffix: string } | null = null;
  if (value.compress !== undefined && value.compress !== null) {
    if (!record(value.compress)) return null;
    const suffix = typeof value.compress.suffix === 'string' ? value.compress.suffix : '';
    if (suffix.length > 60) return null;
    compress = { embed: value.compress.embed === true, suffix };
  }
  let step: TeamAgentDownloadProcess | null = null;
  if (value.process !== undefined && value.process !== null) {
    if (!record(value.process)) return null;
    if (value.process.tool === 'restitch') {
      // The defaults and the preparation are narrowed by the delegate, which owns their
      // shapes; here it is enough that they are objects and that the name ending is sane.
      const suffix = typeof value.process.suffix === 'string' ? value.process.suffix : '';
      if (suffix.length > 60 || !record(value.process.defaults)) return null;
      step = {
        tool: 'restitch',
        defaults: value.process.defaults,
        prepared: record(value.process.prepared) ? value.process.prepared : null,
        // The space's drawn pictures (030) and whose they are; the delegate narrows both.
        ...(Array.isArray(value.process.screens) ? { screens: value.process.screens } : {}),
        ...(typeof value.process.teamId === 'string' ? { teamId: value.process.teamId } : {}),
        suffix
      };
    } else if (value.process.tool === 'compressor') {
      const suffix = typeof value.process.suffix === 'string' ? value.process.suffix : '';
      if (suffix.length > 60) return null;
      step = { tool: 'compressor', embed: value.process.embed === true, suffix };
    } else {
      return null;
    }
  }
  // An absolute local path the caller was already granted; anything else falls back to the
  // picker rather than being written to.
  const destination =
    typeof value.destination === 'string' && path.isAbsolute(value.destination)
      ? value.destination
      : null;
  return {
    operationId: value.operationId,
    transferUrl: value.transferUrl,
    transferGrant,
    fileName: value.fileName,
    destination,
    ...(Array.isArray(value.folders) ? { folders: value.folders } : {}),
    process: step,
    compress,
    // 073: a download is clean unless the caller asks for the original by name.
    metadata: value.metadata === 'keep' ? 'keep' : 'strip',
    ...(value.reveal === false ? { reveal: false } : {}),
    ...retryOf(value)
  };
}

function restitchPrepareRequest(value: unknown): RestitchPrepareRequest | null {
  if (!record(value)) return null;
  if (
    typeof value.operationId !== 'string' ||
    typeof value.teamId !== 'string' ||
    typeof value.transferUrl !== 'string' ||
    !Array.isArray(value.materials) ||
    value.materials.length < 1 ||
    value.materials.length > 500
  ) {
    return null;
  }
  const materials: RestitchPrepareRequest['materials'] = [];
  for (const entry of value.materials) {
    if (!record(entry)) return null;
    const transferGrant = parseTeamTransferGrant(entry.transferGrant);
    if (
      typeof entry.materialId !== 'string' ||
      typeof entry.driveVersion !== 'string' ||
      typeof entry.fileName !== 'string' ||
      transferGrant?.purpose !== 'download_range'
    ) {
      return null;
    }
    materials.push({
      materialId: entry.materialId,
      driveVersion: entry.driveVersion,
      fileName: entry.fileName,
      transferGrant
    });
  }
  // Absent audio simply means no silence is built ahead of time; a malformed one is refused
  // rather than guessed, because a bank at the wrong rate is worse than no bank at all.
  let audio: RestitchPrepareRequest['audio'] = null;
  if (value.audio !== undefined && value.audio !== null) {
    if (!record(value.audio)) return null;
    const sampleRate = value.audio.sampleRate;
    const channels = value.audio.channels;
    if (
      typeof sampleRate !== 'number' ||
      typeof channels !== 'number' ||
      !Number.isInteger(sampleRate) ||
      !Number.isInteger(channels) ||
      sampleRate < 8000 ||
      sampleRate > 192000 ||
      channels < 1 ||
      channels > 8
    ) {
      return null;
    }
    audio = { sampleRate, channels };
  }
  return {
    operationId: value.operationId,
    teamId: value.teamId,
    transferUrl: value.transferUrl,
    materials,
    audio
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A refusal can carry why, and the interface says the true sentence when it does.
 *
 * Only a fixed vocabulary travels — the five reasons a stitch can be refused for — so a
 * message from anywhere else can never reach a page through this door.
 */
const REFUSAL_REASONS = new Set([
  'video-codec',
  'audio-codec',
  'variable-frame-rate',
  'container',
  'unreadable',
  // Not "unsupported" at all: the space has chosen no screen, or there is nothing on the
  // video to take off. Both have a fix, and neither fix is "use another file".
  'no-screens',
  'nothing-to-remove'
]);

function refusalReason(error: unknown): string | null {
  if (!error || typeof error !== 'object' || !('reason' in error)) return null;
  const { reason } = error as { reason: unknown };
  return typeof reason === 'string' && REFUSAL_REASONS.has(reason) ? reason : null;
}

function routeFailure(
  reply: FastifyReply,
  error: unknown,
  fallback:
    | 'PREVIEW_FAILED'
    | 'PROCESS_FAILED'
    | 'DOWNLOAD_FAILED'
    | 'RENDER_FAILED'
    | 'POSTER_FAILED'
    | 'PREPARE_FAILED'
) {
  const code = safeErrorCode(error, fallback);
  const status =
    code === 'PERMISSION_DENIED'
      ? 403
      : code === 'TOO_LARGE'
        ? 413
        : code === 'FEATURE_RETIRED' ||
            code === 'WRONG_STATE' ||
            code === 'UPDATE_PENDING' ||
            code === PROCESS_INTERRUPTED ||
            code === 'AGENT_UPDATE_REQUIRED' ||
            code === 'RENDER_FAILED' ||
            code === 'SOURCE_CHANGED'
          ? 409
          : code === 'PREVIEW_CANCELED' ||
              code === 'PROCESS_CANCELED' ||
              code === 'DOWNLOAD_CANCELED'
            ? 499
            : code === 'PROCESS_TIMEOUT'
              ? 504
              : code === 'DRIVE_UNAVAILABLE'
                ? 503
                : 400;
  const reason = refusalReason(error);
  return reply.code(status).send(reason ? { error: code, reason } : { error: code });
}

function safeErrorCode(
  error: unknown,
  fallback:
    | 'PREVIEW_FAILED'
    | 'PROCESS_FAILED'
    | 'DOWNLOAD_FAILED'
    | 'RENDER_FAILED'
    | 'POSTER_FAILED'
    | 'PREPARE_FAILED'
) {
  const value = error instanceof Error ? error.message : '';
  return (STITCH_ERROR_CODES as readonly string[]).includes(value) ||
    (TEAM_ERROR_CODES as readonly string[]).includes(value) ||
    [
      'FEATURE_RETIRED',
      // Soty is quitting: the next one takes the work, and the page waits for it.
      'UPDATE_PENDING',
      PROCESS_INTERRUPTED,
      'INVALID_INPUT',
      'PERMISSION_DENIED',
      'TOO_LARGE',
      'WRONG_STATE',
      'PREVIEW_CANCELED',
      'PROCESS_CANCELED',
      'DOWNLOAD_CANCELED',
      'DOWNLOAD_FAILED',
      'RENDER_FAILED',
      'PROCESS_TIMEOUT',
      'PROCESS_FAILED',
      'AGENT_UPDATE_REQUIRED',
      // 073: a picture or video that could not be cleaned is not saved with its metadata.
      'METADATA_STRIP_FAILED',
      // Stitching asked for with no pictures in the library: the person can fix that, and
      // "the download failed" would send them looking at the network instead.
      'EMBED_IMAGES_REQUIRED',
      'UNSUPPORTED_MEDIA',
      'DRIVE_UNAVAILABLE',
      'SOURCE_CHANGED',
      'INVALID_RESPONSE',
      'NOT_FOUND'
    ].includes(value)
    ? value
    : fallback;
}

function retiredCommand(reply: FastifyReply) {
  recordRetiredCommand();
  return reply.code(409).send({ error: 'FEATURE_RETIRED' });
}

/**
 * The extension of an uploaded name, or none. Only letters and digits survive: on Windows
 * `clip.mp4:x` would name an alternate data stream and `*` or `?` fails the write.
 */
function safeTrimExtension(filename: string): string {
  const extension = path.extname(filename);
  return /^\.[a-z0-9]{1,8}$/iu.test(extension) ? extension : '';
}
