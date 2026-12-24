import { attachCatalogForeground, catalogForegroundScope } from './catalog-video-foreground-client';
import type { CatalogForegroundExecutor } from './catalog-video-foreground';
import {
  isRecord,
  isLaunchNameTemplate,
  CAMPAIGN_NAME_FIELDS,
  CATALOG_NAME_FIELDS,
  type CampaignNameField,
  type CatalogNameField,
  type LaunchNameBlock,
  parseLaunchDetail,
  parseLaunchSummary,
  parseLaunchSources,
  parseLaunchDraft,
  parseLaunchSubConfig,
  type LaunchDetail,
  type LaunchDraft,
  type LaunchSourceSnapshot,
  type LaunchCarriedOverrides,
  type LaunchOverrides,
  parseTeamAccount,
  parseTeamRestitchDefaults,
  parseRestitchDrawResult,
  LAUNCH_GENERATION_STATES,
  TEAM_ERROR_CODES
} from '@video-compressor/shared';
import { withCardCreatives, type LaunchCardSummary } from './launch-card-creatives';
import {
  isCatalogCreatedVideoProgress,
  type CatalogCreatedVideoProgress
} from './catalog-video-creation';
import { privateCacheActor } from '../team/private-cache-scope';
import { personalCatalogTemplateFor } from '../team/product-catalog/catalogPreferences';
import { requireSupabaseClient, withFreshSession } from '../lib/supabase';
import type { Json } from '../lib/database.types';
import { TeamApiError, invokeTeamFunction, throwRpc } from './team';
import { cachedRpc } from './space-reads';
import { profileValues } from '../team/launches/profileValues';
function isJson(value: unknown): value is Json {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value)) ||
    (Array.isArray(value) && value.every(isJson)) ||
    (isRecord(value) && Object.values(value).every(v => v === undefined || isJson(v)))
  );
}
function wire(value: unknown): Json {
  if (!isJson(value)) throw new TeamApiError('INVALID_INPUT', false);
  return value;
}
function mutation(value: unknown): { id: string; version: string } {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.version !== 'string')
    throw new TeamApiError('INVALID_RESPONSE', false);
  return { id: value.id, version: value.version };
}
/**
 * A build on next for half an hour (2026-11-21, 8d862c8c) turned restitch on by writing a
 * variation count into a draft whose catalog had no video protocol yet. The count means
 * nothing without its protocol, and the strict parse refused the whole draft: «the server
 * answered unexpectedly» on every open, for good. Such a count is dropped on read; the next
 * save writes the catalog whole again.
 */
export function withoutBareVariationCount(data: unknown): unknown {
  if (!isRecord(data) || !isRecord(data.draft) || !isRecord(data.draft.catalog)) return data;
  const catalog = data.draft.catalog;
  if (
    catalog.catalogVideoProtocolVersion !== undefined ||
    catalog.videoVariationCount === undefined
  )
    return data;
  const rest = { ...catalog };
  delete rest.videoVariationCount;
  return { ...data, draft: { ...data.draft, catalog: rest } };
}

