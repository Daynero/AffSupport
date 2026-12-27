/**
 * «Change content» (091, wave 5): the work of a group action, kept outside the window.
 *
 * The window can be closed at any moment and the work goes on, as the queue of 088 does: one
 * store per space, for as long as the page lives. A group action is a plain client queue — one
 * `apply` call a catalog, two at a time — because the server writes one catalog per call. Each
 * catalog keeps its own `changeId`: the call is repeated with it after a break, and the server
 * answers the repeat from its journal. «Revert» is the same queue over the `undo` calls.
 *
 * The batch is also written to this browser before each call (`catalogContentRecord`), so a closed
 * or reloaded page finds it again: `paused`, with what the server already made counted as made.
 * One tab runs it — the others follow its record, and take it over when that tab is gone.
 */

import { useSyncExternalStore } from 'react';
import {
  CATALOG_CONTENT_GROUP_MAX,
  CATALOG_CONTENT_PREVIEW_LIMITS,
  type CatalogContentAction,
  type CatalogContentBusyReason,
  type CatalogContentPreview,
  type CatalogContentReceipt
} from '@video-compressor/shared';
import { catalogContentApi, type CatalogContentClient } from '../../../api/catalog-content';
import { TeamApiError } from '../../../api/team';
import { TEAM_ERROR_CODES, type TeamErrorCode } from '@video-compressor/shared';
import { beginCatalogUiFlow, type CatalogUiFailure } from '../analytics';
import { privateCacheActor, registerPrivateCache } from '../../private-cache-scope';
import { catalogContentRecordFor, type CatalogContentRecord } from './catalogContentRecord';

/** Calls in the air at once. */
export const CONTENT_PARALLEL = 2;
/** Repeats of one call after a break, with the same change id. */
export const CONTENT_RETRIES = 3;
export const CONTENT_RETRY_MS = 1_000;

/** Why a catalog did not take the change, in the words the window and the rows use. */
export type CatalogContentSkip =
  | CatalogContentBusyReason
  | 'gone'
  | 'changed'
  | 'changed_later'
  | 'failed'
  | 'no_link'
  | 'several_links'
  | 'nothing';

export type CatalogContentPhase =
  'waiting' | 'applying' | 'changed' | 'skipped' | 'undoing' | 'reverted';

export interface CatalogContentItem {
  catalogId: string;
  name: string;
  /** The idempotency key of this catalog's change: kept, so a repeat is the same change. */
  changeId: string;
  /** The key of its undo, for the same reason. */
  undoId: string;
  revision: string;
  phase: CatalogContentPhase;
  /** Why it is skipped, or why a change cannot be given back. */
  skip: CatalogContentSkip | null;
  /** The closed code of a failure, for the telemetry; never shown. */
  code: string | null;
  undoable: boolean;
  /** After this the change can no longer be given back (from the receipt). */
  undoUntil: string | null;
  /** The answer was lost in transit: a repeat is the same change, with the same key. */
  uncertain: boolean;
  /** One re-read after SOURCE_CHANGED is allowed. */
  rechecked: boolean;
}

export interface CatalogContentBatch {
  id: string;
  action: CatalogContentAction;
  items: CatalogContentItem[];
  /**
   * `applying`: the queue runs; `done`: it ended; `undoing` and `undone`: the same for the way
   * back; `paused`: the page that ran it is gone, and a person says how it goes on.
   */
  stage: 'applying' | 'done' | 'undoing' | 'undone' | 'paused';
  /** What a paused batch was in the middle of. */
  resume?: 'apply' | 'undo';
  /** How many changes a revert covers, once one has begun. */
  undoTotal: number;
}

export interface CatalogContentSnapshot {
  batch: CatalogContentBatch | null;
  /** The catalogs whose change is waiting or on its way: the rows say «Changing». */
  changing: ReadonlySet<string>;
}

