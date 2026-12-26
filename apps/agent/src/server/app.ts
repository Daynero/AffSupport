import type { NativeAppUpdateService } from '../update/service.js';
import type { AgentUpdateCoordinator } from '../update/coordinator.js';
import { createHash, timingSafeEqual } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import fastifyMultipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import {
  AGENT_TOOL_CONTRACTS,
  CORE_CONTRACT_VERSION,
  AGENT_API_VERSION,
  type AppEnvironment,
  type EntitlementPublicationRejection
} from '@video-compressor/shared';
import { readPackageTarget } from './package-identity.js';
import { readStartupEvidence } from './startup-evidence.js';
import { applicationSupportRoot } from '../files/support-dir.js';
import { advertisedCapabilities } from './capabilities.js';
import { hostPlatform, runtimeArchitecture } from '../platform/platform.js';
import { registerStreamRoutes } from './stream.js';
import { HEARTBEAT_MS, type ChannelHub } from './sse.js';
import type { EntitlementGate } from '../entitlement/entitlement.js';
import type { JobQueue } from '../queue/queue.js';
import type { PowerGovernor } from '../power/governor.js';
import { registerPowerRoutes, type PowerSamplerHandle } from '../power/routes.js';
import { registerLoginItemRoutes } from '../login-item/routes.js';
import type { LoginItemService } from '../login-item/service.js';
import { registerInterfaceLanguageRoutes } from '../interface-language/routes.js';
import type { InterfaceLanguageService } from '../interface-language/service.js';
import { isFreeOfEntitlement, registerSpaceFolderRoutes } from '../space-folder/routes.js';
import type { SpaceFolderService } from '../space-folder/service.js';
import type { ToolContext, ToolModule } from './tools.js';
import { failureCode } from './failure-codes.js';
import { DEFAULT_UPLOAD_BYTES } from './upload-limits.js';
import { TICKET_TTL_MS, issueTicket, ticketAuthorises } from './tickets.js';
import { pathGrants } from '../files/path-grants.js';
import {
  DIAGNOSTICS_PAGE_DEFAULT,
  DIAGNOSTICS_PAGE_LIMIT,
  countBucket,
  type DiagnosticsLog
} from './diagnostics-log.js';

/**
 * The only paths a ticket may be minted for.
 *
 * Every one of these is fetched by the browser's own loader — an <img>, a
 * <video>, a background request for a preview frame — which is the entire
 * reason a credential has to travel in the URL at all. Nothing that changes
 * state is here, and nothing that returns a list of what exists.
 */
/*
 * What may be reached with a ticket in the URL instead of the token in a header.
 *
 * `/api/landing-preview/` is the viewer; `/api/landing/jobs/` is the optimizer, and it was
 * missing — so every before/after comparison in the Landing Optimizer asked for a ticket, was
 * refused, and sat on a spinner that could never end. The prefix is exactly as wide as it
 * needs to be: the preview is the only GET under it, and tickets are refused for anything
 * that is not a GET or a HEAD.
 */
const TICKETABLE_PREFIXES = [
  '/api/images/',
  '/api/transcription/jobs/',
  '/api/landing/jobs/',
  '/api/landing-preview/'
] as const;

/**
 * The landing editor (097) lists and exports under the same address, so it is named to the end:
 * «Скачати», the browser's own download of one picture or video, and a page drawn small.
 */
const TICKETABLE_LANDING_FILE =
  /^\/api\/landing-editor\/(?:projects\/[a-f0-9]{32}\/(?:media\/[a-z]{1,3}\d{1,6}\/file|pages\/thumbnail)|recent\/[a-f0-9]{32}\/thumbnail)$/u;

/** Pages whose answer carries the session token. */
const TOKEN_PAGES = new Set(['/pair', '/pair/handshake', '/local', '/local/widget']);

/**
 * What the local copy may show in a frame: the same list as the hosted site's (`_headers`). It holds
 * for where a frame goes later too, so somebody else's landing in the editor cannot take its frame,
 * and what it has read, to another site.
 */
const LOCAL_FRAMES =
  'frame-src http://127.0.0.1:* http://localhost:* https://docs.google.com https://www.youtube-nocookie.com';

export interface ServerConfig {
  nativeStartupId?: string | null;
  installedReleasePath?: string | null;
  /** Which environment this process belongs to; surfaced on the health snapshot. */
  environment: AppEnvironment;
  host: string;
  port: number;
  publicOrigin: string | null;
  devOrigin: string;
  version: string;
  buildNumber: string;
  buildId: string;
  channel: string;
  sourceRevision: string;
}

