import { randomBytes, timingSafeEqual } from 'node:crypto';
import { open, readFile, realpath } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { LANDING_SIZE_LAYER } from '@video-compressor/shared';
import { LANDING_BRIDGE_SOURCE } from './bridge.js';
import { cssEdits, inlineCssEdits, playerCss } from './css.js';
import { LandingFiles, type Landing } from './landing.js';
import { applyEdits, attributeText, parsePage, type ParsedPage, type TextEdit } from './parse.js';
import type { LandingBuild } from './build.js';
import { cssToUtf8, decodeText } from './text.js';

/**
 * The preview of somebody else's landing (097).
 *
 * Its scripts must run, or half of the landings are blank; so it lives on a server of its own with
 * nothing else on it: no `/api`, no pairing, only the files of one project behind an address nobody
 * can guess. Every answer carries a sandbox, so the same address opened in a tab of its own is as
 * isolated as it is inside Soty.
 */

export const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject'
};

export interface PreviewSources {
  /** The landing as it came; its files are never written to. */
  landing: Landing;
  /** Files a person put in place of the landing's. */
  mediaDir: string;
  /** Pages of Soty that may show the preview. */
  frameAncestors: readonly string[];
  /** The saved edits, shown as the finished landing would be: for the card's picture only. */
  changes?: LandingBuild;
}

export interface PreviewServer {
  /** `http://127.0.0.1:<port>/<secret>/` */
  url: string;
  close: () => Promise<void>;
}

export function previewPolicy(
  origin: string,
  ancestors: readonly string[],
  hosts: readonly string[] = [],
  /** The only script that may run; without it, the landing's own run too. */
  script?: string
): string {
  const shown = [origin, ...hosts].join(' ');
  // An isolated document has no origin for 'self' to mean, so the server is named in full.
  return [
    'sandbox allow-scripts',
    "default-src 'none'",
    script ? `script-src ${script}` : `script-src ${origin} 'unsafe-inline' 'unsafe-eval'`,
    `style-src ${shown} 'unsafe-inline'`,
    `img-src ${shown} data: blob:`,
    `media-src ${shown} data: blob:`,
    `font-src ${shown} data:`,
    "connect-src 'none'",
    "webrtc 'block'",
    "form-action 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "manifest-src 'none'",
    `base-uri ${origin}`,
    `frame-ancestors ${ancestors.length ? ancestors.join(' ') : "'none'"}`
  ].join('; ');
}

/** The file, if it is a plain file inside the folder with no link leading out of it. */
export async function fileInside(root: string, relative: string): Promise<string | null> {
  if (relative.includes('\0')) return null;
  const base = await realpath(root);
  const wanted = path.resolve(base, relative);
  if (!wanted.startsWith(base + path.sep)) return null;
  const real = await realpath(wanted).catch(() => null);
  return real === wanted ? wanted : null;
}

/** `/img/a.png` counts from the site's root, which in the frame is behind the secret. */
const rootedIn = (prefix: string) => (address: string) =>
  /^\s*\/(?!\/)/u.test(address) ? `${prefix}p${address.trim()}` : null;

/** The page for the frame: the bridge first, then the ids it works by. Never used for export. */
export function annotatePage(
  parsed: ParsedPage,
  prefix: string,
  backgrounds: Record<string, string>
): string {
  const at = new Map<number, string>();
  const insert = (offset: number, text: string) => at.set(offset, (at.get(offset) ?? '') + text);
  const { html } = parsed;
  const afterName = (start: number) =>
    start + (/^<[^\s/>]+/u.exec(html.slice(start, start + 80))?.[0].length ?? 1);
  for (const media of parsed.media)
    insert(afterName(media.tag.start), ` data-soty-media="${media.id}"`);
  for (const link of parsed.links)
    insert(afterName(link.tag.start), ` data-soty-link="${link.id}"`);
  for (const block of parsed.blocks) {
    if (block.attribute) continue;
    if (block.host) insert(afterName(block.host.start), ` data-soty-id="${block.id}"`);
    else {
      // After the end of a block that stops at the same place, before everything else there.
      insert(block.span.start, `<soty-run data-soty-id="${block.id}" style="display:contents">`);
      insert(block.span.end, '</soty-run>');
    }
    for (const [n, { open, close }] of block.places)
      insert(afterName(open.start), ` data-soty-m="${n}"${close ? '' : ' data-soty-atom'}`);
  }
  const data = JSON.stringify(backgrounds).replace(/</gu, '\\u003c');
  at.set(
    parsed.headStart,
    `<style>@layer ${LANDING_SIZE_LAYER};</style><script src="${prefix}bridge.js"></script>` +
      `<script type="application/json" data-soty-backgrounds>${data}</script>` +
      (at.get(parsed.headStart) ?? '')
  );
  const edits: TextEdit[] = [...at].map(([offset, text]) => ({ start: offset, end: offset, text }));
  // Only the frame's copy needs this: in the export such an address stays as it was.
  const rooted = rootedIn(prefix);
  for (const { attribute, span, value, srcset } of parsed.rooted) {
    const next = srcset
      ? value.replace(/(^|,)(\s*)\/(?!\/)/gu, `$1$2${prefix}p/`)
      : (rooted(value) ?? value);
    edits.push({ ...span, text: attributeText(attribute, next) });
  }
  for (const css of parsed.css) {
    edits.push(...inlineCssEdits(css, rooted, attributeText, true));
    if (css.attribute) continue;
    // A video put where a player was has to look the same here as in the export.
    for (const { start, end, text } of playerCss(css.css))
      edits.push({ start: start + css.span.start, end: end + css.span.start, text });
  }
  // Such a page would leave the frame by itself, and there would be nothing to edit.
  for (const span of parsed.refreshes)
    edits.push({ ...span, text: attributeText('http-equiv', 'x-refresh') });
  return applyEdits(html, edits);
}