export interface CatalogContentStart {
  /** The id the preview was asked with: a random price drawn there is the one written here. */
  batchId?: string;
  action: CatalogContentAction;
  catalogs: readonly { catalogId: string; name: string; revision: string }[];
}

export interface CatalogContentStoreDeps {
  client?: CatalogContentClient;
  teamId: string;
  actorId?: () => string | null;
  newId?: () => string;
  wait?: (ms: number) => Promise<void>;
  /** Told once when a queue (apply or revert) has ended, with what became of it. */
  onSettled?: (event: CatalogContentSettled) => void;
  /** Where the batch is kept between pages; without it the store lives as long as the page. */
  record?: CatalogContentRecord | null;
  /** One tab at a time; without it every page works by itself (the ids still make it safe). */
  locks?: Pick<LockManager, 'request'> | null;
}

export interface CatalogContentSettled {
  kind: 'apply' | 'undo';
  /** What was changed: the link, the price or the text (a revert says what it gave back). */
  content: CatalogContentAction['kind'];
  changed: number;
  skipped: number;
  codes: string[];
}

/** The value of an action as one quiet line for the history (never sent to telemetry). */
function noteOfValues(action: CatalogContentAction): string {
  if (action.kind === 'price') {
    const range = (r: { from: number; to: number }, unit: string) =>
      r.from === r.to ? `${r.from}${unit}` : `${r.from}–${r.to}${unit}`;
    const sale =
      action.discount === 'keep'
        ? ''
        : action.discount === 'none'
          ? ' · 0%'
          : ` · −${range(action.discount, '%')}`;
    return `$${range(action.price, '')}${sale}`;
  }
  if (action.kind === 'find') return `${action.find} → ${action.replace}`;
  if (action.kind === 'text')
    return action.op === 'find'
      ? `${action.find} → ${action.replace}`
      : action.op === 'prefix'
        ? `${action.text}…`
        : `…${action.text}`;
  return '';
}

/** The value of an action as one line: the new link, or «was → became» for find and replace. */
export function catalogContentNote(action: CatalogContentAction): string {
  if (action.kind !== 'link') return noteOfValues(action);
  return action.mode === 'replace' ? action.value : `${action.find} → ${action.replace}`;
}

const NONE: ReadonlySet<string> = new Set();
const running = (batch: CatalogContentBatch | null) =>
  batch?.stage === 'applying' || batch?.stage === 'undoing';
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const SKIPS = new Set<string>([
  'updating',
  'queued',
  'restitch',
  'publication',
  'creating',
  'renaming',
  'editing'
]);

/** The states of a receipt that mean the write is made (or is being made by the round). */
const WRITTEN = new Set<string>(['applied', 'output_pending', 'output_by_round', 'undone']);
const written = (receipt: CatalogContentReceipt) => WRITTEN.has(receipt.state);

/** A change can be given back until the server's time, and only while the server says so. */
export const undoOpen = (item: { undoable: boolean; undoUntil: string | null }, now = Date.now()) =>
  item.undoable && (!item.undoUntil || Date.parse(item.undoUntil) > now);

function skipOfReceipt(receipt: CatalogContentReceipt): CatalogContentSkip {
  if (receipt.reason && SKIPS.has(receipt.reason)) return receipt.reason;
  if (receipt.code === 'NO_CHANGE') return 'nothing';
  return 'failed';
}

function skipOfPreview(reason: string | undefined): CatalogContentSkip {
  if (reason === 'gone') return 'gone';
  if (reason === 'no_link') return 'no_link';
  if (reason && SKIPS.has(reason)) return reason as CatalogContentBusyReason;
  return 'failed';
}

const errorCode = (error: unknown): string =>
  error instanceof TeamApiError ? error.code : 'UNKNOWN';