function cancelReceipt(data: unknown) {
  if (!isRecord(data) || typeof data.state !== 'string')
    throw new TeamApiError('INVALID_RESPONSE', false);
  const detail = data.detail === undefined ? undefined : parseLaunchDetail(data.detail);
  if (data.detail !== undefined && !detail) throw new TeamApiError('INVALID_RESPONSE', false);
  return {
    ...data,
    id: typeof data.id === 'string' ? data.id : undefined,
    state: data.state,
    detail: detail ?? undefined
  };
}
export interface LaunchDictionaryItem {
  id: string;
  value: string;
  updatedAt: string;
}
function dictionary(value: unknown): LaunchDictionaryItem[] {
  if (!Array.isArray(value)) throw new TeamApiError('INVALID_RESPONSE', false);
  return value.map(row => {
    if (
      !isRecord(row) ||
      typeof row.id !== 'string' ||
      typeof row.value !== 'string' ||
      typeof row.updatedAt !== 'string'
    )
      throw new TeamApiError('INVALID_RESPONSE', false);
    return { id: row.id, value: row.value, updatedAt: row.updatedAt };
  });
}
function restitchPreparation(value: unknown) {
  if (
    !isRecord(value) ||
    typeof value.processKey !== 'string' ||
    (value.operationId !== null && typeof value.operationId !== 'string')
  )
    throw new TeamApiError('INVALID_RESPONSE', false);
  const defaults = parseTeamRestitchDefaults(value.defaults);
  const draw = parseRestitchDrawResult(value.draw);
  if (!defaults.ok || !draw.ok) throw new TeamApiError('INVALID_RESPONSE', false);
  return {
    defaults: defaults.value,
    draw: draw.value,
    processKey: value.processKey,
    operationId: value.operationId
  };
}
export const launchApi = {
  async retryGeneration(teamId: string, generationId: string, key: string) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('retry_launch_generation', {
        p_team: teamId,
        p_generation: generationId,
        p_key: key
      })
    );
    throwRpc(error);
    if (!isRecord(data) || data.generationId !== generationId || data.state !== 'accepted')
      throw new TeamApiError('INVALID_RESPONSE', false);
    return data;
  },
  async pauseRestitch(
    teamId: string,
    generationId: string,
    code: 'AGENT_REQUIRED' | 'AGENT_UPDATE_REQUIRED'
  ) {
    const { error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('pause_launch_restitch', {
        p_team: teamId,
        p_generation: generationId,
        p_code: code
      })
    );
    throwRpc(error);
  },
  async restitchReuse(teamId: string, generationId: string) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('get_launch_restitch_reuse', {
        p_team: teamId,
        p_generation: generationId
      })
    );
    throwRpc(error);
    if (data === null) return null;
    if (
      !isRecord(data) ||
      typeof data.operationId !== 'string' ||
      typeof data.materialId !== 'string'
    )
      throw new TeamApiError('INVALID_RESPONSE', false);
    return { operationId: data.operationId, materialId: data.materialId };
  },
  async prepareRestitch(teamId: string, generationId: string, exclude: readonly string[] = []) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('prepare_launch_restitch', {
        p_team: teamId,
        p_generation: generationId,
        p_exclude: [...exclude]
      })
    );
    throwRpc(error);
    if (isRecord(data) && 'errorCode' in data) {
      const code = TEAM_ERROR_CODES.find(value => value === data.errorCode);
      throw new TeamApiError(code ?? 'INVALID_RESPONSE', false);
    }
    return restitchPreparation(data);
  },
  async restitchPreparation(teamId: string, generationId: string) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('get_launch_restitch_preparation', {
        p_team: teamId,
        p_generation: generationId
      })
    );
    throwRpc(error);
    return data === null ? null : restitchPreparation(data);
  },
  async bindRestitch(teamId: string, generationId: string, operationId: string) {
    const { error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('bind_launch_restitch', {
        p_team: teamId,
        p_generation: generationId,
        p_operation: operationId
      })
    );
    throwRpc(error);
  },
  async settleRestitch(teamId: string, generationId: string) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('settle_launch_restitch', {
        p_team: teamId,
        p_generation: generationId
      })
    );
    throwRpc(error);
    if (typeof data !== 'boolean') throw new TeamApiError('INVALID_RESPONSE', false);
    return data;
  },
  async retryRestitch(teamId: string, generationId: string, key: string) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('retry_launch_restitch', {
        p_team: teamId,
        p_generation: generationId,
        p_key: key
      })
    );
    throwRpc(error);
    if (
      !isRecord(data) ||
      data.generationId !== generationId ||
      typeof data.processKey !== 'string'
    )
      throw new TeamApiError('INVALID_RESPONSE', false);
    return data;
  },
  async accounts(teamId: string) {
    // The same answer the Accounts section reads (`teamApi.listAccounts`), so one request serves both.
    const data = await cachedRpc(teamId, 'list_team_accounts', { p_team: teamId }, ['accounts']);
    if (!Array.isArray(data)) throw new TeamApiError('INVALID_RESPONSE', false);
    return data.map(row => {
      const account = parseTeamAccount(row);
      if (!account) throw new TeamApiError('INVALID_RESPONSE', false);
      return account;
    });
  },
  async selection(teamId: string, draft: LaunchDraft) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('resolve_launch_selection', {
        p_team: teamId,
        p_config: wire({
          agentRowId: draft.agentRowId,
          offerId: draft.offerId,
          buyerId: draft.buyerId,
          materialId: draft.materialId,
          method: draft.method,
          catalog: {
            restitchEnabled: draft.catalog?.restitchEnabled ?? false,
            ...(draft.catalog?.restitchEnabled && draft.catalog.restitchTail === 'video'
              ? { restitchTail: 'video' as const }
              : {})
          },
          // 062: every creative is a source, resolved in list order.
          ...(draft.method === 'catalog' && draft.creatives?.length
            ? {
                creativeKind: draft.creativeKind,
                creatives: draft.creatives.map(creative => ({ materialId: creative.materialId }))
              }
            : {})
        })
      })
    );
    throwRpc(error);
    const source = parseLaunchSources(data);
    if (!source) throw new TeamApiError('INVALID_RESPONSE', false);
    return source;
  },
  async refreshSources(teamId: string, draft: LaunchDraft) {
    const value = await invokeTeamFunction(
      'drive-ops/launches/sources/refresh',
      {
        teamId,
        config: wire({
          agentRowId: draft.agentRowId,
          offerId: draft.offerId,
          buyerId: draft.buyerId,
          materialId: draft.materialId,
          method: draft.method,
          catalog: {
            restitchEnabled: draft.catalog?.restitchEnabled ?? false,
            ...(draft.catalog?.restitchEnabled && draft.catalog.restitchTail === 'video'
              ? { restitchTail: 'video' as const }
              : {})
          },
          // 062: every creative is a source, resolved in list order.
          ...(draft.method === 'catalog' && draft.creatives?.length
            ? {
                creativeKind: draft.creativeKind,
                creatives: draft.creatives.map(creative => ({ materialId: creative.materialId }))
              }
            : {})
        })
      },
      (v: unknown): v is LaunchSourceSnapshot => parseLaunchSources(v) !== null
    );
    const source = parseLaunchSources(value);
    if (!source) throw new TeamApiError('INVALID_RESPONSE', false);
    return source;
  },
  async list(
    teamId: string,
    filter: Record<string, Json> = {},
    limit = 50
  ): Promise<{
    items: LaunchCardSummary[];
    nextCursor: { id: string; date: string | null; createdAt?: string } | null;
  }> {
    // Polled while a launch runs: only callers asking together share an answer.
    const data = await cachedRpc(
      teamId,
      'list_launches',
      { p_team: teamId, p_filter: filter, p_limit: limit },
      ['launches'],
      0
    );
    if (!isRecord(data) || !Array.isArray(data.items))
      throw new TeamApiError('INVALID_RESPONSE', false);
    const items = data.items.map(raw => {
      const summary = parseLaunchSummary(raw);
      return summary && withCardCreatives(summary, raw);
    });
    if (items.some(x => !x)) throw new TeamApiError('INVALID_RESPONSE', false);
    let nextCursor: { id: string; date: string | null; createdAt?: string } | null = null;
    if (data.nextCursor !== null) {
      const c = data.nextCursor;
      if (
        !isRecord(c) ||
        typeof c.id !== 'string' ||
        (c.date !== null && typeof c.date !== 'string')
      )
        throw new TeamApiError('INVALID_RESPONSE', false);
      if (
        c.createdAt !== undefined &&
        (typeof c.createdAt !== 'string' || !Number.isFinite(Date.parse(c.createdAt)))
      )
        throw new TeamApiError('INVALID_RESPONSE', false);
      nextCursor = {
        id: c.id,
        date: c.date,
        ...(typeof c.createdAt === 'string' ? { createdAt: c.createdAt } : {})
      };
    }
    return { items: items.filter((x): x is LaunchCardSummary => x !== null), nextCursor };
  },
  async detail(
    teamId: string,
    id: string,
    revisionId: string | null = null,
    signal?: AbortSignal
  ): Promise<LaunchDetail> {
    const current = catalogForegroundScope(signal);
    const { data, error } = await withFreshSession(() => {
      const query = requireSupabaseClient().rpc('get_launch', {
        p_team: teamId,
        p_launch: id,
        p_revision: revisionId
      });
      return signal ? query.abortSignal(signal) : query;
    });
    throwRpc(error);
    const parsed = parseLaunchDetail(withoutBareVariationCount(data));
    if (!parsed) throw new TeamApiError('INVALID_RESPONSE', false);
    // The computer a re-stitch waits for, read as sent (computerWait.ts).
    if (parsed.generation && isRecord(data) && isRecord(data.generation)) {
      const { computer, stoppedFor } = data.generation;
      Object.assign(parsed.generation, { computer, stoppedFor });
    }
    // The server read is the truth. A local agent that is down, restarting or
    // still refusing the set (the server hands a dead predecessor's variant over
    // only after its silence) must not turn this read into «Статус не
    // підтверджено» with «Повторити» (1.4.3 QA, 11 × 409 after an agent restart).
    await attachCatalogForeground(teamId, parsed.generation?.videoGeneration, current, signal);
    return parsed;
  },
  async save(input: {
    teamId: string;
    id: string | null;
    version: string | null;
    requestKey: string;
    config: LaunchDraft;
    sources: LaunchSourceSnapshot | null;
  }) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('save_launch_draft', {
        p_team: input.teamId,
        p_launch: input.id,
        p_expected_version: input.version,
        p_request_key: input.requestKey,
        p_config: wire(input.config),
        p_expected_sources: input.sources === null ? null : wire(input.sources)
      })
    );
    throwRpc(error);
    return mutation(data);
  },
  async sources(teamId: string, id: string) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('get_launch_sources', { p_team: teamId, p_launch: id })
    );
    throwRpc(error);
    const source = parseLaunchSources(data);
    if (!source) throw new TeamApiError('INVALID_RESPONSE', false);
    return source;
  },
  async dictionaries(teamId: string) {
    const data = await cachedRpc(teamId, 'list_launch_dictionaries', { p_team: teamId }, [
      'launches'
    ]);
    if (!isRecord(data)) throw new TeamApiError('INVALID_RESPONSE', false);
    return { offers: dictionary(data.offers), buyers: dictionary(data.buyers) };
  },
  async editDictionary(
    teamId: string,
    kind: 'offers' | 'buyers',
    row: LaunchDictionaryItem,
    operation: 'rename' | 'archive' | 'restore',
    value: string,
    key: string
  ) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('edit_launch_dictionary', {
        p_team: teamId,
        p_kind: kind,
        p_id: row.id,
        p_expected_updated_at: row.updatedAt,
        p_operation: operation,
        p_value: value,
        p_request_key: key
      })
    );
    throwRpc(error);
    const result = dictionary([data])[0];
    if (!result) throw new TeamApiError('INVALID_RESPONSE', false);
    return result;
  },
  async createDictionary(teamId: string, kind: 'offers' | 'buyers', value: string, key: string) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('create_launch_dictionary', {
        p_team: teamId,
        p_kind: kind,
        p_value: value,
        p_request_key: key
      })
    );
    throwRpc(error);
    return dictionary([data])[0];
  },
  async nameTemplates(teamId: string) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('get_launch_name_templates', { p_team: teamId })
    );
    throwRpc(error);
    if (data === null) return null;
    if (
      !isRecord(data) ||
      typeof data.version !== 'string' ||
      (data.campaign !== null && !isLaunchNameTemplate(data.campaign, CAMPAIGN_NAME_FIELDS)) ||
      (data.catalog !== null && !isLaunchNameTemplate(data.catalog, CATALOG_NAME_FIELDS))
    )
      throw new TeamApiError('INVALID_RESPONSE', false);
    return { campaign: data.campaign, catalog: data.catalog, version: data.version };
  },
  async setNameTemplates(
    teamId: string,
    version: string | null,
    key: string,
    templates: {
      campaign: LaunchNameBlock<CampaignNameField>[] | null;
      catalog: LaunchNameBlock<CatalogNameField>[] | null;
    }
  ) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('set_launch_name_templates', {
        p_team: teamId,
        p_expected_version: version,
        p_key: key,
        p_campaign: wire(templates.campaign),
        p_catalog: wire(templates.catalog)
      })
    );
    throwRpc(error);
    if (!isRecord(data) || typeof data.version !== 'string')
      throw new TeamApiError('INVALID_RESPONSE', false);
    return { version: data.version };
  },
  async defaults(teamId: string, offerId?: string) {
    const data = await (offerId
      ? cachedRpc(teamId, 'get_launch_offer_defaults', { p_team: teamId, p_offer: offerId }, [
          'launches'
        ])
      : cachedRpc(teamId, 'get_launch_defaults', { p_team: teamId }, ['launches']));
    if (data === null) return null;
    if (!isRecord(data) || typeof data.version !== 'string')
      throw new TeamApiError('INVALID_RESPONSE', false);
    const config = parseLaunchDraft(data.config);
    const subConfig = parseLaunchSubConfig(data.subConfig);
    if (!config || !subConfig) throw new TeamApiError('INVALID_RESPONSE', false);
    // A link an older profile kept is not read (owner, 2026-12-07).
    delete config.originalUrl;
    return { config, subConfig, version: data.version };
  },
  async setDefaults(
    teamId: string,
    version: string | null,
    key: string,
    config: LaunchDraft,
    offerId?: string
  ) {
    const { subConfig, ...allowed } = profileValues(config);
    const args = {
      p_team: teamId,
      p_expected_version: version,
      p_key: key,
      p_config: wire(allowed),
      p_sub_config: wire(subConfig)
    };
    const { data, error } = await withFreshSession(() =>
      offerId
        ? requireSupabaseClient().rpc('set_launch_offer_defaults', { ...args, p_offer: offerId })
        : requireSupabaseClient().rpc('set_launch_defaults', args)
    );
    throwRpc(error);
    if (!isRecord(data) || typeof data.version !== 'string')
      throw new TeamApiError('INVALID_RESPONSE', false);
    return { version: data.version };
  },
  async cancelRequest(teamId: string, id: string, requestKey: string, cancelKey: string) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('cancel_launch_request', {
        p_team: teamId,
        p_launch: id,
        p_key: requestKey,
        p_cancel_key: cancelKey
      })
    );
    throwRpc(error);
    return cancelReceipt(data);
  },
  async generate(
    teamId: string,
    id: string,
    version: string,
    key: string,
    expectedExecutorId?: string,
    foregroundExecutor?: CatalogForegroundExecutor,
    /** 057 T119: an R2 space's page hands its variations to the member's open Soty itself. */
    options?: { spaceForeground?: boolean; carryOverrides?: LaunchCarriedOverrides },
    signal?: AbortSignal
  ) {
    return invokeTeamFunction(
      'drive-ops/launches/generate',
      {
        teamId,
        launchId: id,
        expectedVersion: version,
        requestKey: key,
        ...(foregroundExecutor
          ? { foregroundExecutor }
          : expectedExecutorId
            ? { expectedExecutorId }
            : {}),
        ...(options?.spaceForeground ? { spaceForeground: true } : {}),
        // The result edits the person kept in «Update launch»; the new result is written with them.
        ...(options?.carryOverrides ? { carryOverrides: options.carryOverrides } : {}),
        // The member's own catalog name template, when they keep one (1.8.2).
        ...personalCatalogTemplateFor(privateCacheActor(), teamId)
      },
      (v: unknown): v is { id: string; state: string } =>
        isRecord(v) && typeof v.id === 'string' && typeof v.state === 'string',
      { signal, recoverRejectedSession: true }
    );
  },
  async cancel(teamId: string, id: string, generationId: string, key: string) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('cancel_launch_generation', {
        p_team: teamId,
        p_launch: id,
        p_generation: generationId,
        p_request_key: key
      })
    );
    throwRpc(error);
    return cancelReceipt(data);
  },
  async cancelCatalogVideoGeneration(
    teamId: string,
    generationId: string,
    requestId: string
  ): Promise<CatalogCreatedVideoProgress> {
    const result = await invokeTeamFunction(
      'drive-ops/launches/catalog-video/cancel',
      { teamId, generationId, requestId, expectedActorId: privateCacheActor() },
      (value: unknown): value is Record<string, unknown> =>
        isRecord(value) &&
        isCatalogCreatedVideoProgress(value.videoGenerationObservation ?? value.videoGeneration)
    );
    return (result.videoGenerationObservation ??
      result.videoGeneration) as CatalogCreatedVideoProgress;
  },
  async overrides(
    teamId: string,
    id: string,
    baselineId: string,
    version: string,
    key: string,
    overrides: LaunchOverrides
  ) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('save_launch_overrides', {
        p_team: teamId,
        p_launch: id,
        p_baseline: baselineId,
        p_expected_version: version,
        p_request_key: key,
        p_overrides: wire(overrides)
      })
    );
    throwRpc(error);
    return mutation(data);
  },
  async history(teamId: string, id: string) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('list_launch_revisions', { p_team: teamId, p_launch: id })
    );
    throwRpc(error);
    if (!Array.isArray(data)) throw new TeamApiError('INVALID_RESPONSE', false);
    return data.map(r => {
      if (
        !isRecord(r) ||
        typeof r.id !== 'string' ||
        typeof r.revisionNo !== 'number' ||
        !Number.isSafeInteger(r.revisionNo) ||
        r.revisionNo < 1 ||
        typeof r.createdAt !== 'string' ||
        !Number.isFinite(new Date(r.createdAt).getTime()) ||
        (r.kind !== 'manual' && r.kind !== 'generated')
      )
        throw new TeamApiError('INVALID_RESPONSE', false);
      const state =
        r.state === null ? null : LAUNCH_GENERATION_STATES.find(state => state === r.state);
      if (state === undefined) throw new TeamApiError('INVALID_RESPONSE', false);
      return {
        id: r.id,
        revisionNo: r.revisionNo,
        createdAt: r.createdAt,
        kind: r.kind as 'manual' | 'generated',
        state
      };
    });
  },
  /** Keeps the saved draft in the history before a restore writes over it. */
  async keepDraft(teamId: string, id: string, notes: boolean) {
    const { error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('keep_launch_draft', {
        p_team: teamId,
        p_launch: id,
        p_notes: notes
      })
    );
    throwRpc(error);
  },
  async draftSnapshots(teamId: string, id: string) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('list_launch_draft_snapshots', { p_team: teamId, p_launch: id })
    );
    throwRpc(error);
    if (!Array.isArray(data)) throw new TeamApiError('INVALID_RESPONSE', false);
    // One copy that cannot be read must not close the whole history.
    return data.flatMap(r => {
      const config = isRecord(r) ? parseLaunchDraft(r.config) : null;
      if (
        !isRecord(r) ||
        !config ||
        typeof r.id !== 'string' ||
        typeof r.createdAt !== 'string' ||
        !Number.isFinite(new Date(r.createdAt).getTime())
      )
        return [];
      return [{ id: r.id, createdAt: r.createdAt, kind: 'draft' as const, config }];
    });
  },
  async saveWorkingCopy(input: {
    teamId: string;
    id: string;
    version: string;
    requestKey: string;
    config: LaunchDraft | null;
    sources: LaunchSourceSnapshot | null;
    baselineId: string | null;
    overrides: LaunchOverrides | null;
  }) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('save_launch_working_copy', {
        p_team: input.teamId,
        p_launch: input.id,
        p_expected_version: input.version,
        p_request_key: input.requestKey,
        p_config: wire(input.config),
        p_expected_sources: wire(input.sources),
        p_baseline: input.baselineId,
        p_overrides: wire(input.overrides)
      })
    );
    throwRpc(error);
    return mutation(data);
  },
  async metadata(
    teamId: string,
    id: string,
    version: string,
    key: string,
    status: 'todo' | 'in_progress' | 'done',
    assigneeId: string | null
  ) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('update_launch_metadata', {
        p_team: teamId,
        p_launch: id,
        p_expected_version: version,
        p_request_key: key,
        p_status: status,
        p_assignee: assigneeId
      })
    );
    throwRpc(error);
    return mutation(data);
  },
  /**
   * Whether anyone but this person saved the launch's settings after `afterVersion`; null when
   * the server cannot say (an older backend). Only used to word a merge, never to block a save.
   */
  async draftOtherWriters(teamId: string, id: string, afterVersion: string) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('get_launch_draft_other_writers', {
        p_team: teamId,
        p_launch: id,
        p_after_version: afterVersion
      })
    );
    if (error) return null;
    return typeof data === 'object' && data !== null && 'others' in data
      ? (data as { others: unknown }).others === true
      : null;
  },
  async copy(
    teamId: string,
    id: string,
    version: string,
    key: string,
    timezone: string,
    revisionId: string | null = null
  ) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('copy_launch', {
        p_team: teamId,
        p_source: id,
        p_revision: revisionId,
        p_expected_version: version,
        p_key: key,
        p_timezone: timezone
      })
    );
    throwRpc(error);
    const copied = mutation(data);
    return copied;
  },
  async archiveWarning(teamId: string, id: string) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('get_launch_archive_warning', { p_team: teamId, p_launch: id })
    );
    throwRpc(error);
    if (
      !isRecord(data) ||
      typeof data.hasCatalog !== 'boolean' ||
      typeof data.hasRestitch !== 'boolean' ||
      typeof data.suppressed !== 'boolean'
    )
      throw new TeamApiError('INVALID_RESPONSE', false);
    return {
      hasCatalog: data.hasCatalog,
      hasRestitch: data.hasRestitch,
      suppressed: data.suppressed
    };
  },
  async archive(teamId: string, id: string, version: string, key: string, suppress: boolean) {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('archive_launch', {
        p_team: teamId,
        p_launch: id,
        p_expected_version: version,
        p_key: key,
        p_suppress: suppress
      })
    );
    throwRpc(error);
    return mutation(data);
  }
};
