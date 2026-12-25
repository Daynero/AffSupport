/**
 * `/read-grant` (057 T027, research R4, contracts/storage-api.md «Worker space-read»).
 *
 * A member who may view an R2 space gets a grant for that one space for at most ten minutes:
 * HMAC over user, team and the space's current `access_epoch`
 * (packages/shared/src/team/space-read-grant.ts, the same bytes the Worker verifies). Raising
 * the epoch revokes it within the Worker's 30-second cache. The grant rides in `?g=` on the
 * files host, so it is never written to the journal, a log or an error.
 */
// @deno-types="../../../packages/shared/dist/team/space-read-grant.d.ts"
import {
  importSpaceReadGrantKey,
  signSpaceReadGrant,
  type SpaceGrantEnvironment
} from '../../../packages/shared/dist/team/space-read-grant.js';
// @deno-types="../../../packages/shared/dist/team/space-storage.d.ts"
import {
  isSpaceFilesBase,
  SPACE_STORAGE_LIMITS,
  type SpaceReadGrantResult,
  type SpaceShareLinkResult
} from '../../../packages/shared/dist/team/space-storage.js';
// @deno-types="../../../packages/shared/dist/team/space-share-read.d.ts"
import { parseSpaceShareRows } from '../../../packages/shared/dist/team/space-share-read.js';
// @deno-types="../../../packages/shared/dist/team/space-share-clean.d.ts"
import { isShareRefused } from '../../../packages/shared/dist/team/space-share-clean.js';
import { TeamFunctionError } from '../_shared/errors.ts';
import type { SpaceStorageJournalEntry } from '../_shared/space-storage-journal.ts';
import { requireSpaceRequest, type Rpc } from './handler.ts';

export interface SpaceReadGrantConfig {
  environment: SpaceGrantEnvironment;
  keyVersion: number;
  key: CryptoKey;
  filesOrigin: string;
}

/**
 * `SPACE_READ_GRANT_KEYS` (JSON `{"<version>": "<base64 key>"}`, the same secret the Worker
 * holds), `SPACE_READ_GRANT_KEY_VERSION` (the version that signs) and `SPACE_FILES_ORIGIN`.
 * `SPACE_FILES_ORIGIN` is the files host's `https:` origin; on beta and dev only it may instead
 * be this function's own read route (`…/functions/v1/space-storage/files`, see `files.ts`).
 * Anything missing or malformed → null, and the route answers STORAGE_UNAVAILABLE.
 */
export async function readSpaceReadGrantConfig(
  env: (key: string) => string | undefined
): Promise<SpaceReadGrantConfig | null> {
  const environment = env('CATALOG_IMAGES_ENVIRONMENT');
  const origin = env('SPACE_FILES_ORIGIN');
  const version = env('SPACE_READ_GRANT_KEY_VERSION');
  const keys = env('SPACE_READ_GRANT_KEYS');
  if (
    (environment !== 'dev' && environment !== 'beta' && environment !== 'production') ||
    !origin ||
    !version ||
    !/^[1-9][0-9]{0,4}$/u.test(version) ||
    Number(version) > 65535 ||
    !keys ||
    keys.length > 4096
  )
    return null;
  // Production never hands out the local route, whatever the secret says.
  if (!isSpaceFilesBase(origin, { allowLocalRoute: environment !== 'production' })) return null;
  try {
    const parsed: unknown = JSON.parse(keys);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const encoded = (parsed as Record<string, unknown>)[version];
    if (typeof encoded !== 'string' || encoded.length > 172) return null;
    const key = await importSpaceReadGrantKey(Uint8Array.from(atob(encoded), c => c.charCodeAt(0)));
    return { environment, keyVersion: Number(version), key, filesOrigin: origin };
  } catch {
    return null;
  }
}

export interface ReadGrantDeps {
  actorId: string;
  rpc: Rpc;
  config: SpaceReadGrantConfig | null;
  journal: (entry: SpaceStorageJournalEntry) => Promise<unknown>;
  operationId: string;
  client: SpaceStorageJournalEntry['client'];
  nowSeconds?: () => number;
}

