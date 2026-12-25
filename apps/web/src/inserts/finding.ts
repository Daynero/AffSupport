/**
 * What the search for the old inserts of a finished video says, apart from React: the paid
 * step's answer read as labels, and the words for what went wrong. The hook that runs it is
 * `useFinding`.
 */

import { REINSERT_KINDS, type ReinsertKind, type ReinsertLabel } from '@video-compressor/shared';
import { TeamApiError } from '../api/team';
import type { TranslationKey } from '../i18n';
import { teamErrorMessageFor } from '../team/errors';

/**
 * The labels the function answered, each one asked about exactly once. The function checked them
 * already; reading them again here keeps a stale build honest.
 */
export function reinsertLabelsOf(
  answer: Readonly<Record<string, unknown>>,
  asked: readonly number[]
): ReinsertLabel[] {
  const { labels } = answer;
  if (!Array.isArray(labels)) throw new TeamApiError('INVALID_RESPONSE', false);
  const want = new Set(asked);
  const got = new Map<number, ReinsertKind>();
  for (const entry of labels as unknown[]) {
    const row = entry as { n?: unknown; kind?: unknown } | null;
    const n = row?.n;
    const kind = row?.kind;
    if (
      typeof n !== 'number' ||
      !want.has(n) ||
      got.has(n) ||
      !REINSERT_KINDS.includes(kind as ReinsertKind)
    )
      throw new TeamApiError('INVALID_RESPONSE', false);
    got.set(n, kind as ReinsertKind);
  }
  if (got.size !== want.size) throw new TeamApiError('INVALID_RESPONSE', false);
  return asked.map(n => ({ n, kind: got.get(n)! }));
}

/** The program's own words for a search that failed, by its code. */
const SCAN_ERROR_KEYS: Record<string, TranslationKey> = {
  AGENT_UPDATE_REQUIRED: 'insertsAgentUpdate',
  // Not the export's sentence (`insertsErrorDiskFull`): that one names the Export button.
  INSERTS_DISK_FULL: 'errorDiskFull'
};

/** What went wrong with the search, in the person's words. */
export function findingFailure(caught: unknown, t: (key: TranslationKey) => string): string {
  const code = caught instanceof Error ? caught.message : '';
  if (SCAN_ERROR_KEYS[code]) return t(SCAN_ERROR_KEYS[code]);
  if (/^REINSERT_[A-Z_]+$/u.test(code)) return t('reinsertErrorFind');
  return teamErrorMessageFor(caught, t);
}

/** The paid step ended without labels; its own words are already on screen. */
export class FindingStopped extends Error {}
