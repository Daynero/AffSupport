import {
  parseCatalogSheet,
  parseCatalogSheetReceipt,
  parseCatalogSheetSaveRequest,
  type CatalogSheet,
  type CatalogSheetReceipt,
  type CatalogSheetSaveRequest
} from '@video-compressor/shared';
import { invokeTeamFunction, TeamApiError } from './team.js';
import { privateCacheActor, privateCacheEpoch } from '../team/private-cache-scope.js';

/** 081: the catalog sheet editor's server (drive-ops/catalog-sheet.ts). */
export interface CatalogSheetRead {
  teamId: string;
  catalogId: string;
  expectedActorId: string;
}
export interface CatalogSheetClient {
  read(input: CatalogSheetRead, signal?: AbortSignal): Promise<CatalogSheet>;
  save(input: CatalogSheetSaveRequest, signal?: AbortSignal): Promise<CatalogSheetReceipt>;
  status(
    input: CatalogSheetRead & { editId: string },
    signal?: AbortSignal
  ): Promise<CatalogSheetReceipt>;
}

/** A reply that arrives after a sign-out or a switch of account is never shown to the next one. */
function capture(expectedActorId: string) {
  const epoch = privateCacheEpoch();
  const check = () => {
    if (privateCacheActor() !== expectedActorId || privateCacheEpoch() !== epoch)
      throw new TeamApiError('PERMISSION_DENIED', false);
  };
  check();
  return check;
}

function receiptFor(value: CatalogSheetReceipt, editId: string) {
  if (value.editId !== editId) throw new TeamApiError('INVALID_RESPONSE', false);
  return value;
}

export const catalogSheetApi: CatalogSheetClient = {
  async read(input, signal) {
    const current = capture(input.expectedActorId);
    const result = await invokeTeamFunction(
      'drive-ops/catalogs/sheet',
      { ...input },
      (value): value is CatalogSheet => parseCatalogSheet(value) !== null,
      { signal }
    );
    current();
    const sheet = parseCatalogSheet(result);
    if (!sheet || sheet.catalogId !== input.catalogId)
      throw new TeamApiError('INVALID_RESPONSE', false);
    return sheet;
  },
  async save(input, signal) {
    const current = capture(input.expectedActorId);
    const request = parseCatalogSheetSaveRequest(input);
    if (!request) throw new TeamApiError('INVALID_INPUT', false);
    const result = await invokeTeamFunction(
      'drive-ops/catalogs/sheet/save',
      { ...request },
      (value): value is CatalogSheetReceipt => parseCatalogSheetReceipt(value) !== null,
      { signal }
    );
    current();
    return receiptFor(result, request.editId);
  },
  async status(input, signal) {
    const current = capture(input.expectedActorId);
    const result = await invokeTeamFunction(
      'drive-ops/catalogs/sheet/status',
      { ...input },
      (value): value is CatalogSheetReceipt => parseCatalogSheetReceipt(value) !== null,
      { signal }
    );
    current();
    return receiptFor(result, input.editId);
  }
};
