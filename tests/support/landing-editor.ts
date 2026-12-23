import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buffer } from 'node:stream/consumers';
import { pipeline } from 'node:stream/promises';
import { openPromise } from 'yauzl';
import { ZipFile } from 'yazl';
import { LandingEditor, landingEditorModule } from '../../apps/agent/src/landing-editor/routes.js';
import { startMinimalAgent } from './minimal-agent.js';

export type LandingFixture = Record<string, string | Buffer>;

/** Writes an archive; `links` are symbolic links, name → where to. */
export async function writeLandingZip(
  target: string,
  files: LandingFixture,
  links: Record<string, string> = {}
): Promise<string> {
  const zip = new ZipFile();
  for (const [name, content] of Object.entries(files)) zip.addBuffer(Buffer.from(content), name);
  for (const [name, to] of Object.entries(links))
    zip.addBuffer(Buffer.from(to), name, { mode: 0o120777 });
  zip.end();
  await pipeline(zip.outputStream, createWriteStream(target));
  return target;
}

/** The archive's files without the folder they are all in. */
export async function readLandingZip(file: string): Promise<Map<string, Buffer>> {
  const found = new Map<string, Buffer>();
  const zip = await openPromise(file, { autoClose: false, lazyEntries: true });
  try {
    for await (const entry of zip.eachEntry())
      if (!entry.fileName.endsWith('/'))
        found.set(
          entry.fileName.replace(/^[^/]+\//u, ''),
          await buffer(await zip.openReadStreamPromise(entry))
        );
  } finally {
    zip.close();
  }
  return found;
}

export async function writeLandingFolder(root: string, files: LandingFixture): Promise<string> {
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), content);
  }
  return root;
}

const BOUNDARY = 'soty-landing-boundary';

export function multipart(name: string, content: string | Buffer) {
  return {
    headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
    payload: Buffer.concat([
      Buffer.from(
        `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\n` +
          'Content-Type: application/octet-stream\r\n\r\n'
      ),
      Buffer.from(content),
      Buffer.from(`\r\n--${BOUNDARY}--\r\n`)
    ])
  };
}

/** The real agent application with the landing editor and nothing else in it. */
export async function startEditorAgent(listen = false) {
  const editor = new LandingEditor({ tools: () => ({ ffmpeg: true, ffprobe: true }) });
  const module = landingEditorModule(editor);
  /** Turned off, it is an app that is about to be updated. */
  const admission = { open: true };
  const agent = await startMinimalAgent({
    listen,
    modules: [
      {
        ...module,
        register: (app, ctx) =>
          module.register(app, { ...ctx, acceptingNewTasks: () => admission.open })
      }
    ]
  });
  const headers = { 'x-session-token': agent.token, origin: agent.config.publicOrigin as string };
  const call = async (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    body?: { headers: Record<string, string>; payload: Buffer } | object
  ) => {
    const sent =
      body && 'payload' in body && Buffer.isBuffer(body.payload)
        ? {
            payload: body.payload,
            headers: { ...headers, ...(body as { headers: object }).headers }
          }
        : { headers, ...(body ? { payload: body } : {}) };
    return agent.app.inject({ method, url: `/api/landing-editor/${url}`, ...sent });
  };
  return {
    agent,
    editor,
    admission,
    call,
    zipOf: (file: string) => buffer(createReadStream(file))
  };
}