export async function issueReadGrant(
  command: { teamId: string },
  deps: ReadGrantDeps
): Promise<SpaceReadGrantResult> {
  const record = (outcome: SpaceStorageJournalEntry['outcome'], code: string | null) =>
    deps
      .journal({
        operationId: deps.operationId,
        attempt: 1,
        stage: 'read_grant',
        outcome,
        code,
        bytes: null,
        teamId: command.teamId,
        ingress: null,
        client: deps.client
      })
      .catch(() => undefined);
  try {
    const context = await requireSpaceRequest(deps.rpc, {
      teamId: command.teamId,
      actorId: deps.actorId,
      permission: 'view'
    });
    if (!deps.config) throw new TeamFunctionError('STORAGE_UNAVAILABLE');
    const issuedAt = Math.floor(deps.nowSeconds?.() ?? Date.now() / 1000);
    const expiresAt = issuedAt + SPACE_STORAGE_LIMITS.readGrantTtlSeconds;
    const grant = await signSpaceReadGrant(
      {
        environment: deps.config.environment,
        keyVersion: deps.config.keyVersion,
        teamId: command.teamId,
        userId: deps.actorId,
        accessEpoch: context.accessEpoch,
        issuedAt,
        expiresAt
      },
      deps.config.key
    );
    await record('ok', null);
    return {
      grant,
      expiresAt: new Date(expiresAt * 1000).toISOString(),
      filesOrigin: deps.config.filesOrigin
    };
  } catch (cause) {
    const error =
      cause instanceof TeamFunctionError ? cause : new TeamFunctionError('STORAGE_UNAVAILABLE');
    await record(error.retryable ? 'failed' : 'rejected', error.code);
    throw error;
  }
}

export interface ShareLinkDeps {
  actorId: string;
  /** The service RPC: the space's context for the actor. */
  rpc: Rpc;
  /** `space_share_link_get_or_create` AS THE CALLER (their JWT), so the database decides. */
  userRpc: Rpc;
  config: SpaceReadGrantConfig | null;
  journal: (entry: SpaceStorageJournalEntry) => Promise<unknown>;
  operationId: string;
  client: SpaceStorageJournalEntry['client'];
  pause?: (ms: number) => Promise<unknown>;
}

/** How long one request waits for a file that is being prepared, and how often it looks. */
const SHARE_WAIT_MS = 8_000;
const SHARE_LOOK_MS = 1_000;

/**
 * The public address of one file: `<files origin>/s/<token>`. Nothing here logs the token.
 *
 * The address is given only once the file behind it is ready: a person pastes it into an ad at
 * once, and Facebook must never be the first to find «we are preparing it».
 */
export async function issueShareLink(
  command: { teamId: string; materialId: string },
  deps: ShareLinkDeps
): Promise<SpaceShareLinkResult> {
  const record = (outcome: SpaceStorageJournalEntry['outcome'], code: string | null) =>
    deps
      .journal({
        operationId: deps.operationId,
        attempt: 1,
        stage: 'read_grant',
        outcome,
        code,
        bytes: null,
        teamId: command.teamId,
        ingress: null,
        client: deps.client
      })
      .catch(() => undefined);
  try {
    await requireSpaceRequest(deps.rpc, {
      teamId: command.teamId,
      actorId: deps.actorId,
      permission: 'download'
    });
    if (!deps.config) throw new TeamFunctionError('STORAGE_UNAVAILABLE');
    const token = await deps.userRpc('space_share_link_get_or_create', {
      p_team: command.teamId,
      p_material: command.materialId
    });
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(token))
      throw new TeamFunctionError('STORAGE_UNAVAILABLE');
    const pause = deps.pause ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    for (let waited = 0; ; waited += SHARE_LOOK_MS) {
      const rows = await deps.rpc('service_space_share_open', { p_token: token });
      const target = parseSpaceShareRows(JSON.stringify(rows));
      // Closed or deleted this very moment.
      if (!target) throw new TeamFunctionError('NOT_FOUND');
      if (target.state === 'later') throw new TeamFunctionError('STORAGE_UNAVAILABLE');
      // What the file held before opens meanwhile, but says nothing about what it holds now.
      const former = (rows as { former?: boolean }[])[0]?.former === true;
      if (target.state === 'ready' && !former) {
        // Its bytes are not what its name says: the address would answer 415 to everybody.
        if (isShareRefused(target.verdict, target.fileName, target.contentType ?? ''))
          throw new TeamFunctionError('UNSUPPORTED_MEDIA', { retryable: false });
        break;
      }
      if (waited >= SHARE_WAIT_MS) {
        await record('ok', 'PREPARING');
        return { preparing: true };
      }
      await pause(SHARE_LOOK_MS);
    }
    await record('ok', null);
    return { url: `${deps.config.filesOrigin}/s/${token}` };
  } catch (cause) {
    const error =
      cause instanceof TeamFunctionError ? cause : new TeamFunctionError('STORAGE_UNAVAILABLE');
    await record(error.retryable ? 'failed' : 'rejected', error.code);
    throw error;
  }
}
