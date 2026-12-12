import '../_shared/deno-type-dependencies.ts';
// @deno-types="../../../packages/shared/dist/inserts.d.ts"
import {
  INSERTS_AI_PLAN_SCHEMA,
  INSERTS_MAX_FOLDERS,
  INSERTS_MAX_SLOTS,
  INSERTS_PHRASE_MAX_CHARS,
  INSERTS_SYSTEM_PROMPT,
  INSERTS_WISH_MAX_CHARS,
  insertsPlanUserMessage,
  parseInsertsAiPlan,
  type InsertsAiPlan,
  type InsertsPlanRequest
} from '../../../packages/shared/dist/inserts.js';

/**
 * Auto-inserts: which clip folder suits each phrase of a voiceover.
 *
 * The agent cuts the voiceover into slots; this asks Claude, once per job, which folder
 * fits each slot's phrase and what the buyer's free-text wish means as folder shares. Only
 * folder names and short phrases leave the machine; clips never do. The answer is checked
 * against the request, so a folder Claude made up never reaches the renderer.
 */

export const INSERTS_PLAN_MODEL = 'claude-opus-5-5';
const MAX_FOLDER_NAME = 80;
const MAX_DESCRIPTION = 160;
const MAX_LANGUAGE = 16;

export type InsertsPlanErrorCode =
  | 'INSERTS_INVALID_INPUT'
  | 'INSERTS_AI_REFUSED'
  | 'INSERTS_AI_INVALID_RESPONSE'
  | 'INSERTS_AI_UNAVAILABLE'
  | 'INSERTS_AI_NOT_CONFIGURED';

export class InsertsPlanError extends Error {
  constructor(
    readonly code: InsertsPlanErrorCode,
    readonly status: number
  ) {
    super(code);
  }
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

/** The body is the caller's: every field is bounded before any of it reaches the model. */
export function parseInsertsPlanRequest(body: unknown): InsertsPlanRequest {
  if (typeof body !== 'object' || body === null) {
    throw new InsertsPlanError('INSERTS_INVALID_INPUT', 400);
  }
  const raw = body as Record<string, unknown>;
  const folders: InsertsPlanRequest['folders'] = [];
  for (const entry of Array.isArray(raw.folders) ? raw.folders : []) {
    const record = (entry ?? {}) as Record<string, unknown>;
    const name = text(record.name, MAX_FOLDER_NAME);
    if (!name || folders.some(folder => folder.name === name)) continue;
    const description = text(record.description, MAX_DESCRIPTION);
    folders.push(description ? { name, description } : { name });
  }
  const slots: InsertsPlanRequest['slots'] = [];
  for (const entry of Array.isArray(raw.slots) ? raw.slots : []) {
    const record = (entry ?? {}) as Record<string, unknown>;
    const index = record.index;
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) continue;
    slots.push({ index, phrase: text(record.phrase, INSERTS_PHRASE_MAX_CHARS) ?? '' });
  }
  if (
    !folders.length ||
    folders.length > INSERTS_MAX_FOLDERS ||
    !slots.length ||
    slots.length > INSERTS_MAX_SLOTS
  ) {
    throw new InsertsPlanError('INSERTS_INVALID_INPUT', 400);
  }
  const language = text(raw.language, MAX_LANGUAGE);
  return {
    folders,
    slots,
    wish: text(raw.wish, INSERTS_WISH_MAX_CHARS) ?? '',
    ...(language ? { language } : {})
  };
}

/** What the handler needs from the Messages API; the SDK client satisfies it. */
export interface InsertsMessagesClient {
  beta: {
    messages: {
      create(params: Record<string, unknown>): Promise<{
        stop_reason: string | null;
        content: ReadonlyArray<{ type: string; text?: string }>;
      }>;
    };
  };
}

export function insertsPlanParams(request: InsertsPlanRequest): Record<string, unknown> {
  return {
    model: INSERTS_PLAN_MODEL,
    max_tokens: 16_000,
    // Matching phrases to a short list of folders is routine work.
    output_config: {
      effort: 'low',
      format: { type: 'json_schema', schema: INSERTS_AI_PLAN_SCHEMA }
    },
    // A declined request is answered by another model instead of failing the job.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: INSERTS_SYSTEM_PROMPT,
    messages: [{ role: 'user', content: insertsPlanUserMessage(request) }]
  };
}

export async function planInserts(
  request: InsertsPlanRequest,
  client: InsertsMessagesClient
): Promise<InsertsAiPlan> {
  let message;
  try {
    message = await client.beta.messages.create(insertsPlanParams(request));
  } catch {
    throw new InsertsPlanError('INSERTS_AI_UNAVAILABLE', 503);
  }
  if (message.stop_reason === 'refusal') throw new InsertsPlanError('INSERTS_AI_REFUSED', 422);
  const body = message.content.find(block => block.type === 'text')?.text;
  if (message.stop_reason !== 'end_turn' || !body) {
    throw new InsertsPlanError('INSERTS_AI_INVALID_RESPONSE', 502);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new InsertsPlanError('INSERTS_AI_INVALID_RESPONSE', 502);
  }
  const slotIndexes = new Set(request.slots.map(slot => slot.index));
  const plan = parseInsertsAiPlan(parsed, request.folders, Math.max(...slotIndexes) + 1);
  return { ...plan, slots: plan.slots.filter(slot => slotIndexes.has(slot.index)) };
}
