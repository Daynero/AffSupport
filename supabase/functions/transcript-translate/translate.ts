/**
 * Translating one transcript (063): chunks in parallel, each with the whole transcript as
 * context, a retry for a malformed answer, and one escalation to a stronger model when the first
 * declines. Pure apart from the injected client and callbacks.
 */
// @deno-types="../../../packages/shared/dist/team/transcript-translation.d.ts"
import {
  chunkTranslationSegments,
  groupTranslationUnits,
  normalizeTranslationSegment,
  type TranslationFailureCode
} from '../../../packages/shared/dist/team/transcript-translation.js';
import {
  callStructured,
  type ClaudeClient,
  type ClaudeEffort,
  type ClaudeModel,
  type ClaudeRequest,
  type StructuredOutcome,
  type UsageRecord
} from '../_shared/claude.ts';

export const PRIMARY: { model: ClaudeModel; effort: ClaudeEffort } = {
  model: 'claude-haiku-5-5',
  effort: 'high'
};
export const ESCALATION: { model: ClaudeModel; effort: ClaudeEffort } = {
  model: 'claude-sonnet-5-5',
  effort: 'low'
};
const CONCURRENCY = 3;
export const MAX_TOKENS = 16_000;
export const TRANSLATION_BUDGET_MS = 240_000;

export const SCHEMA = {
  type: 'object',
  properties: { translations: { type: 'array', items: { type: 'string' } } },
  required: ['translations'],
  additionalProperties: false
} as const;

export function languageName(code: string): string {
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(code);
    return name && name !== code ? `${name} (${code})` : code;
  } catch {
    return code;
  }
}

/**
 * Says what the product does, truthfully: a translation shown next to the original so a reader
 * understands the video. Measured on 2026-11-21: describing the job as ad localization made models
 * decline; this description did not, and it is the accurate one.
 */
export function systemPrompt(target: string): string {
  const name = languageName(target);
  return [
    `You translate a video transcript into ${name} for a reader who does not speak the source language. The translation is shown next to the original transcript so the reader can understand exactly what the video says; it is for reading and review, not for publishing.`,
    'The transcript comes from automatic speech recognition and is given as numbered sentences. The recognizer sometimes cuts a sentence in the wrong place, misses punctuation or mishears a word.',
    'Rules:',
    `- Write each requested line as natural, fluent ${name}, the way a native speaker would say it, in natural word order. Read the neighbouring lines to understand a line that was cut in the wrong place.`,
    '- Correct only what speech recognition obviously got wrong, using the context. Keep every claim, number, name, brand, slang word and the emotional tone. Do not summarize, comment, soften, add or omit anything.',
    '- One output string per requested line, in the same order.',
    '- Keep personal names exactly as spelled in the source when the target language uses the same script; when it uses another script, transliterate them by how they are pronounced in the source language. Keep numbers, units and brand names as in the source.',
    '- Reply with JSON only: {"translations": [ ... ]}.'
  ].join('\n');
}

/** «Lines 4–9» or, when they do not stand together, each by its number. */
function linesToTranslate(wanted: readonly number[]): string {
  const first = wanted[0]!;
  const count = `(${wanted.length} line${wanted.length === 1 ? '' : 's'})`;
  return wanted.every((at, index) => at === first + index)
    ? `Translate lines ${first + 1}–${first + wanted.length} ${count}.`
    : `Translate only lines ${wanted.map(at => at + 1).join(', ')} ${count}.`;
}

export function userPrompt(
  segments: readonly string[],
  wanted: readonly number[],
  sourceLanguage: string | null
): string {
  const lines = segments.map(
    (segment, index) => `${index + 1}. ${normalizeTranslationSegment(segment)}`
  );
  return [
    `Source language: ${sourceLanguage ? languageName(sourceLanguage) : 'unknown — detect it'}.`,
    'Full transcript for context:',
    '<transcript>',
    ...lines,
    '</transcript>',
    linesToTranslate(wanted)
  ].join('\n');
}

function translationsOf(value: unknown, expected: number): string[] | null {
  if (!value || typeof value !== 'object') return null;
  const list = (value as Record<string, unknown>).translations;
  if (!Array.isArray(list) || list.length !== expected) return null;
  if (!list.every(item => typeof item === 'string')) return null;
  return (list as string[]).map(item => item.trim());
}

export type TranslationResult =
  | { ok: true; segments: string[]; model: ClaudeModel }
  | { ok: false; code: TranslationFailureCode };

export interface TranslateInput {
  client: ClaudeClient;
  segments: readonly string[];
  sourceLanguage: string | null;
  targetLanguage: string;
  record: (entry: UsageRecord) => Promise<void>;
  onProgress: (completedSegments: number) => Promise<void>;
  signal?: AbortSignal;
  now?: () => number;
  chunkUnits?: number;
}

class Stop extends Error {
  constructor(readonly code: TranslationFailureCode) {
    super(code);
  }
}

