import { isCatalogVideoFunctionOrigin } from '../_shared/restitch-native.ts';
import { sampleCatalogVideoDuration } from './catalog-video-duration.ts';
import {
  AGENT_INTAKE_MAX_BYTES,
  RANGE_REQUEST_MAX_BYTES
} from '../../../packages/shared/dist/team/contract.js';
import type { TeamRestitchDefaults } from '../../../packages/shared/dist/team/restitch.js';
import { restitchEndKind } from '../../../packages/shared/dist/team/restitch.js';
import type { TailDraw } from '../space-storage/tail.ts';
import type { ServiceRpcClient } from '../_shared/credentials.ts';
import { catalogVideoTransferTicket } from './catalog-video-transfer-ticket.ts';
import { recoveryTokenHash } from '../team-recovery/digest.ts';
import { isRecord } from '../_shared/validation.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import { catalogVideoNativeStore } from './catalog-video-native-store.ts';
interface Child {
  index: number;
  requestId: string;
  operationId: string | null;
}
/** Reissues only the original admitted process grants; it never calls process/start.
 * The reservation is durable and bounded, including lost issue acknowledgements. */
export function catalogVideoProcessGrants(
  service: ServiceRpcClient,
  original: {
    setId: string;
    nativeInstanceId: string;
    claimHash: string;
    protocolVersion: 1;
  },
  options: {
    functionBase: string;
    secret: string;
    prepareAlias?: (
      context: Awaited<ReturnType<ReturnType<typeof catalogVideoNativeStore>['processContext']>>,
      child: Child
    ) => Promise<{ rootOperationId: string; selectionProtocol: 1; defaults: TeamRestitchDefaults }>;
    /** 086: the video tail's candidates; only asked when the settings end with a video. */
    drawTail?: (context: { teamId: string; actorId: string }) => Promise<TailDraw | null>;
  }
) {
  const native = { ...original },
    base = new URL(options.functionBase);
  if (
    !isCatalogVideoFunctionOrigin(base.origin) ||
    base.pathname.replace(/\/$/u, '') !== '/functions/v1' ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  )
    throw new TeamFunctionError('INVALID_INPUT');
  const store = catalogVideoNativeStore(service, native);
  return async (child: Child) => {
    const context = await store.processContext(child);
    if (!context.settings.configured || context.sourceSizeBytes > AGENT_INTAKE_MAX_BYTES)
      throw new TeamFunctionError(
        context.sourceSizeBytes > AGENT_INTAKE_MAX_BYTES ? 'TOO_LARGE' : 'RESTITCH_INVALID'
      );
    // Drive-pool jobs must bind their own protected selection path. The legacy
    // local library must never be substituted for an unsupported pool capability.
    if (
      context.settings.sourceMode === 'drive' &&
      context.settings.operation !== 'unstitch' &&
      !options.prepareAlias
    )
      throw new TeamFunctionError('AGENT_UPDATE_REQUIRED');
    const scope = {
      p_set: native.setId,
      p_hash: native.claimHash,
      p_native: native.nativeInstanceId,
      p_protocol: 1,
      p_index: child.index,
      p_request: child.requestId,
      p_operation: child.operationId
    };
    const reservation = await service.rpc('service_reserve_catalog_video_grants', scope);
    const round = reservation.data;
    if (
      reservation.error ||
      !isRecord(round) ||
      typeof round.sourceTicketId !== 'string' ||
      typeof round.finalizeTicketId !== 'string' ||
      typeof round.expiresAt !== 'string' ||
      !Number.isFinite(Date.parse(round.expiresAt)) ||
      typeof round.acquisition !== 'number'
    )
      throw new TeamFunctionError('PROCESS_RESULT_UNCERTAIN');
    let alias: Awaited<ReturnType<NonNullable<typeof options.prepareAlias>>> | null = null;
    if (context.settings.sourceMode === 'drive' && context.settings.operation !== 'unstitch')
      try {
        alias = await options.prepareAlias!(context, child);
      } catch (cause) {
        // The set froze its video and its pictures when it was admitted, so a refusal for a
        // changed source can never pass on a later try. Nothing has been processed yet: close
        // the variant with that cause, so the launch stops and names it instead of holding a
        // process nobody will finish. An agent that closes it itself gets the same terminal
        // answer; a close that is refused leaves things exactly as they were.
        if (cause instanceof TeamFunctionError && cause.code === 'SOURCE_CHANGED')
          await store.complete(child, 'failed', 'SOURCE_CHANGED').catch(() => undefined);
        throw cause;
      }
    if (alias && (alias.rootOperationId !== child.operationId || alias.selectionProtocol !== 1))
      throw new TeamFunctionError('INVALID_RESPONSE');
    const sourceTicket = await catalogVideoTransferTicket(
      options.secret,
      round.sourceTicketId,
      'process_input'
    );
    const finalizeTicket = await catalogVideoTransferTicket(
      options.secret,
      round.finalizeTicketId,
      'finalize'
    );
    const defaults =
      alias?.defaults ??
      (await sampleCatalogVideoDuration(context.settings, {
        setId: native.setId,
        requestId: child.requestId,
        settingsDigest: context.settingsDigest
      }));
    // 086: any trouble leaves candidates out, and the agent makes the picture.
    let tail: TailDraw | null = null;
    if (options.drawTail && restitchEndKind(defaults) === 'video')
      tail = await options.drawTail(context).catch(() => null);
    const maxUses = Math.min(
      10000,
      Math.ceil(context.sourceSizeBytes / RANGE_REQUEST_MAX_BYTES) + 8
    );
    const issued = await service.rpc('service_issue_catalog_video_grants', {
      ...scope,
      p_acquisition: round.acquisition,
      p_source_hash: await recoveryTokenHash(sourceTicket),
      p_finalize_hash: await recoveryTokenHash(finalizeTicket),
      p_source_uses: maxUses
    });
    if (issued.error || issued.data !== true)
      throw new TeamFunctionError('PROCESS_RESULT_UNCERTAIN');
    const sourceGrant = {
      ticket: sourceTicket,
      purpose: 'process_input' as const,
      expiresAt: round.expiresAt,
      maxRangeBytes: RANGE_REQUEST_MAX_BYTES,
      maxUses
    };
    const finalizeGrant = {
      ticket: finalizeTicket,
      purpose: 'finalize' as const,
      expiresAt: round.expiresAt,
      maxRangeBytes: RANGE_REQUEST_MAX_BYTES,
      maxUses: 4
    };
    return {
      operationId: context.operationId,
      state: context.operationState,
      agentContractVersion: 1,
      toolId: 'restitch' as const,
      sourceGrant,
      finalizeGrant,
      transferUrl: base.origin + '/functions/v1/drive-transfer/range',
      cloudBaseUrl: base.origin + '/functions/v1/drive-ops',
      options: {
        defaults,
        prepared: null,
        screens: null,
        restitchSelectionRootId: alias?.rootOperationId ?? null,
        restitchSelectionProtocol: alias?.selectionProtocol ?? null,
        teamId: context.teamId,
        catalogVideoSetId: native.setId,
        catalogVideoVariantIndex: child.index,
        catalogVideoRequestId: child.requestId,
        settingsDigest: context.settingsDigest,
        ...(tail
          ? {
              tailVideos: tail.videos,
              tailDraw: { candidates: tail.videos.length, failures: tail.failures }
            }
          : {})
      }
    };
  };
}
