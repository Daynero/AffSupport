/** What a tool of this server is, and how one call of it runs from the key to the journal. */
import type { ServiceRpcClient } from '../_shared/credentials.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import {
  beginCall,
  callClient,
  errorCode,
  finishCall,
  sha256Hex,
  ToolError,
  type AccessSpace,
  type OpenAccess
} from './access.ts';
import { inputProblems, type InputSchema } from './input-schema.ts';
import type { McpCallResult, McpToolListing } from './protocol.ts';
import type { ToolServices } from './services.ts';

export type Args = Record<string, unknown>;

export interface ToolContext {
  access: OpenAccess;
  /** Whose key it is, as the database said when the call began. */
  person: string;
  space: AccessSpace;
  /** One function of the closed list; a refusal is thrown with its code. */
  rpc: <T = unknown>(name: string, args?: Args) => Promise<T>;
  client: ServiceRpcClient;
  services: ToolServices;
  /** A request key for a function under this tool: the same request always makes the same one. */
  requestKey: (step: string) => Promise<string>;
  now: Date;
}

export interface ToolResult {
  /** What the agent reads. */
  data: Record<string, unknown>;
  /** Ids to hand back when the same request comes again. Never a name, a text or an address. */
  ref?: Record<string, unknown>;
}

export interface Tool {
  name: string;
  title: string;
  description: string;
  level: 'read' | 'write';
  /** Whether it works inside one space (all but the first one do). */
  spaced: boolean;
  properties: Readonly<Record<string, InputSchema>>;
  required?: readonly string[];
  destructive?: boolean;
  /** A write that comes out the same however often it is asked, so it needs no request_id. */
  repeatable?: boolean;
  /**
   * A dangerous tool is asked twice. The first time it changes nothing and says what would happen;
   * the second time it needs the code of exactly that answer, so what is agreed to is what is done.
   */
  preview?: (args: Args, context: ToolContext) => Promise<Record<string, unknown>>;
  /** Which of its calls are the dangerous ones; every call of a tool with a preview when left out. */
  asksFirst?: (args: Args) => boolean;
  run: (args: Args, context: ToolContext) => Promise<ToolResult>;
}

/** Characters of an answer. Clients cut near 25 000 tokens, and Cyrillic takes more of them. */
export const ANSWER_MAX = 40_000;

const SPACE: InputSchema = {
  type: 'string',
  minLength: 1,
  maxLength: 200,
  description:
    'The space: its id or its exact name from get_context. May be left out when the key opens one space.'
};
const REQUEST_ID: InputSchema = {
  type: 'string',
  minLength: 8,
  maxLength: 200,
  description:
    'A new unique text for each new action. Send the same one again to repeat a call that did not answer: it is not done twice.'
};
const CONFIRM: InputSchema = {
  type: 'string',
  maxLength: 64,
  description:
    'Leave it out first: nothing is changed, and the answer lists what would be. Show that to the person, and after they agree call again with the confirm code from the answer.'
};

export function schemaOf(tool: Tool): InputSchema {
  const once = tool.level === 'write' && !tool.repeatable;
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      ...(tool.spaced ? { space: SPACE } : {}),
      ...tool.properties,
      ...(once ? { request_id: REQUEST_ID } : {}),
      ...(tool.preview ? { confirm: CONFIRM } : {})
    },
    required: [...(tool.required ?? []), ...(once ? ['request_id'] : [])]
  };
}

export function listingOf(tool: Tool): McpToolListing {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: schemaOf(tool),
    annotations: {
      title: tool.title,
      readOnlyHint: tool.level === 'read',
      destructiveHint: tool.destructive === true,
      idempotentHint: true,
      openWorldHint: false
    }
  };
}

