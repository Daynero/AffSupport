import {
  contentTypeOf,
  etagOf,
  parseRange,
  safeDownloadDisposition,
  SPACE_READ_CSP,
  type SpaceReadBucket
} from './space-read.js';
import { SPACE_KEY_PATTERN } from './space-storage.js';

/**
 * Public share links of single R2 files: `<files host>/s/<token>`. No grant, no login — the
 * token is the whole authority, and the database can revoke it at any time, so nothing here is
 * cached as immutable. The token resolves to ONE object key; no other key is ever read, and a
 * staging key (`u/`) never resolves. Same serving rules as `handleSpaceRead` (Range/206, HEAD,
 * nosniff, no referrer); `?dl=1` downloads under the file's own name.
 */

export interface SpaceShareTarget {
  teamId: string;
  key: string;
  fileName: string;
  contentType?: string | null;
}

export interface SpaceShareReadDeps {
  /** `service_space_share_resolve(token)`; null = no live link (revoked, trashed, not R2). */
  resolve: (token: string) => Promise<SpaceShareTarget | null>;
  bucket: SpaceReadBucket;
  /** The path in front of `/s/<token>`: `''` on the files host, the function route on beta. */
  pathPrefix?: string;
}

export const SPACE_SHARE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u;
const CACHE_CONTROL = 'private, no-store';

/**
 * A shared link is opened as a page of its own. `sandbox` would give that page an opaque origin,
 * and Chrome then refuses the page's own video as a cross-origin load — so media opened inline
 * gets the same CSP without `sandbox` (no script can run: `default-src 'none'`). Every other type
 * is only ever downloaded, never rendered.
 */
export const SPACE_SHARE_INLINE_CSP =
  "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'";
const INLINE_TYPE = /^(?:video|audio|image)\/[a-z0-9.+-]+$/u;
const isInlineType = (type: string): boolean =>
  INLINE_TYPE.test(type.split(';')[0]!.trim().toLowerCase()) &&
  !type.toLowerCase().startsWith('image/svg');

/**
 * What a person sees at an address that no longer opens: one plain sentence instead of a code. It
 * does not say why (closed, deleted or never there) — that is nobody's business but the space's.
 * No colour is spelled: the browser's own dark page and system font.
 */
const GONE = {
  uk: {
    title: 'Файл більше не доступний',
    body: 'Попросіть нове посилання в того, хто ним поділився.'
  },
  en: {
    title: 'This file is no longer available',
    body: 'Ask the person who shared it for a new link.'
  }
} as const;

function goneLanguage(request: Request): keyof typeof GONE {
  const accepted = request.headers.get('accept-language') ?? '';
  return accepted === '' || /(?:^|[\s,])(?:uk|ru)\b/iu.test(accepted) ? 'uk' : 'en';
}

function gonePage(language: keyof typeof GONE): string {
  const { title, body } = GONE[language];
  return `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title>
<style>
:root { color-scheme: dark; }
body { margin: 0; min-height: 100vh; min-height: 100svh; display: grid; place-content: center; padding: 1.5rem; box-sizing: border-box; text-align: center; font: 1rem/1.5 system-ui, sans-serif; }
h1 { margin: 0 0 0.5rem; font-size: 1.375rem; font-weight: 600; line-height: 1.3; }
p { margin: 0; opacity: 0.7; }
</style>
</head>
<body><main><h1>${title}</h1><p>${body}</p></main></body>
</html>
`;
}

