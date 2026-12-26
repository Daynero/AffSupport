import type { FastifyInstance } from 'fastify';
import { parseInterfaceLanguageMessage } from '@video-compressor/shared';
import type { InterfaceLanguageService } from './service.js';

export interface InterfaceLanguageRoutesDeps {
  service: InterfaceLanguageService;
  onError?: (error: unknown, message: string) => void;
}

/**
 * The language of the local app over HTTP. Behind the same origin allowlist, session token and
 * entitlement gate as every settings route: a foreign or signed-out page changes nothing.
 */
export function registerInterfaceLanguageRoutes(
  app: FastifyInstance,
  { service, onError }: InterfaceLanguageRoutesDeps
): void {
  app.get('/api/interface-language', async () => ({ language: service.chosen }));

  app.post('/api/interface-language', async (request, reply) => {
    const language = parseInterfaceLanguageMessage(request.body);
    if (!language) return reply.code(400).send({ error: 'INTERFACE_LANGUAGE_INVALID' });
    if (!service.supported)
      return reply.code(501).send({ error: 'INTERFACE_LANGUAGE_UNSUPPORTED' });
    try {
      await service.choose(language);
      return { language: service.chosen };
    } catch (error) {
      onError?.(error, 'Could not record the language of the local app');
      return reply.code(500).send({ error: 'INTERFACE_LANGUAGE_PERSIST_FAILED' });
    }
  });
}
