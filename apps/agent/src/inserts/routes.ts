/**
 * The agent side of the inserts page: reading a voiceover for the editor and taking the
 * caption pictures ahead of an export. The export itself is an ordinary space run
 * (`toolId: 'inserts'`, see `delegate.ts`).
 */

import type { LocalMovieExports } from './local-export.js';
import { hasCapability } from '../server/capabilities.js';
import type { FastifyInstance } from 'fastify';
import {
  INSERTS_CAPTIONS_MAX_BODY_BYTES,
  parseInsertsCaptionsUpload
} from '@video-compressor/shared';
import { parseInsertsAnalyzeRequest, type InsertsAnalyzer } from './analyze.js';
import type { InsertsCaptionsStore } from './captions-store.js';

export interface InsertsRoutesDeps {
  local?: LocalMovieExports;
  analyzer: Pick<InsertsAnalyzer, 'start' | 'status' | 'cancel'>;
  captions: Pick<InsertsCaptionsStore, 'put'>;
  acceptingNewTasks: () => boolean;
}

export function registerInsertsRoutes(app: FastifyInstance, deps: InsertsRoutesDeps): void {
  const local = deps.local;
  if (local) {
    app.post<{ Params: { id: string } }>('/api/inserts/local/:id', async (req, reply) => {
      if (!hasCapability('native-file-picker'))
        return reply.code(501).send({ error: 'NATIVE_PICKER_UNAVAILABLE' });
      if (!deps.acceptingNewTasks()) return reply.code(409).send({ error: 'UPDATE_PENDING' });
      const result = local.start(req.params.id, req.body);
      return result ?? reply.code(409).send({ error: 'INVALID_INPUT' });
    });
    app.get<{ Params: { id: string } }>(
      '/api/inserts/local/:id',
      async (req, reply) =>
        local.status(req.params.id) ?? reply.code(404).send({ error: 'NOT_FOUND' })
    );
    app.post<{ Params: { id: string } }>('/api/inserts/local/:id/cancel', async req => ({
      canceled: local.cancel(req.params.id)
    }));
  }
  app.post<{ Body?: unknown }>('/api/inserts/analyze', async (request, reply) => {
    if (!deps.acceptingNewTasks()) return reply.code(409).send({ error: 'UPDATE_PENDING' });
    const input = parseInsertsAnalyzeRequest(request.body);
    if (!input) return reply.code(400).send({ error: 'INVALID_INPUT' });
    return deps.analyzer.start(input);
  });

  app.get<{ Params: { id: string } }>('/api/inserts/analyze/:id', async (request, reply) => {
    const state = deps.analyzer.status(request.params.id);
    if (!state) return reply.code(404).send({ error: 'NOT_FOUND' });
    return state;
  });

  app.post<{ Params: { id: string } }>(
    '/api/inserts/analyze/:id/cancel',
    async (request, reply) => {
      if (!deps.analyzer.cancel(request.params.id))
        return reply.code(404).send({ error: 'NOT_FOUND' });
      return { canceled: true };
    }
  );

  app.post<{ Body?: unknown }>(
    '/api/inserts/captions',
    { bodyLimit: INSERTS_CAPTIONS_MAX_BODY_BYTES },
    async (request, reply) => {
      const upload = parseInsertsCaptionsUpload(request.body);
      if (!upload) return reply.code(400).send({ error: 'INVALID_INPUT' });
      const stored = deps.captions.put(upload);
      if ('error' in stored) return reply.code(400).send({ error: stored.error });
      return stored;
    }
  );
}
