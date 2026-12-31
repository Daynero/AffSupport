import { isLaunchUuid, isRecord } from '@video-compressor/shared';
import { requireSupabaseClient, withFreshSession } from '../lib/supabase';
import { invokeTeamFunction, throwRpc, TeamApiError } from './team';
import { cachedRpc } from './space-reads';

type RowState = 'pending' | 'running' | 'ready' | 'failed' | 'canceled';
interface QuickCatalogRowReceipt {
  ordinal: number;
  catalogId: string | null;
  state: RowState;
  name: string | null;
  url: string | null;
  errorCode: string | null;
  /** Re-stitched variations ready of all, while the row still works; absent from old servers. */
  videoProgress?: { done: number; total: number } | null;
  /**
   * An R2 row's re-stitch sets still being made, for the page to hand to this computer's Soty
   * (as a Launch's `spaceSets`); absent from older servers and on settled rows.
   */
  videoSets?: QuickCatalogVideoSet[] | null;
  /**
   * What a working row is doing: 'restitching', 'copying' or 'registering'. Absent from older
   * servers; an unknown word reads as none.
   */
  stage?: unknown;
  /** Why the server stopped the row, when it was not the person (computerWait.ts reads it). */
  stoppedFor?: unknown;
  /** The computer the row waits for (computerWait.ts reads it); absent from older servers. */
  computer?: unknown;
  /**
   * `true` on a row the server stopped because that computer went silent (20261231939600):
   * `retryRow` puts it back in the queue with what was already made. Absent from older servers.
   */
  retry?: unknown;
  /**
   * `true` on a row that failed because the space had no product pictures (20270428100000): once
   * some are added, `retryRow` continues it. Absent from older servers.
   */
  retryPictures?: unknown;
}
export interface QuickCatalogVideoSet {
  setId: string;
  requestedCount: number;
  registeredCount: number;
}
function isVideoSet(value: unknown): value is QuickCatalogVideoSet {
  return (
    isRecord(value) &&
    isLaunchUuid(value.setId) &&
    Number.isSafeInteger(value.requestedCount) &&
    Number.isSafeInteger(value.registeredCount) &&
    Number(value.requestedCount) > 0 &&
    Number(value.registeredCount) >= 0
  );
}
export interface QuickCatalogReceipt {
  id: string;
  attemptKey: string;
  canceled: boolean;
  /** When the batch was admitted; absent from a server without the timer (20261229300000). */
  createdAt?: string;
  /** When its last catalog settled; null while any is still working. */
  finishedAt?: string | null;
  rows: QuickCatalogRowReceipt[];
}
function isVideoProgress(value: unknown): value is { done: number; total: number } {
  return (
    isRecord(value) &&
    Number.isSafeInteger(value.total) &&
    Number.isSafeInteger(value.done) &&
    Number(value.total) > 0 &&
    Number(value.done) >= 0 &&
    Number(value.done) <= Number(value.total)
  );
}
const isMoment = (value: unknown) =>
  typeof value === 'string' && Number.isFinite(Date.parse(value));