/** A break in the line or in the server: the same call, the same key, again. */
const transient = (error: unknown): boolean =>
  error instanceof TeamApiError &&
  (error.retryable ||
    error.code === 'DELIVERY_UNAVAILABLE' ||
    error.code === 'PROCESS_RESULT_UNCERTAIN' ||
    error.code === 'TEAM_TRANSPORT_UNAVAILABLE');

export function createCatalogContentStore(deps: CatalogContentStoreDeps) {
  const client = deps.client ?? catalogContentApi;
  const actorId = deps.actorId ?? privateCacheActor;
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const wait = deps.wait ?? sleep;
  const record = deps.record ?? null;
  const locks = record ? (deps.locks ?? null) : null;
  const listeners = new Set<() => void>();
  let snapshot: CatalogContentSnapshot = { batch: null, changing: NONE };
  let generation = 0;

  const publish = (batch: CatalogContentBatch | null) => {
    const changing = new Set<string>();
    const moving = batch?.stage === 'paused' ? [] : (batch?.items ?? []);
    moving.forEach(item => {
      if (item.phase === 'waiting' || item.phase === 'applying' || item.phase === 'undoing')
        changing.add(item.catalogId);
    });
    snapshot = {
      batch: batch ? { ...batch, items: batch.items.map(item => ({ ...item })) } : null,
      changing: changing.size ? changing : NONE
    };
    listeners.forEach(listener => listener());
  };

  /** The one place the working copy changes: it is copied out for readers each time. */
  let work: CatalogContentBatch | null = null;
  /** This page runs the queue now, so the record is its own to write. */
  let leading = false;
  /** Whether another tab runs the stored batch is not known yet. */
  let looking = false;
  /** Another tab runs it: this page shows its record. */
  let following = false;
  /** The queue was cut by a refresh of this person's access: it goes on without being asked. */
  let carryOn = false;
  let begun = false;
  const touch = () => {
    // Before the call it is about: an id the server may have seen is never only in memory.
    if (leading && work) record?.save(work);
    publish(work);
  };
  const leaving = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    event.returnValue = '';
  };
  const holdPage = (held: boolean) => {
    if (typeof window === 'undefined') return;
    if (held) window.addEventListener('beforeunload', leaving);
    else window.removeEventListener('beforeunload', leaving);
  };

  const scope = () => {
    const expectedActorId = actorId();
    if (!expectedActorId) throw new TeamApiError('PERMISSION_DENIED', false);
    return { teamId: deps.teamId, expectedActorId };
  };

  /** Runs `work` over the items, `CONTENT_PARALLEL` at a time, stopping when the store was reset. */
  async function pool(
    items: CatalogContentItem[],
    run: (item: CatalogContentItem) => Promise<void>,
    owner: number
  ) {
    const queue = [...items];
    await Promise.all(
      Array.from({ length: Math.min(CONTENT_PARALLEL, queue.length) }, async () => {
        for (let item = queue.shift(); item; item = queue.shift()) {
          if (owner !== generation) return;
          await run(item);
          if (owner === generation) touch();
        }
      })
    );
  }

  /** Repeats a call that broke in transit with the same key; anything else is the caller's. */
  async function repeating<T>(call: () => Promise<T>, owner: number): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await call();
      } catch (error) {
        if (!transient(error) || attempt >= CONTENT_RETRIES || owner !== generation) throw error;
        await wait(CONTENT_RETRY_MS * 2 ** attempt);
        // The page may belong to another person by now.
        if (owner !== generation) throw error;
      }
    }
  }

  async function applyOne(batch: CatalogContentBatch, item: CatalogContentItem, owner: number) {
    item.phase = 'applying';
    notes.set(item.changeId, catalogContentNote(batch.action));
    touch();
    for (;;) {
      try {
        const receipt = await repeating(
          () =>
            client.apply({
              ...scope(),
              catalogId: item.catalogId,
              changeId: item.changeId,
              batchId: batch.id,
              revision: item.revision,
              action: batch.action
            }),
          owner
        );
        if (receipt.state === 'skipped' || receipt.state === 'refused') {
          item.phase = 'skipped';
          item.skip = skipOfReceipt(receipt);
          item.code = receipt.code ?? receipt.reason ?? null;
        } else {
          item.phase = 'changed';
          item.undoable = receipt.undoable;
          item.undoUntil = receipt.undoUntil;
          item.uncertain = false;
        }
        return;
      } catch (error) {
        if (owner !== generation) return;
        const code = errorCode(error);
        if (code === 'SOURCE_CHANGED') {
          // Someone changed the catalog between the preview and now: read it again, once, and
          // write what the new reading says; the second time it is left, with its word.
          if (item.rechecked) {
            item.phase = 'skipped';
            item.skip = 'changed';
            item.code = code;
            return;
          }
          item.rechecked = true;
          try {
            const fresh = await repeating(
              () =>
                client.preview({
                  ...scope(),
                  catalogIds: [item.catalogId],
                  action: batch.action,
                  seed: batch.id
                }),
              owner
            );
            if (owner !== generation) return;
            const entry = fresh.catalogs.find(catalog => catalog.catalogId === item.catalogId);
            if (entry?.state === 'ready' && entry.problems === 0) {
              item.revision = entry.revision;
              item.changeId = newId();
              notes.set(item.changeId, catalogContentNote(batch.action));
              touch();
              continue;
            }
            item.phase = 'skipped';
            item.skip =
              entry?.state === 'skipped'
                ? skipOfPreview(entry.reason)
                : entry?.state === 'nothing'
                  ? 'nothing'
                  : 'changed';
            item.code = code;
            return;
          } catch (inner) {
            item.phase = 'skipped';
            item.skip = 'failed';
            item.code = errorCode(inner);
            return;
          }
        }
        if (transient(error)) {
          // The answer may have been lost after the server took the change: ask the journal
          // before calling it failed, and keep the key, so a repeat is the same change.
          try {
            const known = await client.status({ ...scope(), changeIds: [item.changeId] });
            const receipt = known.receipts.find(entry => entry.changeId === item.changeId);
            if (receipt && written(receipt)) {
              item.phase = 'changed';
              item.undoable = receipt.undoable;
              item.undoUntil = receipt.undoUntil;
              item.uncertain = false;
              return;
            }
            if (receipt && (receipt.state === 'skipped' || receipt.state === 'refused')) {
              item.phase = 'skipped';
              item.skip = skipOfReceipt(receipt);
              item.code = receipt.code ?? receipt.reason ?? code;
              return;
            }
          } catch {
            // Still no answer: it is left as «not known», to be asked again with the same key.
          }
          item.uncertain = true;
        }
        item.phase = 'skipped';
        item.code = code;
        item.skip = code === 'NOT_FOUND' ? 'gone' : 'failed';
        return;
      }
    }
  }

  async function undoOne(item: CatalogContentItem, owner: number) {
    /** Its answer never came: there may be nothing to give back. */
    const unsure = item.phase === 'applying' || item.phase === 'waiting';
    item.phase = 'undoing';
    item.skip = null;
    touch();
    try {
      const receipt = await repeating(
        () => client.undo({ ...scope(), changeId: item.changeId, undoId: item.undoId }),
        owner
      );
      if (written(receipt)) {
        item.phase = 'reverted';
        item.undoable = false;
        return;
      }
      // A busy catalog answers with a skipped receipt: nothing was given back, and it can be asked again.
      item.phase = 'changed';
      item.skip = skipOfReceipt(receipt);
      item.code = receipt.code ?? receipt.reason ?? null;
    } catch (error) {
      if (owner !== generation) return;
      const code = errorCode(error);
      if (unsure && code === 'NOT_FOUND') {
        item.phase = 'skipped';
        return;
      }
      item.phase = 'changed';
      item.code = code;
      if (code === 'SOURCE_CHANGED') {
        item.undoable = false;
        item.skip = 'changed_later';
      } else {
        // NOT_FOUND on a change that is there is a failure, not a deleted catalog.
        item.skip = 'failed';
      }
    }
  }

  const settle = (kind: 'apply' | 'undo', items: readonly CatalogContentItem[]) => {
    const skipped = items.filter(item =>
      kind === 'apply' ? item.phase === 'skipped' : item.phase === 'changed'
    );
    deps.onSettled?.({
      kind,
      content: work?.action.kind ?? 'link',
      changed: items.filter(item => item.phase === (kind === 'apply' ? 'changed' : 'reverted'))
        .length,
      skipped: skipped.length,
      codes: [...new Set(skipped.map(item => item.code).filter((code): code is string => !!code))]
    });
  };

  const notes = new Map<string, string>();

  /** Runs a queue as the one tab that does; when another tab has it, follows that one instead. */
  function lead(queue: () => Promise<void>) {
    const owner = (generation += 1);
    following = false;
    holdPage(true);
    publish(work);
    const go = async () => {
      leading = true;
      touch();
      try {
        await queue();
      } finally {
        if (owner === generation) {
          leading = false;
          holdPage(false);
        }
      }
    };
    if (!locks || !record) {
      void go();
      return;
    }
    let entered = false;
    locks
      .request(record.key, { ifAvailable: true }, async lock => {
        entered = true;
        if (owner !== generation) return;
        if (lock) await go();
        else follow();
      })
      .catch(() => {
        // The browser refused the lock itself: the ids alone keep the work safe.
        if (!entered && owner === generation) void go();
      });
  }

  /** Another tab runs the batch: show its record, and look again when it lets go. */
  function follow() {
    if (!locks || !record) return;
    const owner = (generation += 1);
    looking = false;
    following = true;
    holdPage(false);
    work = record.load();
    publish(work);
    locks
      .request(record.key, () => undefined)
      .then(() => {
        if (owner === generation) restore();
      })
      .catch(() => undefined);
  }

  /** Takes the stored batch as it stands: nobody runs it, so one in the middle is paused. */
  function restore() {
    const stored = record?.load() ?? null;
    generation += 1;
    looking = false;
    following = false;
    adopt(stored);
    publish(work);
    const again = carryOn;
    carryOn = false;
    if (work?.stage !== 'paused') return;
    if (again) resume();
    else void reconcile(work, generation);
  }

  /** A stored batch nobody runs: one in the middle waits for a person's word. */
  function adopt(stored: CatalogContentBatch | null) {
    work =
      stored && running(stored)
        ? { ...stored, stage: 'paused', resume: stored.stage === 'undoing' ? 'undo' : 'apply' }
        : stored;
    const batch = work;
    batch?.items.forEach(item => notes.set(item.changeId, catalogContentNote(batch.action)));
  }

  function look() {
    if (!locks || !record) {
      restore();
      return;
    }
    const owner = generation;
    locks
      .request(record.key, { ifAvailable: true }, lock => Boolean(lock))
      .then(
        free => {
          if (owner !== generation) return;
          if (free) restore();
          else follow();
        },
        () => {
          if (owner === generation) restore();
        }
      );
  }

  /** The server's journal says which of the calls that were on their way were made. */
  async function reconcile(batch: CatalogContentBatch, owner: number) {
    const undoing = batch.resume === 'undo';
    const asked = batch.items.filter(item =>
      undoing
        ? item.phase === 'undoing'
        : item.phase === 'applying' || (item.phase === 'waiting' && item.uncertain)
    );
    for (let from = 0; from < asked.length; from += CATALOG_CONTENT_GROUP_MAX) {
      const chunk = asked.slice(from, from + CATALOG_CONTENT_GROUP_MAX);
      try {
        const known = await client.status({
          ...scope(),
          changeIds: chunk.map(item => item.changeId)
        });
        if (owner !== generation) return;
        const receipts = new Map(known.receipts.map(receipt => [receipt.changeId, receipt]));
        chunk.forEach(item => {
          const receipt = receipts.get(item.changeId);
          if (!receipt) return;
          if (receipt.state === 'undone') {
            item.phase = 'reverted';
            item.undoable = false;
          } else if (undoing) return;
          else if (written(receipt)) {
            item.phase = 'changed';
            item.undoable = receipt.undoable;
            item.undoUntil = receipt.undoUntil;
            item.uncertain = false;
          } else {
            item.phase = 'skipped';
            item.skip = skipOfReceipt(receipt);
            item.code = receipt.code ?? receipt.reason ?? null;
          }
        });
      } catch {
        // Not known now: «Continue» asks for each with its own id.
        return;
      }
    }
    if (owner !== generation) return;
    if (!batch.items.some(undoing ? toGiveBack : toApply)) {
      batch.stage = undoing ? 'undone' : 'done';
      delete batch.resume;
      record?.save(batch);
    }
    publish(work);
  }

  const toApply = (item: CatalogContentItem) =>
    item.phase === 'waiting' || item.phase === 'applying';
  const toGiveBack = (item: CatalogContentItem) =>
    item.phase === 'undoing' || (item.phase === 'changed' && undoOpen(item));

  function applyRest(batch: CatalogContentBatch) {
    batch.stage = 'applying';
    delete batch.resume;
    lead(async () => {
      const owner = generation;
      await pool(batch.items.filter(toApply), item => applyOne(batch, item, owner), owner);
      if (owner !== generation) return;
      batch.stage = 'done';
      touch();
      settle('apply', batch.items);
    });
  }

  function giveBack(batch: CatalogContentBatch, items: CatalogContentItem[], total: number) {
    batch.stage = 'undoing';
    delete batch.resume;
    batch.undoTotal = total;
    lead(async () => {
      const owner = generation;
      await pool(items, item => undoOne(item, owner), owner);
      if (owner !== generation) return;
      batch.stage = 'undone';
      touch();
      settle('undo', items);
    });
  }

  function resume(): boolean {
    const batch = work;
    if (batch?.stage !== 'paused') return false;
    if (batch.resume === 'undo') {
      const items = batch.items.filter(toGiveBack);
      const back = batch.items.filter(item => item.phase === 'reverted').length;
      giveBack(batch, items, Math.max(batch.undoTotal, back + items.length));
    } else applyRest(batch);
    return true;
  }

  const onStorage = (event: StorageEvent) => {
    if (!record || leading || looking || event.key !== record.key) return;
    // A press here that waits for its turn is answered by the lock, not by the record.
    if (running(work) && !following) return;
    const stored = record.load();
    if (!following) {
      if (running(stored)) {
        follow();
        return;
      }
      generation += 1;
    }
    work = stored;
    publish(work);
  };

  /** Once somebody looks: what the stored batch is, and what became of its last calls. */
  function begin() {
    if (begun || !record) return;
    begun = true;
    if (locks) window.addEventListener('storage', onStorage);
    if (looking || carryOn) look();
    else if (work?.stage === 'paused') void reconcile(work, generation);
  }

  const stored = record?.load() ?? null;
  if (locks && running(stored)) looking = true;
  else {
    adopt(stored);
    publish(work);
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      begin();
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    /** What a change of this session wrote (its new value), for the history line; none for older ones. */
    noteOf: (changeId: string) => notes.get(changeId) ?? null,
    /** True while a queue runs: one group action at a time in a space. */
    busy: () => looking || running(work),
    /** This page is the one that runs a queue, or is about to go on with one. */
    leads: () => leading || carryOn,
    /** Goes on with the stored batch as soon as nobody runs it. */
    goOn() {
      carryOn = true;
      begin();
    },
    /** Starts a group action over the catalogs the preview found ready. */
    start(input: CatalogContentStart): boolean {
      // A paused batch is somebody's unfinished work: it is continued, given back or put away first.
      if (looking || running(work) || work?.stage === 'paused' || input.catalogs.length === 0)
        return false;
      const batch: CatalogContentBatch = {
        id: input.batchId ?? newId(),
        action: input.action,
        stage: 'applying',
        undoTotal: 0,
        items: input.catalogs.map(catalog => ({
          catalogId: catalog.catalogId,
          name: catalog.name,
          changeId: newId(),
          undoId: newId(),
          revision: catalog.revision,
          phase: 'waiting',
          skip: null,
          code: null,
          undoable: false,
          undoUntil: null,
          uncertain: false,
          rechecked: false
        }))
      };
      work = batch;
      applyRest(batch);
      return true;
    },
    /** Goes on with a batch the page was closed in: what is done is not done again. */
    resume,
    /** Gives back every change of the batch that can still be given back. */
    undo(): boolean {
      const batch = work;
      if (!batch || running(batch)) return false;
      if (batch.stage === 'paused') {
        if (batch.resume === 'undo') return resume();
        // Of the calls that were on their way, some may have been made: each is asked for too.
        const sent = batch.items.filter(item => item.phase !== 'waiting' || item.uncertain);
        const items = sent.filter(item => toApply(item) || toGiveBack(item));
        if (items.length === 0) return false;
        // A change that was never sent is not a part of what is given back.
        batch.items = sent;
        giveBack(batch, items, items.length);
        return true;
      }
      const items = batch.items.filter(item => item.phase === 'changed' && undoOpen(item));
      if (items.length === 0) return false;
      giveBack(batch, items, items.length);
      return true;
    },
    /** Takes the catalogs that were skipped through a fresh preview, and applies what is ready. */
    retrySkipped(): boolean {
      const batch = work;
      if (!batch || batch.stage !== 'done') return false;
      const retried = batch.items.filter(item => item.phase === 'skipped');
      if (retried.length === 0) return false;
      // The earlier changes stay in the batch, and can still be given back with it.
      retried.forEach(item => {
        // A change whose answer was lost is the same change: the key stays, the server answers from its journal.
        if (!item.uncertain) item.changeId = newId();
        item.undoId = newId();
        item.phase = 'waiting';
        item.skip = null;
        item.code = null;
        item.rechecked = false;
      });
      batch.stage = 'applying';
      lead(async () => {
        const owner = generation;
        // Each catalog is read again first: its old revision is the one that was refused.
        // A change whose answer was lost is not read again: the journal answers for its own key.
        const toRead = retried.filter(item => !item.uncertain);
        // One read takes as many catalogs as its kind may: a text has five where a link has fifty.
        const size = CATALOG_CONTENT_PREVIEW_LIMITS[batch.action.kind];
        for (let from = 0; from < toRead.length; from += size) {
          const chunk = toRead.slice(from, from + size);
          let preview: CatalogContentPreview | null = null;
          try {
            preview = await repeating(
              () =>
                client.preview({
                  ...scope(),
                  catalogIds: chunk.map(item => item.catalogId),
                  action: batch.action,
                  seed: batch.id
                }),
              owner
            );
          } catch (error) {
            if (owner !== generation) return;
            chunk.forEach(item => {
              item.phase = 'skipped';
              item.skip = 'failed';
              item.code = errorCode(error);
            });
          }
          if (owner !== generation) return;
          if (!preview) continue;
          for (const item of chunk) {
            const entry = preview.catalogs.find(catalog => catalog.catalogId === item.catalogId);
            if (entry?.state === 'ready' && entry.problems === 0) item.revision = entry.revision;
            else {
              item.phase = 'skipped';
              item.skip = entry
                ? entry.state === 'skipped'
                  ? skipOfPreview(entry.reason)
                  : entry.problems > 0
                    ? 'failed'
                    : entry.state === 'nothing'
                      ? 'nothing'
                      : 'changed'
                : 'gone';
            }
          }
        }
        if (owner !== generation) return;
        touch();
        await pool(
          retried.filter(item => item.phase === 'waiting'),
          item => applyOne(batch, item, owner),
          owner
        );
        if (owner !== generation) return;
        batch.stage = 'done';
        touch();
        settle('apply', retried);
      });
      return true;
    },
    /** The summary was seen and put away. */
    dismiss() {
      if (looking || running(work)) return;
      generation += 1;
      following = false;
      work = null;
      record?.clear();
      publish(null);
    },
    /** Forgets everything here: another person is signed in. Their own record stays theirs. */
    reset() {
      generation += 1;
      work = null;
      leading = false;
      looking = false;
      following = false;
      carryOn = false;
      holdPage(false);
      if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
      publish(null);
    }
  };
}

