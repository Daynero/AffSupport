import { createReadStream, createWriteStream } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  isAddedId,
  readLandingBoxes,
  readLandingExport,
  readLandingState,
  type LandingEditorError,
  type LandingMedia
} from '@video-compressor/shared';
import { findDroppedSource } from '../files/dropped-source.js';
import { selectLandingFolders, selectLandingZips } from '../files/picker.js';
import { uploadIntakeMeta } from '../files/upload-intake.js';
import { createWorkspace, removeWorkspace } from '../landing/workspace.js';
import { capabilities, showInFileManager } from '../platform/platform.js';
import type { ToolContext, ToolModule } from '../server/tools.js';
import { MAX_LANDING_ARCHIVE_BYTES } from '../server/upload-limits.js';
import { landingErrorCodeOf, LandingFailure } from './errors.js';
import { LandingExporter } from './export.js';
import {
  attachmentHeader,
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
  mediaKindOf,
  readHead,
  sniffMedia,
  takeMedia,
  uploadPath
} from './media.js';
import { LandingProjects, type LandingProject, type LandingSourceFile } from './project.js';
import { fileInside, MIME } from './serve.js';
import { LandingThumbnails } from './thumbnail.js';

const ROOT = '/api/landing-editor';
/** Texts of a big landing in every language; everything else the agent takes is far smaller. */
const MAX_STATE_BYTES = 32 * 1024 * 1024;

const STATUS: Partial<Record<LandingEditorError, number>> = {
  LANDING_NOT_FOUND: 404,
  REVISION_CONFLICT: 409,
  LANDING_EXPORT_RUNNING: 409,
  LANDING_TOO_LARGE: 413,
  LANDING_SAVE_FAILED: 500
};

type WithProject = { Params: { id: string } };
type WithMedia = { Params: { id: string; mediaId: string } };

export interface LandingEditorDeps {
  tools: () => { ffmpeg: boolean; ffprobe: boolean };
}

export class LandingEditor {
  readonly exporter: LandingExporter;
  private projects: LandingProjects | null = null;
  private readonly thumbnails = new LandingThumbnails();
  /** Replacements being taken in, with their projects: a video may need converting. */
  private readonly taking = new Map<AbortController, string>();

  constructor({ tools }: LandingEditorDeps) {
    this.exporter = new LandingExporter(tools);
  }

  busy(): boolean {
    return this.exporter.busy() || this.taking.size > 0 || (this.projects?.busy() ?? false);
  }

  async cancelAll(): Promise<number> {
    const taking = this.taking.size;
    for (const controller of this.taking.keys()) controller.abort();
    return taking + (await this.exporter.cancelAll());
  }

  async settled(): Promise<void> {
    await this.projects?.settled();
  }

  async shutdown(): Promise<void> {
    await this.cancelAll();
    await this.thumbnails.shutdown();
    await this.projects?.shutdown();
  }

