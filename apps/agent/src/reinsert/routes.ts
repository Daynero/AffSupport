/**
 * The agent side of "replace the inserts" (088): the four routes the page uses to find the old
 * inserts of a finished video. The page posts the video's download ticket, gets the pictures of
 * its shots, takes them to the paid step, brings the labels back, and reads the places.
 */

import type { FastifyInstance } from 'fastify';
import { parseReinsertScanRequest, type ReinsertScanner } from './scan.js';

export interface ReinsertRoutesDeps {
  scanner: Pick<ReinsertScanner, 'start' | 'status' | 'cancel' | 'labels' | 'busy'>;
  acceptingNewTasks: () => boolean;
}

export function registerReinsertRoutes(app: FastifyInstance, deps: ReinsertRoutesDeps): void {
  app.post<{ Body?: unknown }>('/api/reinsert/scan', async (request, reply) => {
    if (!deps.acceptingNewTasks()) return reply.code(409).send({ error: 'UPDATE_PENDING' });
    const input = parseReinsertScanRequest(request.body);
    if (!input) return reply.code(400).send({ error: 'INVALID_INPUT' });
    return deps.scanner.start(input);
  });

  app.get<{ Params: { id: string } }>('/api/reinsert/scan/:id', async (request, reply) => {
    const state = deps.scanner.status(request.params.id);
    if (!state) return reply.code(404).send({ error: 'NOT_FOUND' });
    return state;
  });

  app.post<{ Params: { id: string }; Body?: unknown }>(
    '/api/reinsert/scan/:id/labels',
    // Up to 120 labels: far under the default body limit.
    async (request, reply) => {
      const outcome = deps.scanner.labels(request.params.id, request.body);
      if (outcome === 'not_found') return reply.code(404).send({ error: 'NOT_FOUND' });
      if (outcome === 'not_asking') return reply.code(409).send({ error: 'NOT_ASKING' });
      if (outcome === 'invalid') return reply.code(400).send({ error: 'INVALID_INPUT' });
      return { accepted: true };
    }
  );

  app.post<{ Params: { id: string } }>('/api/reinsert/scan/:id/cancel', async (request, reply) => {
    if (!deps.scanner.cancel(request.params.id))
      return reply.code(404).send({ error: 'NOT_FOUND' });
    return { canceled: true };
  });
}