export type CatalogContentStore = ReturnType<typeof createCatalogContentStore>;

const known = new Set<string>(TEAM_ERROR_CODES);
/** A busy word or a refusal is a conflict; a closed code of the server stays as it is. */
const closedCode = (code: string): CatalogUiFailure =>
  known.has(code) ? (code as TeamErrorCode) : 'CONFLICT';

const CONTENT_SETTINGS = {
  price: 'contentPrice',
  text: 'contentText',
  find: 'contentFind'
} as const;
/** The kind of a content change, as its flow names it: a link has none. */
export const contentSetting = (kind: CatalogContentReceipt['kind']) =>
  kind === 'link' || kind === 'undo' ? {} : { field: CONTENT_SETTINGS[kind] };

/** The count of what a queue did, by the same flow as the rest of the manager; never a link or a name. */
export function trackCatalogContentSettled(event: CatalogContentSettled) {
  const flow = beginCatalogUiFlow('content', {
    count: event.changed,
    hiddenCount: event.skipped,
    ...contentSetting(event.content)
  });
  flow.stage(event.kind === 'apply' ? 'save_requested' : 'undo_requested');
  if (event.changed > 0) flow.stage(event.kind === 'apply' ? 'save_confirmed' : 'undo_confirmed');
  event.codes.forEach(code => flow.stage('conflict', closedCode(code)));
  flow.complete();
}

