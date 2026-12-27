import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import type { LandingEvent, LandingSettings } from '@video-compressor/shared';
import { findDroppedSource } from '../files/dropped-source.js';
import { selectOutputFolder, selectLandingFolders, selectLandingZips } from '../files/picker.js';
import { uploadIntakeMeta } from '../files/upload-intake.js';
import { showInFileManager, capabilities } from '../platform/platform.js';
import type { EventChannel } from '../server/sse.js';
import {
  FOLDER_UPLOAD_LIMITS,
  FolderUploadBudget,
  MAX_LANDING_ARCHIVE_BYTES,
  MAX_LANDING_ASSET_BYTES,
  UPLOAD_BUDGET_EXCEEDED,
  withinPathBounds,
  type FolderUploadLimits
} from '../server/upload-limits.js';
import type { LandingOptimizer } from './optimizer.js';
import { sanitizeRelPath } from './workspace.js';
import { failureCode } from '../server/failure-codes.js';

interface LandingDeps {
  optimizer: LandingOptimizer;
  events: EventChannel<LandingEvent>;
  acceptingNewTasks: () => boolean;
  /** The folder-upload session budget; the contract's values unless a test narrows them. */
  folderUploadLimits?: Readonly<FolderUploadLimits>;
  /** The budget's wall clock. */
  clock?: () => number;
}

/**
 * A page sends a folder's files one after another, so a session with no file on its way for this
 * long has lost its page: the link broke, or the page was closed or reloaded.
 */
export const FOLDER_UPLOAD_ABANDONED_MS = 15_000;

