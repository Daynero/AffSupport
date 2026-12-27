import '../_shared/deno-type-dependencies.ts';
// @deno-types="../../../packages/shared/dist/reinsert-ask.d.ts"
import {
  parseReinsertFindRequest,
  parseReinsertLabels,
  reinsertFindPrice,
  reinsertFrameLabel,
  reinsertUserMessage,
  REINSERT_LABELS_SCHEMA,
  REINSERT_PROMPT_VERSION,
  REINSERT_SYSTEM_PROMPT,
  type ReinsertFindRequest,
  type ReinsertFound
} from '../../../packages/shared/dist/reinsert-ask.js';
import type { ClaudeModel, ClaudeRequest } from '../_shared/claude.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import { runPaidStep, type PaidStepDeps } from '../_shared/paid-step.ts';

/**
 * Replace inserts (088): which pieces of a finished video are inserts, paid in чарунки.
 *
 * The page cuts the video where the picture jumps and sends one small picture per piece; this asks
 * Claude, once per job, which show the presenter, which are inserts and which is a closing card.
 * The pictures are the only thing that leaves the machine, and they are not kept. The answer is
 * checked against the numbers that were sent: a piece with no label, or a label for a piece nobody
 * sent, is a refused answer, and the money goes back.
 *
 * The money, the key of the job and the replay of a lost answer are the shared paid step's
 * (_shared/paid-step.ts); the price is reinsertFindPrice. The same pictures are paid for once
 * whatever key they come with: a try that failed after the answer (a full disk, a closed app) is
 * made again for nothing, and the page may say so before the press.
 */

export const REINSERT_FEATURE = 'reinsert_find' as const;
export const REINSERT_MODEL: ClaudeModel = 'claude-haiku-5-5';
/** About 2 000 tokens of answer for 120 pieces, and as much again for the thinking before it. */
export const REINSERT_MAX_TOKENS = 8_000;
/** Generous bound on the prompt for the month's hold: 120 pictures at about 400 tokens each. */
export const REINSERT_MAX_INPUT_TOKENS = 60_000;

const JOB_KEY = /^[A-Za-z0-9_-]{8,100}$/u;

export interface ReinsertFindJob {
  find: ReinsertFindRequest;
  jobKey: string;
  /** The price the button showed; null from a client that predates чарунки. */
  expectedPrice: number | null;
  priceVersion: string | null;
}

function invalid(): never {
  throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
}

/** The body is the caller's: every field is bounded before any of it reaches the model. */
export function parseReinsertFindJob(body: unknown): ReinsertFindJob {
  const find = parseReinsertFindRequest(body);
  if (!find) invalid();
  const raw = body as Record<string, unknown>;
  const jobKey = typeof raw.jobKey === 'string' && JOB_KEY.test(raw.jobKey) ? raw.jobKey : null;
  if (!jobKey) invalid();
  return {
    find,
    jobKey,
    expectedPrice:
      typeof raw.expectedPrice === 'number' && Number.isInteger(raw.expectedPrice)
        ? raw.expectedPrice
        : null,
    priceVersion: typeof raw.priceVersion === 'string' ? raw.priceVersion : null
  };
}

/**
 * The structured request: every frame's number, then its picture, in order, then the question.
 * This is the layout the spike measured (345 pieces of 8 videos, all labelled right).
 */
export function reinsertFindCall(find: ReinsertFindRequest): ClaudeRequest {
  return {
    model: REINSERT_MODEL,
    effort: 'medium',
    system: REINSERT_SYSTEM_PROMPT,
    user: reinsertUserMessage(),
    schema: REINSERT_LABELS_SCHEMA as unknown as Record<string, unknown>,
    maxTokens: REINSERT_MAX_TOKENS,
    images: find.frames.map(frame => ({
      mediaType: 'image/jpeg' as const,
      data: frame.jpeg,
      label: reinsertFrameLabel(frame.n)
    }))
  };
}

/**
 * What a search is about, as a digest made here of the request itself: the pictures with their
 * numbers, the length and the prompt. The same video read again gives the same pictures.
 */
export async function reinsertFindSubject(find: ReinsertFindRequest): Promise<string> {
  const made = JSON.stringify([
    'reinsert-find/1',
    REINSERT_PROMPT_VERSION,
    find.durationMs,
    find.frames.map(frame => [frame.n, frame.jpeg])
  ]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(made));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function findInsertsJob(
  job: ReinsertFindJob,
  deps: PaidStepDeps
): Promise<ReinsertFound & { price: number; reused: boolean; credits: unknown }> {
  const asked = job.find.frames.map(frame => frame.n);
  const checked = (value: unknown): ReinsertFound => {
    const labels = parseReinsertLabels(value, asked);
    if (!labels) throw new Error('REINSERT_LABELS_REJECTED');
    return labels;
  };
  const price = reinsertFindPrice(job.find.durationMs);
  const { result, ...receipt } = await runPaidStep<ReinsertFound>(
    {
      feature: REINSERT_FEATURE,
      jobKey: job.jobKey,
      price,
      expectedPrice: job.expectedPrice,
      priceVersion: job.priceVersion,
      request: reinsertFindCall(job.find),
      maxInputTokens: REINSERT_MAX_INPUT_TOKENS,
      read: checked,
      // What is kept is already named `labels`; it is checked again as the answer it came from.
      revive: kept => {
        const { presenter, labels } = (kept ?? {}) as Partial<ReinsertFound>;
        return checked({ presenter, frames: labels });
      },
      metered: { subject: await reinsertFindSubject(job.find), units: 1, unitPrice: price }
    },
    deps
  );
  return { ...result, ...receipt };
}
