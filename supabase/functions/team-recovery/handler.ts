import {
  CATALOG_VARIANT_ACTIONS,
  isCatalogVariantRecoveryAction,
  parseCatalogVariantRecoveryInput,
  type CatalogVariantRecoveryAction
} from './catalog-video-handler.ts';
import {
  TEAM_RECOVERY_PROTOCOL_VERSION,
  RECOVERY_PREUPLOAD_FAILURE_CODES,
  RECOVERY_RUN_FAILURE_CODES
} from '../../../packages/shared/dist/team/recovery.js';
import { recoveryDigest } from './digest.ts';
import { isRecord } from '../_shared/validation.ts';
import { BodyLimitError, readBoundedBody } from '../_shared/http-body.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import { RESTITCH_CONTRACT_VERSION } from '../../../packages/shared/dist/team/restitch.js';

const ACTIONS = [
  'delegate',
  'redeem',
  'rotate',
  'revoke',
  'disconnect',
  'probe',
  'claim',
  'heartbeat',
  'checkpoint',
  'settle',
  // 057 T121: an R2 space's picture jobs, taken by the member's Soty between its claims.
  'derivative_claim',
  ...CATALOG_VARIANT_ACTIONS
] as const;
export interface RecoveryHandlerDeps {
  user(request: Request): Promise<string>;
  rpc(action: string, hash: string | null, input: Record<string, unknown>): Promise<unknown>;
  revoke(actor: string, team: string, installation: string): Promise<void>;
  drive(
    action: 'claim' | 'heartbeat' | 'complete',
    credential: string,
    body: Record<string, unknown>
  ): Promise<unknown>;
  /**
   * 057 T107: the same three steps for a credential of an R2 space (its receipt says
   * `storageBackend: 'r2'`): space-storage leases a catalog variation instead of the Drive
   * updater's job. Absent, an R2 claim is refused rather than sent to Drive.
   */
  space?: {
    claim(actorId: string, body: Record<string, unknown>): Promise<unknown>;
    heartbeat(actorId: string, body: Record<string, unknown>): Promise<unknown>;
    complete(actorId: string, body: Record<string, unknown>): Promise<unknown>;
    /**
     * 057 T121: one picture job of the credential's R2 space, as its member — the database
     * decides from the claim credential who that is (never the body). `{ job: null }` when
     * nothing waits.
     */
    derivativeClaim?(hash: string, body: { teamWorkspaceContract?: number }): Promise<unknown>;
  };
  variants?: (
    action: CatalogVariantRecoveryAction,
    hash: string,
    input: Record<string, unknown>,
    credential: string
  ) => Promise<unknown>;
  token(): string;
  hash(value: string): Promise<string>;
}
function uuid(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value)
  )
    throw new TeamFunctionError('INVALID_INPUT');
  return value;
}
function token(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(value))
    throw new TeamFunctionError('AUTH_REQUIRED');
  return value;
}
function object(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new TeamFunctionError('INVALID_RESPONSE');
  return value;
}
/**
 * 072: why this computer's background work stopped, as the desktop reports it with its probe.
 * Passed on only in its closed shape; anything else is dropped, never refused, so a probe keeps
 * answering whatever a desktop sends. An older desktop sends nothing.
 */