export interface ServerDeps {
  /**
   * `true` (the default) logs with SAFE_LOGGER to stdout; an object keeps SAFE_LOGGER and
   * sends its lines to the given stream, so a test can read exactly what production writes.
   */
  logger?: boolean | { stream: { write(line: string): void }; level?: string };
  /**
   * Session token the web app obtains through /pair (or /local). It outlives
   * a restart, so an already-paired browser stays paired.
   */
  token: string;
  /** Shared secret for the Finder/native bridge, or null when not launched natively. */
  nativeToken: string | null;
  /**
   * Stable, per-user secret used only by a newer native launcher to ask an
   * older local Agent to drain work before an update handoff. It is separate
   * from the per-boot Finder token because the requesting launcher belongs to
   * a different app process.
   */
  updateHandoffToken: string | null;
  /** Starts the agent-wide update drain after the handoff secret is verified. */
  requestUpdateDrain: (targetBuildId: string) => void;
  allowedOrigins: ReadonlySet<string>;
  entitlementGate: EntitlementGate;
  /** Paired, non-secret scope hint used only for actor-scoped server retirement. */
  recoveryInstallationId?: () => string;
  config: ServerConfig;
  instanceId: string;
  startedAt: string;
  /** Live tool availability, refreshed by the entrypoint's health timer. */
  tools: { ffmpeg: boolean; ffprobe: boolean };
  /** The compressor queue also carries the agent-wide update/warning state. */
  queue: JobQueue;
  modules: ToolModule[];
  nativeUpdates?: NativeAppUpdateService;
  updateBarrier?: AgentUpdateCoordinator;
  /**
   * The multiplexed live-update fan-out, when one is wired.
   *
   * Optional so a bare test assembly can omit it: the seven per-tool endpoints still work
   * on their own, which is the same fallback a client that has not been updated relies on.
   */
  channelHub?: ChannelHub;
  /** The shared local-resource budget every tool spawns through. */
  power: PowerGovernor;
  /** Live consumption measurement; absent when the agent runs without it. */
  powerSampler?: PowerSamplerHandle;
  /**
   * «Запускати Soty під час входу», served through the native host. Absent in a bare assembly:
   * the routes are then not registered and a client sees the same 404 an older agent gives.
   */
  loginItem?: LoginItemService;
  interfaceLanguage?: InterfaceLanguageService;
  spaceFolder?: SpaceFolderService;
  /** Directory with the built web bundle served as the local fallback UI. */
  webRoot: string;
  /**
   * The bounded local journal `/api/diagnostics` pages out (031 FR-054).
   *
   * Optional so a bare assembly can omit it: the route then serves an empty page, which is
   * what a client talking to an agent from before the journal would see as well.
   */
  diagnostics?: DiagnosticsLog;
}

// Account entitlement gates every tool route; health stays reachable so the
// web can read the entitlement state, and /api/entitlement accepts tokens.
const ENTITLEMENT_EXEMPT_ROUTES = new Set([
  '/api/health',
  '/api/diagnostics',
  '/api/entitlement',
  '/api/entitlement/logout',
  '/api/app-update',
  ...['check', 'prepare', 'accept', 'defer', 'cancel', 'ack-visible', 'set-auto-download'].map(
    action => `/api/app-update/${action}`
  ),
  // The progress widget's feed: it shows and stops work that has already started, which a
  // lapsed subscription must not hide. Starting work is gated where it starts — a retry of
  // an entitled kind answers ENTITLEMENT_REQUIRED from its own handler.
  '/api/native-activity',
  ...[
    'cancel-all',
    'finish-after-current',
    'clear',
    'reveal',
    'items/:id/cancel',
    'items/:id/retry',
    'items/:id/reveal'
  ].map(action => `/api/native-activity/${action}`)
]);

/**
 * Builds the fully wired Fastify instance from explicit dependencies — no
 * module-level state — so tests can assemble a real server around fake or
 * minimal deps and drive it with `app.inject()`.
 */

/**
 * A small fixed-window counter, per key.
 *
 * Not a token bucket and not a library: what is being bounded is a loopback
 * server only this user's browser can reach, so the job is to turn a runaway
 * loop or a hostile page's script into a refusal rather than a warm laptop —
 * not to survive a distributed attack. A fixed window is the cheapest shape
 * that does that and the easiest to reason about when it fires.
 */
class FixedWindowBudget {
  #hits = new Map<string, { since: number; count: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = () => Date.now()
  ) {}

  /** True when this call is within budget; false when it should be refused. */
  take(key: string): boolean {
    const at = this.now();
    const entry = this.#hits.get(key);
    if (!entry || at - entry.since >= this.windowMs) {
      this.#hits.set(key, { since: at, count: 1 });
      // Swept here rather than on a timer: a timer would keep the process alive
      // for bookkeeping, and this map only grows while requests are arriving.
      if (this.#hits.size > 512) {
        for (const [candidate, value] of this.#hits) {
          if (at - value.since >= this.windowMs) this.#hits.delete(candidate);
        }
      }
      return true;
    }
    entry.count += 1;
    return entry.count <= this.limit;
  }

  /** How many hits the current window has seen for this key; 0 when none or expired. */
  pressure(key: string): number {
    const entry = this.#hits.get(key);
    if (!entry || this.now() - entry.since >= this.windowMs) return 0;
    return entry.count;
  }
}

/**
 * Per-route budget. Generous, because the honest client is a page that can
 * legitimately be busy and the dishonest one is a loop.
 */
const ROUTE_BUDGET_LIMIT = 600;
const ROUTE_BUDGET_WINDOW_MS = 60_000;

/**
 * The cooldown after repeated authentication failures.
 *
 * A wrong token is ordinary — the local app restarted and minted a new one — so
 * a handful of attempts stays free. Twenty in a minute is not a stale token; it
 * is something enumerating, and the answer is to stop answering.
 *
 * The budget is per *presented* token, not per caller. A tab left open across a
 * restart retries its stale token in a loop, and it used to spend the whole
 * caller's budget doing so — every tab on the machine shares one loopback
 * address, so the tab that had just paired was refused for a minute for what a
 * different one was doing. A fixed-width digest of the token keys the streak to
 * the thing that is actually wrong; a correct token never touches it.
 */
const AUTH_FAILURE_LIMIT = 20;
const AUTH_FAILURE_WINDOW_MS = 60_000;

/** The limiter key for a token that was refused: the caller plus a prefix of the token's digest. */
function authFailureKey(caller: string, presented: string | null): string {
  if (presented === null) return `${caller}:none`;
  return `${caller}:${createHash('sha256').update(presented).digest('hex').slice(0, 8)}`;
}

/**
 * The path request admission decides on: the pattern of the route that will run.
 *
 * Every guard used to test the raw URL — `request.url.startsWith('/api/')` — while the router
 * matches a *decoded* path. So `/%61pi/diagnostics` was routed to `/api/diagnostics` and
 * skipped the token check, the origin check and the entitlement gate all at once; the same
 * spelling trick turned `/native/*` into a route that needed no native token. Deciding on
 * the matched route's pattern closes that for every encoding at once, because the pattern is
 * what the router chose rather than what the client wrote. A request that matched no route
 * falls back to the raw path; it reaches only the not-found handler.
 */
