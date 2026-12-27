import { randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type {
  AgentEvent,
  AgentSettingsPatch,
  ImageAsset,
  ImageSlot,
  VideoAsset
} from '@video-compressor/shared';
import { findDroppedSource } from '../files/dropped-source.js';
import { selectOutputFolder, selectVideos } from '../files/picker.js';
import { applicationSupportRoot } from '../files/support-dir.js';
import { uploadIntakeMeta } from '../files/upload-intake.js';
import { ImageAssetError, MAX_IMAGE_BYTES, type ImageAssetStore } from '../images/store.js';
import {
  MAX_END_VIDEO_BYTES,
  VideoAssetError,
  type VideoAssetStore
} from '../images/video-store.js';
import type { TailPoolSession } from './tail-pool.js';
import type { TailCopyPreparer } from './tail-copies-prepare.js';
import { MAX_MEDIA_UPLOAD_BYTES } from '../server/upload-limits.js';
import { showInFileManager } from '../platform/platform.js';
import { isSupportedVideoPath, type JobQueue } from '../queue/queue.js';
import { hasCapability } from '../server/capabilities.js';
import type { EventChannel } from '../server/sse.js';
import { parseSettingsPatch } from './settings-validation.js';
import { pathGrants } from '../files/path-grants.js';
import { failureCode } from '../server/failure-codes.js';

export interface CompressorEstimator {
  pause(): Promise<void>;
  resume(): void;
  shutdown(): Promise<void>;
}

export interface CompressorContext {
  queue: JobQueue;
  estimator: CompressorEstimator;
  imageStore: ImageAssetStore;
  /** 086: the videos a tail may be cut from. Absent: the routes answer that they are unavailable. */
  videoStore?: VideoAssetStore;
  /** 086: the signed-in page's session, kept in memory for drawing from the shared pool. */
  tailPool?: TailPoolSession;
  /** 19.12: the administrator's agent makes the shared pool's ready copies. */
  tailCopies?: TailCopyPreparer;
  events: EventChannel<AgentEvent>;
  /** Live tool availability, shared with (and refreshed by) the entrypoint. */
  tools: { ffmpeg: boolean; ffprobe: boolean };
}

export function registerCompressorRoutes(app: FastifyInstance, ctx: CompressorContext): void {
  const { queue, estimator, imageStore, videoStore, tailPool, tailCopies, events, tools } = ctx;
  // Files chosen through the native picker but flagged with a warning (for
  // example duplicates) wait here until the user confirms re-adding them.
  const pendingSelections = new Map<string, string>();

  app.get('/api/queue', async () => queue.state());
  app.get('/api/events', events.handler);

  app.post('/api/files/select', async (_request, reply) => {
    if (!hasCapability('native-file-picker')) {
      return reply.code(501).send({ error: 'NATIVE_FILE_PICKER_UNSUPPORTED' });
    }
    let paths: string[];
    try {
      paths = await selectVideos();
    } catch (error) {
      const code = failureCode(error);
      return reply.code(code === 'NATIVE_PICKER_TIMEOUT' ? 504 : 503).send({ error: code });
    }
    const warnings = await queue.add(paths);
    for (const warning of warnings) {
      const selected = paths.find(value => path.basename(value) === warning.fileName);
      if (
        selected &&
        warning.reason !== 'unsupported-format' &&
        warning.reason !== 'inaccessible'
      ) {
        pendingSelections.set(warning.id, selected);
      }
    }
    return { state: queue.state(), warnings };
  });

  // Finder drops can include a file:// URL. Retain that source path rather than
  // importing a copy, so "next to originals" really means next to the original.
  app.post<{ Body: { paths?: unknown } }>('/api/files/add', async (request, reply) => {
    const paths = request.body?.paths;
    if (!Array.isArray(paths) || paths.some(value => typeof value !== 'string')) {
      return reply.code(400).send({ error: 'Invalid file paths.' });
    }
    const localPaths = paths
      .filter(value => path.isAbsolute(value))
      .map(value => path.resolve(value));
    if (!localPaths.length)
      return reply.code(400).send({ error: 'No local file paths were provided.' });

    // A drop is a choice, so it mints its own grant — but it goes through the
    // ledger to get one, which is what applies the outer bound. A path the
    // ledger will not grant is refused with a single code whatever the cause
    // (out of bounds, gone, not a file), so the route cannot be used to ask
    // whether a given path exists.
    const refused: string[] = [];
    for (const candidate of localPaths) {
      if (pathGrants.mint(candidate, { origin: 'drop' })) continue;
      if (!pathGrants.check(candidate, 'read')) refused.push(candidate);
    }
    if (refused.length) return reply.code(403).send({ error: 'PATH_NOT_GRANTED' });

    const warnings = await queue.add(localPaths);
    return { state: queue.state(), warnings };
  });

  app.post('/api/files/upload', async (request, reply) => {
    const part = await request.file({ limits: { fileSize: MAX_MEDIA_UPLOAD_BYTES } });
    if (!part) return reply.code(400).send({ error: 'No file was provided.' });
    const { fileName, signature, sourceSize, sourceModifiedAt } = uploadIntakeMeta(part, 'video');
    if (!isSupportedVideoPath(fileName)) {
      part.file.resume();
      return {
        state: queue.state(),
        warnings: [
          {
            id: randomBytes(16).toString('hex'),
            fileName,
            reason: 'unsupported-format',
            message: 'This file format is not supported.'
          }
        ]
      };
    }

    const droppedSource = await findDroppedSource(fileName, sourceSize, sourceModifiedAt);
    if (droppedSource) {
      part.file.resume();
      const warnings = await queue.add([droppedSource]);
      return { state: queue.state(), warnings };
    }

    const importRoot =
      process.env.AGENT_IMPORT_PATH ?? path.join(applicationSupportRoot(), 'Imports');
    await mkdir(importRoot, { recursive: true });
    const directory = await mkdtemp(path.join(importRoot, 'import-'));
    const inputPath = path.join(directory, fileName);
    try {
      await pipeline(part.file, createWriteStream(inputPath, { flags: 'wx' }));
      if (part.file.truncated) throw new Error('The file is too large.');
      const warnings = await queue.addUploaded(inputPath, fileName, signature);
      if (warnings.length) await rm(directory, { recursive: true, force: true });
      return { state: queue.state(), warnings };
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      return reply.code(400).send({
        error: failureCode(error)
      });
    }
  });

  app.post<{ Params: { slot: string } }>('/api/images/:slot', async (request, reply) => {
    const slot = imageSlot(request.params.slot);
    if (!slot) return reply.code(400).send({ error: 'IMAGE_SLOT_INVALID' });
    const part = await request.file({ limits: { fileSize: MAX_IMAGE_BYTES } });
    if (!part) return reply.code(400).send({ error: 'IMAGE_MISSING' });
    let asset: ImageAsset | null = null;
    try {
      asset = await imageStore.import(
        part.file,
        part.filename || 'image',
        part.mimetype || 'application/octet-stream'
      );
      await queue.addImage(slot, asset);
      return queue.state();
    } catch (error) {
      if (asset) await queue.releaseImageIfUnused(asset);
      const code = error instanceof ImageAssetError ? error.code : 'IMAGE_IMPORT_FAILED';
      const status = code === 'IMAGE_TOO_LARGE' ? 413 : code === 'TOOL_UNAVAILABLE' ? 503 : 400;
      return reply.code(status).send({ error: code });
    }
  });

  /*
   * 086: videos for the tail. Added and removed only here, like pictures — the settings route
   * never touches the list. One video per request; the body is the file, so the route states its
   * own ceiling rather than inheriting the small default of the others.
   */
  app.post(
    '/api/end-videos',
    { bodyLimit: MAX_END_VIDEO_BYTES + 1024 * 1024 },
    async (request, reply) => {
      if (!videoStore) return reply.code(501).send({ error: 'VIDEO_UNAVAILABLE' });
      const part = await request.file({ limits: { fileSize: MAX_END_VIDEO_BYTES } });
      if (!part) return reply.code(400).send({ error: 'VIDEO_MISSING' });
      let asset: VideoAsset | null = null;
      try {
        asset = await videoStore.import(part.file, part.filename || 'video');
        await queue.addEndVideo(asset);
        return queue.state();
      } catch (error) {
        if (asset) await queue.releaseImageIfUnused(asset);
        const code = error instanceof VideoAssetError ? error.code : 'VIDEO_IMPORT_FAILED';
        const status = code === 'VIDEO_TOO_LARGE' ? 413 : code === 'TOOL_UNAVAILABLE' ? 503 : 400;
        return reply.code(status).send({ error: code });
      }
    }
  );

  app.delete<{ Params: { id: string } }>('/api/end-videos/:id', async (request, reply) => {
    const previous = await queue.removeEndVideo(request.params.id);
    if (!previous) return reply.code(404).send({ error: 'VIDEO_UNAVAILABLE' });
    await queue.releaseImageIfUnused(previous);
    return queue.state();
  });

  /*
   * The page's session for the shared pool. Memory only, and answered with no body: the agent
   * never repeats it. A page that signs out clears it with the same route. POST, not PUT: the
   * agent's CORS allows no PUT, and a browser's preflight refused it silently (beta 16.12).
   */
  app.post<{ Body: { accessToken?: unknown; apikey?: unknown } | null }>(
    '/api/end-videos/pool-session',
    { bodyLimit: 16 * 1024 },
    async (request, reply) => {
      if (!tailPool) return reply.code(501).send({ error: 'VIDEO_UNAVAILABLE' });
      const body = request.body;
      if (!body || body.accessToken === null || body.accessToken === '') {
        tailPool.clear();
        return reply.code(204).send();
      }
      if (
        typeof body.accessToken !== 'string' ||
        body.accessToken.length > 8192 ||
        !/^[A-Za-z0-9._~+/=-]+$/u.test(body.accessToken) ||
        (body.apikey !== undefined &&
          (typeof body.apikey !== 'string' || !/^[A-Za-z0-9._~+/=-]{1,2048}$/u.test(body.apikey)))
      )
        return reply.code(400).send({ error: 'INVALID_INPUT' });
      tailPool.set(body.accessToken, body.apikey as string | undefined);
      return reply.code(204).send();
    }
  );

  /*
   * The ready copies of the shared pool (19.12), for the admin page: start a run, read its
   * progress, stop it. The run uses the session the page handed over above; the database refuses
   * anyone who does not operate the pool.
   */
  app.post('/api/end-videos/copies/prepare', async (_request, reply) => {
    if (!tailCopies || !tailPool) return reply.code(501).send({ error: 'VIDEO_UNAVAILABLE' });
    if (!tailPool.headers) return reply.code(409).send({ error: 'TAIL_POOL_SESSION_REQUIRED' });
    tailCopies.start();
    return reply.code(202).send(tailCopies.status());
  });
  app.get('/api/end-videos/copies/status', async (_request, reply) => {
    if (!tailCopies) return reply.code(501).send({ error: 'VIDEO_UNAVAILABLE' });
    return tailCopies.status();
  });
  app.post('/api/end-videos/copies/stop', async (_request, reply) => {
    if (!tailCopies) return reply.code(501).send({ error: 'VIDEO_UNAVAILABLE' });
    tailCopies.stop();
    return tailCopies.status();
  });

  app.post<{ Params: { slot: string; id: string } }>(
    '/api/team/restitch-images/:slot/:id',
    async (request, reply) => {
      const slot = imageSlot(request.params.slot);
      if (!slot) return reply.code(400).send({ error: 'IMAGE_SLOT_INVALID' });
      const images = queue.state().settings.imageEmbedding;
      const inSlot = slot === 'start' ? images.startImages : images.endImages;
      if (inSlot.some(asset => asset.id === request.params.id)) return queue.state();
      const existing = queue.imageAsset(request.params.id);
      if (existing) {
        await queue.addImage(slot, existing);
        return queue.state();
      }
      const part = await request.file({ limits: { fileSize: MAX_IMAGE_BYTES } });
      if (!part) return reply.code(400).send({ error: 'IMAGE_MISSING' });
      let asset: ImageAsset | null = null;
      try {
        asset = await imageStore.import(
          part.file,
          part.filename || 'image',
          part.mimetype || 'application/octet-stream',
          request.params.id
        );
        await queue.addImage(slot, asset);
        return queue.state();
      } catch (error) {
        if (asset) await queue.releaseImageIfUnused(asset);
        const code = error instanceof ImageAssetError ? error.code : 'IMAGE_IMPORT_FAILED';
        return reply.code(code === 'IMAGE_TOO_LARGE' ? 413 : 400).send({ error: code });
      }
    }
  );

  app.delete<{ Params: { slot: string; id: string } }>(
    '/api/images/:slot/:id',
    async (request, reply) => {
      const slot = imageSlot(request.params.slot);
      if (!slot) return reply.code(400).send({ error: 'IMAGE_SLOT_INVALID' });
      const previous = await queue.removeImage(slot, request.params.id);
      if (!previous) return reply.code(404).send({ error: 'IMAGE_UNAVAILABLE' });
      await queue.releaseImageIfUnused(previous);
      return queue.state();
    }
  );

  app.get<{ Params: { id: string } }>('/api/images/:id/content', async (request, reply) => {
    const asset = queue.imageAsset(request.params.id);
    if (!asset) return reply.code(404).send({ error: 'IMAGE_UNAVAILABLE' });
    try {
      const filePath = await imageStore.validate(asset);
      return reply
        .header('Cache-Control', 'private, no-store')
        .type(asset.mimeType)
        .send(createReadStream(filePath));
    } catch {
      return reply.code(404).send({ error: 'IMAGE_UNAVAILABLE' });
    }
  });

  app.post<{ Body: { ids?: unknown } }>('/api/files/confirm', async (request, reply) => {
    if (
      !request.body ||
      !Array.isArray(request.body.ids) ||
      !request.body.ids.every(id => typeof id === 'string')
    ) {
      return reply.code(400).send({ error: 'Invalid confirmation.' });
    }
    const paths = request.body.ids
      .map(id => pendingSelections.get(id))
      .filter((value): value is string => Boolean(value));
    request.body.ids.forEach(id => pendingSelections.delete(id));
    await queue.add(paths, true);
    return queue.state();
  });

  app.post('/api/output/select', async () => {
    const folder = await selectOutputFolder();
    if (folder) {
      await queue.updateSettings({ outputMode: 'chosen-folder', outputFolder: folder });
    }
    return queue.state();
  });

  app.post<{ Body: AgentSettingsPatch }>('/api/settings', async (request, reply) => {
    const parsed = parseSettingsPatch(request.body, queue.state().settings.imageEmbedding);
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error });
    await queue.updateSettings(parsed.patch);
    return queue.state();
  });

  app.post<{ Body: { ids?: unknown } }>('/api/queue/start', async (request, reply) => {
    if (!queue.acceptingNewTasks()) {
      return reply.code(409).send({ error: 'UPDATE_PENDING' });
    }
    if (!tools.ffmpeg) {
      return reply.code(503).send({ error: 'The bundled video engine is unavailable.' });
    }
    if (
      !request.body ||
      !Array.isArray(request.body.ids) ||
      !request.body.ids.every(id => typeof id === 'string')
    ) {
      return reply.code(400).send({ error: 'Choose one or more ready videos.' });
    }
    const invalidImageWasCleared = await queue.revalidateSettingsImages();
    if (invalidImageWasCleared) return reply.code(400).send({ error: 'IMAGE_UNAVAILABLE' });
    const embeddingError = queue.embeddingConfigurationError();
    if (embeddingError) return reply.code(400).send({ error: embeddingError });
    await estimator.pause();
    const started = await queue.start(request.body.ids);
    if (!started) {
      estimator.resume();
      // The lifecycle refused it: nothing in the selection is in a state a start may
      // leave. One code for every cause, so the interface can gate the affordance from the
      // same table the agent enforces rather than by matching a sentence.
      return reply.code(409).send({ error: 'TRANSITION_NOT_ALLOWED' });
    }
    return queue.state();
  });

  app.post<{ Params: { id: string } }>('/api/jobs/:id/estimate-priority', async (request, reply) =>
    queue.prioritizeEstimate(request.params.id)
      ? queue.state()
      : reply.code(409).send({ error: 'This estimate cannot be prioritized.' })
  );
  app.delete<{ Params: { id: string } }>(
    '/api/jobs/:id/estimate-priority',
    async (request, reply) =>
      queue.cancelPrioritizedEstimate(request.params.id)
        ? queue.state()
        : reply.code(409).send({ error: 'This estimate is not prioritized.' })
  );
  app.post<{ Params: { id: string } }>('/api/jobs/:id/cancel', async (request, reply) =>
    (await queue.cancel(request.params.id))
      ? queue.state()
      : reply.code(409).send({ error: 'TRANSITION_NOT_ALLOWED' })
  );
  app.post('/api/queue/cancel-all', async () => {
    await queue.cancelAll();
    return queue.state();
  });
  app.delete<{ Params: { id: string } }>('/api/jobs/:id', async (request, reply) =>
    queue.remove(request.params.id)
      ? queue.state()
      : reply.code(409).send({ error: 'An active job cannot be removed.' })
  );
  app.post<{ Body: { ids?: unknown } }>('/api/jobs/remove', async (request, reply) => {
    if (
      !request.body ||
      !Array.isArray(request.body.ids) ||
      !request.body.ids.every(id => typeof id === 'string')
    ) {
      return reply.code(400).send({ error: 'Invalid selection.' });
    }
    queue.removeMany(request.body.ids);
    return queue.state();
  });
  app.delete('/api/jobs/completed', async () => {
    queue.clearCompleted();
    return queue.state();
  });
  app.post<{ Params: { id: string }; Body?: { paused?: unknown } }>(
    '/api/jobs/:id/pause',
    async (request, reply) => {
      const paused = request.body?.paused !== false;
      const outcome = queue.setPaused(request.params.id, paused);
      if (outcome === 'unsupported') {
        return reply.code(501).send({ error: 'PAUSE_UNSUPPORTED' });
      }
      if (outcome === 'not-found') return reply.code(404).send({ error: 'NOT_FOUND' });
      return queue.state();
    }
  );
  app.post<{ Params: { id: string } }>('/api/jobs/:id/retry', async (request, reply) => {
    if (await queue.revalidateSettingsImages()) {
      return reply.code(400).send({ error: 'IMAGE_UNAVAILABLE' });
    }
    const embeddingError = queue.embeddingConfigurationError();
    if (embeddingError) return reply.code(400).send({ error: embeddingError });
    await estimator.pause();
    if (await queue.retry(request.params.id)) return queue.state();
    estimator.resume();
    return reply.code(409).send({ error: 'This job cannot be retried right now.' });
  });
  app.post<{ Params: { id: string } }>('/api/jobs/:id/repeat', async (request, reply) => {
    if (await queue.revalidateSettingsImages()) {
      return reply.code(400).send({ error: 'IMAGE_UNAVAILABLE' });
    }
    const embeddingError = queue.embeddingConfigurationError();
    if (embeddingError) return reply.code(400).send({ error: embeddingError });
    await estimator.pause();
    if (await queue.repeat(request.params.id)) return queue.state();
    estimator.resume();
    return reply.code(409).send({ error: 'This completed job cannot be repeated right now.' });
  });
  app.post<{ Params: { id: string } }>('/api/jobs/:id/reveal', async (request, reply) => {
    // Before a job has run there is no result yet, so the source is what the
    // person means by "show me this file".
    const job = queue.state().jobs.find(candidate => candidate.id === request.params.id);
    if (!job) return reply.code(404).send({ error: 'File not found.' });
    showInFileManager(job.status === 'completed' ? job.outputPath : job.inputPath, {
      reveal: true
    });
    return queue.state();
  });
  app.post<{ Params: { id: string } }>('/api/jobs/:id/open', async (request, reply) => {
    const job = queue.state().jobs.find(candidate => candidate.id === request.params.id);
    if (!job) return reply.code(404).send({ error: 'File not found.' });
    showInFileManager(job.status === 'completed' ? job.outputPath : job.inputPath);
    return queue.state();
  });
  app.post('/api/output/reveal', async (_request, reply) => {
    const folder = queue.outputFolder();
    if (!folder) return reply.code(404).send({ error: 'No output folder is available yet.' });
    showInFileManager(folder);
    return queue.state();
  });
}

function imageSlot(value: string): ImageSlot | null {
  return value === 'start' || value === 'end' ? value : null;
}