const stores = new Map<string, { store: CatalogContentStore; actor: string | null }>();
registerPrivateCache(() => {
  // A refresh of the same person's access drops what was read, not the work they started.
  const goingOn = [...stores]
    .filter(([, entry]) => entry.store.leads() && entry.actor === privateCacheActor())
    .map(([teamId]) => teamId);
  stores.forEach(entry => entry.store.reset());
  stores.clear();
  if (goingOn.length > 0)
    queueMicrotask(() => goingOn.forEach(teamId => catalogContentStoreFor(teamId).goOn()));
});

/** The one store of a space; its summary outlives the window, and the page, that started it. */
export function catalogContentStoreFor(teamId: string): CatalogContentStore {
  const known = stores.get(teamId);
  if (known) return known.store;
  const actor = privateCacheActor();
  let storage: Storage | null = null;
  try {
    storage = window.localStorage;
  } catch {
    // Without storage the change lives as long as the page.
  }
  const store = createCatalogContentStore({
    teamId,
    onSettled: trackCatalogContentSettled,
    record: actor && storage ? catalogContentRecordFor(actor, teamId, storage) : null,
    locks: typeof navigator === 'undefined' ? null : (navigator.locks ?? null)
  });
  stores.set(teamId, { store, actor });
  return store;
}

const EMPTY: CatalogContentSnapshot = { batch: null, changing: NONE };

export function useCatalogContentStore(store: CatalogContentStore | null): CatalogContentSnapshot {
  return useSyncExternalStore(
    listener => (store ? store.subscribe(listener) : () => undefined),
    () => (store ? store.getSnapshot() : EMPTY),
    () => EMPTY
  );
}