function admissionPath(request: { routeOptions?: { url?: string }; url: string }): string {
  const pattern = request.routeOptions?.url;
  if (typeof pattern === 'string' && pattern.length > 0) return pattern;
  return request.url.split('?')[0] ?? '';
}

/**
 * How many Host headers arrived, counted on the raw header list.
 *
 * Over a real socket Node keeps the *first* Host and silently drops the rest, so the parsed
 * header never shows the comma-joined pair `isLoopbackHost` looks for — that only happens
 * through `inject`. `127.0.0.1` followed by `evil.example` was therefore admitted, and /pair
 * answered it with the token. Two Host headers are never legitimate; any count above one is
 * refused.
 */
function hostHeaderCount(raw: { rawHeaders?: string[] }): number {
  const headers = raw.rawHeaders ?? [];
  let count = 0;
  for (let index = 0; index < headers.length; index += 2) {
    if (headers[index]?.toLowerCase() === 'host') count += 1;
  }
  return count;
}

/**
 * Whether a guarded prefix applies: by the route that will run *or* by the raw path. Either
 * one is enough, so an unknown `/api/…` path still meets the token check (and answers 401,
 * as it always has) even though the router hands it to the catch-all.
 */
function admittedUnder(
  request: { routeOptions?: { url?: string }; url: string },
  prefix: string
): boolean {
  return admissionPath(request).startsWith(prefix) || request.url.startsWith(prefix);
}

/**
 * The logger configuration, exported so a test can assert on the real one.
 *
 * A log is what a user attaches to a bug report or pastes into a support
 * thread — deliberately, and without reading every line first — so anything in
 * it is effectively published. Two rules follow: the request URL is never
 * recorded (it carries ids, filenames, and now capability tickets in its
 * query), and the headers that are credentials are removed rather than starred.
 *
 * The route *pattern* goes in instead, which cannot carry any of that and is
 * more useful for diagnostics than a raw URL anyway.
 */
export const SAFE_LOGGER = {
  serializers: {
    req(request: { method: string; routeOptions?: { url?: string }; url: string }) {
      return {
        method: request.method,
        // Never `request.url`: it carries the query string and every id.
        route: request.routeOptions?.url ?? '(unrouted)'
      };
    },
    // `app.log.error(error, …)` is where the agent's crash reporting ends up — every unhandled
    // rejection and failed state save goes through it — and pino's default serializer writes
    // the error's message and stack. For a filesystem or FFmpeg failure the message is
    // `ENOENT: no such file or directory, open '/Users/name/Movies/private.mov'`. The kind of
    // failure is kept; the sentence is not.
    err(error: unknown) {
      const value = (error ?? {}) as { name?: unknown; code?: unknown; syscall?: unknown };
      const word = (candidate: unknown) =>
        typeof candidate === 'string' && /^[A-Za-z0-9_]{1,64}$/u.test(candidate)
          ? candidate
          : undefined;
      const type = word(value.name) ?? 'Error';
      const code = word(value.code);
      // pino's error shape requires a message and a stack; both carry the kind, nothing more.
      return { type, message: code ?? type, stack: '', code, syscall: word(value.syscall) };
    }
  },
  redact: {
    paths: [
      'req.headers["x-session-token"]',
      'req.headers["x-wishly-native-token"]',
      'req.headers["x-wishly-update-token"]',
      'req.headers.authorization',
      'req.headers.cookie',
      // The one response header that is itself a credential: /pair redirects
      // with the session token in the fragment.
      'res.headers.location'
    ],
    remove: true
  }
};

