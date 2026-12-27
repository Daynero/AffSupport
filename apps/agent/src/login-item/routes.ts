import type { FastifyInstance } from 'fastify';
import { parseLoginItemRequest } from '@video-compressor/shared';
import type { LoginItemService } from './service.js';

export interface LoginItemRoutesDeps {
  service: LoginItemService;
  onError?: (error: unknown, message: string) => void;
}

/**
 * «Запускати Soty під час входу» over HTTP: the state, and the person's choice.
 *
 * Behind the same origin allowlist, session token and entitlement gate as every settings
 * route (power, keep-awake): this is a control, not something a session needs to be set up.
 */
export function registerLoginItemRoutes(app: FastifyInstance, deps: LoginItemRoutesDeps): void {
  const { service } = deps;

  app.get('/api/login-item', async () => service.state());

  app.post('/api/login-item', async (request, reply) => {
    const parsed = parseLoginItemRequest(request.body);
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error });
    // Nothing here can serve the choice; said plainly rather than stored for nobody.
    if (!service.supported) return reply.code(501).send({ error: 'LOGIN_ITEM_UNSUPPORTED' });
    try {
      return await service.setEnabled(parsed.value.enabled);
    } catch (error) {
      deps.onError?.(error, 'Could not record the start-at-sign-in choice');
      return reply.code(500).send({ error: 'LOGIN_ITEM_PERSIST_FAILED' });
    }
  });
}
