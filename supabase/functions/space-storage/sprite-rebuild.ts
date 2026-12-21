// @deno-types="../../../packages/shared/dist/team/space-storage.d.ts"
import {
  isSpaceDerivativeDeclaration,
  isSpaceUuid,
  spaceStagingDerivativeKey,
  type SpaceDerivativeDeclaration,
  type SpaceDerivativeUrl
} from '../../../packages/shared/dist/team/space-storage.js';
import { TeamFunctionError } from '../_shared/errors.ts';
import { isRecord } from '../_shared/validation.ts';
import {
  call,
  leaseHash,
  randomToken,
  recorded,
  settleStagedDerivatives,
  signStaged,
  type DerivativeDeps
} from './derivatives.ts';

/*
 * A video's hover frames made again by a member's open page (owner, 2026-12-05), queued by
 * 20261228500000: frames an earlier browser drew as ten copies of one picture, and frames the
 * agent spread over a long still. The page reads the original, draws the ten frames with the
 * browser's maker, stages the sprite under its lease and finishes; the sprite is checked as any
 * derivative is and lands at recipe 2, under a key of its own.
 */

/** The recipe of a sprite made again: its key differs from the one browsers keep for ever. */
export const SPRITE_REBUILD_RECIPE = 2;

type MemberDeps = DerivativeDeps & { actorId: string };

const refuse = (code: ConstructorParameters<typeof TeamFunctionError>[0]): never => {
  throw new TeamFunctionError(code, { retryable: false });
};
const LEASE_TOKEN = /^[A-Za-z0-9_-]{43}$/u;

export interface SpriteRebuildJob {
  teamId: string;
  objectId: string;
  materialId: string;
  name: string;
  contentId: string;
  contentType: string;
  bytes: string;
  leaseToken: string;
  leaseUntil: string;
}

function teamOf(body: unknown): string {
  return isRecord(body) && isSpaceUuid(body.teamId) ? body.teamId : refuse('INVALID_INPUT');
}

/** `/sprites/claim`: the next sprite this page makes again, or null. */
export async function claimSpriteRebuild(
  body: unknown,
  deps: MemberDeps
): Promise<{ job: SpriteRebuildJob | null }> {
  const teamId = teamOf(body);
  return recorded(deps, teamId, async () => {
    const token = (deps.token ?? randomToken)();
    const row = await call(deps.rpc, 'service_claim_space_sprite_rebuild', {
      p_team: teamId,
      p_actor: deps.actorId,
      p_lease_hash: await leaseHash(token)
    });
    if (row === null || row === undefined) return { job: null };
    if (
      !isRecord(row) ||
      !isSpaceUuid(row.objectId) ||
      !isSpaceUuid(row.materialId) ||
      typeof row.name !== 'string' ||
      typeof row.contentId !== 'string' ||
      typeof row.contentType !== 'string' ||
      typeof row.bytes !== 'string' ||
      typeof row.leaseUntil !== 'string'
    )
      return refuse('INVALID_RESPONSE');
    return {
      job: {
        teamId,
        objectId: row.objectId,
        materialId: row.materialId,
        name: row.name,
        contentId: row.contentId,
        contentType: row.contentType,
        bytes: row.bytes,
        leaseToken: token,
        leaseUntil: row.leaseUntil
      }
    };
  });
}

interface Lease {
  teamId: string;
  objectId: string;
  claimId: string;
  contentId: string;
  hash: string;
}

async function readLease(body: unknown, deps: MemberDeps): Promise<Lease> {
  if (
    !isRecord(body) ||
    !isSpaceUuid(body.teamId) ||
    !isSpaceUuid(body.objectId) ||
    typeof body.leaseToken !== 'string' ||
    !LEASE_TOKEN.test(body.leaseToken)
  )
    return refuse('INVALID_INPUT');
  const hash = await leaseHash(body.leaseToken);
  const value = await call(deps.rpc, 'service_space_sprite_rebuild_lease', {
    p_team: body.teamId,
    p_actor: deps.actorId,
    p_object: body.objectId,
    p_lease_hash: hash
  });
  if (
    !isRecord(value) ||
    value.objectId !== body.objectId ||
    !isSpaceUuid(value.claimId) ||
    typeof value.contentId !== 'string'
  )
    return refuse('INVALID_RESPONSE');
  return {
    teamId: body.teamId,
    objectId: body.objectId,
    claimId: value.claimId,
    contentId: value.contentId,
    hash
  };
}