export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  const {
    token,
    nativeToken,
    updateHandoffToken,
    allowedOrigins,
    entitlementGate,
    config,
    tools,
    queue,
    modules,
    diagnostics
  } = deps;
  const app = Fastify({
    // The default logger prints `req.url`, which carries `?token=<64 hex>` on roughly a
    // dozen client call sites, plus path-shaped identifiers. Emitting the *route pattern*
    // instead removes both in one change, and a pattern is more useful for diagnostics
    // than a raw URL anyway. Redaction covers the headers and — the one that matters for
    // /pair — the redirect Location, which carries the session token.
    logger:
      deps.logger === undefined || deps.logger === true
        ? SAFE_LOGGER
        : deps.logger === false
          ? false
          : { level: 'info', ...SAFE_LOGGER, ...deps.logger },
    bodyLimit: 16_384,
    // On close, idle keep-alive connections are dropped and in-flight requests finish. Not
    // `true`: that would cut an upload mid-body with no reply, and the client would retry
    // against a process that is gone. The open streams are ended by the entrypoint before
    // close is called, which is what lets close return at all.
    forceCloseConnections: 'idle'
  });

  await app.register(cors, {
    origin: (origin, callback) => callback(null, !origin || allowedOrigins.has(origin)),
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['content-type', 'x-session-token', 'x-wishly-update-token']
  });
  await app.register(fastifyMultipart, {
    // A restrictive default on purpose. This value applies to any route that does not
    // state its own limit, so forgetting to specify is safe rather than unbounded. Routes
    // handling real media opt in explicitly — see MAX_MEDIA_UPLOAD_BYTES and friends.
    limits: { files: 1, fields: 4, fileSize: DEFAULT_UPLOAD_BYTES }
  });

  // FR-029a, for every route at once — registered before any route, because a route keeps
  // the error handler that was current when it was added. Without this, an error a handler
  // did not catch reached Fastify's default handler, which answers `{ statusCode, error,
  // message }` with the error's own message — and for a filesystem or FFmpeg failure that
  // message carries the absolute path of the user's file — and logs the same message with its
  // stack. The answer is now one code from the closed list, the log gets the code and the
  // errno, and nothing else.
  app.setErrorHandler((error, request, reply) => {
    const declared = (error as { statusCode?: unknown }).statusCode;
    const status =
      typeof declared === 'number' && declared >= 400 && declared < 600 ? declared : 500;
    const code = responseErrorCode(error, status);
    const errno = (error as { code?: unknown }).code;
    if (status >= 500) {
      request.log.error(
        {
          code,
          errno: typeof errno === 'string' && /^[A-Z0-9_]{1,64}$/u.test(errno) ? errno : null
        },
        'request failed'
      );
    }
    return reply.code(status).send({ error: code });
  });
  const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

  /**
   * True when the Host header names this machine's loopback interface.
   *
   * The hostname is the security property; the port is not. A page rebound from
   * evil.example to 127.0.0.1 still sends `Host: evil.example`, so the hostname check
   * catches it whatever port it targets. Pinning the port as well would add nothing and
   * would break every caller that reaches the agent on a port this process did not read
   * from configuration — an ephemeral port in tests, or a launcher that picked one.
   */
  function isLoopbackHost(value: string): boolean {
    // Duplicate Host headers arrive joined by Node as "a, b" and are always hostile.
    if (value.includes(',')) return false;
    const bracketed = value.startsWith('[');
    const hostname = bracketed
      ? value.slice(0, value.indexOf(']') + 1)
      : (value.split(':')[0] ?? '');
    return LOOPBACK_HOSTNAMES.has(hostname);
  }

  app.addHook('onRequest', async (request, reply) => {
    // Host first, and on every path — not just /api/*.
    //
    // This is the DNS-rebinding guard, and the prize it protects is not /health leaking a
    // build id. It is /pair, which hands the session token to anyone who follows its
    // redirect: a page rebound to 127.0.0.1 that follows it and reads its own fragment is
    // fully paired. The origin check below cannot stop that, because after rebinding the
    // request is same-origin and carries no Origin header at all.
    //
    // Running in `onRequest` matters: it is before body parsing, so a rejected request
    // never causes a byte of a multipart upload to be read.
    const host = request.headers.host;
    if (typeof host !== 'string' || !isLoopbackHost(host) || hostHeaderCount(request.raw) > 1) {
      return reply.code(403).send({ error: 'HOST_NOT_ALLOWED' });
    }

    const origin = request.headers.origin;
    if (admittedUnder(request, '/api/') && origin && !allowedOrigins.has(origin)) {
      return reply.code(403).send({ error: 'Origin is not allowed.' });
    }
    // These four answer with the session token. An isolated frame, which is where the landing
    // editor (097) runs somebody else's scripts, says `Origin: null`; no page of Soty ever does.
    if (origin === 'null' && TOKEN_PAGES.has(admissionPath(request))) {
      return reply.code(403).send({ error: 'Origin is not allowed.' });
    }
    // A navigation carries no Origin, so a frame or a picture is told by what the browser says it is
    // loading. Three of them only ever open as a page of their own; an older browser says nothing.
    const dest = request.headers['sec-fetch-dest'];
    if (dest !== undefined && TOKEN_PAGES.has(admissionPath(request))) {
      const refused =
        admissionPath(request) === '/pair/handshake'
          ? dest === 'iframe' &&
            request.headers.referer !== undefined &&
            !allowedRequestOrigin(undefined, request.headers.referer, allowedOrigins)
          : dest !== 'document';
      if (refused) return reply.code(403).send({ error: 'Origin is not allowed.' });
    }
  });
  app.addHook('onSend', async (request, reply, payload) => {
    if (request.url === '/health' || request.url === '/api/health') {
      reply.header('Cache-Control', 'no-store');
    }
    if (request.url.startsWith('/api/team/')) {
      reply.header('Cache-Control', 'no-store');
      reply.header('Referrer-Policy', 'no-referrer');
      reply.header('X-Content-Type-Options', 'nosniff');
    }
    if (
      request.headers['access-control-request-private-network'] === 'true' &&
      request.headers.origin &&
      allowedOrigins.has(request.headers.origin)
    ) {
      reply.header('Access-Control-Allow-Private-Network', 'true');
    }
    return payload;
  });
  const routeBudget = new FixedWindowBudget(ROUTE_BUDGET_LIMIT, ROUTE_BUDGET_WINDOW_MS);
  const authFailures = new FixedWindowBudget(AUTH_FAILURE_LIMIT, AUTH_FAILURE_WINDOW_MS);
  app.addHook('preHandler', async (request, reply) => {
    // Which guard applies is decided by the route that will actually run, not by how the
    // URL happened to be spelled — see `admissionPath`. The raw path is kept for what is
    // bound to a concrete URL: a capability ticket and the per-path request budget.
    const route = admissionPath(request);
    const rawPath = request.url.split('?')[0] ?? '';
    if (route === '/native/update/drain' || rawPath === '/native/update/drain') {
      const supplied = request.headers['x-wishly-update-token'];
      if (
        !updateHandoffToken ||
        typeof supplied !== 'string' ||
        !tokensMatch(updateHandoffToken, supplied)
      ) {
        return reply.code(401).send({ error: 'Invalid update handoff token.' });
      }
      return;
    }
    if (admittedUnder(request, '/native/')) {
      const supplied = request.headers['x-wishly-native-token'];
      if (!nativeToken || typeof supplied !== 'string' || !tokensMatch(nativeToken, supplied)) {
        return reply.code(401).send({ error: 'Invalid native session token.' });
      }
      return;
    }
    if (!admittedUnder(request, '/api/')) return;
    // `!==` here was both timing-unsafe and type-unsafe. Fastify parses a repeated
    // `?token=a&token=b` into an array, which reached the raw comparison as a non-string;
    // the guard rejects that before it can be compared. /native/* twelve lines above has
    // always used tokensMatch — this brings the browser token to the same standard.
    // A capability ticket authorises exactly this method and this path, and
    // nothing else. It exists so a subresource the browser's own loader fetches
    // — an image, a preview frame, a media stream — can be named in a URL
    // without the session token being in that URL, where it would reach
    // referrers, access logs and proxy caches (C4).
    const ticket = (request.query as { ticket?: unknown }).ticket;
    if (ticket !== undefined && ticketAuthorises(token, request.method, rawPath, ticket)) {
      return;
    }

    const caller = request.ip || 'local';
    if (!routeBudget.take(`${caller}:${rawPath}`)) {
      diagnostics?.record('auth', 'route_budget_exceeded');
      return reply.code(429).send({ error: 'RATE_LIMITED' });
    }
    const supplied =
      request.headers['x-session-token'] ?? (request.query as { token?: unknown }).token;
    const presented = typeof supplied === 'string' ? supplied : null;
    if (presented === null || !tokensMatch(token, presented)) {
      // The failure budget is consulted only here, after the comparison: a request that
      // carries the right token is never counted and never refused by it. Something that
      // has failed twenty times in a minute with the same wrong token is not a stale tab,
      // and answering it at all is what makes the attempt worth repeating.
      const failureKey = authFailureKey(caller, presented);
      const admitted = authFailures.take(failureKey);
      // The journal learns that a token was wrong and roughly how often, never which one:
      // the presented value is not even hashed into the record.
      diagnostics?.record('auth', admitted ? 'token_mismatch' : 'limiter_hit', {
        presented: presented === null ? 'none' : 'wrong',
        failures: countBucket(authFailures.pressure(failureKey))
      });
      if (!admitted) {
        return reply.code(429).send({ error: 'TOO_MANY_ATTEMPTS' });
      }
      return reply.code(401).send({ error: 'Invalid session token.' });
    }
    if (
      !ENTITLEMENT_EXEMPT_ROUTES.has(route) &&
      entitlementGate.enforced &&
      !entitlementGate.status().entitled &&
      !isFreeOfEntitlement(route, request.body)
    ) {
      return reply.code(403).send({ error: 'ENTITLEMENT_REQUIRED' });
    }
  });

  app.post('/api/entitlement', async (request, reply) => {
    const entitlementToken = (request.body as { token?: unknown } | null)?.token;
    const revision = (request.body as { revision?: unknown } | null)?.revision;
    if (typeof entitlementToken !== 'string') {
      return reply.code(400).send({ error: 'ENTITLEMENT_TOKEN_INVALID' });
    }
    if (entitlementGate.enforced && typeof revision !== 'string') {
      const reason: EntitlementPublicationRejection = 'missing_revision';
      diagnostics?.record('auth', 'identity_publication_rejected', { reason });
      return reply.code(409).send({ error: 'ENTITLEMENT_TOKEN_INVALID' });
    }
    try {
      return await entitlementGate.acceptToken(
        entitlementToken,
        typeof revision === 'string' ? revision : ''
      );
    } catch {
      return reply
        .code(revision !== entitlementGate.identityRevision() ? 409 : 403)
        .send({ error: 'ENTITLEMENT_TOKEN_INVALID' });
    }
  });

  // Entitlement-exempt cleanup still passes the same origin and paired-token hooks.
  app.post('/api/entitlement/logout', async (request, reply) => {
    const actorId = (request.body as { actorId?: unknown } | null)?.actorId;
    if (
      typeof actorId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(actorId)
    ) {
      return reply.code(400).send({ error: 'ENTITLEMENT_TOKEN_INVALID' });
    }
    // A failed durable retirement must remain a failure, never a successful logout receipt.
    return { cleared: await entitlementGate.clearActor(actorId) };
  });

  app.post('/native/update/drain', async (request, reply) => {
    const targetBuildId = (request.body as { targetBuildId?: unknown } | null)?.targetBuildId;
    if (typeof targetBuildId !== 'string' || !/^[A-Za-z0-9._+-]{1,160}$/u.test(targetBuildId)) {
      return reply.code(400).send({ error: 'UPDATE_TARGET_INVALID' });
    }
    if (!isStrictlyNewerBuildId(targetBuildId, config.buildId)) {
      return reply.code(409).send({ error: 'UPDATE_TARGET_NOT_NEWER' });
    }
    deps.requestUpdateDrain(targetBuildId);
    return reply.code(202).send({ accepted: true });
  });

  const packageTarget = await readPackageTarget(config);
  const runtimeCapabilities = () =>
    advertisedCapabilities().filter(
      capability =>
        (capability !== 'native-app-updates-v1' || deps.nativeUpdates?.available() === true) &&
        (capability !== 'directory-intake' || modules.some(module => module.id === 'files')) &&
        ((capability !== 'landing-editor-v1' && capability !== 'landing-layout-v1') ||
          modules.some(module => module.id === 'landing-editor')) &&
        (capability !== 'space-part-relay' ||
          modules.some(module => module.id === 'team-workspace')) &&
        (capability !== 'team-background-recovery-actor-bound' ||
          (entitlementGate.enforced &&
            deps.recoveryInstallationId !== undefined &&
            modules.some(module => module.id === 'team-workspace')))
    );
  app.get('/api/health', async () => ({
    ok: tools.ffmpeg && tools.ffprobe,
    tools,
    nativeAppUpdateStatus: deps.nativeUpdates?.available()
      ? 'available'
      : deps.updateBarrier && !deps.updateBarrier.accepting()
        ? 'recovery_required'
        : 'unsupported',
    environment: config.environment,
    version: config.version,
    buildNumber: config.buildNumber,
    buildId: config.buildId,
    instanceId: deps.instanceId,
    platform: hostPlatform(),
    nativeStartupId: config.nativeStartupId ?? undefined,
    architecture: runtimeArchitecture(),
    packageTarget,
    apiVersion: AGENT_API_VERSION,
    channel: config.channel,
    sourceRevision: config.sourceRevision,
    capabilities: runtimeCapabilities(),
    coreContractVersion: CORE_CONTRACT_VERSION,
    toolContracts: { ...AGENT_TOOL_CONTRACTS },
    update: queue.updateStatus(),
    entitlement: entitlementGate.status(),
    entitlementRevision: entitlementGate.identityRevision(),
    ...(deps.recoveryInstallationId
      ? { recoveryInstallationId: deps.recoveryInstallationId() }
      : {}),
    heartbeatMs: HEARTBEAT_MS
  }));
  app.get('/health', async () => ({
    product: 'local-video-compressor-agent',
    ready: tools.ffmpeg && tools.ffprobe,
    tools,
    environment: config.environment,
    version: config.version,
    buildNumber: config.buildNumber,
    buildId: config.buildId,
    instanceId: deps.instanceId,
    platform: hostPlatform(),
    nativeStartupId: config.nativeStartupId ?? undefined,
    architecture: runtimeArchitecture(),
    packageTarget,
    apiVersion: AGENT_API_VERSION,
    channel: config.channel,
    sourceRevision: config.sourceRevision,
    capabilities: runtimeCapabilities(),
    coreContractVersion: CORE_CONTRACT_VERSION,
    toolContracts: { ...AGENT_TOOL_CONTRACTS },
    update: queue.updateStatus(),
    startedAt: deps.startedAt,
    busy: modules.some(module => module.busy()),
    heartbeatMs: HEARTBEAT_MS
  }));
  app.get('/api/diagnostics', async (request, reply) => {
    const query = request.query as { since?: unknown; limit?: unknown; journal?: unknown };
    const since = diagnosticsCursor(query.since, 0);
    const limit = diagnosticsCursor(query.limit, DIAGNOSTICS_PAGE_DEFAULT);
    if (
      since === null ||
      limit === null ||
      limit < 1 ||
      limit > DIAGNOSTICS_PAGE_LIMIT ||
      (query.journal !== undefined && query.journal !== 'bound-v1')
    ) {
      return reply.code(400).send({ error: 'INVALID_INPUT' });
    }
    const boundHistory = query.journal === 'bound-v1';
    const log = diagnostics?.since(since, limit, !boundHistory) ?? [];
    const last = log[log.length - 1];
    return {
      environment: config.environment,
      version: config.version,
      buildNumber: config.buildNumber,
      buildId: config.buildId,
      instanceId: deps.instanceId,
      apiVersion: AGENT_API_VERSION,
      channel: config.channel,
      sourceRevision: config.sourceRevision,
      startedAt: deps.startedAt,
      system: `${os.platform()} ${os.release()}`,
      architecture: os.arch(),
      ffmpeg: tools.ffmpeg && tools.ffprobe ? 'ready' : 'unavailable',
      lastError: queue.warningMessage(),
      startupEvidence:
        hostPlatform() === 'macos'
          ? await readStartupEvidence(path.join(applicationSupportRoot(), 'native-startup.json'))
          : { status: 'unsupported_by_producer', records: [] },
      // Enough to answer "the button says busy and the panel says nothing is
      // happening" without reading the source. Counts and ids only — no file
      // names, no paths — because this page is meant to be sent to us.
      queue: queue.liveness(),
      // How often the path ledger would have refused a request, and whether it
      // actually does. Observe mode is only useful if the number it produces is
      // somewhere a person can read it (T176).
      pathGrants: {
        enforcing: pathGrants.enforcing(),
        wouldRefuse: pathGrants.wouldRefuseCount(),
        live: pathGrants.all().length
      },
      // The journal page (031 FR-054): categories and buckets only, oldest first. The cursor
      // is the last record served, or the journal's head when the page is empty, so a client
      // polling with it never re-reads a record and never skips one.
      log,
      ...(boundHistory ? { journalProvenance: 'bound-v1' } : {}),
      nextSeq: last ? last.seq : (diagnostics?.latestSeq(!boundHistory) ?? 0),
      logRejected: diagnostics?.rejectedCount() ?? 0
    };
  });

  // The power throttle is server-wide infrastructure, not a tool: it is passed
  // through ToolContext rather than added to the module list, so it never shows
  // up in the /health busy flag.
  if (deps.nativeUpdates) deps.nativeUpdates.register(app);
  else {
    deps.updateBarrier?.registerAdmission(app);
    app.get('/api/app-update', async (_request, reply) =>
      reply.code(501).send({ error: 'APP_UPDATE_UNSUPPORTED' })
    );
    app.post('/api/app-update/:action', async (_request, reply) =>
      reply.code(501).send({ error: 'APP_UPDATE_UNSUPPORTED' })
    );
  }
  registerPowerRoutes(app, {
    governor: deps.power,
    allowedOrigins,
    sampler: deps.powerSampler,
    channelHub: deps.channelHub,
    onError: (error, message) => app.log.error(error, message)
  });
  if (deps.loginItem)
    registerLoginItemRoutes(app, {
      service: deps.loginItem,
      onError: (error, message) => app.log.error(error, message)
    });
  if (deps.interfaceLanguage)
    registerInterfaceLanguageRoutes(app, {
      service: deps.interfaceLanguage,
      onError: (error, message) => app.log.error(error, message)
    });
  if (deps.spaceFolder)
    registerSpaceFolderRoutes(app, {
      service: deps.spaceFolder,
      channelHub: deps.channelHub,
      onError: (error, message) => app.log.error(error, message)
    });

  const toolContext: ToolContext = {
    allowedOrigins,
    acceptingNewTasks: () => queue.acceptingNewTasks(),
    power: deps.power
  };
  for (const module of modules) module.register(app, toolContext);
  if (deps.channelHub) registerStreamRoutes(app, { hub: deps.channelHub, allowedOrigins });

  await app.register(fastifyStatic, {
    root: deps.webRoot,
    wildcard: false,
    setHeaders: (response, filePath) => {
      // A page names hashed assets and must never be kept; the assets it names never change.
      // Every page, not only the application's: the widget's `widget.html` is one too.
      const page = path.extname(filePath) === '.html';
      response.header(
        'Cache-Control',
        page ? 'no-cache, no-store, must-revalidate' : 'public, max-age=31536000, immutable'
      );
      if (page) response.header('Content-Security-Policy', LOCAL_FRAMES);
    }
  });
  // Without PUBLIC_SITE_ORIGIN a source run must pair against the Vite dev
  // site: the bundled web/dist is a production build that refuses dev env.
  const pairOrigin =
    config.publicOrigin ??
    (config.sourceRevision === 'development'
      ? config.devOrigin
      : `http://${config.host}:${config.port}`);
  app.get('/pair', async (request, reply) => {
    // 051: a page on the candidate address pairs back to itself. The origin it
    // names is honoured only when it is one this agent already trusts for API
    // calls -- a top-level https→http navigation carries no Referer to read.
    const named = (request.query as { origin?: unknown }).origin;
    const back = typeof named === 'string' && allowedOrigins.has(named) ? named : pairOrigin;
    return reply.redirect(`${back}/#agentToken=${token}`);
  });
  /**
   * The in-page pairing handshake: a document that hands the token to the page
   * that framed it, and to nothing else.
   *
   * Re-pairing used to be a full-page navigation. It works, and it throws away
   * everything the user had on screen — an editable transcript, a half-filled
   * form, an open dialog — to deliver a string. This serves a minimal document
   * inside a hidden frame instead, which posts the token and closes.
   *
   * **The target origin is chosen here, by the server.** Never `*`, and never
   * an arbitrary requesting origin: both would let any page that can frame
   * this one collect a live session token. The value is the request's own
   * origin when — and only when — it is one the agent already trusts for API
   * calls, otherwise the origin the pairing redirect trusts; so the handshake
   * grants nothing the existing flow did not, and the local copy at
   * `http://127.0.0.1:<port>` (where Safari users live, because the hosted
   * site cannot reach loopback from there) can pair in place rather than by a
   * full navigation that throws away the page. A nonce is echoed back so the
   * receiving page can tell its own handshake from a message someone else sent
   * it.
   */
  /**
   * Mints a ticket for one subresource the caller has already been authorised
   * to see.
   *
   * Reached with the session token like any other API call — this is not a way
   * to get access, it is a way to carry access somewhere a header cannot go.
   * The prefix allowlist is what keeps it that: a ticket may only be asked for
   * on the paths whose whole purpose is to be loaded by the browser as a
   * subresource. Without it this route would mint a five-minute bearer token
   * for any endpoint at all, which is the problem it exists to solve, moved.
   */
  app.post<{ Body: { path?: unknown; method?: unknown } }>(
    '/api/tickets',
    async (request, reply) => {
      const wanted = request.body?.path;
      const method = typeof request.body?.method === 'string' ? request.body.method : 'GET';
      if (typeof wanted !== 'string' || !wanted.startsWith('/api/') || wanted.includes('?')) {
        return reply.code(400).send({ error: 'INVALID_INPUT' });
      }
      if (
        !TICKETABLE_PREFIXES.some(prefix => wanted.startsWith(prefix)) &&
        !TICKETABLE_LANDING_FILE.test(wanted)
      ) {
        return reply.code(403).send({ error: 'PATH_NOT_TICKETABLE' });
      }
      if (method !== 'GET' && method !== 'HEAD') {
        // A ticket travels in a URL, and a URL is copied, linked and logged.
        // Anything that changes state stays behind the header.
        return reply.code(403).send({ error: 'METHOD_NOT_TICKETABLE' });
      }
      return { ticket: issueTicket(token, method, wanted), expiresInMs: TICKET_TTL_MS };
    }
  );
  app.get('/pair/handshake', async (request, reply) => {
    const nonce = handshakeNonce((request.query as { nonce?: unknown }).nonce);
    if (!nonce) return reply.code(400).send({ error: 'A handshake nonce is required.' });
    const requestOrigin = allowedRequestOrigin(
      request.headers.origin,
      request.headers.referer,
      allowedOrigins
    );
    const frameOrigin = requestOrigin ?? pairOrigin;
    // The class of page that paired, never the origin itself: "hosted" against "the local
    // copy" is the whole distinction a support thread about Safari needs.
    diagnostics?.record('auth', 'handshake', {
      origin: handshakeOriginClass(requestOrigin, config)
    });
    reply.header('Content-Type', 'text/html; charset=utf-8');
    reply.header('Cache-Control', 'no-store');
    // No framing by anyone but the origin the token is being posted to. The CSP directive
    // is the one browsers honour when both are present; X-Frame-Options stays as the
    // fallback for an engine without it, where SAMEORIGIN admits only the local copy.
    reply.header('Content-Security-Policy', `frame-ancestors ${frameOrigin}`);
    reply.header('X-Frame-Options', 'SAMEORIGIN');
    return reply.send(
      '<!doctype html><meta charset="utf-8"><title>Pairing</title><script>' +
        `window.parent.postMessage({type:"soty:pairing",nonce:${JSON.stringify(nonce)},` +
        `token:${JSON.stringify(token)}},${JSON.stringify(frameOrigin)});` +
        '</script>'
    );
  });
  app.get('/local', async (request, reply) => {
    const path = localRedirectPath((request.query as { to?: unknown }).to);
    return reply.redirect(`http://${config.host}:${config.port}${path}#agentToken=${token}`);
  });
  /**
   * The activity widget's page, opened by the menu-bar window (Finder actions, phase 4): its own
   * light entry of the packaged web, handed the session the same way `/local` hands it to the
   * application — in the fragment, which never reaches a server log.
   */
  app.get('/local/widget', async (request, reply) => {
    const query = request.query as { mode?: unknown };
    const search = new URLSearchParams();
    if (query.mode === 'pill') search.set('mode', 'pill');
    // The window has a storage of its own and does not know what the person chose on the site.
    if (deps.interfaceLanguage?.supported) search.set('lang', deps.interfaceLanguage.current);
    const suffix = search.size ? `?${search}` : '';
    return reply.redirect(
      `http://${config.host}:${config.port}/widget.html${suffix}#agentToken=${token}`
    );
  });
  app.setNotFoundHandler((request, reply) =>
    request.url.startsWith('/api/')
      ? reply.code(404).send({ error: 'API action not found.' })
      : reply.sendFile('index.html')
  );

  return app;
}

