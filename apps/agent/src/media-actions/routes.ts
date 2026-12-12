import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { MediaActionJob, QueueState } from '@video-compressor/shared';
import { hasCapability } from '../server/capabilities.js';
import { isImageConversionFormat, type ImageConversionFormat } from './image-converter.js';
import type { MediaActionQueue } from './queue.js';

/**
 * The paths a native host may hand over: 1–100 absolute paths, each at most 4096 characters
 * and free of NUL. Resolved and de-duplicated, or null when the list is not acceptable.
 *
 * Shared by every `/native/` route that takes files, so the old conversion route and
 * `/native/actions` can never accept different things.
 */
export function acceptedNativePaths(paths: unknown): string[] | null {
  if (
    !Array.isArray(paths) ||
    paths.length === 0 ||
    paths.length > 100 ||
    !paths.every(
      value =>
        typeof value === 'string' &&
        value.length > 0 &&
        value.length <= 4_096 &&
        !value.includes('\0') &&
        path.isAbsolute(value)
    )
  ) {
    return null;
  }
  return [...new Set(paths.map(value => path.resolve(value as string)))];
}

export interface MediaActionsContext {
  mediaActions: MediaActionQueue;
  acceptingNewTasks: () => boolean;
  /**
   * The compressor's state, which carries the conversions (FR-009b).
   *
   * The stop routes reply with it rather than with the conversion list alone, so the
   * interface applies the answer the same way it applies every other action's — one shape,
   * one code path, and no chance of the two halves of the screen disagreeing.
   */
  compressorState: () => QueueState;
  /** Told about conversions this route started, so the native activity feed lists them. */
  onConversionsAccepted?: (jobs: MediaActionJob[]) => void;
}

/**
 * Native-bridge routes for Finder actions. They live under `/native/` and are
 * guarded by the x-wishly-native-token preHandler, not the browser session.
 */
export function registerMediaActionRoutes(app: FastifyInstance, ctx: MediaActionsContext): void {
  const { mediaActions, acceptingNewTasks, compressorState, onConversionsAccepted } = ctx;

  app.post<{
    Body: { paths?: unknown; format?: unknown };
  }>('/native/media-actions/images/convert', { bodyLimit: 512 * 1024 }, async (request, reply) => {
    if (!hasCapability('finder-image-conversion')) {
      return reply.code(501).send({ error: 'FINDER_IMAGE_CONVERSION_UNSUPPORTED' });
    }
    if (!acceptingNewTasks()) {
      return reply.code(409).send({ error: 'Soty is preparing to install an update.' });
    }
    const uniquePaths = acceptedNativePaths(request.body?.paths);
    const format = request.body?.format;
    if (!uniquePaths || !isImageConversionFormat(format)) {
      return reply.code(400).send({ error: 'Invalid Finder image conversion request.' });
    }
    const jobs = await mediaActions.addImageConversions(
      uniquePaths,
      format as ImageConversionFormat
    );
    onConversionsAccepted?.(jobs);
    return reply.code(202).send({
      accepted: jobs.length,
      jobs: jobs.map(job => ({ id: job.id, status: job.status }))
    });
  });

  /**
   * Stopping a Finder-initiated conversion from the browser.
   *
   * Under `/api/` rather than `/native/` on purpose: the person who wants to stop this is
   * looking at the interface, not at Finder. A conversion started from the file manager has
   * no window of its own, so before these routes existed the only way to stop a wedged one
   * was to quit the application (A3).
   */
  app.post<{ Params: { id: string } }>('/api/media-actions/:id/cancel', async (request, reply) => {
    const cancelled = await mediaActions.cancel(request.params.id);
    return cancelled
      ? { state: compressorState() }
      : reply.code(409).send({ error: 'TRANSITION_NOT_ALLOWED' });
  });

  app.post('/api/media-actions/cancel-all', async () => ({
    // A count, not a boolean: "stopped nothing" and "stopped three" are different answers,
    // and the interface reports the second one to the user.
    stopped: await mediaActions.cancelAll(),
    state: compressorState()
  }));

  app.get('/api/media-actions', async () => ({ state: compressorState() }));

  app.get('/native/media-actions', async () => ({
    jobs: mediaActions.state().jobs.map(job => ({
      id: job.id,
      status: job.status,
      outputPath: job.status === 'completed' ? job.outputPath : null,
      errorCode: job.errorCode,
      error: job.error
    }))
  }));

  app.get<{ Params: { id: string } }>('/native/media-actions/:id', async (request, reply) => {
    const job = mediaActions.state().jobs.find(candidate => candidate.id === request.params.id);
    if (!job) return reply.code(404).send({ error: 'Media action not found.' });
    return {
      job: {
        id: job.id,
        status: job.status,
        outputPath: job.status === 'completed' ? job.outputPath : null,
        errorCode: job.errorCode,
        error: job.error
      }
    };
  });
}
