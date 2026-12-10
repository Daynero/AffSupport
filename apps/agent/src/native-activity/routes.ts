import type { FastifyInstance } from 'fastify';
import {
  isNativeActionKind,
  type AgentCapability,
  type ImageConversionFormat,
  type NativeActionKind
} from '@video-compressor/shared';
import { isImageConversionFormat } from '../media-actions/image-converter.js';
import { acceptedNativePaths } from '../media-actions/routes.js';
import { hasCapability } from '../server/capabilities.js';
import type { NativeActivity } from './activity.js';

export interface NativeActivityRoutesContext {
  activity: NativeActivity;
  acceptingNewTasks: () => boolean;
}

const REQUIRED_CAPABILITY: Record<NativeActionKind, AgentCapability> = {
  transcription: 'finder-transcription',
  compress: 'finder-compression',
  'compress-trim': 'finder-compression',
  'image-conversion': 'finder-image-conversion'
};

/** `compress-trim` → `COMPRESS_TRIM_UNSUPPORTED`: the stable code a host can switch on. */
function unsupportedCode(kind: NativeActionKind): string {
  return `${kind.toUpperCase().replace(/-/gu, '_')}_UNSUPPORTED`;
}

/**
 * The file-manager bridge: one route to start any action, and one feed for the host's
 * progress widget. Under `/native/`, so only a host holding the native token reaches them.
 */
export function registerNativeActivityRoutes(
  app: FastifyInstance,
  ctx: NativeActivityRoutesContext
): void {
  const { activity, acceptingNewTasks } = ctx;

  app.post<{ Body: { kind?: unknown; paths?: unknown; format?: unknown } }>(
    '/native/actions',
    { bodyLimit: 512 * 1024 },
    async (request, reply) => {
      const kind = request.body?.kind;
      if (!isNativeActionKind(kind)) {
        return reply.code(400).send({ error: 'INVALID_NATIVE_ACTION' });
      }
      if (!hasCapability(REQUIRED_CAPABILITY[kind])) {
        return reply.code(501).send({ error: unsupportedCode(kind) });
      }
      if (!acceptingNewTasks()) return reply.code(409).send({ error: 'UPDATE_PENDING' });
      const paths = acceptedNativePaths(request.body?.paths);
      const format = request.body?.format;
      // A format means something only to a conversion; on anything else it is a malformed
      // request, not a detail to ignore.
      const formatValid =
        kind === 'image-conversion' ? isImageConversionFormat(format) : format === undefined;
      if (!paths || !formatValid) {
        return reply.code(400).send({ error: 'INVALID_NATIVE_ACTION' });
      }
      try {
        const accepted = await activity.submit(
          kind,
          paths,
          kind === 'image-conversion' ? (format as ImageConversionFormat) : undefined
        );
        return reply.code(202).send(accepted);
      } catch (error) {
        // The guard above is read before the request is handed on; an update that begins in
        // between is refused by the tool itself, and gets the same answer as the guard.
        if (error instanceof Error && error.message === 'UPDATE_PENDING') {
          return reply.code(409).send({ error: 'UPDATE_PENDING' });
        }
        throw error;
      }
    }
  );

  app.get('/native/activity', async () => activity.snapshot());

  app.post('/native/activity/cancel-all', async () => {
    await activity.cancelAll();
    return activity.snapshot();
  });

  app.post('/native/activity/finish-after-current', async () => {
    await activity.finishAfterCurrent();
    return activity.snapshot();
  });

  app.post<{ Params: { id: string } }>(
    '/native/activity/items/:id/cancel',
    async (request, reply) => {
      const outcome = await activity.cancelItem(request.params.id);
      if (outcome === null)
        return reply.code(404).send({ error: 'NATIVE_ACTIVITY_ITEM_NOT_FOUND' });
      return activity.snapshot();
    }
  );

  app.post('/native/activity/clear', async () => {
    activity.clear();
    return activity.snapshot();
  });
}