function localState(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) return {};
  if (value.stage === 'clear') return { localState: { stage: 'clear' } };
  if (
    value.stage === 'blocked' &&
    typeof value.reason === 'string' &&
    /^[a-z_]{1,48}$/u.test(value.reason) &&
    typeof value.code === 'string' &&
    /^[A-Z][A-Z0-9_]{1,63}$/u.test(value.code)
  )
    return { localState: { stage: 'blocked', reason: value.reason, code: value.code } };
  return {};
}
/** An R2 space's step, as the receipt's member: never Drive, never a body-named actor. */
function spaceStep(
  deps: RecoveryHandlerDeps,
  step: 'claim' | 'heartbeat' | 'complete',
  authorized: Record<string, unknown>,
  body: Record<string, unknown>
): Promise<unknown> {
  if (!deps.space) throw new TeamFunctionError('STORAGE_UNAVAILABLE');
  return deps.space[step](uuid(authorized.actorId), body);
}
export async function handleRecovery(
  request: Request,
  deps: RecoveryHandlerDeps
): Promise<unknown> {
  // When this server received the request, on its own clock and before anything can wait.
  // A rotation the database carries out long after this moment has nobody waiting for it
  // (migration 20261226820000); the body can never set it.
  const receivedAt = new Date().toISOString();
  if (request.method !== 'POST' || Number(request.headers.get('content-length') ?? 0) > 262144) {
    void request.body?.cancel().catch(() => undefined);
    throw new TeamFunctionError('INVALID_INPUT');
  }
  let raw: unknown;
  try {
    const bytes = await readBoundedBody(request.body, 262144);
    raw = JSON.parse(new TextDecoder().decode(bytes));
  } catch (error) {
    if (error instanceof BodyLimitError) throw new TeamFunctionError('TOO_LARGE');
    throw new TeamFunctionError('INVALID_INPUT');
  }
  const body = object(raw);
  const action = body.action;
  if (typeof action !== 'string' || !ACTIONS.some(candidate => candidate === action))
    throw new TeamFunctionError('INVALID_INPUT');
  if (action === 'delegate' || action === 'revoke') {
    const actorId = await deps.user(request);
    const teamId = uuid(body.teamId);
    const installationId = uuid(body.installationId);
    if (action === 'revoke') {
      await deps.revoke(actorId, teamId, installationId);
      return { revoked: true };
    }
    if (typeof body.ticketDigest !== 'string' || !/^[0-9a-f]{64}$/u.test(body.ticketDigest))
      throw new TeamFunctionError('INVALID_INPUT');
    if (body.automatic !== undefined && body.automatic !== true)
      throw new TeamFunctionError('INVALID_INPUT');
    if (body.automatic === true && uuid(body.expectedActorId) !== actorId)
      throw new TeamFunctionError('PERMISSION_DENIED');
    return deps.rpc('delegate', recoveryDigest(body.ticketDigest), {
      actorId,
      teamId,
      installationId,
      ...(body.automatic === true ? { automatic: true } : {}),
      ...(body.renewalDelegationId !== undefined
        ? { renewalDelegationId: uuid(body.renewalDelegationId) }
        : {})
    });
  }
  // Desktop-only responses contain credentials. Never return them to a browser origin.
  if (request.headers.has('origin')) throw new TeamFunctionError('PERMISSION_DENIED');
  if (action !== 'disconnect' && body.protocolVersion !== TEAM_RECOVERY_PROTOCOL_VERSION)
    throw new TeamFunctionError('AGENT_UPDATE_REQUIRED');
  const credential = token(request.headers.get('x-team-recovery-credential'));
  const hash = await deps.hash(credential);
  if (action === 'derivative_claim') {
    if (!deps.space?.derivativeClaim) throw new TeamFunctionError('STORAGE_UNAVAILABLE');
    const workspace = body.teamWorkspaceContractVersion;
    return deps.space.derivativeClaim(
      hash,
      typeof workspace === 'number' &&
        Number.isSafeInteger(workspace) &&
        workspace >= 1 &&
        workspace <= 1000
        ? { teamWorkspaceContract: workspace }
        : {}
    );
  }
  if (isCatalogVariantRecoveryAction(action)) {
    if (!deps.variants) throw new TeamFunctionError('AGENT_UPDATE_REQUIRED');
    return deps.variants(action, hash, parseCatalogVariantRecoveryInput(action, body), credential);
  }
  if (action === 'disconnect') return deps.rpc('disconnect', hash, {});
  if (action === 'redeem') {
    const refresh = deps.token();
    return deps.rpc('redeem', hash, {
      challengeId: uuid(body.challengeId),
      refresh,
      refreshHash: await deps.hash(refresh)
    });
  }
  if (action === 'rotate') {
    // The computer has already gone (it waits ten seconds, then asks again): rotating for
    // nobody would leave a handle no computer holds. Its next request is the one to answer.
    if (request.signal.aborted) throw new TeamFunctionError('RATE_LIMITED');
    const refresh = deps.token();
    const claim = deps.token();
    const value = object(
      await deps.rpc('rotate', hash, {
        rotationId: uuid(body.rotationId),
        receivedAt,
        refresh,
        refreshHash: await deps.hash(refresh),
        claim,
        claimHash: await deps.hash(claim)
      })
    );
    if (value.error === 'AUTH_REQUIRED') throw new TeamFunctionError('AUTH_REQUIRED');
    return value;
  }
  if (action === 'probe') return deps.rpc('probe', hash, localState(body.localState));
  if (action === 'claim') {
    const installedVersion =
      body.restitchContractVersion === undefined ? 1 : body.restitchContractVersion;
    if (
      typeof installedVersion !== 'number' ||
      !Number.isSafeInteger(installedVersion) ||
      installedVersion < 1
    )
      throw new TeamFunctionError('INVALID_INPUT');
    const executorVersion = Math.min(installedVersion, RESTITCH_CONTRACT_VERSION);
    const assertCompatible = (value: unknown) => {
      if (executorVersion >= RESTITCH_CONTRACT_VERSION || !isRecord(value) || !isRecord(value.job))
        return;
      const options = value.job.options;
      if (
        isRecord(options) &&
        ((isRecord(options.defaults) && options.defaults.sourceMode === 'drive') ||
          options.screens !== undefined)
      )
        throw new TeamFunctionError('AGENT_UPDATE_REQUIRED');
    };
    const requestId = uuid(body.requestId);
    // 057: the team workspace contract the agent speaks. An R2 space is claimed only by
    // contract 3; an agent that says nothing is today's contract 2, and the database refuses it
    // with AGENT_UPDATE_REQUIRED there.
    const workspace = body.teamWorkspaceContractVersion;
    const authorized = object(
      await deps.rpc('claim', hash, {
        requestId,
        ...(typeof workspace === 'number' &&
        Number.isSafeInteger(workspace) &&
        workspace >= 1 &&
        workspace <= 1000
          ? { teamWorkspaceContract: workspace }
          : {})
      })
    );
    if (authorized.replay !== undefined) {
      assertCompatible(authorized.replay);
      return authorized.replay;
    }
    if (authorized.pending === true) return { pending: true };
    const teamId = uuid(authorized.teamId);
    const claimStore = body.claimStoreVersion;
    const claimBody = {
      teamId,
      restitchContractVersion: executorVersion,
      ...(Array.isArray(body.screenRefusals)
        ? { screenRefusals: body.screenRefusals.slice(0, 512) }
        : {}),
      // 086: the agent can end a video with a clip; a server only hands candidates to one that said so.
      ...(typeof body.tailVideo === 'number' &&
      Number.isSafeInteger(body.tailVideo) &&
      body.tailVideo >= 1
        ? { tailVideo: Math.min(body.tailVideo, 1000) }
        : {})
    };
    let claimed: unknown;
    try {
      claimed =
        authorized.storageBackend === 'r2'
          ? await spaceStep(deps, 'claim', authorized, {
              ...claimBody,
              // How the agent keeps a held job; one that says nothing keeps it in its
              // credential, and is never handed a spare (updater-spare-recovery.ts).
              claimStoreVersion:
                typeof claimStore === 'number' &&
                Number.isSafeInteger(claimStore) &&
                claimStore >= 1
                  ? Math.min(claimStore, 1000)
                  : 1
            })
          : await deps.drive('claim', credential, claimBody);
    } catch (error) {
      if (error instanceof TeamFunctionError && error.code === 'RESTITCH_CLIENT_OUTDATED') {
        // This closed updater refusal occurs before lease/token/process creation.
        // Complete only that proven no-job receipt; an unknown Drive failure stays held.
        let receipt: Record<string, unknown>;
        try {
          receipt = object(
            await deps.rpc('register_claim', hash, {
              requestId,
              response: { job: null, operationCredential: null },
              operationHash: null
            })
          );
        } catch {
          throw new TeamFunctionError('PROCESS_RESULT_UNCERTAIN');
        }
        if (receipt.job !== null || receipt.operationCredential !== null)
          throw new TeamFunctionError('PROCESS_RESULT_UNCERTAIN');
        throw new TeamFunctionError('AGENT_UPDATE_REQUIRED');
      }
      throw error;
    }
    const value = object(claimed);
    assertCompatible(value);
    const operation = deps.token();
    const response = {
      ...value,
      operationCredential: value.job === null ? null : operation,
      // 057 T121: an R2 space's agent learns it may ask for picture jobs between its claims.
      // A Drive space's response is exactly what it was.
      ...(authorized.storageBackend === 'r2' ? { workspaceStorage: 'r2' } : {})
    };
    return deps.rpc('register_claim', hash, {
      requestId,
      response,
      operationHash: await deps.hash(operation)
    });
  }
  const operationId = uuid(body.operationId);
  const jobId = uuid(body.jobId);
  const authorized = object(await deps.rpc('authorize_execute', hash, { operationId, jobId }));
  if (action === 'checkpoint') {
    const receipt = object(await deps.rpc('checkpoint', hash, { operationId, jobId }));
    if (receipt.executionAllowed !== true) throw new TeamFunctionError('PROCESS_RESULT_UNCERTAIN');
    return receipt;
  }
  if (action === 'heartbeat') {
    const lease = { jobId, leaseToken: token(body.leaseToken) };
    const value =
      authorized.storageBackend === 'r2'
        ? await spaceStep(deps, 'heartbeat', authorized, lease)
        : await deps.drive('heartbeat', credential, lease);
    await deps.rpc('heartbeat', hash, { operationId, jobId });
    return value;
  }
  let state = authorized.operationState;
  if (body.failureCode !== undefined) {
    // What a computer may say of a run that failed before any upload: a picture that would not
    // load, and (2026-12-10) the failures of the run itself. Anything else — a storage that did
    // not answer, a stopped run — is not a verdict on the job and is refused here; the computer
    // gives such a run up and its lapsed lease closes it (migration 20261231948000).
    const failureCode = body.failureCode;
    if (
      typeof failureCode !== 'string' ||
      !(
        RECOVERY_PREUPLOAD_FAILURE_CODES.some(code => code === failureCode) ||
        RECOVERY_RUN_FAILURE_CODES.includes(failureCode)
      )
    )
      throw new TeamFunctionError('INVALID_INPUT');
    const reported = object(
      await deps.rpc('report_failure', hash, {
        operationId,
        jobId,
        failureCode: body.failureCode
      })
    );
    state = reported.operationState;
  }
  if (state !== 'succeeded' && state !== 'failed' && state !== 'canceled') return { pending: true };
  // A committed upload is not yet proof that the updater owns its output.
  if (state === 'succeeded' && authorized.outputRecorded !== true) return { pending: true };
  const completion = {
    jobId,
    leaseToken: token(body.leaseToken),
    outcome: state === 'succeeded' ? 'finalized' : 'failed',
    errorCode:
      state === 'succeeded'
        ? null
        : typeof body.failureCode === 'string'
          ? body.failureCode
          : 'PROCESS_FAILED'
  };
  if (authorized.storageBackend === 'r2') await spaceStep(deps, 'complete', authorized, completion);
  else await deps.drive('complete', credential, completion);
  await deps.rpc('settle', hash, { operationId, jobId });
  return { settled: true, state };
}
