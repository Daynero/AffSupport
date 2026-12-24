import {
  parseCatalogRenameContext,
  parseCatalogRenameRequest,
  parseCatalogRenameReceipt,
  type CatalogRenameContext,
  type CatalogRenameRequest,
  type CatalogRenameReceipt
} from '@video-compressor/shared';
import { invokeTeamFunction, TeamApiError } from './team.js';
import { isR2Space, spaceStorageApi } from './space-storage.js';
import { privateCacheActor, privateCacheSpaceEpoch } from '../team/private-cache-scope.js';

export interface CatalogRenameRead {
  teamId: string;
  materialId: string;
  expectedActorId: string;
}
export interface CatalogRenameClient {
  context(input: CatalogRenameRead, signal?: AbortSignal): Promise<CatalogRenameContext>;
  submit(input: CatalogRenameRequest, signal?: AbortSignal): Promise<CatalogRenameReceipt>;
  /** `newName` is what the request asked for, while the page that sent it still knows. */
  status(
    input: CatalogRenameRead & { requestKey: string; newName?: string },
    signal?: AbortSignal
  ): Promise<CatalogRenameReceipt | null>;
  /** The server keeps no record of a request: only the name itself says whether it arrived. */
  readonly settlesByName?: boolean;
}
function capture(expectedActorId: string, teamId: string) {
  const epoch = privateCacheSpaceEpoch(teamId);
  const check = () => {
    if (privateCacheActor() !== expectedActorId || privateCacheSpaceEpoch(teamId) !== epoch)
      throw new TeamApiError('PERMISSION_DENIED', false);
  };
  check();
  return check;
}
export function matchingCatalogRenameReceipt(
  value: unknown,
  input: { teamId: string; materialId: string; requestKey: string }
) {
  const receipt = parseCatalogRenameReceipt(value);
  if (
    !receipt ||
    receipt.teamId !== input.teamId ||
    receipt.materialId !== input.materialId ||
    receipt.requestKey !== input.requestKey
  )
    throw new TeamApiError('INVALID_RESPONSE', false);
  return receipt;
}
export const catalogRenameApi: CatalogRenameClient = {
  async context(input, signal) {
    const current = capture(input.expectedActorId, input.teamId);
    const result = await invokeTeamFunction(
      'drive-ops/catalogs/rename-context',
      { ...input },
      (value): value is CatalogRenameContext => parseCatalogRenameContext(value) !== null,
      { signal }
    );
    current();
    if (result.teamId !== input.teamId || result.materialId !== input.materialId)
      throw new TeamApiError('INVALID_RESPONSE', false);
    return result;
  },
  async submit(input, signal) {
    const current = capture(input.expectedActorId, input.teamId);
    const command = parseCatalogRenameRequest(input);
    if (!command) throw new TeamApiError('INVALID_INPUT', false);
    const result = await invokeTeamFunction(
      'drive-ops/catalogs/rename',
      { ...command },
      (value): value is CatalogRenameReceipt => parseCatalogRenameReceipt(value) !== null,
      { signal }
    );
    current();
    return matchingCatalogRenameReceipt(result, command);
  },
  async status({ newName: _, ...input }, signal) {
    const current = capture(input.expectedActorId, input.teamId);
    const result = await invokeTeamFunction(
      'drive-ops/catalogs/rename-status',
      { ...input },
      (value): value is CatalogRenameReceipt | null =>
        value === null || parseCatalogRenameReceipt(value) !== null,
      { signal }
    );
    current();
    return result === null ? null : matchingCatalogRenameReceipt(result, input);
  }
};

/**
 * R2 spaces (057): a catalog has no Drive file, so the name lives only in
 * Soty and one space mutation renames it at once. The rename context (which
 * names are in use, 079 US4) is the same server read as on Drive; the server
 * keeps a used old name by itself whichever path renamed the catalog.
 */
export const r2CatalogRenameApi: CatalogRenameClient = {
  context: (input, signal) => catalogRenameApi.context(input, signal),
  async submit(input, signal) {
    const current = capture(input.expectedActorId, input.teamId);
    const command = parseCatalogRenameRequest(input);
    if (!command) throw new TeamApiError('INVALID_INPUT', false);
    signal?.throwIfAborted();
    const result = await spaceStorageApi.mutate({
      teamId: command.teamId,
      action: 'rename',
      materialIds: [command.materialId],
      name: command.newName
    });
    current();
    const renamed = result.materials.find(material => material.id === command.materialId);
    if (!renamed) throw new TeamApiError('INVALID_RESPONSE', false);
    // An R2 rename is this one request, so the request key is its operation: a confirmed
    // receipt must name one (parseCatalogRenameReceipt), and without it the dialog waited
    // for ever on a rename that had already happened (beta 2026-12-02).
    return {
      teamId: command.teamId,
      materialId: command.materialId,
      requestKey: command.requestKey,
      operationId: command.requestKey,
      state: 'confirmed',
      currentName: renamed.name,
      errorCode: null
    };
  },
  settlesByName: true,
  // The mutation is one request: a fence settles on the name the server holds now. When that is
  // not the name asked for, the request never arrived, and saying «renamed» would be a lie.
  async status({ newName, ...input }, signal) {
    const context = await catalogRenameApi.context(input, signal);
    if (newName !== undefined && context.currentName !== newName.normalize('NFC'))
      return {
        teamId: input.teamId,
        materialId: input.materialId,
        requestKey: input.requestKey,
        operationId: null,
        state: 'failed',
        currentName: null,
        errorCode: 'NOT_FOUND'
      };
    return {
      teamId: input.teamId,
      materialId: input.materialId,
      requestKey: input.requestKey,
      operationId: input.requestKey,
      state: 'confirmed',
      currentName: context.currentName,
      errorCode: null
    };
  }
};

/** The rename client for this space's storage. */
export function catalogRenameClientFor(teamId: string): CatalogRenameClient {
  return isR2Space(teamId) ? r2CatalogRenameApi : catalogRenameApi;
}