  register(app: FastifyInstance, { allowedOrigins, acceptingNewTasks }: ToolContext): void {
    const { exporter, taking, thumbnails } = this;
    const projects = new LandingProjects(
      [...allowedOrigins],
      id => exporter.running(id) || [...taking.values()].includes(id)
    );
    this.projects = projects;

    /** Runs the step and answers a failure with a code from the closed list. */
    const answer = async (
      reply: FastifyReply,
      otherwise: LandingEditorError,
      step: () => unknown
    ): Promise<unknown> => {
      try {
        return await step();
      } catch (error) {
        const code = landingErrorCodeOf(error, otherwise);
        if (!(error instanceof LandingFailure)) reply.log.warn({ code }, 'landing editor');
        return reply.code(STATUS[code] ?? 400).send({ error: code });
      }
    };
    const updating = (reply: FastifyReply) => reply.code(409).send({ error: 'UPDATE_PENDING' });
    const mediaOf = (project: LandingProject, mediaId: string) => {
      const media: LandingMedia | undefined = isAddedId(mediaId)
        ? // Not looked for in the saved state: a field just added gets its file before it is there.
          { id: mediaId, kind: 'image', page: '', file: null, sprite: false }
        : project.landing.media.find(one => one.id === mediaId);
      if (!media) throw new LandingFailure('LANDING_NOT_FOUND');
      return media;
    };
    const open = async (source: LandingSourceFile) => (await projects.open(source)).view();

    app.get(`${ROOT}/recent`, async () => ({ projects: await projects.list() }));

    app.get<WithProject>(`${ROOT}/recent/:id/thumbnail`, (request, reply) =>
      answer(reply, 'LANDING_NOT_FOUND', async () => {
        const entry = await projects.recentEntry(request.params.id);
        if (!entry) throw new LandingFailure('LANDING_NOT_FOUND');
        const file = acceptingNewTasks()
          ? await thumbnails.card(entry.folder, entry.savedAt, () => projects.show(entry.folder))
          : null;
        // No picture is an answer, not a failure: the card keeps its sign.
        if (!file) return reply.code(204).send();
        return reply
          .header('Cache-Control', 'private, no-store')
          .header('X-Content-Type-Options', 'nosniff')
          .type('image/jpeg')
          .send(await readFile(file));
      })
    );

    app.post(`${ROOT}/projects/open/upload`, async (request, reply) => {
      const part = await request.file({ limits: { fileSize: MAX_LANDING_ARCHIVE_BYTES } });
      if (!part) return reply.code(400).send({ error: 'LANDING_UNREADABLE' });
      if (!acceptingNewTasks()) {
        part.file.resume();
        return updating(reply);
      }
      const { fileName, sourceSize, sourceModifiedAt } = uploadIntakeMeta(part, 'landing.zip');
      return answer(reply, 'LANDING_UNREADABLE', async () => {
        const dropped = await findDroppedSource(fileName, sourceSize, sourceModifiedAt);
        if (dropped) {
          part.file.resume();
          const beside = path.dirname(dropped);
          return open({ name: fileName, kind: 'zip', path: dropped, beside });
        }
        const workspace = await createWorkspace();
        try {
          const file = path.join(workspace, 'landing.zip');
          await pipeline(part.file, createWriteStream(file));
          if (part.file.truncated) throw new LandingFailure('LANDING_TOO_LARGE');
          return await open({ name: fileName, kind: 'zip', path: file, beside: null });
        } finally {
          part.file.resume();
          await removeWorkspace(workspace);
        }
      });
    });

    app.post<{ Body?: { kind?: unknown } }>(
      `${ROOT}/projects/open/select`,
      async (request, reply) => {
        const kind = request.body?.kind;
        if (kind !== 'zip' && kind !== 'folder')
          return reply.code(400).send({ error: 'LANDING_NOT_FOUND' });
        if (!acceptingNewTasks()) return updating(reply);
        if (!capabilities().nativeFilePicker)
          return reply
            .code(501)
            .send({ error: 'The native picker is unavailable on this system.' });
        return answer(reply, 'LANDING_UNREADABLE', async () => {
          const [chosen] = await (kind === 'zip' ? selectLandingZips() : selectLandingFolders());
          if (!chosen) return { canceled: true };
          const file = path.resolve(chosen);
          return open({ name: path.basename(file), kind, path: file, beside: path.dirname(file) });
        });
      }
    );

    app.post<{ Body?: { id?: unknown } }>(
      `${ROOT}/projects/open/recent`,
      async (request, reply) => {
        if (!acceptingNewTasks()) return updating(reply);
        return answer(reply, 'LANDING_UNREADABLE', async () =>
          (await projects.openRecent(String(request.body?.id ?? ''))).view()
        );
      }
    );

    app.get<WithProject>(`${ROOT}/projects/:id`, (request, reply) =>
      answer(reply, 'LANDING_NOT_FOUND', () => projects.get(request.params.id).view())
    );

    app.delete<WithProject>(`${ROOT}/projects/:id`, (request, reply) =>
      answer(reply, 'LANDING_NOT_FOUND', async () => {
        for (const [controller, id] of taking) if (id === request.params.id) controller.abort();
        await exporter.forget(request.params.id);
        await projects.close(request.params.id);
        return { ok: true };
      })
    );

    app.put<WithProject & { Body?: Record<string, unknown> }>(
      `${ROOT}/projects/:id/state`,
      { bodyLimit: MAX_STATE_BYTES },
      (request, reply) =>
        answer(reply, 'LANDING_STATE_INVALID', async () => {
          const project = projects.get(request.params.id);
          const { revision, state, boxes } = request.body ?? {};
          const read = readLandingState(state);
          const measured = boxes === undefined ? undefined : readLandingBoxes(boxes);
          if (!read || measured === null || !Number.isSafeInteger(revision))
            throw new LandingFailure('LANDING_STATE_INVALID');
          return {
            revision: await project.save({
              revision: revision as number,
              state: read,
              ...(measured ? { boxes: measured } : {})
            })
          };
        })
    );

    app.post<WithMedia>(`${ROOT}/projects/:id/media/:mediaId`, async (request, reply) => {
      if (!acceptingNewTasks()) {
        const refused = await request.file().catch(() => undefined);
        refused?.file.resume();
        return updating(reply);
      }
      const controller = new AbortController();
      const { signal } = controller;
      // Counted before the bytes arrive: an update must not cut the upload in two.
      taking.set(controller, request.params.id);
      try {
        return await answer(reply, 'LANDING_MEDIA_FAILED', async () => {
          const project = projects.get(request.params.id);
          const media = mediaOf(project, request.params.mediaId);
          // A video may go in place of a picture; what is a picture is held to its own limit later.
          const fileSize = media.kind === 'background' ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES;
          const part = await request.file({ limits: { fileSize } });
          if (!part) throw new LandingFailure('LANDING_MEDIA_TYPE');
          const upload = uploadPath(project.mediaDir);
          try {
            await pipeline(part.file, createWriteStream(upload, { flags: 'wx' }), { signal });
            if (part.file.truncated) throw new LandingFailure('LANDING_TOO_LARGE');
            const file = await takeMedia(upload, media, project.mediaDir, signal);
            try {
              signal.throwIfAborted();
              await project.addFile(file);
            } catch (error) {
              // Closed meanwhile, or not written down: nobody would ever ask for the file.
              for (const name of [file.file, file.poster])
                if (name) await rm(path.join(project.mediaDir, name), { force: true });
              throw error;
            }
            return file;
          } finally {
            await rm(upload, { force: true }).catch(() => {});
          }
        });
      } finally {
        taking.delete(controller);
      }
    });

    app.get<WithMedia & { Querystring: { file?: string } }>(
      `${ROOT}/projects/:id/media/:mediaId/file`,
      (request, reply) =>
        answer(reply, 'LANDING_NOT_FOUND', async () => {
          const project = projects.get(request.params.id);
          const media = mediaOf(project, request.params.mediaId);
          const { file } = request.query;
          const asked = file === undefined ? media.file : file;
          if (!asked || (file !== undefined && !Object.hasOwn(project.files, file)))
            throw new LandingFailure('LANDING_NOT_FOUND');
          const from = await fileInside(
            file === undefined ? project.landing.root : project.mediaDir,
            asked
          );
          // By the content: a program called `photo.jpg` is not handed out as a picture.
          const found = from && sniffMedia(await readHead(from));
          // A person's own file may be of either kind.
          const known = file === undefined ? mediaKindOf(media) : project.files[file]!.kind;
          if (!from || !found || found.kind !== known)
            throw new LandingFailure('LANDING_NOT_FOUND');
          const type = MIME[`.${found.extension}`] ?? 'application/octet-stream';
          // Its own ending stays when it says the same; `photo.command` gets the real one.
          const own = path.extname(from).toLowerCase();
          const extension = MIME[own] === type ? own : `.${found.extension}`;
          return reply
            .header('Cache-Control', 'private, no-store')
            .header('X-Content-Type-Options', 'nosniff')
            .header('Content-Disposition', attachmentHeader(media.file, from, extension))
            .type(type)
            .send(createReadStream(from));
        })
    );

    app.get<WithProject & { Querystring: { page?: string } }>(
      `${ROOT}/projects/:id/pages/thumbnail`,
      (request, reply) =>
        answer(reply, 'LANDING_NOT_FOUND', async () => {
          const project = projects.get(request.params.id);
          const { page } = request.query;
          // Only a page the landing has, by its exact name: anything else is no path of ours.
          const known = typeof page === 'string' && project.landing.pages.has(page);
          const file = known ? await thumbnails.read(project, page) : null;
          if (!file) throw new LandingFailure('LANDING_NOT_FOUND');
          return reply
            .header('Cache-Control', 'private, no-store')
            .header('X-Content-Type-Options', 'nosniff')
            .type('image/jpeg')
            .send(await readFile(file));
        })
    );

    app.post<WithProject>(`${ROOT}/projects/:id/export`, async (request, reply) => {
      if (!acceptingNewTasks()) return updating(reply);
      return answer(reply, 'LANDING_EXPORT_FAILED', () => {
        const project = projects.get(request.params.id);
        const wanted = readLandingExport(request.body);
        if (!wanted) throw new LandingFailure('LANDING_STATE_INVALID');
        // Taken as it is now: what is typed after the click belongs to the next export.
        const { id, name, folder, mediaDir, landing, state, boxes, files } = project;
        return exporter.start({ id, name, folder, mediaDir, landing, state, boxes, files }, wanted);
      });
    });

    app.get<WithProject>(`${ROOT}/projects/:id/export`, (request, reply) =>
      answer(reply, 'LANDING_NOT_FOUND', () => exporter.view(projects.get(request.params.id).id))
    );

    app.post<WithProject>(`${ROOT}/projects/:id/export/cancel`, (request, reply) =>
      answer(reply, 'LANDING_NOT_FOUND', async () => {
        const { id } = projects.get(request.params.id);
        await exporter.cancel(id);
        return exporter.view(id);
      })
    );

    app.post<WithProject & { Body?: { language?: unknown } }>(
      `${ROOT}/projects/:id/export/reveal`,
      (request, reply) =>
        answer(reply, 'LANDING_NOT_FOUND', () => {
          const { id } = projects.get(request.params.id);
          const output = exporter.output(id, String(request.body?.language ?? ''));
          if (!output || !showInFileManager(output, { reveal: true }))
            throw new LandingFailure('LANDING_NOT_FOUND');
          return { ok: true };
        })
    );
  }
}

export function landingEditorModule(editor: LandingEditor): ToolModule {
  return {
    id: 'landing-editor',
    // An export is a list of languages with their own states, not one run in a queue.
    lifecycle: null,
    register: (app, ctx) => editor.register(app, ctx),
    busy: () => editor.busy(),
    cancel: id => editor.exporter.cancel(id),
    cancelAll: () => editor.cancelAll(),
    flushForUpdate: () => editor.settled(),
    shutdown: () => editor.shutdown()
  };
}
