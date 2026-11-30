import { isLaunchUuid, isRecord } from '@video-compressor/shared';
import { requireSupabaseClient, withFreshSession } from '../lib/supabase';
import { invokeTeamFunction, throwRpc, TeamApiError } from './team';

type RowState = 'pending' | 'running' | 'ready' | 'failed' | 'canceled';
interface QuickCatalogRowReceipt {
  ordinal: number;
  catalogId: string | null;
  state: RowState;
  name: string | null;
  url: string | null;
  errorCode: string | null;
}
export interface QuickCatalogReceipt {
  id: string;
  attemptKey: string;
  canceled: boolean;
  rows: QuickCatalogRowReceipt[];
}
function isReceipt(data: unknown): data is QuickCatalogReceipt {
  return (
    isRecord(data) &&
    isLaunchUuid(data.id) &&
    isLaunchUuid(data.attemptKey) &&
    typeof data.canceled === 'boolean' &&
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
        (row.errorCode === null || typeof row.errorCode === 'string')
    )
  );
}
export const quickCatalogApi = {
  async submit(
    teamId: string,
    expectedActorId: string,
    attemptKey: string,
    rows: readonly Record<string, unknown>[]
  ) {
    const value = await invokeTeamFunction(
      'drive-ops/quick-catalogs/admit',
      { teamId, expectedActorId, attemptKey, rows },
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
