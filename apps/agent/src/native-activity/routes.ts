import type { FastifyInstance } from 'fastify';
import {
  isNativeActionKind,
  type AgentCapability,
  type ImageConversionFormat,
  type NativeActionKind
} from '@video-compressor/shared';
import { isImageConversionFormat } from '../media-actions/image-converter.js';
import { acceptedNativePaths } from '../media-actions/routes.js';
import { showInFileManager } from '../platform/platform.js';
import { hasCapability } from '../server/capabilities.js';
import type { NativeActivity } from './activity.js';

export interface NativeActivityRoutesContext {
  activity: NativeActivity;
  acceptingNewTasks: () => boolean;
  /**
   * Shows one file selected in the file manager; false when it does not exist. The
   * platform's by default — a test counts the windows instead of opening them.
   */
  reveal?: (target: string) => boolean;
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
 * The file-manager bridge: one route to start any action, and one feed for the progress
 * widget. `/native/actions` is under `/native/`, so only a host holding the native token
 * reaches it; the feed is mounted for both the host and the widget's page.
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

  registerActivityFeed(app, '/native/activity', ctx);
  registerActivityFeed(app, '/api/native-activity', ctx);
}

/** At most this many file-manager windows for one "show in Finder" of the whole list. */
const MAX_REVEALED_FOLDERS = 3;

/**
 * The feed and what can be done to it, under one prefix.
 *
 * Mounted twice: under `/native/activity` for the native hosts, which hold the native token,
 * and under `/api/native-activity` for the widget's page, which is a page of the agent's
 * own web app and holds the session token like every other. The app's guard decides by
 * prefix; the handlers are the same, so the two can never answer differently.
 */
function registerActivityFeed(
  app: FastifyInstance,
  prefix: string,
  ctx: NativeActivityRoutesContext
): void {
  const { activity, acceptingNewTasks } = ctx;
  const reveal = ctx.reveal ?? revealInFileManager;

  // Polled twice a second while the widget is open: the snapshot is built from memory
  // alone, and nothing on the way may cache it.
  app.get(prefix, async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return activity.snapshot();
  });

  app.post(`${prefix}/cancel-all`, async () => {
    await activity.cancelAll();
    return activity.snapshot();
  });

  app.post(`${prefix}/finish-after-current`, async () => {
    await activity.finishAfterCurrent();
    return activity.snapshot();
  });

  app.post<{ Params: { id: string } }>(`${prefix}/items/:id/cancel`, async (request, reply) => {
    const outcome = await activity.cancelItem(request.params.id);
    if (outcome === null) return reply.code(404).send({ error: ITEM_NOT_FOUND });
    return activity.snapshot();
  });

  app.post<{ Params: { id: string } }>(`${prefix}/items/:id/retry`, async (request, reply) => {
    const kind = activity.kindOf(request.params.id);
    if (kind === null) return reply.code(404).send({ error: ITEM_NOT_FOUND });
    // A retry starts work like `/native/actions` does, so it meets the same two gates.
    if (!hasCapability(REQUIRED_CAPABILITY[kind])) {
      return reply.code(501).send({ error: unsupportedCode(kind) });
    }
    if (!acceptingNewTasks()) return reply.code(409).send({ error: 'UPDATE_PENDING' });
    try {
      const result = await activity.retry(request.params.id);
      switch (result.outcome) {
        case 'not-found':
          return reply.code(404).send({ error: ITEM_NOT_FOUND });
        case 'not-settled':
          return reply.code(409).send({ error: 'NATIVE_ACTIVITY_ITEM_NOT_SETTLED' });
        case 'not-retryable':
          return reply.code(409).send({ error: 'NATIVE_ACTIVITY_ITEM_NOT_RETRYABLE' });
        case 'retried':
          return activity.snapshot();
      }
    } catch (error) {
      if (error instanceof Error && error.message === 'UPDATE_PENDING') {
        return reply.code(409).send({ error: 'UPDATE_PENDING' });
      }
      throw error;
    }
  });

  app.post<{ Params: { id: string } }>(`${prefix}/items/:id/reveal`, async (request, reply) => {
    const candidates = activity.revealCandidates(request.params.id);
    if (candidates === null) return reply.code(404).send({ error: ITEM_NOT_FOUND });
    // The result if it is still there, else the source: one window either way.
    if (!candidates.some(target => reveal(target))) {
      return reply.code(409).send({ error: NOTHING_TO_REVEAL });
    }
    return activity.snapshot();
  });

  app.post(`${prefix}/reveal`, async (_request, reply) => {
    // One window per folder, each with one of its files selected, and never more than
    // three: a batch spread over twenty folders would otherwise bury the screen.
    let shown = 0;
    for (const files of activity.revealFolders()) {
      if (shown === MAX_REVEALED_FOLDERS) break;
      if (files.some(target => reveal(target))) shown += 1;
    }
    if (!shown) return reply.code(409).send({ error: NOTHING_TO_REVEAL });
    return activity.snapshot();
  });

  app.post(`${prefix}/clear`, async () => {
    activity.clear();
    return activity.snapshot();
  });
}

const ITEM_NOT_FOUND = 'NATIVE_ACTIVITY_ITEM_NOT_FOUND';
/** Neither the result nor the source exists any more. */
const NOTHING_TO_REVEAL = 'NATIVE_ACTIVITY_NOTHING_TO_REVEAL';

/** The platform's one door to the file manager, with the file selected. */
function revealInFileManager(target: string): boolean {
  return showInFileManager(target, { reveal: true });
}