function sprite(value: unknown): SpaceDerivativeDeclaration {
  if (!isSpaceDerivativeDeclaration(value) || value.variant !== 'sprite')
    return refuse('INVALID_INPUT');
  return value;
}

/** `/sprites/stage`: one signed PUT for the new sprite, to a staging key of this lease. */
export async function stageSpriteRebuild(
  body: unknown,
  deps: MemberDeps
): Promise<{ derivatives: SpaceDerivativeUrl[] }> {
  const lease = await readLease(body, deps);
  return recorded(deps, lease.teamId, async () => {
    const declared = sprite((body as Record<string, unknown>).derivative);
    return {
      derivatives: await signStaged(deps.bucket, [
        {
          ...declared,
          stagingKey: spaceStagingDerivativeKey(lease.teamId, lease.claimId, 'sprite')
        }
      ])
    };
  });
}

/** `/sprites/finish`: the staged sprite checked and moved to recipe 2, or the page's failure. */
export async function finishSpriteRebuild(
  body: unknown,
  deps: MemberDeps
): Promise<{ state: string; contentId: string | null }> {
  const lease = await readLease(body, deps);
  return recorded(deps, lease.teamId, async () => {
    const record = body as Record<string, unknown>;
    const errorCode =
      typeof record.errorCode === 'string' && /^[A-Z][A-Z0-9_]{0,95}$/u.test(record.errorCode)
        ? record.errorCode
        : null;
    let outcome: 'ready' | 'failed' =
      record.outcome === 'ready'
        ? 'ready'
        : record.outcome === 'failed'
          ? 'failed'
          : refuse('INVALID_INPUT');
    let derivative: SpaceDerivativeDeclaration | null = null;
    let code = errorCode;
    // What the new frames cover; an old page sends nothing and the file keeps «the whole length».
    const spanValue = record.spriteSpanMs;
    const spriteSpanMs =
      typeof spanValue === 'number' &&
      Number.isSafeInteger(spanValue) &&
      spanValue >= 0 &&
      spanValue <= 604_800_000
        ? spanValue
        : null;
    if (outcome === 'ready') {
      const declared = sprite(record.derivative);
      const [checked] = await settleStagedDerivatives(
        {
          teamId: lease.teamId,
          contentId: lease.contentId,
          recipeVersion: SPRITE_REBUILD_RECIPE,
          staged: [
            {
              variant: 'sprite',
              contentType: declared.contentType,
              bytes: declared.bytes,
              width: declared.width,
              height: declared.height,
              stagingKey: spaceStagingDerivativeKey(lease.teamId, lease.claimId, 'sprite')
            }
          ]
        },
        deps.bucket,
        deps.signal ?? new AbortController().signal
      );
      if (checked?.accepted) derivative = declared;
      else {
        outcome = 'failed';
        code = 'DERIVATIVE_REJECTED';
      }
    }
    const value = await call(deps.rpc, 'service_finish_space_sprite_rebuild', {
      p_team: lease.teamId,
      p_actor: deps.actorId,
      p_object: lease.objectId,
      p_lease_hash: lease.hash,
      p_input: {
        outcome,
        ...(derivative
          ? {
              derivative: {
                variant: 'sprite',
                contentType: derivative.contentType,
                bytes: derivative.bytes,
                width: derivative.width,
                height: derivative.height
              }
            }
          : {}),
        ...(spriteSpanMs !== null ? { spriteSpanMs } : {}),
        errorCode: outcome === 'failed' ? (code ?? 'PROCESS_FAILED') : null
      }
    });
    if (!isRecord(value) || typeof value.state !== 'string') return refuse('INVALID_RESPONSE');
    return {
      state: value.state,
      contentId: typeof value.contentId === 'string' ? value.contentId : null
    };
  });
}

/** `/sprites/rebuilt`: the space's files whose frames were made again (recipe 2). */
export async function rebuiltSprites(
  body: unknown,
  deps: Pick<MemberDeps, 'rpc' | 'actorId'>
): Promise<{ contentIds: string[] }> {
  const teamId = teamOf(body);
  const value = await call(deps.rpc, 'service_space_rebuilt_sprites', {
    p_team: teamId,
    p_actor: deps.actorId
  });
  if (!Array.isArray(value)) return refuse('INVALID_RESPONSE');
  return { contentIds: value.filter((item): item is string => typeof item === 'string') };
}
