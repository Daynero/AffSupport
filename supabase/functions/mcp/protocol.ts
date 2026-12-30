/**
 * The wire of the MCP server: Streamable HTTP, one JSON answer per POST, no sessions.
 *
 * Two generations of clients speak to it at once. The current one (2026-07-28) sends its version
 * and capabilities with every request and asks `server/discover`; the earlier ones open with
 * `initialize`. Nothing is kept between two requests, so both work on any instance.
 *
 * This module knows HTTP and JSON-RPC and nothing of Soty: what a tool does is behind `McpServer`.
 */
export const MODERN_VERSION = '2026-07-28';
export const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'] as const;
export const SUPPORTED_VERSIONS: readonly string[] = [MODERN_VERSION, ...LEGACY_VERSIONS];

/** The largest request read. A Launch with all its notes is far below it. */
export const REQUEST_BYTES_MAX = 512 * 1024;

const META = 'io.modelcontextprotocol/';
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
const HEADER_MISMATCH = -32020;
const UNSUPPORTED_VERSION = -32022;

export interface McpToolListing {
  name: string;
  title: string;
  description: string;
  inputSchema: unknown;
  annotations: {
    title: string;
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
}

export interface McpCallResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export interface McpServer {
  info: { name: string; title: string; version: string };
  instructions: string;
  tools: () => McpToolListing[];
  /** False for a name this server has no tool of; the answer is then a protocol error. */
  has: (tool: string) => boolean;
  call: (tool: string, args: unknown, client: string | null) => Promise<McpCallResult>;
}

/** What opened the request: a working server, or a refusal of the key that came with it. */
export type McpAdmission =
  { ok: true; server: McpServer } | { ok: false; code: string; message: string };

export interface McpHttpDeps {
  /** Browser origins that may call; anything without an Origin header is not a browser. */
  allowedOrigins: ReadonlySet<string>;
  admit: (request: Request) => Promise<McpAdmission>;
}

type Id = string | number | null;
type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...headers
    }
  });
}

const failure = (status: number, id: Id, code: number, message: string, data?: unknown) =>
  json(status, {
    jsonrpc: '2.0',
    id,
    error: { code, message, ...(data === undefined ? {} : { data }) }
  });

/** `=?base64?…?=` is how a header carries a name that is not plain ASCII. */
function headerText(value: string | null): string | null {
  if (value === null) return null;
  const encoded = /^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/u.exec(value.trim());
  if (!encoded) return value.trim();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(
      Uint8Array.from(atob(encoded[1]!), char => char.charCodeAt(0))
    );
  } catch {
    return null;
  }
}

/** The client's name for the journal: a short word, never what it wrote about itself in full. */
export function clientName(value: unknown): string | null {
  const name = isObject(value) && typeof value.name === 'string' ? value.name : null;
  if (!name) return null;
  const word = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/gu, '-')
    .replace(/^[^a-z0-9]+/u, '')
    .slice(0, 40);
  return word || null;
}

async function readBody(request: Request): Promise<string | null> {
  if (Number(request.headers.get('content-length') ?? 0) > REQUEST_BYTES_MAX) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > REQUEST_BYTES_MAX) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder().decode(whole);
}

export async function handleMcp(request: Request, deps: McpHttpDeps): Promise<Response> {
  const origin = request.headers.get('origin');
  if (origin !== null && !deps.allowedOrigins.has(origin))
    return failure(403, null, INVALID_REQUEST, 'This origin may not call the server');
  const cors: Record<string, string> =
    origin === null ? {} : { 'access-control-allow-origin': origin, vary: 'Origin' };
  if (request.method === 'OPTIONS')
    return new Response(null, {
      status: 204,
      headers: {
        ...cors,
        'access-control-allow-methods': 'POST, OPTIONS',
        'access-control-allow-headers':
          'authorization, content-type, accept, mcp-protocol-version, mcp-method, mcp-name'
      }
    });
  // No stream to open and no session to end.
  if (request.method !== 'POST')
    return new Response(null, { status: 405, headers: { ...cors, allow: 'POST, OPTIONS' } });

  const answer = await handlePost(request, deps);
  for (const [name, value] of Object.entries(cors)) answer.headers.set(name, value);
  return answer;
}