/** 404 as a page. HEAD answers the same headers without the body. */
function gone(request: Request): Response {
  const language = goneLanguage(request);
  const headers = new Headers({
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'content-type': 'text/html; charset=utf-8',
    'content-language': language,
    vary: 'accept-language',
    'content-security-policy':
      "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  });
  return new Response(request.method === 'HEAD' ? null : gonePage(language), {
    status: 404,
    headers
  });
}

function respond(request: Request, status: number, code: string, extra?: HeadersInit): Response {
  const headers = new Headers({
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    ...extra
  });
  if (request.method === 'HEAD') return new Response(null, { status, headers });
  headers.set('content-type', 'application/json');
  return new Response(JSON.stringify({ error: code }), { status, headers });
}

/** The token of a share path, or null when the path is not exactly `<prefix>/s/<token>`. */
export function spaceShareToken(pathname: string, prefix = ''): string | null {
  if (!pathname.startsWith(`${prefix}/s/`)) return null;
  const token = pathname.slice(prefix.length + 3);
  return SPACE_SHARE_TOKEN_PATTERN.test(token) ? token : null;
}

export async function handleSpaceShareRead(
  request: Request,
  deps: SpaceShareReadDeps
): Promise<Response> {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return gone(request);
  }
  const token = spaceShareToken(url.pathname, deps.pathPrefix ?? '');
  if (token === null) return gone(request);
  if (request.method !== 'GET' && request.method !== 'HEAD')
    return respond(request, 405, 'METHOD_NOT_ALLOWED', { allow: 'GET, HEAD' });
  const downloads = url.searchParams.getAll('dl');
  if (downloads.length > 1) return gone(request);
  const download = downloads[0] === '1';

  let target: SpaceShareTarget | null;
  try {
    target = await deps.resolve(token);
  } catch {
    return respond(request, 503, 'STORAGE_UNAVAILABLE');
  }
  if (!target) return gone(request);
  // Defence in depth: the key must be an object key of the team the link names, never staging.
  const parts = target.key.split('/');
  if (!SPACE_KEY_PATTERN.test(target.key) || parts[2] === 'u' || parts[1] !== target.teamId)
    return gone(request);

  try {
    const rangeHeader = request.headers.get('range');
    const object = await deps.bucket.head(target.key);
    if (!object) return gone(request);
    const range = parseRange(rangeHeader, object.size);
    if (range.kind === 'bad')
      return respond(request, 416, 'RANGE_NOT_SATISFIABLE', {
        'content-range': `bytes */${object.size}`
      });
    const stored = contentTypeOf(object);
    const declared = target.contentType?.trim();
    const contentType =
      stored !== 'application/octet-stream' ||
      !declared ||
      declared.length > 200 ||
      /[\r\n]/u.test(declared)
        ? stored
        : declared;
    const etag = etagOf(object.httpEtag);
    const inline = !download && isInlineType(contentType);
    const headers = new Headers({
      'cache-control': CACHE_CONTROL,
      'accept-ranges': 'bytes',
      'content-type': contentType,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy': inline ? SPACE_SHARE_INLINE_CSP : SPACE_READ_CSP,
      'content-disposition': inline ? 'inline' : safeDownloadDisposition(target.fileName)
    });
    if (etag !== null) headers.set('etag', etag);
    if (range.kind === 'none') {
      headers.set('content-length', String(object.size));
      if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
      const body = await deps.bucket.get(target.key);
      if (!body) return gone(request);
      return new Response(body.body, { status: 200, headers });
    }
    headers.set('content-length', String(range.length));
    headers.set(
      'content-range',
      `bytes ${range.offset}-${range.offset + range.length - 1}/${object.size}`
    );
    if (request.method === 'HEAD') return new Response(null, { status: 206, headers });
    const body = await deps.bucket.get(target.key, {
      range: { offset: range.offset, length: range.length }
    });
    if (!body) return gone(request);
    return new Response(body.body, { status: 206, headers });
  } catch {
    return respond(request, 503, 'STORAGE_UNAVAILABLE');
  }
}

/** A resolve that remembers answers for at most `ttlMs` (a revoked link dies within it). */
export function createCachedShareResolver(options: {
  load: (token: string) => Promise<SpaceShareTarget | null>;
  nowMs: () => number;
  ttlMs: number;
  maxEntries?: number;
}): (token: string) => Promise<SpaceShareTarget | null> {
  const maxEntries = options.maxEntries ?? 500;
  const entries = new Map<string, { at: number; value: Promise<SpaceShareTarget | null> }>();
  return token => {
    const now = options.nowMs();
    const cached = entries.get(token);
    if (cached && now - cached.at < options.ttlMs && now >= cached.at) return cached.value;
    entries.delete(token);
    while (entries.size >= maxEntries) entries.delete(entries.keys().next().value!);
    const value = options.load(token);
    const entry = { at: now, value };
    entries.set(token, entry);
    value.catch(() => {
      if (entries.get(token) === entry) entries.delete(token);
    });
    return value;
  };
}

const MAX_ROW = 4096;
/** One row of `service_space_share_resolve`, strictly parsed; anything odd is "no link". */
export function parseSpaceShareRows(text: string): SpaceShareTarget | null {
  if (text.length > MAX_ROW) throw new Error('Share lookup malformed');
  const rows: unknown = JSON.parse(text);
  if (!Array.isArray(rows)) throw new Error('Share lookup malformed');
  if (rows.length === 0) return null;
  const row: unknown = rows[0];
  if (!row || typeof row !== 'object') throw new Error('Share lookup malformed');
  const r = row as Record<string, unknown>;
  if (
    typeof r.team_id !== 'string' ||
    typeof r.r2_key !== 'string' ||
    typeof r.file_name !== 'string'
  )
    throw new Error('Share lookup malformed');
  return {
    teamId: r.team_id,
    key: r.r2_key,
    fileName: r.file_name,
    contentType: typeof r.content_type === 'string' ? r.content_type : null
  };
}
