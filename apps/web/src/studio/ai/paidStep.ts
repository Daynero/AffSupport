/**
 * The page's side of a paid AI step (087), the same for every one. The server's side is
 * supabase/functions/_shared/paid-step.ts; how to add a step is in docs/STUDIO.md.
 *
 * A чарунка is never spent twice on one thing:
 * - the key of a job is made from what is paid for, so the same press again — after a reload, a
 *   lost answer — is answered with the result the server kept, and charged nothing;
 * - another key is taken only when the server says the old one is spent: its money came back
 *   (`refunded`), or the key was used before (`KEY_REUSED`).
 */

import { AI_PRICE_VERSION } from '@video-compressor/shared';
import { invokeTeamFunction } from '../../api/team';
import type { TranslationKey } from '../../i18n';

export interface PaidJob {
  /** The server function. */
  fn: string;
  /** What the button said it costs; the server refuses a job it counts otherwise. */
  price: number;
  /**
   * What is asked. The key of the job is made of it, so what changes the answer belongs here
   * and what does not stays out.
   */
  body: Readonly<Record<string, unknown>>;
  /** What it is asked about: the same request about another video is another job. Not sent. */
  about: unknown;
  /** Sent with the job and no part of its key: where it is asked from, not what. */
  beside?: Readonly<Record<string, unknown>>;
}

/** What every paid function answers with, the result itself beside it. */
export type PaidAnswer = Readonly<Record<string, unknown>> & {
  /** What this request charged: 0 when the job was paid for before. */
  price: number;
  reused: boolean;
};

const isPaidAnswer = (value: unknown): value is PaidAnswer => {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return typeof row.price === 'number' && typeof row.reused === 'boolean';
};

/**
 * The key of a job. `salt` is empty until the server says the key is spent; a fresh one then
 * gives the next press a key of its own.
 */
export async function paidJobKey(job: PaidJob, salt = ''): Promise<string> {
  const made = JSON.stringify([salt, job.fn, job.about, job.price, job.body]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(made));
  const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0'));
  return `job_${hex.join('').slice(0, 40)}`;
}

/**
 * Runs a job on the server, or is given the result it has kept of it. `signal` ends the waiting
 * alone: the server may still finish the job, and the same press again is then given its result.
 */
export async function askPaid(job: PaidJob, salt = '', signal?: AbortSignal): Promise<PaidAnswer> {
  return invokeTeamFunction(
    job.fn,
    {
      ...job.body,
      ...job.beside,
      jobKey: await paidJobKey(job, salt),
      expectedPrice: job.price,
      priceVersion: AI_PRICE_VERSION
    },
    isPaidAnswer,
    ...(signal ? [{ signal }] : [])
  );
}

/**
 * How a failure reads: its sentence (null: the shared one for its code), and whether the next
 * press needs another key.
 *
 * Only a failure with `refunded` says the money came back. Without it nothing was charged, or
 * the refund is still owed and the server gives it back when the same key asks again: the key
 * stays, and no word of a refund is said.
 */
export function paidFailure(
  code: string | null,
  details?: Readonly<Record<string, unknown>> | null
): { copy: TranslationKey | null; freshKey: boolean } {
  switch (code) {
    case 'MODEL_UNAVAILABLE':
    case 'MODEL_OUTPUT_REJECTED':
      if (details?.refunded !== true) return { copy: 'aiUnavailableRetry', freshKey: false };
      return {
        copy: code === 'MODEL_UNAVAILABLE' ? 'aiUnavailable' : 'aiRejected',
        freshKey: true
      };
    case 'IDEMPOTENCY_CONFLICT':
      return { copy: 'aiBusy', freshKey: false };
    case 'KEY_REUSED':
      return { copy: 'aiSpent', freshKey: true };
    default:
      return { copy: null, freshKey: false };
  }
}
