/**
 * The stored copy of a content change (A1): a reload in the middle of a batch must not lose which
 * catalogs are done, nor the ids they were asked with. One record a person and a space; anything
 * that cannot be read, or is too old, is dropped without a word.
 *
 * The names of the catalogs stay out of it: the list has them, and a record outlives the session.
 */

import { isLaunchUuid, parseCatalogContentAction } from '@video-compressor/shared';
import { CATALOG_CONTENT_SKIP_WORDS } from './catalogContentWords';
import type { CatalogContentBatch, CatalogContentItem } from './catalogContentStore';

const VERSION = 1;
const DAY_MS = 24 * 60 * 60_000;
/**
 * Less than the server's journal keeps a change (30 days from when it was made): a repeat after it
 * would no longer be the same change. Counted from the start of the batch, with two days to spare.
 */
const UNFINISHED_MS = 28 * DAY_MS;
/** A finished change keeps its «Revert» for the day; later it is in the catalog's history. */
const FINISHED_MS = DAY_MS;
const ITEMS_MAX = 5_000;

const STAGES = ['applying', 'done', 'undoing', 'undone'] as const;
const PHASES = ['waiting', 'applying', 'changed', 'skipped', 'undoing', 'reverted'] as const;

export interface CatalogContentRecord {
  key: string;
  load(): CatalogContentBatch | null;
  save(batch: CatalogContentBatch): void;
  clear(): void;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  (list as readonly unknown[]).includes(value);
const nullableText = (value: unknown): value is string | null =>
  value === null || (typeof value === 'string' && value.length <= 200);

function itemOf(value: unknown): CatalogContentItem | null {
  if (
    !isRecord(value) ||
    !isLaunchUuid(value.catalogId) ||
    !isLaunchUuid(value.changeId) ||
    !isLaunchUuid(value.undoId) ||
    typeof value.revision !== 'string' ||
    !/^[0-9a-f]{64}$/u.test(value.revision) ||
    !oneOf(PHASES, value.phase) ||
    !(
      value.skip === null ||
      (typeof value.skip === 'string' && Object.hasOwn(CATALOG_CONTENT_SKIP_WORDS, value.skip))
    ) ||
    !nullableText(value.code) ||
    typeof value.undoable !== 'boolean' ||
    !nullableText(value.undoUntil) ||
    (value.undoUntil !== null && !Number.isFinite(Date.parse(value.undoUntil))) ||
    typeof value.uncertain !== 'boolean' ||
    typeof value.rechecked !== 'boolean'
  )
    return null;
  return {
    catalogId: value.catalogId,
    name: '',
    changeId: value.changeId,
    undoId: value.undoId,
    revision: value.revision,
    phase: value.phase,
    skip: value.skip as CatalogContentItem['skip'],
    code: value.code,
    undoable: value.undoable,
    undoUntil: value.undoUntil,
    uncertain: value.uncertain,
    rechecked: value.rechecked
  };
}

/** When the batch began. A record of an older build knows only when it was last written. */
const startOf = (value: Record<string, unknown>) =>
  Number.isSafeInteger(value.startedAt) ? (value.startedAt as number) : (value.savedAt as number);

/** The batch this page last saved: with no room in the browser its record never says when it began. */
let begun: { id: string; at: number } | null = null;

/** The start already on record for this batch, or now. */
function startedAt(raw: string | null, batchId: string): number {
  if (begun?.id !== batchId) begun = { id: batchId, at: startOnRecord(raw, batchId) };
  return begun.at;
}

function startOnRecord(raw: string | null, batchId: string): number {
  try {
    const value: unknown = JSON.parse(raw ?? 'null');
    if (isRecord(value) && isRecord(value.batch) && value.batch.id === batchId)
      return startOf(value);
  } catch {
    // Not a record of ours: this one begins now.
  }
  return Date.now();
}

/** The batch in a stored text, or null when it is not one this build wrote, or its time is up. */
export function parseCatalogContentRecord(
  raw: string | null,
  now = Date.now()
): CatalogContentBatch | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value) || value.v !== VERSION || !Number.isSafeInteger(value.savedAt))
      return null;
    const batch = value.batch;
    if (
      !isRecord(batch) ||
      !isLaunchUuid(batch.id) ||
      !oneOf(STAGES, batch.stage) ||
      !Number.isSafeInteger(batch.undoTotal) ||
      (batch.undoTotal as number) < 0 ||
      !Array.isArray(batch.items) ||
      batch.items.length < 1 ||
      batch.items.length > ITEMS_MAX
    )
      return null;
    const action = parseCatalogContentAction(batch.action);
    const items = batch.items.map(itemOf);
    if (!action || items.some(item => !item)) return null;
    const known = items as CatalogContentItem[];
    if (new Set(known.map(item => item.catalogId)).size !== known.length) return null;
    const finished = batch.stage === 'done' || batch.stage === 'undone';
    const age = now - (value.savedAt as number);
    if (age < -DAY_MS || age > (finished ? FINISHED_MS : UNFINISHED_MS)) return null;
    if (!finished && now - startOf(value) > UNFINISHED_MS) return null;
    // A finished change with nothing left to do about it needs no line after a reload.
    if (
      finished &&
      !known.some(
        item =>
          (item.phase === 'changed' && item.undoable) ||
          (batch.stage === 'done' && item.phase === 'skipped')
      )
    )
      return null;
    return {
      id: batch.id,
      action,
      stage: batch.stage,
      undoTotal: batch.undoTotal as number,
      items: known
    };
  } catch {
    return null;
  }
}

export function catalogContentRecordFor(
  actorId: string,
  teamId: string,
  storage: Storage
): CatalogContentRecord {
  const key = `soty.catalog-content.v${VERSION}:${actorId.toLowerCase()}:${teamId.toLowerCase()}`;
  const clear = () => {
    try {
      storage.removeItem(key);
    } catch {
      // A closed storage holds nothing to clear.
    }
  };
  return {
    key,
    load() {
      try {
        const raw = storage.getItem(key);
        const batch = parseCatalogContentRecord(raw);
        if (raw !== null && !batch) clear();
        return batch;
      } catch {
        return null;
      }
    },
    save(batch) {
      // A paused batch is stored as the stage it stopped in.
      const stage =
        batch.stage === 'paused' ? (batch.resume === 'undo' ? 'undoing' : 'applying') : batch.stage;
      try {
        storage.setItem(
          key,
          JSON.stringify({
            v: VERSION,
            savedAt: Date.now(),
            startedAt: startedAt(storage.getItem(key), batch.id),
            batch: {
              id: batch.id,
              action: batch.action,
              stage,
              undoTotal: batch.undoTotal,
              // `undefined` is not written: the names stay on the page.
              items: batch.items.map(item => ({ ...item, name: undefined }))
            }
          })
        );
      } catch {
        // No room or no storage: the change goes on, only its record is lost with the page.
      }
    },
    clear
  };
}