/** A message that is itself a code: it cannot carry a path, so it may be answered as-is. */
const MACHINE_CODE = /^[A-Z][A-Z0-9_]{1,63}$/u;

/**
 * The one code an uncaught error is answered with (FR-029a). Never the message, unless the
 * message already *is* a code — several layers throw them deliberately.
 */
function responseErrorCode(error: unknown, status: number): string {
  const message = error instanceof Error ? error.message : null;
  if (message && MACHINE_CODE.test(message)) return message;
  if (status === 413) return 'FILE_TOO_LARGE';
  if (status === 404) return 'NOT_FOUND';
  if (status >= 400 && status < 500) return 'INVALID_INPUT';
  return failureCode(error);
}

/**
 * Where `/local?to=…` is allowed to send the browser.
 *
 * The hosted site forwards the page the user was trying to open, so that a
 * browser which refuses to reach loopback costs one click rather than a click
 * and then a hunt through the menu for the tool they already asked for.
 *
 * The value arrives from a browser and is treated as hostile. Anything that is
 * not a single-slash path over a conservative character set collapses to the
 * home screen — losing the destination is a small cost, and the alternative is
 * a redirector. `//host` is the case worth naming: it reads as a path and
 * navigates to another site entirely.
 */
const LOCAL_REDIRECT_PATH = /^\/[A-Za-z0-9\-._~/]*(?:\?[A-Za-z0-9\-._~/=&%]*)?$/u;