/** What is asked of the model, chunk by chunk. */
export interface TranslateUnitsInput {
  /** One recorded call. */
  ask: (request: ClaudeRequest) => Promise<StructuredOutcome>;
  /** Whole sentences: all of them are the context of each call. */
  texts: readonly string[];
  /** Which of them to translate, call by call. */
  chunks: readonly (readonly number[])[];
  sourceLanguage: string | null;
  targetLanguage: string;
  /** Aborted here when a chunk cannot be translated: the rest would be paid for and thrown away. */
  controller: AbortController;
  onProgress?: (completed: number) => Promise<void>;
  now?: () => number;
  /** How long all of it may take, and how many calls go at once. */
  budgetMs?: number;
  concurrency?: number;
}

/** The translation of every sentence of `chunks`; null for the others. */
export async function translateUnits(
  input: TranslateUnitsInput
): Promise<
  | { ok: true; segments: (string | null)[]; model: ClaudeModel }
  | { ok: false; code: TranslationFailureCode }
> {
  const now = input.now ?? Date.now;
  const { budgetMs = TRANSLATION_BUDGET_MS, concurrency = CONCURRENCY } = input;
  const deadline = now() + budgetMs;
  const { controller, texts } = input;
  const budget = setTimeout(() => controller.abort(), budgetMs);
  const system = systemPrompt(input.targetLanguage);
  const output: (string | null)[] = texts.map(() => null);
  let usedModel: ClaudeModel = PRIMARY.model;
  let completed = 0;

  const runChunk = async (chunk: readonly number[], depth: number): Promise<void> => {
    const expected = chunk.length;
    const ask = (tier: { model: ClaudeModel; effort: ClaudeEffort }) =>
      input.ask({
        model: tier.model,
        effort: tier.effort,
        system,
        user: userPrompt(texts, chunk, input.sourceLanguage),
        schema: SCHEMA,
        maxTokens: MAX_TOKENS
      });
    let outcome = await ask(PRIMARY);
    let tier = PRIMARY;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (controller.signal.aborted || now() > deadline) throw new Stop('TRANSLATION_TIMEOUT');
      if (outcome.ok) {
        const lines = translationsOf(outcome.value, expected);
        if (lines) {
          lines.forEach((line, index) => {
            const at = chunk[index]!;
            if (output[at] === null) completed += 1;
            output[at] = line;
          });
          if (tier.model !== PRIMARY.model) usedModel = tier.model;
          await input.onProgress?.(completed);
          return;
        }
        if (attempt === 0) {
          outcome = await ask(tier);
          continue;
        }
        throw new Stop('TRANSLATION_FAILED');
      }
      switch (outcome.reason) {
        case 'refused':
          if (tier.model === PRIMARY.model) {
            tier = ESCALATION;
            outcome = await ask(ESCALATION);
            attempt -= 1;
            continue;
          }
          throw new Stop('TRANSLATION_REFUSED');
        case 'unavailable':
          throw new Stop(
            controller.signal.aborted ? 'TRANSLATION_TIMEOUT' : 'TRANSLATION_UNAVAILABLE'
          );
        case 'truncated':
          if (depth === 0 && expected >= 2) {
            const middle = Math.floor(expected / 2);
            await runChunk(chunk.slice(0, middle), 1);
            await runChunk(chunk.slice(middle), 1);
            return;
          }
          throw new Stop('TRANSLATION_FAILED');
        case 'invalid_output':
          if (attempt === 0) {
            outcome = await ask(tier);
            continue;
          }
          throw new Stop('TRANSLATION_FAILED');
      }
    }
    throw new Stop('TRANSLATION_FAILED');
  };

  const pending = [...input.chunks];
  let failure: TranslationFailureCode | null = null;
  const worker = async () => {
    while (pending.length > 0 && failure === null) {
      const chunk = pending.shift()!;
      try {
        await runChunk(chunk, 0);
      } catch (error) {
        failure ??= error instanceof Stop ? error.code : 'TRANSLATION_FAILED';
        controller.abort();
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, pending.length) }, worker));
  } finally {
    clearTimeout(budget);
  }
  if (failure) return { ok: false, code: failure };
  return { ok: true, segments: output, model: usedModel };
}

export async function translateTranscript(input: TranslateInput): Promise<TranslationResult> {
  const controller = new AbortController();
  input.signal?.addEventListener('abort', () => controller.abort(), { once: true });
  // Whole sentences, not the recognizer's breath-length pieces (see groupTranslationUnits).
  const texts = groupTranslationUnits(input.segments).map(unit => unit.text);
  const result = await translateUnits({
    ask: request =>
      callStructured(input.client, request, {
        signal: controller.signal,
        record: input.record,
        now: input.now ?? Date.now
      }),
    texts,
    chunks: chunkTranslationSegments(texts, input.chunkUnits).map(({ start, end }) =>
      Array.from({ length: end - start }, (_, index) => start + index)
    ),
    sourceLanguage: input.sourceLanguage,
    targetLanguage: input.targetLanguage,
    controller,
    onProgress: input.onProgress,
    now: input.now
  });
  if (!result.ok) return result;
  if (result.segments.some(value => value === null))
    return { ok: false, code: 'TRANSLATION_FAILED' };
  return { ok: true, segments: result.segments as string[], model: result.model };
}
