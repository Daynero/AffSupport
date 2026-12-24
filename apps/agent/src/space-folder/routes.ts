import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  SPACE_FOLDER_CHANNEL,
  SPACE_FOLDER_ROUTES,
  parseSpaceFolderCommand,
  parseSpaceFolderConnect,
  parseSpaceFolderPrepare,
  type SpaceFolderError
} from '@video-compressor/shared';
import type { ChannelHub } from '../server/sse.js';
import { SpaceFolderRefusal, type SpaceFolderService } from './service.js';

export interface SpaceFolderRoutesDeps {
  service: SpaceFolderService;
  channelHub?: ChannelHub;
  onError?: (error: unknown, message: string) => void;
}

const STATUS: Record<SpaceFolderError, number> = {
  SPACE_FOLDER_INVALID: 400,
  SPACE_FOLDER_NOT_FOUND: 404,
  SPACE_FOLDER_CONNECTED: 409,
  SPACE_FOLDER_UNSUPPORTED: 501,
  SPACE_FOLDER_NO_ANSWER: 503,
  SPACE_FOLDER_FAILED: 500
};

/** Taking a folder away, and the answer that decides what happens to files already deleted. */
const FREE_ACTIONS: ReadonlySet<string> = new Set(['sign-out', 'turn-off', 'answer']);

/**
 * Whether a request passes without a fresh entitlement: whoever leaves must be able to, or their
 * files stay on a computer that is somebody else's by then. The rest of a page's checks stand.
 */
export function isFreeOfEntitlement(route: string, body: unknown): boolean {
  if (route !== SPACE_FOLDER_ROUTES.command) return false;
  const command = parseSpaceFolderCommand(body);
  return command !== null && FREE_ACTIONS.has(command.action);
}

/**
 * A space as a folder over HTTP, behind the same origin allowlist, session token and entitlement
 * gate as every settings route, but for `isFreeOfEntitlement`. The state goes over the stream only.
 */
export function registerSpaceFolderRoutes(app: FastifyInstance, deps: SpaceFolderRoutesDeps): void {
  const { service, channelHub } = deps;

  const route = <T>(
    url: string,
    parse: (input: unknown) => T | null,
    act: (input: T) => Promise<object | void>
  ): void => {
    app.post(url, async (request, reply: FastifyReply) => {
      const refuse = (code: SpaceFolderError) => reply.code(STATUS[code]).send({ error: code });
      const input = parse(request.body);
      if (input === null) return refuse('SPACE_FOLDER_INVALID');
      if (!service.supported) return refuse('SPACE_FOLDER_UNSUPPORTED');
      try {
        return (await act(input)) ?? { ok: true };
      } catch (error) {
        if (error instanceof SpaceFolderRefusal) return refuse(error.code);
        // Of the exchange itself, and never what was in it.
        const code = (error as NodeJS.ErrnoException).code ?? 'unknown';
        deps.onError?.(new Error(`SPACE_FOLDER_EXCHANGE_${code}`), 'The native host was not asked');
        return refuse('SPACE_FOLDER_FAILED');
      }
    });
  };
  route(SPACE_FOLDER_ROUTES.prepare, parseSpaceFolderPrepare, input => service.prepare(input));
  route(SPACE_FOLDER_ROUTES.connect, parseSpaceFolderConnect, input => service.connect(input));
  route(SPACE_FOLDER_ROUTES.command, parseSpaceFolderCommand, input => service.command(input));

  // A page that hears nothing on this channel does not know yet, and offers nothing.
  if (!service.supported || !channelHub) return;
  let stop: (() => void) | undefined;
  channelHub.register({
    name: SPACE_FOLDER_CHANNEL,
    snapshot: () => service.board(),
    onActive: active => {
      stop?.();
      stop = active
        ? service.watch(board => channelHub.publish(SPACE_FOLDER_CHANNEL, board))
        : undefined;
    }
  });
}