/**
 * The nonce, echoed back into a script literal — so it is validated, not trusted.
 *
 * It arrives from a browser and is written into a document this server serves.
 * A conservative character set and a length bound are what keep it a nonce
 * rather than an injection point; `JSON.stringify` at the call site is the
 * second layer, not the first.
 */
function handshakeNonce(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return /^[A-Za-z0-9_-]{8,128}$/u.test(value) ? value : null;
}

/**
 * A `since`/`limit` query value: absent means the default, anything else must be a plain
 * non-negative integer. A client that sends "abc" or "-1" gets a 400 rather than a page
 * computed from NaN.
 */
function diagnosticsCursor(value: unknown, fallback: number): number | null {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^\d{1,15}$/u.test(value)) return null;
  return Number(value);
}

/**
 * Which kind of page is pairing: the hosted site, the agent's own local copy by loopback
 * address or by `localhost`, or one the allowlist did not admit (which falls back to the
 * pairing origin and is recorded as refused).
 */
function handshakeOriginClass(
  origin: string | null,
  config: Pick<ServerConfig, 'publicOrigin' | 'host' | 'port'>
): 'hosted' | 'local' | 'localhost' | 'refused' {
  if (origin === null) return 'refused';
  if (config.publicOrigin !== null && origin === config.publicOrigin) return 'hosted';
  if (origin.startsWith('http://localhost:')) return 'localhost';
  if (origin === `http://${config.host}:${config.port}` || origin.startsWith('http://127.0.0.1:')) {
    return 'local';
  }
  return 'hosted';
}