/** Which space is meant, among those the key opens and nothing else. */
export function pickSpace(access: OpenAccess, wanted: unknown): AccessSpace {
  const choices = access.spaces.map(({ id, name }) => ({ id, name }));
  if (access.spaces.length === 0)
    throw new ToolError('ACCESS_SPACE_CLOSED', 'This key opens no space any more.');
  if (wanted === undefined) {
    if (access.spaces.length === 1) return access.spaces[0]!;
    throw new ToolError(
      'SPACE_REQUIRED',
      'This key opens several spaces. Say which one: an id from choices.',
      null,
      choices
    );
  }
  const text = String(wanted).trim();
  const found = access.spaces.filter(
    space =>
      space.id === text.toLowerCase() ||
      space.name.trim().toLocaleLowerCase() === text.toLocaleLowerCase()
  );
  if (found.length === 1) return found[0]!;
  throw new ToolError(
    found.length ? 'SPACE_AMBIGUOUS' : 'ACCESS_SPACE_CLOSED',
    'Use the id of a space from choices: this key opens no other.',
    null,
    choices
  );
}

/** The same value always gives the same text, whatever order its fields came in. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null)
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

/** A hash shaped as a UUID, for the functions that take their request keys only so. */
export async function uuidFrom(text: string): Promise<string> {
  const hex = await sha256Hex(text);
  const variant = ((Number.parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** What the codes an agent meets most mean, and what to do. The rest are given as they are. */
export const HINTS: Readonly<Record<string, string>> = {
  ACCESS_KEY_UNKNOWN: 'The access key is not valid. The person makes a new one in Soty.',
  ACCESS_KEY_REVOKED: 'The person revoked this access in Soty. Stop and tell them.',
  ACCESS_KEY_EXPIRED: 'This access has expired. The person makes a new one in Soty.',
  ACCESS_READ_ONLY: 'This access only reads. The person can make one that also changes things.',
  ACCESS_SPACE_CLOSED: 'This key does not open that space.',
  RATE_LIMITED: 'Too many calls. Wait and go slower.',
  REQUEST_ID_REUSED: 'This request_id was used with other arguments. Use a new one.',
  REQUEST_IN_PROGRESS: 'The same request is still running. Wait and send it again unchanged.',
  PERMISSION_DENIED: 'The person has no right to do this in this space.',
  NOT_FOUND: 'There is nothing with this id in this space.',
  INVALID_INPUT: 'Soty did not accept these values.',
  LAUNCH_VERSION_CONFLICT: 'The Launch changed meanwhile. Read it again and use its new version.',
  LAUNCH_BUSY:
    'The Launch is being generated now, or its stop is not over yet. Read it with get_launch, and send the same request again once it is over.',
  AGENT_REQUIRED:
    'This needs the Soty app on the computer of this person. Ask them to open Soty there.',
  NO_WORK: 'Soty cannot make catalogs right now. Send the same request again in a few minutes.',
  REVISION_CONFLICT: 'The file changed meanwhile. Find it again.',
  SOURCE_CHANGED: 'It changed meanwhile. Read it again.',
  FINANCE_CONFLICT: 'The amount changed meanwhile. Read the report again.',
  STORAGE_BACKEND_MISMATCH: 'This space keeps its files on Google Drive and is only read.',
  STORAGE_QUOTA_EXCEEDED: 'The space has no room left.',
  TEAM_TRANSPORT_UNAVAILABLE: 'Soty did not answer. Send the same request again in a minute.',
  STORAGE_UNAVAILABLE: 'The storage did not answer. Send the same request again in a minute.'
};

export const text = (value: unknown, isError = false): McpCallResult => ({
  content: [{ type: 'text', text: JSON.stringify(value) }],
  ...(isError ? { isError: true } : {})
});

export function errorAnswer(error: ToolError): McpCallResult {
  const hint = error.hint ?? HINTS[error.code] ?? null;
  return text(
    {
      error: error.code,
      ...(hint ? { what_to_do: hint } : {}),
      ...(error.choices.length ? { choices: error.choices } : {}),
      ...(error.retryAfter ? { retry_after_seconds: error.retryAfter } : {})
    },
    true
  );
}

export function asToolError(cause: unknown): ToolError {
  if (cause instanceof ToolError) return cause;
  if (cause instanceof TeamFunctionError) return new ToolError(cause.code);
  return new ToolError('TEAM_TRANSPORT_UNAVAILABLE');
}

/** Codes that say Soty failed rather than refused; the journal keeps the two apart. */
const FAILURES = new Set(['TEAM_TRANSPORT_UNAVAILABLE', 'STORAGE_UNAVAILABLE', 'INVALID_RESPONSE']);

export async function runTool(
  tool: Tool,
  args: Args,
  input: {
    service: ServiceRpcClient;
    access: OpenAccess;
    services: ToolServices;
    client: string | null;
    now?: Date;
  }
): Promise<McpCallResult> {
  const { service, access } = input;
  const problems = inputProblems(schemaOf(tool), args);
  if (problems.length)
    return errorAnswer(
      new ToolError('INVALID_ARGUMENTS', `Fix and call again. ${problems.join('; ')}`)
    );

  let call: string | null = null;
  try {
    const space = tool.spaced ? pickSpace(access, args.space) : null;
    const { request_id: request, confirm, ...wish } = args;
    // The first half of a dangerous call changes nothing, so its request is not spent on it.
    // A harmless call of the same tool is an ordinary one, and its request is what stops a repeat.
    const preview = tool.preview && (tool.asksFirst?.(wish) ?? true) ? tool.preview : null;
    const spent = typeof request === 'string' && (!preview || typeof confirm === 'string');
    const begun = await beginCall(service, access.key, {
      tool: tool.name,
      level: tool.level,
      team: space?.id ?? null,
      request: spent ? (request as string) : null,
      argsSha256: spent ? await sha256Hex(canonical({ ...wish, space: space?.id })) : null,
      client: input.client
    });
    if ('replay' in begun)
      return text({
        done: true,
        repeated: 'This request was already done; nothing was done again.',
        ...begun.replay
      });
    call = begun.call;

    const client = callClient(service, access.key, begun.call);
    const context: ToolContext = {
      access,
      person: begun.person,
      space: space ?? { id: '', name: '', storage: '', role: '' },
      client,
      services: input.services,
      rpc: async <T>(name: string, given: Args = {}) => {
        const { data, error } = await client.rpc(name, given);
        if (error) throw new ToolError(errorCode(error));
        return data as T;
      },
      requestKey: step =>
        uuidFrom(canonical([access.key, tool.name, space?.id ?? null, request ?? null, step])),
      now: input.now ?? new Date()
    };

    if (preview) {
      const effect = await preview(wish, context);
      // A client cuts what is too long, and nobody can agree to a list they did not see the end of.
      if (JSON.stringify(effect).length > ANSWER_MAX)
        throw new ToolError(
          'ANSWER_TOO_LARGE',
          'Too much would change at once to show it whole, so nothing was done. Do it in smaller parts, or the person does it in Soty.'
        );
      const code = (
        await sha256Hex(canonical([access.key, tool.name, space?.id ?? null, wish, effect]))
      ).slice(0, 16);
      if (confirm !== code) {
        // Not «succeeded»: the same request with the right code must still run.
        await finishCall(service, access.key, call, 'refused', 'CONFIRMATION_REQUIRED', null);
        return text({
          done: false,
          needs_confirmation: true,
          ...(confirm === undefined
            ? {}
            : { note: 'This confirm code is not for what would happen now. Look again.' }),
          would_happen: effect,
          confirm: code
        });
      }
    }

    const result = await tool.run(wish, context);
    const answer = JSON.stringify(result.data);
    // What changed nothing is not «succeeded» either: the same request runs again once it can.
    if (tool.level === 'write' && (result.data as Args).done === false)
      await finishCall(service, access.key, call, 'refused', 'NOTHING_DONE', null);
    else await finishCall(service, access.key, call, 'succeeded', null, result.ref ?? null);
    if (answer.length > ANSWER_MAX)
      return tool.level === 'read'
        ? errorAnswer(
            new ToolError('ANSWER_TOO_LARGE', 'Ask for less: a smaller limit or a narrower search.')
          )
        : text({ done: true, ...(result.ref ?? {}) });
    return { content: [{ type: 'text', text: answer }] };
  } catch (cause) {
    const error = asToolError(cause);
    if (call)
      await finishCall(
        service,
        access.key,
        call,
        FAILURES.has(error.code) ? 'failed' : 'refused',
        error.code,
        null
      );
    return errorAnswer(error);
  }
}
