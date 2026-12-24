import {
  parseCatalogContentApplyRequest,
  parseCatalogContentPreview,
  parseCatalogContentPreviewRequest,
  parseCatalogContentReceipt,
  parseCatalogContentStatusRequest,
  parseCatalogContentUndoRequest,
  type CatalogContentApplyRequest,
  type CatalogContentPreview,
  type CatalogContentPreviewRequest,
  type CatalogContentReceipt,
  type CatalogContentStatusRequest,
  type CatalogContentUndoRequest
} from '@video-compressor/shared';
import { invokeTeamFunction, TeamApiError } from './team.js';
import { privateCacheActor, privateCacheSpaceEpoch } from '../team/private-cache-scope.js';

/**
 * 091 wave 5: «Change a catalog's content», the server's four routes
 * (supabase/functions/drive-ops/catalog-content.ts). Calls and types only; the window is the
 * next wave's. A group action applies its catalogs one call each.
 */
export interface CatalogContentClient {
  preview(
    input: CatalogContentPreviewRequest,
    signal?: AbortSignal
  ): Promise<CatalogContentPreview>;
  apply(input: CatalogContentApplyRequest, signal?: AbortSignal): Promise<CatalogContentReceipt>;
  undo(input: CatalogContentUndoRequest, signal?: AbortSignal): Promise<CatalogContentReceipt>;
  status(
    input: CatalogContentStatusRequest,
    signal?: AbortSignal
  ): Promise<{ receipts: CatalogContentReceipt[] }>;
}

/** A reply that arrives after a sign-out or a switch of account is never shown to the next one. */
function capture(expectedActorId: string, teamId: string) {
  const epoch = privateCacheSpaceEpoch(teamId);
  const check = () => {
    if (privateCacheActor() !== expectedActorId || privateCacheSpaceEpoch(teamId) !== epoch)
      throw new TeamApiError('PERMISSION_DENIED', false);
  };
  check();
  return check;
}

const isReceipt = (value: unknown): value is CatalogContentReceipt =>
  parseCatalogContentReceipt(value) !== null;

function receiptFor(value: unknown, changeId: string): CatalogContentReceipt {
  const receipt = parseCatalogContentReceipt(value);
  if (!receipt || receipt.changeId !== changeId) throw new TeamApiError('INVALID_RESPONSE', false);
  return receipt;
}

export const catalogContentApi: CatalogContentClient = {
  async preview(input, signal) {
    const current = capture(input.expectedActorId, input.teamId);
    const request = parseCatalogContentPreviewRequest(input);
    if (!request) throw new TeamApiError('INVALID_INPUT', false);
    const result = await invokeTeamFunction(
      'drive-ops/catalogs/content/preview',
      { ...request },
      (value): value is CatalogContentPreview => parseCatalogContentPreview(value) !== null,
      { signal }
    );
    current();
    const preview = parseCatalogContentPreview(result);
    if (!preview) throw new TeamApiError('INVALID_RESPONSE', false);
    return preview;
  },
  async apply(input, signal) {
    const current = capture(input.expectedActorId, input.teamId);
    const request = parseCatalogContentApplyRequest(input);
    if (!request) throw new TeamApiError('INVALID_INPUT', false);
    const result = await invokeTeamFunction(
      'drive-ops/catalogs/content/apply',
      { ...request },
      isReceipt,
      { signal }
    );
    current();
    return receiptFor(result, request.changeId);
  },
  async undo(input, signal) {
    const current = capture(input.expectedActorId, input.teamId);
    const request = parseCatalogContentUndoRequest(input);
    if (!request) throw new TeamApiError('INVALID_INPUT', false);
    const result = await invokeTeamFunction(
      'drive-ops/catalogs/content/undo',
      { ...request },
      isReceipt,
      { signal }
    );
    current();
    const receipt = parseCatalogContentReceipt(result);
    // An undo of a change already given back answers with that change's receipt.
    if (!receipt || (receipt.changeId !== request.undoId && receipt.changeId !== request.changeId))
      throw new TeamApiError('INVALID_RESPONSE', false);
    return receipt;
  },
  async status(input, signal) {
    const current = capture(input.expectedActorId, input.teamId);
    const request = parseCatalogContentStatusRequest(input);
    if (!request) throw new TeamApiError('INVALID_INPUT', false);
    const result = await invokeTeamFunction(
      'drive-ops/catalogs/content/status',
      { ...request },
      (value): value is { receipts: CatalogContentReceipt[] } =>
        typeof value === 'object' &&
        value !== null &&
        Array.isArray((value as { receipts?: unknown }).receipts) &&
        (value as { receipts: unknown[] }).receipts.every(isReceipt),
      { signal }
    );
    current();
    return { receipts: result.receipts.map(receipt => parseCatalogContentReceipt(receipt)!) };
  }
};
