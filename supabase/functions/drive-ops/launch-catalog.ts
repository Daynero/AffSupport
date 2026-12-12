import { freezeLaunchCatalogName, launchCatalogName } from './launch-catalog-name.ts';
import { campaignNameTemplate, type LaunchNameTemplateReader } from './launch-name-templates.ts';
import {
  parseTeamRestitchDefaults,
  type TeamRestitchDefaults
} from '../../../packages/shared/dist/team/restitch.js';
import {
  parseCatalogVideoGenerationProgress,
  type CatalogInitialVideoAuthority,
  type CatalogVideoSetRef
} from './catalog-video-generation.ts';
import { launchFailure, launchRetryAfterMs } from '../_shared/launch-failures.ts';
import {
  parseLaunchConfig,
  parseLaunchRevision,
  parseLaunchSources,
  launchPreview,
  launchRevisionImpact,
  LAUNCH_POOL_WAIT_CODES,
  type LaunchRevision,
  type LaunchConfig
} from '../../../packages/shared/dist/team/launches.js';
import { isRecord } from '../_shared/validation.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import type { ServiceRpcClient } from '../_shared/credentials.ts';
import {
  createDurableProductCatalog,
  catalogIntentStore,
  type CatalogIntentStore,
  type DurableCatalogDrive
} from './catalog-durable.ts';
import type { ProductCatalogDeps } from './product-catalog.ts';
import { CatalogStepYield } from './creative-image-pool.ts';
import { TEAM_ERROR_CODES } from '../../../packages/shared/dist/team/transport.js';
export interface LaunchCatalogExecutionDeps {
  service: ServiceRpcClient;
  readNameTemplates?: LaunchNameTemplateReader;
  /**
   * 057 T115: the Launch is an R2 space's. Its variations are the space's sets: the creation waits
   * for all of them before any catalog exists (never a blank catalog waiting for its videos), and
   * the Drive sets' settling has nothing to settle. Never set for a Drive space.
   */
  spaceStorage?: boolean;
  createInitialVideoAuthority?: (identity: {
    teamId: string;
    actorId: string;
    sourceMaterialId: string;
    expectedExecutorId?: string;
    readyVideoSetId?: string;
    restitchEnabled: boolean;
    frozenRestitchDefaults?: TeamRestitchDefaults;
  }) => Promise<CatalogInitialVideoAuthority>;
  readCatalogVideoFailure?: (scope: {
    teamId: string;
    actorId: string;
    sourceMaterialId: string;
    setId: string;
  }) => Promise<import('./catalog-video-failure.ts').CatalogVideoFailureCode | null>;
  catalog: ProductCatalogDeps;
  driveFor: (credentialId: string) => Promise<DurableCatalogDrive>;
  /** Must prove current source identity before the first provider side effect. */
  proveSource: (config: LaunchConfig, sources: Record<string, unknown>) => Promise<void>;
  proveCatalog: (catalog: NonNullable<LaunchRevision['catalog']>) => Promise<void>;
}
async function call(
  service: ServiceRpcClient,
  name: string,
  params: Record<string, unknown>
): Promise<unknown> {
  const { data, error } = await service.rpc(name, params);
  if (error)
    throw new TeamFunctionError(
      TEAM_ERROR_CODES.find(c => c === error.message) ?? 'INVALID_RESPONSE'
    );
  return data;
}
/** Below the 180 s generation lease, with room for one missed beat. */
export const LAUNCH_LEASE_HEARTBEAT_MS = 60_000;
const LAUNCH_LEASE_LOST = new Set(['LEASE_MISMATCH', 'LAUNCH_BUSY', 'GROUP_RECONCILING']);
export async function executeLaunchCatalog(
  deps: LaunchCatalogExecutionDeps,
  teamId: string,
  generationId: string,
  actorId: string
): Promise<unknown> {
  const owner = crypto.randomUUID();
  const claimed = await call(deps.service, 'service_claim_launch_generation', {
    p_team: teamId,
    p_generation: generationId,
    p_actor: actorId,
    p_owner: owner
  });
  if (!isRecord(claimed)) throw new TeamFunctionError('INVALID_RESPONSE');
  if (claimed.state === 'succeeded') return claimed;
  if (
    ![1, 2, 3].includes(Number(claimed.catalogImageContractVersion)) ||
    typeof claimed.fence !== 'string' ||
    typeof claimed.advertisingUrl !== 'string' ||
    !isRecord(claimed.sources)
  )
    throw new TeamFunctionError('INVALID_RESPONSE');
  const parsed = parseLaunchConfig(claimed.config);
  if (!parsed.ok || parsed.value.method !== 'catalog') throw new TeamFunctionError('INVALID_INPUT');
  const config = parsed.value;
  const protocolVideo = config.catalog.catalogVideoProtocolVersion === 1;
  // 062: several creatives and image creatives exist only on the catalog video protocol.
  if (
    !protocolVideo &&
    ((config.creatives?.length ?? 1) > 1 || (config.creativeKind ?? 'video') !== 'video')
  )
    throw new TeamFunctionError('MULTI_CREATIVE_UNSUPPORTED', { retryable: false });
  const frozenVideo = protocolVideo
    ? await call(deps.service, 'service_read_launch_catalog_video_context', {
        p_team: teamId,
        p_generation: generationId,
        p_actor: actorId,
        p_owner: owner,
        p_fence: claimed.fence
      })
    : null;
  if (protocolVideo && (!isRecord(frozenVideo) || !isRecord(frozenVideo.requestPayload)))
    throw new TeamFunctionError('RESTITCH_SCREEN_ACCOUNTING_UNCERTAIN');
  const fence = claimed.fence;
  const authority = {
    p_team: teamId,
    p_generation: generationId,
    p_actor: actorId,
    p_owner: owner,
    p_fence: fence
  };
  let nameTemplateRead: ReturnType<LaunchNameTemplateReader> | undefined;
  const readTemplates = () =>
    (nameTemplateRead ??= deps.readNameTemplates?.(teamId, actorId, generationId));
  const publish = async () => {
    const templates = await readTemplates();
    if (
      templates?.campaign?.some(block => block.kind === 'field' && block.field === 'catalogName')
    ) {
      const name = await call(deps.service, 'service_launch_bound_catalog_name', {
        p_team: teamId,
        p_generation: generationId,
        p_actor: actorId
      });
      const sources = parseLaunchSources(claimed.sources);
      if (!sources || typeof name !== 'string' || !name)
        throw new TeamFunctionError('SOURCE_CHANGED');
      const preview = launchPreview(config, sources, name, campaignNameTemplate(templates, false));
      if (!preview.ok) throw new TeamFunctionError('INVALID_INPUT');
      await call(deps.service, 'service_bind_launch_campaign_names', {
        ...authority,
        p_catalog_name: name,
        p_campaigns: preview.value.campaigns.map(({ ordinal, name }) => ({ ordinal, name }))
      });
    }
    return call(deps.service, 'service_publish_launch_generation', {
      p_team: teamId,
      p_generation: generationId,
      p_actor: actorId,
      p_fence: fence
    });
  };
  let currentStage = 'preparing';
  const stage = async (value: string) => {
    await call(deps.service, 'service_touch_launch_generation', { ...authority, p_stage: value });
    currentStage = value;
  };
  /** Requeues every variant whose operation provably failed without output
   * (bounded in SQL). `terminal` counts the ones that may not be retried any
   * more; the set then cannot move and the generation must stop for good. */
  const settleVideoFailures = async (setId: string) => {
    try {
      const settled = await call(deps.service, 'service_retry_failed_catalog_video_variants', {
        p_set: setId,
        p_team: teamId,
        p_actor: actorId
      });
      if (!isRecord(settled) || typeof settled.parentState !== 'string') return null;
      return {
        parentState: settled.parentState,
        terminal: typeof settled.terminal === 'number' ? settled.terminal : 0
      };
    } catch {
      return null;
    }
  };
  /** A set that cannot move is not retried every few minutes: the generation
   * stops as non-retryable and the person restarts it deliberately. */
  const stopForVideoFailure = async (
    cause: import('./catalog-video-failure.ts').CatalogVideoFailureCode,
    final: boolean
  ) => {
    await call(
      deps.service,
      final ? 'service_fail_launch_catalog_video' : 'service_interrupt_launch_generation',
      {
        ...authority,
        // The recovery lane retries PROCESS_RESULT_UNCERTAIN by design.
        p_code: final && cause === 'PROCESS_RESULT_UNCERTAIN' ? 'PROCESS_FAILED' : cause
      }
    );
  };
  const waitForRegisteredVideoDependency = async () => {
    if (
      !protocolVideo ||
      !config.catalog.restitchEnabled ||
      config.catalog.videoPublication?.mode !== 'scheduled' ||
      deps.spaceStorage
    )
      return false;
    const original = await call(deps.service, 'service_read_initial_catalog_video', {
      p_team: teamId,
      p_actor: actorId,
      p_key: `launch:${generationId}:catalog`
    });
    if (!isRecord(original) || original.outcome !== 'created') return false;
    const progress = parseCatalogVideoGenerationProgress(
      original.videoGenerationObservation ?? original.videoGeneration
    );
    if (!progress) throw new TeamFunctionError('PROCESS_RESULT_UNCERTAIN');
    // 062: a catalog of several videos waits for every one of its sets, not just the first.
    const sets =
      progress.videoSets ??
      parseCatalogVideoGenerationProgress(original.videoGeneration)?.videoSets;
    if (sets && sets.length > 1) return waitForEverySet(sets);
    if (progress.state === 'ready') return false;
    let stillUnknown = progress.state === 'unknown';
    // A preparing set may hold an abandoned or confirmed-but-unrecorded video;
    // settling is idempotent and bounded in SQL.
    if (progress.state === 'preparing') {
      const settled = await settleVideoFailures(progress.videoSetId);
      if (settled?.parentState === 'ready') return false;
    }
    if (stillUnknown) {
      const settled = await settleVideoFailures(progress.videoSetId);
      if (settled && settled.parentState !== 'unknown') stillUnknown = false;
      else if (deps.readCatalogVideoFailure) {
        const cause = await deps.readCatalogVideoFailure({
          teamId,
          actorId,
          sourceMaterialId: config.materialId,
          setId: progress.videoSetId
        });
        if (cause) {
          await stopForVideoFailure(cause, Boolean(settled && settled.terminal > 0));
          return 'failed' as const;
        }
      }
    }
    await call(deps.service, 'service_wait_launch_catalog_video', authority);
    return stillUnknown ? ('failed' as const) : ('waiting' as const);
  };
  /** Every segment set read on its own: ready ones pass, preparing ones are settled, an
   * unprovable one with a known cause stops the generation. Not all ready → the SQL wait,
   * whose aggregate (worst set wins) decides between waiting and failed. */
  const waitForEverySet = async (sets: readonly CatalogVideoSetRef[]) => {
    let allReady = true;
    for (const set of sets) {
      const read = await deps.service.rpc('service_read_catalog_video_acceptance', {
        p_set: set.setId,
        p_team: teamId,
        p_actor: actorId
      });
      if (read.error || !isRecord(read.data) || typeof read.data.parentState !== 'string')
        throw new TeamFunctionError('PROCESS_RESULT_UNCERTAIN');
      let state = read.data.parentState;
      if (state === 'ready') continue;
      if (state === 'preparing' || state === 'unknown') {
        const settled = await settleVideoFailures(set.setId);
        if (settled) state = settled.parentState;
        if (state === 'unknown' && deps.readCatalogVideoFailure) {
          const cause = await deps.readCatalogVideoFailure({
            teamId,
            actorId,
            sourceMaterialId: set.sourceMaterialId,
            setId: set.setId
          });
          if (cause) {
            await stopForVideoFailure(cause, Boolean(settled && settled.terminal > 0));
            return 'failed' as const;
          }
        }
      }
      if (state !== 'ready') allReady = false;
    }
    if (allReady) return false;
    const waited = await call(deps.service, 'service_wait_launch_catalog_video', authority);
    return isRecord(waited) && waited.state === 'unknown'
      ? ('failed' as const)
      : ('waiting' as const);
  };
  // A slow catalog step (Drive upload or sharing under load) can outlast the
  // 180 s generation lease; recovery then claims the same generation and the two
  // executors fence each other out (LEASE_MISMATCH). Keep the lease alive while
  // this executor is working.
  const heartbeat = setInterval(() => {
    void call(deps.service, 'service_touch_launch_generation', {
      ...authority,
      p_stage: currentStage
    }).catch(() => undefined);
  }, LAUNCH_LEASE_HEARTBEAT_MS);
  try {
    // A verified blank catalog may precede its N outputs. Retain that exact receipt
    // and release the parent lease instead of attempting the ready-only attach.
    const pendingVideo = await waitForRegisteredVideoDependency();
    if (pendingVideo)
      return { id: generationId, state: pendingVideo === 'failed' ? 'interrupted' : 'accepted' };
    // Reconcile an already registered child before checking mutable source metadata.
    // Its immutable candidate belongs to this exact generation; no provider work is repeated.
    const restored = await call(
      deps.service,
      'service_restore_registered_launch_catalog',
      authority
    );
    if (restored === true) {
      await stage('result_committing');
      return await publish();
    }
    await stage('preparing');
    await deps.proveSource(config, claimed.sources);
    const previous = parseLaunchRevision(claimed.previousRevision);
    const sources = parseLaunchSources(claimed.sources);
    const preview = sources ? launchPreview(config, sources) : null;
    if (
      !protocolVideo &&
      !(await readTemplates())?.catalog &&
      previous?.catalog &&
      !Object.values(config.subConfig).some(
        value => Array.isArray(value) && value.includes('catalogName')
      ) &&
      preview?.ok &&
      !launchRevisionImpact(
        previous.baseline,
        preview.value,
        previous.config,
        config,
        previous.sources,
        sources ?? undefined
      ).catalogChanged
    ) {
      await deps.proveCatalog(previous.catalog);
      const reused = await call(deps.service, 'service_reuse_launch_catalog', authority);
      if (reused === true) {
        await stage('result_committing');
        return await publish();
      }
    }
    // Consume the already completed local child; this executor never starts video work.
    let restitchOperationId: string | null = null;
    let restitchMaterialId: string | null = null;
    let restitchIdentity: unknown = null;
    if (config.catalog.restitchEnabled && !protocolVideo) {
      const receipt = await call(deps.service, 'service_launch_restitch_receipt', authority);
      if (
        !isRecord(receipt) ||
        typeof receipt.operationId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(
          receipt.operationId
        ) ||
        typeof receipt.materialId !== 'string'
      )
        throw new TeamFunctionError('INVALID_RESPONSE');
      restitchOperationId = receipt.operationId;
      restitchMaterialId = receipt.materialId;
      restitchIdentity = receipt.identity;
    }
    const store = catalogIntentStore(
      deps.service,
      teamId,
      config.materialId,
      actorId,
      `launch:${generationId}:catalog`,
      { generationId, owner, fence, stage: () => currentStage }
    );
    const resourcePlanner = store.resources;
    const guarded: CatalogIntentStore = {
      ...store,
      begin: async (payload, childOwner) => {
        await stage('catalog_planning');
        return store.begin(payload, childOwner);
      },
      checkpoint: async (intent, childOwner, state, patch, operationId, result) => {
        currentStage =
          state === 'interrupted' || state === 'cleanup_pending'
            ? currentStage
            : state === 'create_started'
              ? 'catalog_creating'
              : state === 'created'
                ? 'catalog_sharing'
                : state === 'finalized' || state === 'registered'
                  ? 'catalog_registering'
                  : 'catalog_planning';
        await store.checkpoint(intent, childOwner, state, patch, operationId, result);
      },
      resources: resourcePlanner
        ? async (intent, childOwner) => {
            await stage('catalog_planning');
            return resourcePlanner(intent, childOwner);
          }
        : undefined,
      permission: async (intent, childOwner, fileId, credentialId, permissionId, state) => {
        await stage('catalog_sharing');
        await store.permission(intent, childOwner, fileId, credentialId, permissionId, state);
      }
    };
    let initialVideoAuthority: CatalogInitialVideoAuthority | undefined;
    if (protocolVideo) {
      if (!deps.createInitialVideoAuthority || !isRecord(frozenVideo))
        throw new TeamFunctionError('WRONG_STATE');
      const frozenDefaults =
        frozenVideo.settings === null ? null : parseTeamRestitchDefaults(frozenVideo.settings);
      if (frozenDefaults && !frozenDefaults.ok) throw new TeamFunctionError('RESTITCH_INVALID');
      initialVideoAuthority = await deps.createInitialVideoAuthority({
        teamId,
        actorId,
        sourceMaterialId: config.materialId,
        restitchEnabled: config.catalog.restitchEnabled,
        ...(typeof frozenVideo.readyVideoSetId === 'string'
          ? { readyVideoSetId: frozenVideo.readyVideoSetId }
          : {}),
        ...(typeof frozenVideo.executorId === 'string'
          ? { expectedExecutorId: frozenVideo.executorId }
          : {}),
        ...(frozenDefaults?.ok ? { frozenRestitchDefaults: frozenDefaults.value } : {})
      });
    }
    const catalog: ProductCatalogDeps =
      restitchOperationId && restitchMaterialId
        ? {
            ...deps.catalog,
            resolveRestitchedVideo: async input => {
              if (
                input.teamId !== teamId ||
                input.actorId !== actorId ||
                input.videoId !== config.materialId ||
                input.operationId !== restitchOperationId
              )
                throw new TeamFunctionError('INVALID_RESPONSE');
              return deps.catalog.loadVideo({
                teamId,
                videoId: restitchMaterialId!,
                actorId,
                permission: 'view'
              });
            },
            proveVideo: async (video, drive) => {
              const live = await deps.catalog.proveVideo(video, drive);
              if (video.id === restitchMaterialId) {
                if (
                  !Array.isArray(restitchIdentity) ||
                  restitchIdentity.length !== 2 ||
                  restitchIdentity[0] !== live.id ||
                  typeof restitchIdentity[1] !== 'string' ||
                  (restitchIdentity[1].startsWith('md5:')
                    ? restitchIdentity[1] !== `md5:${live.checksum?.toLowerCase()}`
                    : restitchIdentity[1] !== `version:${live.version}`)
                )
                  throw new TeamFunctionError('SOURCE_CHANGED');
              }
              return live;
            },
            link: async input => {
              const linked = await call(deps.service, 'service_link_launch_restitch_catalog', {
                ...authority,
                p_companion: input.companionId,
                p_record: input.record
              });
              if (!isRecord(linked) || typeof linked.linked !== 'boolean')
                throw new TeamFunctionError('INVALID_RESPONSE');
              if (!linked.linked) return { linked: false, reason: 'NOT_ELIGIBLE' };
              if (typeof linked.variant !== 'number' || !Number.isSafeInteger(linked.variant))
                throw new TeamFunctionError('INVALID_RESPONSE');
              return { linked: true, retired: [], variant: linked.variant };
            }
          }
        : deps.catalog;
    const catalogTemplate = (await readTemplates())?.catalog;
    // The name the result has shown since admission (20261231300000); stored here for a launch
    // of a batch, which is admitted without it.
    const frozenName = await freezeLaunchCatalogName(
      {
        service: deps.service,
        ...(deps.readNameTemplates
          ? { readNameTemplates: async () => (await readTemplates()) ?? null }
          : {})
      },
      {
        teamId,
        actorId,
        generationId,
        date: config.launchDate,
        offer: sources?.offer,
        buyer: sources?.buyer
      }
    );
    const created = await createDurableProductCatalog(
      {
        ...catalog,
        ...(catalogTemplate || frozenName?.name
          ? {
              nameForCatalog: input =>
                frozenName?.name && input.variant === frozenName.variant
                  ? frozenName.name
                  : launchCatalogName(catalogTemplate, {
                      ...input,
                      date: config.launchDate,
                      offer: sources?.offer,
                      buyer: sources?.buyer
                    })
            }
          : {}),
        ...(initialVideoAuthority ? { initialVideoAuthority } : {}),
        ...(Object.values(config.subConfig).some(
          value => Array.isArray(value) && value.includes('catalogName')
        )
          ? {
              resolveSourceLink: async (name: string) => {
                if (!sources) throw new TeamFunctionError('SOURCE_CHANGED');
                const resolved = launchPreview(config, sources, name);
                if (!resolved.ok) throw new TeamFunctionError('LAUNCH_SUB_INVALID');
                await call(deps.service, 'service_bind_launch_catalog_subs', {
                  ...authority,
                  p_name: name,
                  p_url: resolved.value.advertisingUrl,
                  p_sub_values: resolved.value.subValues
                });
                return resolved.value.advertisingUrl;
              }
            }
          : {})
      },
      guarded,
      deps.driveFor,
      protocolVideo && isRecord(frozenVideo)
        ? frozenVideo.requestPayload
        : {
            teamId,
            videoMaterialId: config.materialId,
            ...([2, 3].includes(Number(claimed.catalogImageContractVersion))
              ? { catalogImageContractVersion: claimed.catalogImageContractVersion as 2 | 3 }
              : {}),
            sourceLink: claimed.advertisingUrl,
            productCount: config.catalog.productCount,
            replacesMaterialId: null,
            restitchOperationId,
            idempotencyKey: `launch:${generationId}:catalog`,
            randomLinkVariation: true,
            ...(config.catalog.copyVideoToR2 === true ? { copyVideoToR2: true } : {}),
            // 062: a single video still takes its product-ID prefix from the Launch alias.
            ...(config.creatives
              ? {
                  creativeKind: 'video',
                  creatives: config.creatives.map(creative => ({
                    materialId: creative.materialId,
                    alias: creative.alias,
                    copies: creative.copies
                  }))
                }
              : {})
          },
      actorId
    );
    if ('outcome' in created && created.outcome === 'preparing_video') {
      if (created.state === 'unknown' && !deps.spaceStorage) {
        // Preparation already requeued what may be retried; what is still
        // unknown here either cannot be proven or has no retry left. With several
        // videos (062) each set is settled and read on its own.
        const sets = created.videoSets ?? [
          { ordinal: 0, setId: created.videoSetId, sourceMaterialId: config.materialId }
        ];
        for (const set of sets) {
          const settled = await settleVideoFailures(set.setId);
          if ((!settled || settled.parentState === 'unknown') && deps.readCatalogVideoFailure) {
            const cause = await deps.readCatalogVideoFailure({
              teamId,
              actorId,
              sourceMaterialId: set.sourceMaterialId,
              setId: set.setId
            });
            if (cause) {
              await stopForVideoFailure(cause, Boolean(settled && settled.terminal > 0));
              return { id: generationId, state: 'interrupted' };
            }
          }
        }
      }
      await call(deps.service, 'service_wait_launch_catalog_video', authority);
      return { id: generationId, state: 'accepted' };
    }
    const createdVideoPending = await waitForRegisteredVideoDependency();
    if (createdVideoPending)
      return {
        id: generationId,
        state: createdVideoPending === 'failed' ? 'interrupted' : 'accepted'
      };
    await call(deps.service, 'service_attach_launch_catalog', authority);
    await stage('result_committing');
    return await publish();
  } catch (error) {
    if (error instanceof CatalogStepYield) {
      // The step stopped between images within this invocation's CPU. Hand the lease on at
      // once and wake the recovery pass: the next invocation resumes from the checkpoints
      // instead of waiting out a 180 s lease. A lost hand-off falls back to the lease.
      await call(
        deps.service,
        error.waitingForVideoCopies
          ? 'service_wait_launch_space_video_copies'
          : 'service_yield_launch_generation',
        authority
      ).catch(() => undefined);
      return { id: generationId, state: 'running', yielded: true };
    }
    const failure = launchFailure(error);
    // A lost lease means another executor owns this generation now: stopping it
    // here would stamp the winner's generation with a stale LEASE_MISMATCH and
    // show the person "Генерацію зупинено" while it is in fact continuing.
    if (LAUNCH_LEASE_LOST.has(failure.code)) return { id: generationId, state: 'running' };
    // Production 2026-12-10: a picture pool not proven in the last two minutes stopped a Launch
    // for good after seven minutes of video. It is a wait, not a failure: the generation is
    // interrupted with the pool's code and the recovery pass takes it up again after a growing
    // pause, keeping its videos; past the bound (about 52 minutes) it stops with
    // GLOBAL_IMAGE_POOL_UNAVAILABLE. A database without the wait (before 20261231949100)
    // stops it as before.
    if (LAUNCH_POOL_WAIT_CODES.includes(failure.code)) {
      const waited = await call(deps.service, 'service_wait_launch_generation_for_images', {
        ...authority,
        p_code: failure.code
      }).catch(() => null);
      if (waited === 'waiting')
        return { id: generationId, state: 'interrupted', waiting: 'images' };
      if (waited === 'stopped')
        throw new TeamFunctionError('GLOBAL_IMAGE_POOL_UNAVAILABLE', { retryable: true });
    }
    const retryAfterMs = launchRetryAfterMs(failure);
    await call(
      deps.service,
      retryAfterMs
        ? 'service_interrupt_launch_generation_with_backoff'
        : 'service_interrupt_launch_generation',
      {
        ...authority,
        p_code: failure.code,
        ...(retryAfterMs ? { p_retry_after_ms: retryAfterMs } : {})
      }
    ).catch(() => undefined);
    throw failure;
  } finally {
    clearInterval(heartbeat);
  }
}