function sameSecret(given: string, secret: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The one address this server has; a second `Host` never comes from a browser. */
function rightHost({ headers, rawHeaders }: IncomingMessage, origin: string): boolean {
  const hosts = rawHeaders.filter((name, at) => at % 2 === 0 && name.toLowerCase() === 'host');
  return hosts.length === 1 && `http://${headers.host}` === origin;
}

/** A name in `media/`: ours are plain, so anything with a path in it is nobody's file. */
export const MEDIA_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/u;

const mimeOf = (file: string) =>
  MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';

async function sendFile(
  request: IncomingMessage,
  response: ServerResponse,
  file: string
): Promise<void> {
  const handle = await open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      response.writeHead(404).end();
      return;
    }
    const { size } = stat;
    let start = 0;
    let end = size - 1;
    const range = /^bytes=(\d*)-(\d*)$/u.exec(request.headers.range ?? '');
    if (range && (range[1] || range[2])) {
      start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      if (range[1] && range[2]) end = Math.min(end, Number(range[2]));
      if (start > end) {
        response.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
        return;
      }
      response.statusCode = 206;
      response.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
    }
    response.setHeader('Accept-Ranges', 'bytes');
    response.setHeader('Content-Length', Math.max(0, end - start + 1));
    if (request.method === 'HEAD' || size === 0) {
      response.end();
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const stream = handle.createReadStream({ start, end, autoClose: false });
      stream.once('error', reject);
      response.once('close', () => {
        stream.destroy();
        resolve();
      });
      stream.pipe(response);
    });
  } finally {
    await handle.close();
  }
}

export async function startPreview(sources: PreviewSources): Promise<PreviewServer> {
  const { landing, mediaDir } = sources;
  const secret = randomBytes(24).toString('base64url');
  let origin = '';
  let policy = '';
  let stillPolicy = '';
  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    response.setHeader('Content-Security-Policy', policy);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    const notFound = () => void response.writeHead(404).end();
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405).end();
      return;
    }
    if (!rightHost(request, origin)) {
      response.writeHead(403).end();
      return;
    }
    let parts: string[];
    let still: boolean;
    try {
      const { pathname, searchParams } = new URL(request.url ?? '/', origin);
      still = searchParams.has('soty-still');
      parts = pathname.slice(1).split('/').map(decodeURIComponent);
    } catch {
      return notFound();
    }
    const [given = '', area, ...rest] = parts;
    if (!sameSecret(given, secret)) return notFound();
    // The isolated page has the origin "null", and fonts and modules ask for CORS even so.
    // Nobody else does: a site that got hold of the address still cannot read an answer.
    response.setHeader('Access-Control-Allow-Origin', 'null');
    const name = rest.join('/');
    const sendMedia = async (mediaName: string) => {
      const file = MEDIA_NAME.test(mediaName) ? await fileInside(mediaDir, mediaName) : null;
      if (!file) return notFound();
      response.setHeader('Content-Type', mimeOf(file));
      return sendFile(request, response, file);
    };
    if (area === 'bridge.js' && !rest.length) {
      response.setHeader('Content-Type', MIME['.js']!);
      response.end(LANDING_BRIDGE_SOURCE);
      return;
    }
    if (area === 'm') return sendMedia(name);
    if (area !== 'p') return notFound();
    const added = sources.changes?.added.get(name);
    if (added !== undefined) return sendMedia(added);
    const known =
      landing.files.find(name) ??
      landing.files.find(path.posix.join(name, 'index.html')) ??
      landing.files.find(path.posix.join(name, 'index.htm'));
    if (!known) return notFound();
    const prefix = `/${secret}/`;
    const changed = sources.changes?.texts.get(known);
    const original = landing.pages.get(known);
    const page =
      original && changed !== undefined
        ? parsePage(known, changed, (address, base) => landing.files.resolve(known, address, base))
        : original;
    if (page) {
      const backgrounds: Record<string, string> = {};
      for (const [id, { file }] of landing.backgrounds)
        backgrounds[LandingFiles.key(`${prefix}p/${file}`)] = id;
      response.setHeader('Content-Type', MIME['.html']!);
      if (still) response.setHeader('Content-Security-Policy', stillPolicy);
      response.end(annotatePage(page, prefix, backgrounds));
      return;
    }
    const file = await fileInside(landing.root, known);
    if (!file) return notFound();
    const type = mimeOf(file);
    response.setHeader('Content-Type', type);
    if (/^text\/(?:css|javascript|html)/u.test(type)) {
      const text = changed ?? decodeText(await readFile(file), landing.encoding).text;
      const css = type.startsWith('text/css');
      response.end(
        css
          ? cssToUtf8(
              applyEdits(text, [...cssEdits(text, rootedIn(prefix), true), ...playerCss(text)])
            )
          : text
      );
      return;
    }
    await sendFile(request, response, file);
  };
  const server: Server = createServer((request, response) => {
    handle(request, response).catch(() => {
      if (response.headersSent) response.destroy();
      else response.writeHead(500).end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  policy = previewPolicy(origin, sources.frameAncestors, landing.hosts);
  stillPolicy = previewPolicy(
    origin,
    sources.frameAncestors,
    landing.hosts,
    `${origin}/${secret}/bridge.js`
  );
  return {
    url: `${origin}/${secret}/`,
    close: () =>
      new Promise(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      })
  };
}