function localRedirectPath(value: unknown) {
  if (typeof value !== 'string' || value.length > 512) return '/';
  if (value.startsWith('//') || !LOCAL_REDIRECT_PATH.test(value)) return '/';
  return value;
}

/**
 * The origin a request came from, when it is one the agent trusts; otherwise null.
 *
 * A frame's navigation request carries `Referer` (the framing page) and, on some engines,
 * `Origin`. Either is good enough to *choose among* trusted origins, and neither is
 * trusted on its own: a value outside the allowlist is simply not used.
 */
function allowedRequestOrigin(
  origin: unknown,
  referer: unknown,
  allowedOrigins: ReadonlySet<string>
): string | null {
  if (typeof origin === 'string' && allowedOrigins.has(origin)) return origin;
  if (typeof referer === 'string') {
    try {
      const refererOrigin = new URL(referer).origin;
      if (allowedOrigins.has(refererOrigin)) return refererOrigin;
    } catch {
      // Not a URL; treated as absent.
    }
  }
  return null;
}

function tokensMatch(expected: string, supplied: string) {
  const left = Buffer.from(expected);
  const right = Buffer.from(supplied);
  return left.byteLength === right.byteLength && timingSafeEqual(left, right);
}

interface BuildIdentity {
  version: number[];
  prerelease: string | null;
  build: number[];
}

function parseBuildIdentity(value: string): BuildIdentity | null {
  const matched = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?\+(\d+(?:\.\d+)*)$/u.exec(value);
  if (!matched) return null;
  return {
    version: matched.slice(1, 4).map(Number),
    prerelease: matched[4] ?? null,
    build: matched[5].split('.').map(Number)
  };
}

function compareNumberComponents(left: number[], right: number[]) {
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

/** Only a newer installed build may ask this Agent to make way for it. */
function isStrictlyNewerBuildId(candidate: string, current: string) {
  const next = parseBuildIdentity(candidate);
  const active = parseBuildIdentity(current);
  if (!next || !active) return false;
  const version = compareNumberComponents(next.version, active.version);
  if (version !== 0) return version > 0;
  if (next.prerelease !== active.prerelease) {
    if (next.prerelease === null) return true;
    if (active.prerelease === null) return false;
    return next.prerelease.localeCompare(active.prerelease, 'en') > 0;
  }
  return compareNumberComponents(next.build, active.build) > 0;
}