async function handlePost(request: Request, deps: McpHttpDeps): Promise<Response> {
  // The key before the body: a stranger learns nothing about what is understood here.
  const admission = await deps.admit(request);
  if (!admission.ok) {
    if (admission.code === 'RATE_LIMITED' || admission.code === 'TEAM_TRANSPORT_UNAVAILABLE')
      return json(
        admission.code === 'RATE_LIMITED' ? 429 : 503,
        { error: admission.code, error_description: admission.message },
        { 'retry-after': '30' }
      );
    return json(
      401,
      { error: 'invalid_token', error_description: admission.message, code: admission.code },
      { 'www-authenticate': 'Bearer realm="Soty", error="invalid_token"' }
    );
  }
  const server = admission.server;

  const text = await readBody(request);
  if (text === null) return failure(413, null, INVALID_REQUEST, 'The request is too large');
  let message: unknown;
  try {
    message = JSON.parse(text);
  } catch {
    return failure(400, null, PARSE_ERROR, 'The body is not JSON');
  }
  if (!isObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string')
    return failure(400, null, INVALID_REQUEST, 'One JSON-RPC 2.0 request per POST');
  const method = message.method;
  // A notification: read, and nothing to say.
  if (!('id' in message)) return new Response(null, { status: 202 });
  const id = message.id as Id;
  if (typeof id !== 'string' && !(typeof id === 'number' && Number.isFinite(id)))
    return failure(400, null, INVALID_REQUEST, 'The id must be a string or a number');
  if (message.params !== undefined && !isObject(message.params))
    return failure(400, id, INVALID_PARAMS, 'params must be an object');
  const params = (message.params ?? {}) as Json;
  const meta = isObject(params._meta) ? params._meta : {};

  const modern = `${META}protocolVersion` in meta;
  if (modern) {
    const refused = checkModern(request, id, method, params, meta);
    if (refused) return refused;
  } else {
    // Without the header it is the oldest generation, which did not send one.
    const version = request.headers.get('mcp-protocol-version')?.trim();
    if (method !== 'initialize' && version && !SUPPORTED_VERSIONS.includes(version))
      return failure(400, id, UNSUPPORTED_VERSION, 'Unsupported protocol version', {
        supported: SUPPORTED_VERSIONS,
        requested: version.slice(0, 40)
      });
  }

  const ok = (result: Json, listing = false) =>
    json(200, {
      jsonrpc: '2.0',
      id,
      result: modern
        ? {
            resultType: 'complete',
            ...result,
            // A list is the same for everyone with a key of this level, and never for long.
            ...(listing ? { ttlMs: 300_000, cacheScope: 'private' } : {}),
            _meta: { [`${META}serverInfo`]: server.info }
          }
        : result
    });

  switch (method) {
    case 'server/discover':
      return ok(
        {
          supportedVersions: SUPPORTED_VERSIONS,
          capabilities: { tools: {} },
          instructions: server.instructions
        },
        true
      );
    case 'initialize': {
      const asked = params.protocolVersion;
      return ok({
        protocolVersion:
          typeof asked === 'string' && (LEGACY_VERSIONS as readonly string[]).includes(asked)
            ? asked
            : LEGACY_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: server.info,
        instructions: server.instructions
      });
    }
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: server.tools() }, true);
    case 'tools/call': {
      if (typeof params.name !== 'string' || !server.has(params.name))
        return failure(modern ? 400 : 200, id, INVALID_PARAMS, 'Unknown tool');
      const args = params.arguments ?? {};
      if (!isObject(args))
        return failure(modern ? 400 : 200, id, INVALID_PARAMS, 'arguments must be an object');
      try {
        const result = await server.call(
          params.name,
          args,
          clientName(meta[`${META}clientInfo`]) ?? agentOf(request)
        );
        return ok({ ...result });
      } catch {
        return failure(modern ? 500 : 200, id, INTERNAL_ERROR, 'Soty could not answer');
      }
    }
    default:
      return failure(modern ? 404 : 200, id, METHOD_NOT_FOUND, 'Unknown method');
  }
}

/** The earlier generation names itself only in `initialize`; its User-Agent is what is left. */
function agentOf(request: Request): string | null {
  const agent = request.headers.get('user-agent')?.split(/[\s/(]/u, 1)[0];
  return agent ? clientName({ name: agent }) : null;
}

/** The headers of a current request repeat its body, and a request that disagrees is refused. */
function checkModern(
  request: Request,
  id: Id,
  method: string,
  params: Json,
  meta: Json
): Response | null {
  const version = meta[`${META}protocolVersion`];
  if (typeof version !== 'string')
    return failure(400, id, INVALID_PARAMS, 'The protocol version must be text');
  if (version !== MODERN_VERSION)
    return failure(400, id, UNSUPPORTED_VERSION, 'Unsupported protocol version', {
      supported: SUPPORTED_VERSIONS,
      requested: version.slice(0, 40)
    });
  if (!isObject(meta[`${META}clientCapabilities`]))
    return failure(400, id, INVALID_PARAMS, 'clientCapabilities is required in _meta');
  if (request.headers.get('mcp-protocol-version')?.trim() !== version)
    return failure(400, id, HEADER_MISMATCH, 'MCP-Protocol-Version does not match the body');
  if (headerText(request.headers.get('mcp-method')) !== method)
    return failure(400, id, HEADER_MISMATCH, 'Mcp-Method does not match the body');
  if (method === 'tools/call' && headerText(request.headers.get('mcp-name')) !== params.name)
    return failure(400, id, HEADER_MISMATCH, 'Mcp-Name does not match the body');
  return null;
}