function isReceipt(data: unknown): data is QuickCatalogReceipt {
  return (
    isRecord(data) &&
    isLaunchUuid(data.id) &&
    isLaunchUuid(data.attemptKey) &&
    typeof data.canceled === 'boolean' &&
    (data.createdAt === undefined || isMoment(data.createdAt)) &&
    (data.finishedAt == null || isMoment(data.finishedAt)) &&
    Array.isArray(data.rows) &&
    data.rows.length <= 100 &&
    data.rows.every(
      (row, index) =>
        isRecord(row) &&
        row.ordinal === index + 1 &&
        (row.catalogId === null || isLaunchUuid(row.catalogId)) &&
        ['pending', 'running', 'ready', 'failed', 'canceled'].includes(String(row.state)) &&
        (row.name === null || typeof row.name === 'string') &&
        (row.url === null || (typeof row.url === 'string' && /^https:\/\//iu.test(row.url))) &&
        (row.errorCode === null || typeof row.errorCode === 'string') &&
        (row.videoProgress == null || isVideoProgress(row.videoProgress)) &&
        (row.videoSets == null ||
          (Array.isArray(row.videoSets) &&
            row.videoSets.length <= 400 &&
            row.videoSets.every(isVideoSet)))
    )
  );
}
export interface QuickCatalogCursor {
  createdAt: string;
  id: string;
}
export interface QuickCatalogAttemptSummary {
  id: string;
  attemptKey: string;
  createdAt: string;
  total: number;
  ready: number;
  failed: number;
  active: number;
  /** Its first ready catalogs' names, three at most; empty from a server without them. */
  names: string[];
  /** When its last catalog settled; null while working, absent from an older server. */
  finishedAt?: string | null;
}
const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
const isCursor = (value: unknown): value is QuickCatalogCursor & Record<string, unknown> =>
  isRecord(value) &&
  isLaunchUuid(value.id) &&
  typeof value.createdAt === 'string' &&
  Number.isFinite(Date.parse(value.createdAt));
function isAttemptPage(data: unknown): data is {
  items: (Omit<QuickCatalogAttemptSummary, 'names'> & { names?: string[] })[];
  next: QuickCatalogCursor | null;
} {
  return (
    isRecord(data) &&
    Array.isArray(data.items) &&
    data.items.length <= 100 &&
    data.items.every(
      item =>
        isCursor(item) &&
        isLaunchUuid(item.attemptKey) &&
        ['total', 'ready', 'failed', 'active'].every(key => count(item[key])) &&
        (item.finishedAt == null || isMoment(item.finishedAt)) &&
        (item.names === undefined ||
          (Array.isArray(item.names) &&
            item.names.length <= 3 &&
            item.names.every(name => typeof name === 'string')))
    ) &&
    (data.next === null || isCursor(data.next))
  );
}
export const quickCatalogApi = {
  async submit(
    teamId: string,
    expectedActorId: string,
    attemptKey: string,
    rows: readonly Record<string, unknown>[],
    /** The member's own catalog name template (1.8.2); the space's when absent. */
    catalogNameTemplate?: readonly unknown[] | null,
    /** The person's own day, for a name that carries the date; the server's when absent. */
    nameDate?: string
  ) {
    const value = await invokeTeamFunction(
      'drive-ops/quick-catalogs/admit',
      {
        teamId,
        expectedActorId,
        attemptKey,
        rows,
        ...(catalogNameTemplate ? { catalogNameTemplate } : {}),
        ...(nameDate ? { nameDate } : {})
      },
      isReceipt
    );
    if (value.attemptKey !== attemptKey) throw new TeamApiError('INVALID_RESPONSE', false);
    return value;
  },
  async cancel(teamId: string, actorId: string, attemptKey: string) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('cancel_quick_catalog_attempt', {
        p_team: teamId,
        p_expected_actor: actorId,
        p_attempt_key: attemptKey
      })
    );
    throwRpc(error);
    if (!isReceipt(data) || data.attemptKey !== attemptKey || !data.canceled)
      throw new TeamApiError('INVALID_RESPONSE', false);
    return data;
  },
  /**
   * «Скасувати»: what is not ready stops, ready catalogs stay in the batch. With nothing ready the
   * whole attempt is canceled, one that is not admitted yet too.
   */
  async cancelUnfinished(teamId: string, actorId: string, attemptKey: string) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('cancel_quick_catalog_unfinished', {
        p_team: teamId,
        p_expected_actor: actorId,
        p_attempt_key: attemptKey
      })
    );
    throwRpc(error);
    if (!isReceipt(data) || data.attemptKey !== attemptKey)
      throw new TeamApiError('INVALID_RESPONSE', false);
    return data;
  },
  /** One row out of an attempt (US2.6): it is canceled, and whatever it made is cleaned up. */
  async cancelRow(teamId: string, actorId: string, attemptKey: string, ordinal: number) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('cancel_quick_catalog_row', {
        p_team: teamId,
        p_attempt_key: attemptKey,
        p_ordinal: ordinal,
        p_expected_actor: actorId
      })
    );
    throwRpc(error);
    if (!isReceipt(data) || data.attemptKey !== attemptKey)
      throw new TeamApiError('INVALID_RESPONSE', false);
    return data;
  },
  /** A row stopped for a silent computer goes back in the queue, with what it had made. */
  async retryRow(teamId: string, actorId: string, attemptKey: string, ordinal: number) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('retry_quick_catalog_row', {
        p_team: teamId,
        p_attempt_key: attemptKey,
        p_ordinal: ordinal,
        p_expected_actor: actorId
      })
    );
    throwRpc(error);
    if (!isReceipt(data) || data.attemptKey !== attemptKey)
      throw new TeamApiError('INVALID_RESPONSE', false);
    return data;
  },
  /** The current user's quick catalog attempts, newest first (US1.9). */
  async list(teamId: string, before: QuickCatalogCursor | null = null, limit = 10) {
    const args = {
      p_team: teamId,
      p_limit: limit,
      p_before: before?.createdAt ?? null,
      p_before_id: before?.id ?? null
    };
    // Polled while a batch is created: only callers asking together share an answer.
    const data = await cachedRpc(
      teamId,
      'list_quick_catalog_attempts',
      args,
      ['catalogs', 'launches'],
      0
    );
    if (!isAttemptPage(data)) throw new TeamApiError('INVALID_RESPONSE', false);
    return {
      items: data.items.map(item => ({ ...item, names: item.names ?? [] })),
      next: data.next
    };
  },
  async read(teamId: string, attemptKey: string) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('get_quick_catalog_attempt', {
        p_team: teamId,
        p_attempt_key: attemptKey
      })
    );
    throwRpc(error);
    if (data === null) return null;
    if (!isReceipt(data) || data.attemptKey !== attemptKey)
      throw new TeamApiError('INVALID_RESPONSE', false);
    return data;
  }
};
