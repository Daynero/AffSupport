import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  isNativeActionKind,
  type AgentEntitlementStatus,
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
   * Whether the account may start the entitled kinds (compression, transcription), and why
   * not: the host words `missing` (nobody signed in) and `expired` differently. Asked only
   * where work starts — `/native/actions` and a retry — never on the feed: a widget must
   * still show and stop work after the proof of the account runs out.
   * Open by default, for a host that enforces nothing.
   */
  entitlement?: () => Pick<AgentEntitlementStatus, 'entitled' | 'reason'>;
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

/**
 * The kinds that need an entitlement to start. Image conversion has always been a free
 * Finder action, and stays one.
 */
const ENTITLED_KINDS: ReadonlySet<NativeActionKind> = new Set([
  'transcription',
  'compress',
  'compress-trim'
]);

/** `compress-trim` → `COMPRESS_TRIM_UNSUPPORTED`: the stable code a host can switch on. */
function unsupportedCode(kind: NativeActionKind): string {
  return `${kind.toUpperCase().replace(/-/gu, '_')}_UNSUPPORTED`;
}

/** At most this many file-manager windows for one "show in Finder" of the whole list. */
const MAX_REVEALED_FOLDERS = 3;

const ITEM_NOT_FOUND = 'NATIVE_ACTIVITY_ITEM_NOT_FOUND';
/** Neither the result nor the source exists any more. */
const NOTHING_TO_REVEAL = 'NATIVE_ACTIVITY_NOTHING_TO_REVEAL';

type ItemRequest = FastifyRequest<{ Params: { id: string } }>;

/**
 * The file-manager bridge: one route to start any action, and one feed for the progress
 * widget. `/native/actions` is under `/native/`, so only a host holding the native token
 * reaches it.
 *
 * The feed is mounted twice: under `/native/activity` for the native hosts, which hold the
 * native token, and under `/api/native-activity` for the widget's page, which is a page of
 * the agent's own web app and holds the session token. The app's guard decides by prefix;
 * the handlers are the same, so the two can never answer differently. Each path is spelled
 * out in full, so a search for a route — or the Windows smoke contract — finds it.
 */
export function registerNativeActivityRoutes(
  app: FastifyInstance,
  ctx: NativeActivityRoutesContext
): void {
  const { activity, acceptingNewTasks } = ctx;
  const reveal = ctx.reveal ?? revealInFileManager;

  /** The gates every start meets, in order; null when the kind may start now. */
  const refusal = (
    kind: NativeActionKind
  ): {
    status: number;
    body: { error: string; reason?: AgentEntitlementStatus['reason'] };
  } | null => {
    if (!hasCapability(REQUIRED_CAPABILITY[kind])) {
      return { status: 501, body: { error: unsupportedCode(kind) } };
    }
    const entitlement = ENTITLED_KINDS.has(kind) ? ctx.entitlement?.() : undefined;
    if (entitlement && !entitlement.entitled) {
      return { status: 403, body: { error: 'ENTITLEMENT_REQUIRED', reason: entitlement.reason } };
    }
    if (!acceptingNewTasks()) return { status: 409, body: { error: 'UPDATE_PENDING' } };
    return null;
  };

  app.post<{ Body: { kind?: unknown; paths?: unknown; format?: unknown } }>(
    '/native/actions',
    { bodyLimit: 512 * 1024 },
    async (request, reply) => {
      const kind = request.body?.kind;
      if (!isNativeActionKind(kind)) {
        return reply.code(400).send({ error: 'INVALID_NATIVE_ACTION' });
      }
      const refused = refusal(kind);
      if (refused) return reply.code(refused.status).send(refused.body);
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

  // Polled twice a second while the widget is open: the snapshot is built from memory
  // alone, and nothing on the way may cache it.
  const snapshot = async (_request: FastifyRequest, reply: FastifyReply) => {
    reply.header('Cache-Control', 'no-store');
    return activity.snapshot();
  };

  const cancelAll = async () => {
    await activity.cancelAll();
    return activity.snapshot();
  };

  const finishAfterCurrent = async () => {
    await activity.finishAfterCurrent();
    return activity.snapshot();
  };

  const cancelItem = async (request: ItemRequest, reply: FastifyReply) => {
    const outcome = await activity.cancelItem(request.params.id);
    if (outcome === null) return reply.code(404).send({ error: ITEM_NOT_FOUND });
    return activity.snapshot();
  };

  const retryItem = async (request: ItemRequest, reply: FastifyReply) => {
    const kind = activity.kindOf(request.params.id);
    if (kind === null) return reply.code(404).send({ error: ITEM_NOT_FOUND });
    // A retry starts work like `/native/actions` does, so it meets the same gates.
    const refused = refusal(kind);
    if (refused) return reply.code(refused.status).send(refused.body);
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
  };

  const revealItem = async (request: ItemRequest, reply: FastifyReply) => {
    const candidates = activity.revealCandidates(request.params.id);
    if (candidates === null) return reply.code(404).send({ error: ITEM_NOT_FOUND });
    // The result if it is still there, else the source: one window either way.
    if (!candidates.some(target => reveal(target))) {
      return reply.code(409).send({ error: NOTHING_TO_REVEAL });
    }
    return activity.snapshot();
  };

  const revealAll = async (_request: FastifyRequest, reply: FastifyReply) => {
    // One window per folder, each with one of its files selected, and never more than
    // three: a batch spread over twenty folders would otherwise bury the screen.
    let shown = 0;
    for (const files of activity.revealFolders()) {
      if (shown === MAX_REVEALED_FOLDERS) break;
      if (files.some(target => reveal(target))) shown += 1;
    }
    if (!shown) return reply.code(409).send({ error: NOTHING_TO_REVEAL });
    return activity.snapshot();
  };

  const clear = async () => {
    activity.clear();
    return activity.snapshot();
  };

  app.get('/native/activity', snapshot);
  app.get('/api/native-activity', snapshot);
  app.post('/native/activity/cancel-all', cancelAll);
  app.post('/api/native-activity/cancel-all', cancelAll);
  app.post('/native/activity/finish-after-current', finishAfterCurrent);
  app.post('/api/native-activity/finish-after-current', finishAfterCurrent);
  app.post<{ Params: { id: string } }>('/native/activity/items/:id/cancel', cancelItem);
  app.post<{ Params: { id: string } }>('/api/native-activity/items/:id/cancel', cancelItem);
  app.post<{ Params: { id: string } }>('/native/activity/items/:id/retry', retryItem);
  app.post<{ Params: { id: string } }>('/api/native-activity/items/:id/retry', retryItem);
  app.post<{ Params: { id: string } }>('/native/activity/items/:id/reveal', revealItem);
  app.post<{ Params: { id: string } }>('/api/native-activity/items/:id/reveal', revealItem);
  app.post('/native/activity/reveal', revealAll);
  app.post('/api/native-activity/reveal', revealAll);
  app.post('/native/activity/clear', clear);
  app.post('/api/native-activity/clear', clear);
}

/** The platform's one door to the file manager, with the file selected. */
function revealInFileManager(target: string): boolean {
  return showInFileManager(target, { reveal: true });
}
