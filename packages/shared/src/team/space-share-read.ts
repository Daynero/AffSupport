import {
  contentTypeOf,
  etagOf,
  parseRange,
  safeDownloadDisposition,
  SPACE_READ_CSP,
  type SpaceReadBucket
} from './space-read.js';
import { planShare, shareBody, shareStretches, type SharePlanCache } from './space-share-clean.js';
import { SPACE_KEY_PATTERN } from './space-storage.js';

/**
 * Public share links of single R2 files: `<files host>/s/<token>`. No grant, no login — the
 * token is the whole authority, and the database can revoke it at any time, so nothing here is
 * cached as immutable. The token resolves to ONE object key; no other key is ever read, and a
 * staging key (`u/`) never resolves. Same serving rules as `handleSpaceRead` (Range/206, HEAD,
 * nosniff, no referrer); `?dl=1` downloads under the file's own name. Pictures and videos leave
 * without their metadata, as from «Download» (`space-share-clean.ts`).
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
  /** How the objects read lately are cleaned; without it every request plans afresh. */
  plans?: SharePlanCache;
}

export const SPACE_SHARE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u;
/**
 * How long an address is remembered: long enough for the burst of requests a player opens a video
 * with, short enough that «the old addresses no longer open» is true when a person tries one.
 */
export const SPACE_SHARE_CACHE_MS = 3_000;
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
 * What a person sees at an address that gives no file: one plain sentence instead of a code.
 * `gone` does not say why (closed, deleted or never there) — that is nobody's business but the
 * space's. `unclean` is a file that is there and cannot be given without its metadata.
 * `later` is a failure of ours that passes.
 * No colour is spelled: the browser's own dark page and system font.
 */
const PAGES = {
  gone: {
    status: 404,
    uk: {
      title: 'Файл більше не доступний',
      body: 'Попросіть нове посилання в того, хто ним поділився.'
    },
    en: {
      title: 'This file is no longer available',
      body: 'Ask the person who shared it for a new link.'
    }
  },
  unclean: {
    status: 415,
    uk: {
      title: 'Цей файл не відкривається за посиланням',
      body: 'Попросіть того, хто ним поділився, надіслати сам файл.'
    },
    en: {
      title: 'This file can’t be opened from a link',
      body: 'Ask the person who shared it to send you the file itself.'
    }
  },
  later: {
    status: 503,
    uk: {
      title: 'Файл зараз не відкривається',
      body: 'Спробуйте ще раз за хвилину.'
    },
    en: {
      title: 'The file can’t be opened right now',
      body: 'Try again in a minute.'
    }
  }
} as const;

function pageLanguage(request: Request): 'uk' | 'en' {
  const accepted = request.headers.get('accept-language') ?? '';
  return accepted === '' || /(?:^|[\s,])(?:uk|ru)\b/iu.test(accepted) ? 'uk' : 'en';
}

function pageHtml(language: 'uk' | 'en', title: string, body: string): string {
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

/** The answer as a page. HEAD answers the same headers without the body. */
function page(request: Request, kind: keyof typeof PAGES): Response {
  const language = pageLanguage(request);
  const { title, body } = PAGES[kind][language];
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
  return new Response(request.method === 'HEAD' ? null : pageHtml(language, title, body), {
    status: PAGES[kind].status,
    headers
  });
}
const gone = (request: Request): Response => page(request, 'gone');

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
    return page(request, 'later');
  }
  if (!target) return gone(request);
  // Defence in depth: the key must be an object key of the team the link names, never staging.
  const parts = target.key.split('/');
  if (!SPACE_KEY_PATTERN.test(target.key) || parts[2] === 'u' || parts[1] !== target.teamId)
    return gone(request);

  try {
    const object = await deps.bucket.head(target.key);
    if (!object) return gone(request);
    const stored = contentTypeOf(object);
    const declared = target.contentType?.trim();
    const contentType =
      stored !== 'application/octet-stream' ||
      !declared ||
      declared.length > 200 ||
      /[\r\n]/u.test(declared)
        ? stored
        : declared;

    const planId = `${target.key} ${object.httpEtag} ${target.fileName} ${contentType}`;
    let plan = deps.plans?.get(planId);
    if (!plan) {
      plan = await planShare(deps.bucket, {
        key: target.key,
        size: object.size,
        fileName: target.fileName,
        contentType
      });
      deps.plans?.set(planId, plan);
    }
    if (plan.kind === 'refused') return page(request, 'unclean');
    const size = plan.kind === 'original' ? object.size : plan.size;
    // Other bytes than the stored object's, so another etag: nobody may join halves of the two.
    const storedEtag = etagOf(object.httpEtag);
    const etag =
      plan.kind === 'original' ? storedEtag : (storedEtag?.replace(/"$/u, '-clean1"') ?? null);

    const ifRange = request.headers.get('if-range');
    const range = parseRange(
      ifRange !== null && ifRange !== etag ? null : request.headers.get('range'),
      size
    );
    if (range.kind === 'bad')
      return respond(request, 416, 'RANGE_NOT_SATISFIABLE', { 'content-range': `bytes */${size}` });
    const { offset, length } = range.kind === 'ok' ? range : { offset: 0, length: size };
    const inline = !download && isInlineType(contentType);
    const headers = new Headers({
      'cache-control': CACHE_CONTROL,
      'accept-ranges': 'bytes',
      'content-type': contentType,
      'content-length': String(length),
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy': inline ? SPACE_SHARE_INLINE_CSP : SPACE_READ_CSP,
      'content-disposition': inline ? 'inline' : safeDownloadDisposition(target.fileName)
    });
    if (etag !== null) headers.set('etag', etag);
    if (range.kind === 'ok')
      headers.set('content-range', `bytes ${offset}-${offset + length - 1}/${size}`);
    const status = range.kind === 'ok' ? 206 : 200;
    if (request.method === 'HEAD') return new Response(null, { status, headers });
    if (plan.kind !== 'original') {
      const stretches = shareStretches(plan, offset, length);
      const body = await shareBody(deps.bucket, target.key, stretches, length);
      return new Response(body, { status, headers });
    }
    const body = await deps.bucket.get(
      target.key,
      range.kind === 'ok' ? { range: { offset, length } } : undefined
    );
    if (!body) return gone(request);
    return new Response(body.body, { status, headers });
  } catch {
    return page(request, 'later');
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
