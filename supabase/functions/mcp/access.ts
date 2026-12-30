/**
 * The key a person gave their agent, and everything it opens.
 *
 * This server holds the service role, so nothing here calls the database freely: every read and
 * every change goes through `service_agent_access_call`, which knows a closed list of functions,
 * takes the person from the key's own row and checks the key, its level and the space again on
 * each step. Who acts is therefore never something an argument can say.
 */
import type { ServiceRpcClient } from '../_shared/credentials.ts';

export interface AccessSpace {
  id: string;
  name: string;
  storage: string;
  role: string;
}

export interface OpenAccess {
  /** SHA-256 of the key, hex: what the database knows it by. The key itself stays in the header. */
  key: string;
  level: 'read' | 'write';
  expiresAt: string | null;
  spaces: AccessSpace[];
}

export interface Choice {
  id: string;
  name: string;
}

/**
 * A refusal with a code and, when there is one, what the agent should do about it. The hint is read
 * as an order, so it holds only our own words and the agent's: a name somebody gave a thing of the
 * space goes into `choices`, where it is data.
 */
export class ToolError extends Error {
  constructor(
    readonly code: string,
    readonly hint: string | null = null,
    readonly retryAfter: number | null = null,
    readonly choices: readonly Choice[] = []
  ) {
    super(code);
  }
}

const KEY = /^soty_[0-9a-f]{64}$/u;
const CODE = /^[A-Z][A-Z0-9_]{1,63}$/u;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** The key's hash from the Authorization header, or null when there is no key of ours in it. */
export async function keyFromHeader(header: string | null): Promise<string | null> {
  const token = /^Bearer +(\S+)$/iu.exec(header ?? '')?.[1];
  return token && KEY.test(token) ? sha256Hex(token) : null;
}

/** The database's own refusal code, or the one that says it did not answer. */
export function errorCode(error: { message?: unknown } | null | undefined): string {
  const message = error?.message;
  return typeof message === 'string' && CODE.test(message) ? message : 'TEAM_TRANSPORT_UNAVAILABLE';
}

async function ask(
  service: ServiceRpcClient,
  name: string,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const { data, error } = await service.rpc(name, args);
  if (error) throw new ToolError(errorCode(error));
  if (!isObject(data)) throw new ToolError('TEAM_TRANSPORT_UNAVAILABLE');
  return data;
}

export async function openAccess(service: ServiceRpcClient, key: string): Promise<OpenAccess> {
  const data = await ask(service, 'service_agent_access_open', { p_key: key });
  if (data.ok !== true)
    throw new ToolError(typeof data.code === 'string' ? data.code : 'ACCESS_KEY_UNKNOWN');
  if ((data.level !== 'read' && data.level !== 'write') || !Array.isArray(data.spaces))
    throw new ToolError('TEAM_TRANSPORT_UNAVAILABLE');
  return {
    key,
    level: data.level,
    expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : null,
    spaces: data.spaces.filter(isObject).map(space => ({
      id: String(space.id),
      name: String(space.name),
      storage: String(space.storage),
      role: String(space.role)
    }))
  };
}

export interface OpenCall {
  call: string;
  person: string;
}

export async function beginCall(
  service: ServiceRpcClient,
  key: string,
  input: {
    tool: string;
    level: 'read' | 'write';
    team: string | null;
    request: string | null;
    argsSha256: string | null;
    client: string | null;
  }
): Promise<OpenCall | { replay: Record<string, unknown> }> {
  const data = await ask(service, 'service_agent_access_begin', {
    p_key: key,
    p_tool: input.tool,
    p_level: input.level,
    p_team: input.team,
    p_request: input.request,
    p_args_sha256: input.argsSha256,
    p_client: input.client
  });
  if (data.ok !== true)
    throw new ToolError(
      typeof data.code === 'string' ? data.code : 'TEAM_TRANSPORT_UNAVAILABLE',
      null,
      typeof data.retryAfter === 'number' ? data.retryAfter : null
    );
  if (isObject(data.replay)) return { replay: data.replay };
  if (typeof data.call !== 'string' || typeof data.person !== 'string')
    throw new ToolError('TEAM_TRANSPORT_UNAVAILABLE');
  return { call: data.call, person: data.person };
}

export async function finishCall(
  service: ServiceRpcClient,
  key: string,
  call: string,
  state: 'succeeded' | 'refused' | 'failed',
  code: string | null,
  ref: Record<string, unknown> | null
): Promise<void> {
  await service.rpc('service_agent_access_finish', {
    p_key: key,
    p_call: call,
    p_state: state,
    p_code: code && CODE.test(code) ? code : null,
    // Ids only and short; a longer one is not worth losing the line over.
    p_ref: ref && JSON.stringify(ref).length <= 6000 ? ref : null
  });
}

/**
 * The database as one running call of one key sees it. It has the shape of the service client, so
 * the functions the web's own routes use (accepting Launches, changing files, uploads) run on it
 * unchanged — and can reach only what the closed list names.
 */
export function callClient(service: ServiceRpcClient, key: string, call: string): ServiceRpcClient {
  return {
    rpc: (name, args) =>
      service.rpc('service_agent_access_call', {
        p_key: key,
        p_call: call,
        p_function: name,
        // An argument left undefined is one not given.
        p_args: JSON.parse(JSON.stringify(args)) as Record<string, unknown>
      })
  };
}
