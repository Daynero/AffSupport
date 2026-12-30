/**
 * The agent side of the inserts page: reading a voiceover for the editor and taking the
 * caption pictures ahead of an export. The export itself is an ordinary space run
 * (`toolId: 'inserts'`, see `delegate.ts`).
 */

import type { FastifyInstance } from 'fastify';
import { selectOutputFolder } from '../files/picker.js';
import { showInFileManager } from '../platform/platform.js';
import { hasCapability } from '../server/capabilities.js';
import { failureCode } from '../server/failure-codes.js';
import type { LocalMovieExports } from './local-export.js';
import {
  INSERTS_CAPTIONS_MAX_BYTES,
  INSERTS_CAPTIONS_MAX_TRACK_BYTES,
  INSERTS_RUN_MAX_BODY_BYTES,
  parseInsertsCaptionsUpload,
  parseInsertsRunMontage,
  type InsertsCaptionsUpload
} from '@video-compressor/shared';
import { parseInsertsAnalyzeRequest, type InsertsAnalyzer } from './analyze.js';
import type { InsertsCaptionsStore } from './captions-store.js';
import type { KeptMovies } from './kept-movies.js';

export interface InsertsRoutesDeps {
  local?: LocalMovieExports;
  analyzer: Pick<InsertsAnalyzer, 'start' | 'status' | 'cancel'>;
  captions: Pick<InsertsCaptionsStore, 'put'>;
  kept?: Pick<KeptMovies, 'forget'>;
  acceptingNewTasks: () => boolean;
}

/** What the form says of its pictures, or null when it says nothing that can be used. */
function trackOf(field: unknown): InsertsCaptionsUpload | null {
  const text = field && typeof field === 'object' && 'value' in field ? field.value : null;
  try {
    return typeof text === 'string' ? parseInsertsCaptionsUpload(JSON.parse(text)) : null;
  } catch {
    return null;
  }
}

export function registerInsertsRoutes(app: FastifyInstance, deps: InsertsRoutesDeps): void {
  const { local } = deps;
  if (local) {
    app.post<{ Params: { id: string } }>(
      '/api/inserts/local/:id',
      // The same options as a run in a space, with a permit for every clip.
      { bodyLimit: INSERTS_RUN_MAX_BODY_BYTES },
      async (req, reply) => {
        if (!deps.acceptingNewTasks()) return reply.code(409).send({ error: 'UPDATE_PENDING' });
        const result = local.start(req.params.id, req.body);
        return result ?? reply.code(409).send({ error: 'INVALID_INPUT' });
      }
    );
    // Stitches a video made here: `:id` is the export that made it, the body has the new one's.
    app.post<{ Params: { id: string } }>(
      '/api/inserts/local/:id/stitch',
      // Two permits and the space's settings.
      { bodyLimit: 64 * 1024 },
      async (req, reply) => {
        if (!deps.acceptingNewTasks()) return reply.code(409).send({ error: 'UPDATE_PENDING' });
        const result = local.stitch(req.params.id, req.body);
        return result ?? reply.code(409).send({ error: 'INVALID_INPUT' });
      }
    );
    app.get<{ Params: { id: string } }>(
      '/api/inserts/local/:id',
      async (req, reply) =>
        local.status(req.params.id) ??
        (await local.made(req.params.id)) ??
        reply.code(404).send({ error: 'NOT_FOUND' })
    );
    app.post<{ Params: { id: string } }>('/api/inserts/local/:id/cancel', async req => ({
      canceled: local.cancel(req.params.id)
    }));
    app.post<{ Params: { id: string } }>('/api/inserts/local/:id/reveal', async (req, reply) => {
      const file = await local.saved.file(req.params.id);
      return file && showInFileManager(file, { reveal: true })
        ? { shown: true }
        : reply.code(404).send({ error: 'NOT_FOUND' });
    });
    // The folder these videos go to; null while none was chosen. Asked for in the system's own
    // window, and what was chosen before stays when that window is closed.
    app.get('/api/inserts/folder', async () => ({ folder: await local.saved.folder() }));
    app.post('/api/inserts/folder', async (_, reply) => {
      if (!hasCapability('native-file-picker'))
        return reply.code(501).send({ error: 'NATIVE_PICKER_UNAVAILABLE' });
      try {
        const chosen = await selectOutputFolder();
        if (chosen) await local.saved.choose(chosen);
        return { folder: await local.saved.folder() };
      } catch (error) {
        const code = failureCode(error);
        return reply.code(code === 'NATIVE_PICKER_TIMEOUT' ? 504 : 503).send({ error: code });
      }
    });
  }
  // A montage was deleted, or a video of it turned out to be in the space: nothing of it waits.
  app.post<{ Body?: unknown }>('/api/inserts/kept/forget', async (request, reply) => {
    const body = request.body as { id?: unknown; variation?: unknown } | null | undefined;
    const montage = parseInsertsRunMontage({ id: body?.id, variation: body?.variation ?? 0 });
    if (!montage) return reply.code(400).send({ error: 'INVALID_INPUT' });
    await deps.kept?.forget(
      montage.id,
      body?.variation === undefined ? undefined : montage.variation
    );
    return { forgotten: true };
  });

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

  // A form: the field `track`, and after it one file with the pictures, as bytes.
  app.post(
    '/api/inserts/captions',
    { bodyLimit: INSERTS_CAPTIONS_MAX_BYTES + INSERTS_CAPTIONS_MAX_TRACK_BYTES + 64 * 1024 },
    async (request, reply) => {
      try {
        const part = await request.file({
          limits: {
            files: 1,
            fields: 1,
            fileSize: INSERTS_CAPTIONS_MAX_BYTES,
            fieldSize: INSERTS_CAPTIONS_MAX_TRACK_BYTES
          }
        });
        const pictures = await part?.toBuffer();
        const upload = trackOf(part?.fields.track);
        if (!pictures || !upload) return reply.code(400).send({ error: 'INVALID_INPUT' });
        const stored = deps.captions.put(upload, pictures);
        if ('error' in stored) return reply.code(400).send({ error: stored.error });
        return stored;
      } catch (error) {
        const code = (error as { code?: unknown }).code;
        if (code === 'FST_REQ_FILE_TOO_LARGE') return reply.code(413).send({ error: 'TOO_LARGE' });
        // Not a form this route reads.
        if (typeof code === 'string' && code.startsWith('FST_'))
          return reply.code(400).send({ error: 'INVALID_INPUT' });
        throw error;
      }
    }
  );
}
