import '../_shared/deno-type-dependencies.ts';
// @deno-types="../../../packages/shared/dist/studio-shadow.d.ts"
import {
  readShadowAnswer,
  readShadowAsk,
  shadowAskPrice,
  type ShadowAsk
} from '../../../packages/shared/dist/studio-shadow.js';
// @deno-types="../../../packages/shared/dist/team/transcript-translation.d.ts"
import { TRANSLATION_CHUNK_UNITS } from '../../../packages/shared/dist/team/transcript-translation.js';
import { requireBoughtSpace, requireSpaceMember } from '../_shared/bought-space.ts';
import type { ClaudeRequest } from '../_shared/claude.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import { runPaidStep, type PaidStepDeps } from '../_shared/paid-step.ts';
import {
  MAX_TOKENS,
  PRIMARY,
  SCHEMA,
  systemPrompt,
  translateUnits,
  userPrompt
} from '../transcript-translate/translate.ts';

/**
 * Shadow subtitles of the Studio: the sentences said in a video, translated for the person who
 * edits it. Paid as every translation of a transcript is, by the same price and the same prompt
 * (transcript-translate/translate.ts); the money and the replay of a lost answer are the shared
 * paid step's. Only sentences come in: no file, no name, and nothing is logged.
 */

const JOB_KEY = /^[A-Za-z0-9_-]{8,100}$/u;
const TEAM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export interface StudioTranslateJob {
  ask: ShadowAsk;
  /** The space the montage is open in; the caller has to be its member. */
  teamId: string;
  jobKey: string;
  /** The price the button showed; null when the client named none. */
  expectedPrice: number | null;
  priceVersion: string | null;
}

function invalid(): never {
  throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
}

/** The body is the caller's: every field is bounded before any of it reaches the model. */
export function parseStudioTranslateJob(body: unknown): StudioTranslateJob {
  const ask = readShadowAsk(body);
  if (!ask) invalid();
  const { teamId, jobKey, expectedPrice, priceVersion } = body as Record<string, unknown>;
  if (typeof teamId !== 'string' || !TEAM_ID.test(teamId)) invalid();
  if (typeof jobKey !== 'string' || !JOB_KEY.test(jobKey)) invalid();
  return {
    ask,
    teamId,
    jobKey,
    expectedPrice: Number.isInteger(expectedPrice) ? (expectedPrice as number) : null,
    priceVersion: typeof priceVersion === 'string' ? priceVersion : null
  };
}

/** A function answers within 150 s; what is not translated by then is given back. */
const BUDGET_MS = 120_000;
/** All the calls of one press go at once (SHADOW_ASK_MAX_UNITS over a call's own size). */
const CONCURRENCY = 8;

/**
 * The wanted lines, call by call. A call is filled up with lines that do not stand together too:
 * the number of calls follows the size of what is paid for and not how it is scattered.
 */
export function shadowChunks(ask: ShadowAsk): number[][] {
  const chunks: number[][] = [];
  let units = Infinity;
  for (const at of ask.wanted) {
    const cost = [...ask.lines[at]!].length;
    if (units + cost > TRANSLATION_CHUNK_UNITS) {
      chunks.push([]);
      units = 0;
    }
    chunks.at(-1)!.push(at);
    units += cost;
  }
  return chunks;
}

async function digest(ask: ShadowAsk): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(ask));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...hash].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function studioTranslateJob(
  job: StudioTranslateJob,
  deps: PaidStepDeps
): Promise<{ translations: string[]; price: number; reused: boolean; credits: unknown }> {
  // Nothing is reserved or asked without a bought space the caller belongs to.
  await requireBoughtSpace(deps.callerRpc);
  await requireSpaceMember(deps.callerRpc, job.teamId);
  const { ask } = job;
  const chunks = shadowChunks(ask);
  const asked = await digest(ask);
  const controller = new AbortController();
  if (deps.signal?.aborted) controller.abort();
  deps.signal?.addEventListener('abort', () => controller.abort(), { once: true });
  const context = ask.lines.reduce((sum, line) => sum + line.length, 0);
  // Never sent as it is: it prices the month's hold, every call of the job at its longest.
  const request: ClaudeRequest = {
    ...PRIMARY,
    system: systemPrompt(ask.language),
    user: userPrompt(ask.lines, chunks[0]!, ask.source),
    schema: SCHEMA,
    maxTokens: MAX_TOKENS * chunks.length
  };
  const { result, ...receipt } = await runPaidStep<{ asked: string; translations: string[] }>(
    {
      feature: 'transcript_translation',
      jobKey: `studio:${job.jobKey}`,
      price: shadowAskPrice(ask),
      expectedPrice: job.expectedPrice,
      priceVersion: job.priceVersion,
      request,
      // A character is at worst about a token; the rest is the instructions.
      maxInputTokens: (context + 2_000) * chunks.length,
      answer: async call => {
        const made = await translateUnits({
          ask: call,
          texts: ask.lines,
          chunks,
          sourceLanguage: ask.source,
          targetLanguage: ask.language,
          controller,
          budgetMs: BUDGET_MS,
          concurrency: CONCURRENCY,
          ...(deps.now ? { now: deps.now } : {})
        });
        if (made.ok) return { ok: true, value: ask.wanted.map(at => made.segments[at]) };
        const down = made.code === 'TRANSLATION_UNAVAILABLE' || made.code === 'TRANSLATION_TIMEOUT';
        return {
          ok: false,
          reason: down
            ? 'unavailable'
            : made.code === 'TRANSLATION_REFUSED'
              ? 'refused'
              : 'invalid_output'
        };
      },
      read: value => {
        const translations = readShadowAnswer(ask, value);
        if (!translations) throw new Error('SHADOW_ANSWER_REJECTED');
        return { asked, translations };
      },
      // The kept answer is given back to its own question only.
      revive: kept => {
        const was = (kept ?? {}) as { asked?: unknown; translations?: unknown };
        const translations = was.asked === asked ? readShadowAnswer(ask, was.translations) : null;
        if (!translations) throw new TeamFunctionError('KEY_REUSED', { retryable: false });
        return { asked, translations };
      }
    },
    { ...deps, signal: controller.signal }
  );
  return { translations: result.translations, ...receipt };
}