export function registerLandingRoutes(app: FastifyInstance, deps: LandingDeps) {
  const { optimizer, events, acceptingNewTasks } = deps;
  const folderUploadLimits = deps.folderUploadLimits ?? FOLDER_UPLOAD_LIMITS;
  const clock = deps.clock ?? Date.now;

  /*
   * The budget of the folder upload in progress, tied to the directory it writes into. A file
   * that arrives for any other directory — a ZIP upload's, or one from a session that has since
   * ended — has no budget and is refused, so the per-session limits cannot be sidestepped by
   * never calling `begin`.
   */
  let folderSession: {
    inputDir: string;
    budget: FolderUploadBudget;
    /** Files on their way now, and when the last one ended: what tells a live page from a gone one. */
    receiving: number;
    seenAt: number;
  } | null = null;

  /** Ends the session the budget belonged to: temporary directory removed, nothing half-kept. */
  async function exceedBudget(reply: any) {
    folderSession = null;
    await optimizer.abortUpload().catch(() => {});
    return reply.code(413).send({ error: UPLOAD_BUDGET_EXCEEDED });
  }

  /**
   * Clears the folder upload whose page is gone, so that it does not stand in the way of the next
   * one. A live upload, from another tab, is left alone, and so is one being finished: `finish`
   * takes the session first.
   */
  async function closeAbandonedUpload() {
    const session = folderSession;
    if (!session || session.receiving > 0) return;
    if (clock() - session.seenAt < FOLDER_UPLOAD_ABANDONED_MS) return;
    folderSession = null;
    // The session may have ended by itself, and the upload in progress be a ZIP's.
    if (currentInputDir() === session.inputDir) await optimizer.abortUpload().catch(() => {});
  }

  function currentInputDir(): string | null {
    try {
      return optimizer.currentInputDir();
    } catch {
      return null;
    }
  }

  app.get('/api/landing/state', async () => optimizer.state());

  app.get('/api/landing/events', events.handler);

  app.get<{
    Params: { jobId: string; assetId: string; side: string };
    Querystring: { variant?: string };
  }>('/api/landing/jobs/:jobId/assets/:assetId/preview/:side', async (request, reply) => {
    const side = request.params.side;
    const variant = request.query.variant ?? 'full';
    if (side !== 'before' && side !== 'after') {
      return reply.code(400).send({ error: 'Invalid preview side.' });
    }
    if (variant !== 'full' && variant !== 'thumbnail') {
      return reply.code(400).send({ error: 'Invalid preview variant.' });
    }
    const content = await optimizer.previewContent(
      request.params.jobId,
      request.params.assetId,
      side,
      variant
    );
    if (!content) return reply.code(404).send({ error: 'Preview is unavailable.' });
    return reply
      .header('Cache-Control', 'private, no-store')
      .type(content.mimeType)
      .send(createReadStream(content.filePath));
  });

  app.post<{ Body: Partial<LandingSettings> }>('/api/landing/settings', async (request, reply) => {
    const body = request.body;
    if (!body || typeof body !== 'object') {
      return reply.code(400).send({ error: 'Invalid settings.' });
    }
    const patch: Partial<LandingSettings> = {};
    if (body.imageQuality !== undefined) {
      if (body.imageQuality !== 'optimal' && body.imageQuality !== 'high') {
        return reply.code(400).send({ error: 'Invalid image quality.' });
      }
      patch.imageQuality = body.imageQuality;
    }
    if (body.videoQuality !== undefined) {
      if (body.videoQuality !== 'optimal' && body.videoQuality !== 'high') {
        return reply.code(400).send({ error: 'Invalid video quality.' });
      }
      patch.videoQuality = body.videoQuality;
    }
    for (const key of [
      'archive',
      'optimizeImages',
      'optimizeVideos',
      'stripMetadata',
      'renameMedia'
    ] as const) {
      if (body[key] === undefined) continue;
      if (typeof body[key] !== 'boolean') {
        return reply.code(400).send({ error: `Invalid ${key} option.` });
      }
      patch[key] = body[key];
    }
    if (body.outputMode !== undefined) {
      if (body.outputMode !== 'next-to-originals' && body.outputMode !== 'chosen-folder') {
        return reply.code(400).send({ error: 'Invalid output mode.' });
      }
      patch.outputMode = body.outputMode;
    }
    if (body.outputFolder !== undefined) {
      if (body.outputFolder !== null && typeof body.outputFolder !== 'string') {
        return reply.code(400).send({ error: 'Invalid output folder.' });
      }
      patch.outputFolder = body.outputFolder || null;
    }
    optimizer.updateSettings(patch);
    return optimizer.state();
  });

  app.post<{ Params: { id: string }; Body?: { paused?: unknown } }>(
    '/api/landing/jobs/:id/pause',
    async (request, reply) => {
      const paused = request.body?.paused !== false;
      const outcome = optimizer.setPaused(request.params.id, paused);
      if (outcome === 'unsupported') return reply.code(501).send({ error: 'PAUSE_UNSUPPORTED' });
      if (outcome === 'not-found') return reply.code(404).send({ error: 'NOT_FOUND' });
      return optimizer.state();
    }
  );

  /* The compressor's own control, offered here for the same reason: a landing had no say in
     where its result went, and the answer differed by how the landing had arrived. */
  app.post('/api/landing/output/select', async (_request, reply) => {
    if (!capabilities().nativeFilePicker) {
      return reply.code(501).send({ error: 'The native picker is unavailable on this system.' });
    }
    const folder = await selectOutputFolder();
    // A cancelled dialog changes nothing — least of all the mode, which would otherwise leave
    // the tool pointing at a folder that was never chosen.
    if (folder) optimizer.updateSettings({ outputMode: 'chosen-folder', outputFolder: folder });
    return optimizer.state();
  });

  app.post('/api/landing/select/zip', async (_request, reply) => {
    if (!capabilities().nativeFilePicker) {
      return reply.code(501).send({ error: 'The native picker is unavailable on this system.' });
    }
    try {
      const zipPaths = await selectLandingZips();
      for (const zipPath of zipPaths) await optimizer.prepareFromZipPath(zipPath);
      return optimizer.state();
    } catch (error) {
      return failPreparation(reply, optimizer, error);
    }
  });

  app.post('/api/landing/select/folder', async (_request, reply) => {
    if (!capabilities().nativeFilePicker) {
      return reply.code(501).send({ error: 'The native picker is unavailable on this system.' });
    }
    try {
      const folderPaths = await selectLandingFolders();
      for (const folderPath of folderPaths) await optimizer.prepareFromFolderPath(folderPath);
      return optimizer.state();
    } catch (error) {
      return failPreparation(reply, optimizer, error);
    }
  });

  app.post('/api/landing/upload/zip', async (request, reply) => {
    const part = await request.file({ limits: { fileSize: MAX_LANDING_ARCHIVE_BYTES } });
    if (!part) return reply.code(400).send({ error: 'No archive was provided.' });
    const meta = uploadIntakeMeta(part, 'landing.zip');
    if (!/\.zip$/i.test(meta.fileName)) {
      part.file.resume();
      return reply.code(400).send({ error: 'Only ZIP archives are supported.' });
    }
    let began = false;
    try {
      // Mirror the video compressor: if the dropped archive still exists on
      // disk, optimize from that original so the result is written next to it
      // rather than into Downloads. Falls back to the uploaded bytes otherwise.
      const droppedSource = await findDroppedSource(
        meta.fileName,
        meta.sourceSize,
        meta.sourceModifiedAt
      );
      if (droppedSource) {
        part.file.resume();
        await optimizer.prepareFromZipPath(droppedSource);
        return optimizer.state();
      }
      await closeAbandonedUpload();
      await optimizer.beginUpload('zip', meta.fileName);
      began = true;
      const target = optimizer.zipStagingPath();
      await pipeline(part.file, createWriteStream(target));
      if (part.file.truncated) throw new Error('The archive is too large.');
      await optimizer.finishZipUpload(target);
      return optimizer.state();
    } catch (error) {
      // Refused before it began: the upload in progress is another page's, and goes on.
      if (!began) return reply.code(400).send({ error: failureCode(error) });
      return failPreparation(reply, optimizer, error);
    }
  });

  app.post<{ Body: { name?: unknown } }>(
    '/api/landing/upload/folder/begin',
    async (request, reply) => {
      const name = typeof request.body?.name === 'string' ? request.body.name : 'landing';
      try {
        await closeAbandonedUpload();
        const inputDir = await optimizer.beginUpload('folder', name);
        folderSession = {
          inputDir,
          budget: new FolderUploadBudget(folderUploadLimits, clock),
          receiving: 0,
          seenAt: clock()
        };
        return optimizer.state();
      } catch (error) {
        /* An upload already in progress used to reach the browser as a bare 500, and the one
           that was in progress was usually a dead one nobody could clear. The dead one is closed
           above; what refuses this one is alive, and the refusal must not end it. */
        return reply.code(400).send({ error: failureCode(error) });
      }
    }
  );

  app.post('/api/landing/upload/folder/file', async (request, reply) => {
    // Looked up before the body is read, so the file's ceiling can be the smaller of its own
    // and what the session has left.
    const currentDir = currentInputDir();
    const session =
      folderSession && currentDir !== null && folderSession.inputDir === currentDir
        ? folderSession
        : null;
    const budget = session?.budget ?? null;
    const budgetCapsFile = budget !== null && budget.remainingBytes() < MAX_LANDING_ASSET_BYTES;
    const fileSize = budget
      ? Math.min(MAX_LANDING_ASSET_BYTES, budget.remainingBytes())
      : MAX_LANDING_ASSET_BYTES;
    const part = await request.file({ limits: { fileSize } });
    if (!part) return reply.code(400).send({ error: 'No file was provided.' });
    const relField = part.fields.relPath;
    const rawRel =
      relField && 'value' in relField && typeof relField.value === 'string'
        ? relField.value
        : part.filename;
    const safeRel = sanitizeRelPath(rawRel || '');
    if (!safeRel) {
      part.file.resume();
      return reply.code(400).send({ error: 'Invalid file path.' });
    }
    if (currentDir === null || session === null || budget === null) {
      part.file.resume();
      return reply.code(409).send({ error: 'No landing upload is in progress.' });
    }
    const inputDir = currentDir;
    if (!withinPathBounds(safeRel, folderUploadLimits) || !budget.admitFile()) {
      part.file.resume();
      return exceedBudget(reply);
    }
    const target = path.join(inputDir, safeRel);
    if (!target.startsWith(inputDir + path.sep)) {
      part.file.resume();
      return reply.code(400).send({ error: 'Invalid file path.' });
    }
    session.receiving += 1;
    try {
      await mkdir(path.dirname(target), { recursive: true });
      await pipeline(part.file, createWriteStream(target));
      /* The ZIP route has always checked this; the folder route never did, so a file over the
         limit was written at half its length and answered `ok`, and the run went on to ship a
         corrupt image without a word. */
      if (part.file.truncated) {
        if (budgetCapsFile) return exceedBudget(reply);
        throw new Error('That file is too large.');
      }
      if (!budget.addBytes((await stat(target)).size)) return exceedBudget(reply);
      return { ok: true };
    } catch (error) {
      if (
        budgetCapsFile &&
        (error as { code?: unknown } | null)?.code === 'FST_REQ_FILE_TOO_LARGE'
      ) {
        return exceedBudget(reply);
      }
      /* One failed file used to leave the upload open for ever: nothing cleared
         `activeUpload`, so every later drop answered "another upload is still in progress"
         and the only way out was restarting the local app. A file that cannot be written
         ends the upload it belonged to. */
      await optimizer.abortUpload().catch(() => {});
      return reply.code(400).send({ error: failureCode(error) });
    } finally {
      session.receiving -= 1;
      session.seenAt = clock();
    }
  });

  app.post('/api/landing/upload/folder/finish', async (_request, reply) => {
    const session = folderSession;
    folderSession = null;
    if (session?.budget.expired()) return exceedBudget(reply);
    try {
      await optimizer.finishFolderUpload();
      return optimizer.state();
    } catch (error) {
      return failPreparation(reply, optimizer, error);
    }
  });

  app.post<{ Body?: { ids?: unknown } }>('/api/landing/start', async (request, reply) => {
    if (!acceptingNewTasks()) {
      return reply.code(409).send({ error: 'UPDATE_PENDING' });
    }
    const rawIds = request.body?.ids;
    if (
      rawIds !== undefined &&
      (!Array.isArray(rawIds) || rawIds.some(id => typeof id !== 'string'))
    ) {
      return reply.code(400).send({ error: 'Invalid landing ids.' });
    }
    const started = optimizer.queueStart(rawIds as string[] | undefined);
    return started ? optimizer.state() : reply.code(409).send({ error: 'TRANSITION_NOT_ALLOWED' });
  });

  app.post<{ Params: { jobId: string } }>(
    '/api/landing/jobs/:jobId/start',
    async (request, reply) => {
      if (!acceptingNewTasks()) {
        return reply.code(409).send({ error: 'UPDATE_PENDING' });
      }
      const started = optimizer.queueStart([request.params.jobId]);
      return started
        ? optimizer.state()
        : reply.code(409).send({ error: 'TRANSITION_NOT_ALLOWED' });
    }
  );

  app.post<{ Params: { jobId: string } }>(
    '/api/landing/jobs/:jobId/cancel',
    async (request, reply) => {
      // Stopping one landing rather than all of them. Without this the only stop the tool
      // offered was "stop everything", so abandoning the second of four meant losing the
      // other three as well.
      const cancelled = await optimizer.cancel(request.params.jobId);
      return cancelled
        ? optimizer.state()
        : reply.code(409).send({ error: 'TRANSITION_NOT_ALLOWED' });
    }
  );

  app.post('/api/landing/cancel-all', async () => {
    await optimizer.cancelAll();
    return optimizer.state();
  });

  app.delete<{ Params: { jobId: string } }>('/api/landing/jobs/:jobId', async (request, reply) => {
    const removed = await optimizer.remove(request.params.jobId);
    return removed
      ? optimizer.state()
      : reply.code(409).send({ error: 'An active landing cannot be removed.' });
  });

  app.post<{ Params: { jobId: string } }>(
    '/api/landing/jobs/:jobId/repeat',
    async (request, reply) => {
      if (!acceptingNewTasks()) return reply.code(409).send({ error: 'UPDATE_PENDING' });
      const repeated = await optimizer.repeat(request.params.jobId);
      return repeated
        ? optimizer.state()
        : reply.code(409).send({ error: 'TRANSITION_NOT_ALLOWED' });
    }
  );

  app.post<{ Body?: { ids?: unknown } }>('/api/landing/remove', async (request, reply) => {
    const ids = request.body?.ids;
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) {
      return reply.code(400).send({ error: 'Invalid landing ids.' });
    }
    await optimizer.removeMany(ids as string[]);
    return optimizer.state();
  });

  app.delete('/api/landing/completed', async () => {
    await optimizer.clearFinished();
    return optimizer.state();
  });

  app.post('/api/landing/reset', async () => {
    await optimizer.reset();
    return optimizer.state();
  });

  app.post('/api/landing/output/reveal', async (_request, reply) =>
    revealOutput(reply, optimizer, '-R')
  );
  app.post('/api/landing/output/open', async (_request, reply) =>
    revealOutput(reply, optimizer, null)
  );
  app.post<{ Params: { jobId: string } }>(
    '/api/landing/jobs/:jobId/output/reveal',
    async (request, reply) => revealOutput(reply, optimizer, '-R', request.params.jobId)
  );
  app.post<{ Params: { jobId: string } }>(
    '/api/landing/jobs/:jobId/output/open',
    async (request, reply) => revealOutput(reply, optimizer, null, request.params.jobId)
  );
}

async function failPreparation(reply: any, optimizer: LandingOptimizer, error: unknown) {
  await optimizer.abortUpload().catch(() => {});
  return reply.code(400).send({ error: failureCode(error) });
}

function revealOutput(reply: any, optimizer: LandingOptimizer, flag: '-R' | null, jobId?: string) {
  const output = jobId ? optimizer.outputPath(jobId) : optimizer.state().job?.outputPath;
  if (!output) return reply.code(404).send({ error: 'No result is available yet.' });
  showInFileManager(output, { reveal: flag === '-R' });
  return optimizer.state();
}
