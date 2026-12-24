import { useLegacyCatalogImageSettings } from '../TeamContext';
import { usePrivateCacheSpaceEpoch } from '../private-cache-scope';
import { captureCatalogMutationOwner } from './captureCatalogMutationOwner';
import { readCatalogSnapshot } from './readCatalogSnapshot';
import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  CatalogUpdateProfile,
  CatalogUpdateProfilePatch,
  CatalogUpdateSchedule
} from '@video-compressor/shared';
import { TeamApiError, type CatalogRegistryRow, type CatalogUpdaterInterval } from '../../api/team';
import type { CatalogUpdaterClient } from './useCatalogUpdater';
import { saveCatalogProfile } from './saveCatalogProfile';
import { beginCatalogUiFlow, type CatalogUiFlow } from './analytics';

export type CatalogField = keyof CatalogUpdateProfilePatch;
export interface CatalogSnapshot {
  profile: CatalogUpdateProfile;
  interval: CatalogUpdaterInterval | null;
  nextRunAt?: string | null;
  runtimeObservedAt?: string;
}
export interface CatalogScheduleSelection {
  interval: CatalogUpdaterInterval | null;
  schedule: CatalogUpdateSchedule | null;
}
export type Value = number | boolean | CatalogUpdaterInterval | null | CatalogScheduleSelection;
export interface InlineChangeState {
  phase: 'pending' | 'saved' | 'error' | 'unknown' | 'conflict';
  field: CatalogField;
  intended: Value;
  /** `NOT_SAVED`: the write never arrived; anything else is the server's own code. */
  code?: string;
  /** What was asked of the same catalog meanwhile: written next, one after another. */
  queued?: Partial<Record<CatalogField, Value>>;
  /** The change was an undo: a retry goes back the same way. */
  undoing?: boolean;
}
/** A setting the server switched along with the asked one (091: videos off, new products off). */
export interface CatalogSettingAlong {
  field: CatalogField;
  before: boolean;
  after: boolean;
}
export interface CatalogUndo {
  catalogId: string;
  field: CatalogField;
  before: Value;
  after: Value;
  version: number;
  along?: CatalogSettingAlong[];
  invalid?: boolean;
}
interface SaveResult {
  confirmed: boolean;
  error?: unknown;
}
interface WaitingChange {
  field: CatalogField;
  value: Value;
  done: ((result: SaveResult) => void)[];
}
const SWITCHES = [
  'restitch',
  'refreshImages',
  'refreshTexts',
  'growProducts',
  'changeIds',
  'randomLinkVariation'
] as const;
/** A schedule and its interval are one choice: the later one replaces the earlier. */
const slotOf = (field: CatalogField) => (field === 'schedule' ? 'updateInterval' : field);
export const readValue = (snapshot: CatalogSnapshot, field: CatalogField): Value =>
  field === 'schedule'
    ? { interval: snapshot.interval, schedule: snapshot.profile.schedule ?? null }
    : field === 'videoVariantCount'
      ? (snapshot.profile.videoVariantCount ?? 1)
      : field === 'updateInterval'
        ? snapshot.interval
        : field === 'growCount'
          ? (snapshot.profile.growCount ?? null)
          : field === 'changeIds'
            ? (snapshot.profile.changeIds ?? true)
            : snapshot.profile[field];
const equal = (a: Value, b: Value) =>
  typeof a === 'object' && a !== null && typeof b === 'object' && b !== null
    ? a.interval === b.interval &&
      a.schedule?.time === b.schedule?.time &&
      a.schedule?.weekday === b.schedule?.weekday &&
      a.schedule?.timeZone === b.schedule?.timeZone
    : a === b;

/** The switches that differ between two versions, besides the ones that were asked for. */
export const switchedAlong = (
  before: CatalogSnapshot,
  after: CatalogSnapshot,
  asked: readonly string[]
): CatalogSettingAlong[] =>
  SWITCHES.flatMap(field => {
    const was = readValue(before, field) === true;
    const is = readValue(after, field) === true;
    return was === is || asked.includes(field) ? [] : [{ field, before: was, after: is }];
  });

/** One writer shared by the row and detail surface. No retry until an uncertain write is read back. */
export function useCatalogInlineChanges({
  teamId,
  client,
  rows,
  reload,
  onChanged
}: {
  teamId: string;
  client: CatalogUpdaterClient;
  rows: CatalogRegistryRow[];
  reload: () => void;
  onChanged?: () => void;
  clockOffsetMs?: number;
}) {
  const legacyImages = useLegacyCatalogImageSettings();
  const privateEpoch = usePrivateCacheSpaceEpoch(teamId);
  const generation = useRef(0);
  const mounted = useRef(true);
  const snapshotCache = useRef(new Map<string, CatalogSnapshot>());
  const unknownIntents = useRef(
    new Map<
      string,
      {
        base: CatalogSnapshot;
        patch: CatalogUpdateProfilePatch;
        field: CatalogField;
        value: Value;
        isUndo: boolean;
      }
    >()
  );
  /** Changes asked for while the catalog's previous one is being written (one write a version). */
  const waiting = useRef(new Map<string, WaitingChange[]>());
  /** A refusal or a conflict nobody has answered, while a newer change of its catalog is saved. */
  const unanswered = useRef(new Map<string, InlineChangeState[]>());
  const dropWaiting = () => {
    const error = new DOMException('Catalog scope changed', 'AbortError');
    unanswered.current.clear();
    const dropped = [...waiting.current.values()].flat();
    waiting.current.clear();
    for (const item of dropped) item.done.forEach(done => done({ confirmed: false, error }));
  };
  const previousScope = useRef({ teamId, client, privateEpoch });
  if (
    previousScope.current.teamId !== teamId ||
    previousScope.current.client !== client ||
    previousScope.current.privateEpoch !== privateEpoch
  ) {
    generation.current += 1;
    snapshotCache.current.clear();
    unknownIntents.current.clear();
    dropWaiting();
    previousScope.current = { teamId, client, privateEpoch };
  }
  const owner = useMemo(() => {
    const scope = previousScope.current;
    return captureCatalogMutationOwner(
      () => mounted.current && previousScope.current === scope,
      teamId
    );
  }, [teamId, client, privateEpoch]);
  const readControllers = useRef(new Set<AbortController>());
  const [snapshots, setSnapshots] = useState<Record<string, CatalogSnapshot>>({});
  const [states, setStates] = useState<Record<string, InlineChangeState>>({});
  /** The same states before their render: a second press of one tick must see the first. */
  const shownStates = useRef(states);
  shownStates.current = states;
  const [undo, setUndo] = useState<CatalogUndo[]>([]);
  const locks = useRef(new Set<string>());
  const rowById = useMemo(() => new Map(rows.map(row => [row.catalogId, row])), [rows]);
  const current = useRef({ rowById, snapshots });
  current.current = { rowById, snapshots };
  const visibleFlows = useRef(new Map<string, CatalogUiFlow>());
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current += 1;
      unknownIntents.current.clear();
      dropWaiting();
      for (const controller of readControllers.current) controller.abort();
      for (const flow of visibleFlows.current.values()) flow.cancel();
    };
  }, []);
  useEffect(() => {
    setSnapshots({});
    setStates({});
    setUndo([]);
    locks.current.clear();
  }, [teamId, client, privateEpoch]);
  const remember = (
    id: string,
    incoming: CatalogSnapshot,
    acknowledged = false
  ): CatalogSnapshot => {
    const previous = snapshotCache.current.get(id);
    if (!previous) {
      snapshotCache.current.set(id, incoming);
      return incoming;
    }
    const previousTime = Date.parse(previous.runtimeObservedAt ?? '');
    const incomingTime = Date.parse(incoming.runtimeObservedAt ?? '');
    const runtime =
      (Number.isFinite(previousTime) &&
        (!Number.isFinite(incomingTime) || incomingTime <= previousTime)) ||
      (!Number.isFinite(incomingTime) && incoming.profile.version < previous.profile.version)
        ? previous
        : incoming;
    const settings =
      incoming.profile.version > previous.profile.version ||
      (incoming.profile.version === previous.profile.version && acknowledged)
        ? incoming
        : previous;
    const merged = {
      ...runtime,
      profile: {
        ...runtime.profile,
        refreshImages: settings.profile.refreshImages,
        refreshTexts: settings.profile.refreshTexts,
        growProducts: settings.profile.growProducts,
        growCount: settings.profile.growCount,
        changeIds: settings.profile.changeIds,
        randomLinkVariation: settings.profile.randomLinkVariation,
        restitch: settings.profile.restitch,
        videoVariantCount: settings.profile.videoVariantCount,
        schedule: settings.profile.schedule,
        version: settings.profile.version,
        updatedAt: settings.profile.updatedAt
      },
      interval: settings.interval
    };
    snapshotCache.current.set(id, merged);
    return merged;
  };
  const snapshotFor = (id: string): CatalogSnapshot | undefined => {
    const row = current.current.rowById.get(id);
    return row?.profile
      ? remember(id, {
          profile: row.profile,
          interval: row.updateInterval,
          nextRunAt: row.nextRunAt,
          runtimeObservedAt: row.runtimeObservedAt
        })
      : snapshotCache.current.get(id);
  };
  const publish = (id: string, snapshot: CatalogSnapshot) => {
    const merged = remember(id, snapshot, true);
    current.current.snapshots = { ...current.current.snapshots, [id]: merged };
    setSnapshots(current.current.snapshots);
  };
  const read = async (id: string): Promise<CatalogSnapshot> => {
    if (!owner.current()) throw new DOMException('Catalog scope changed', 'AbortError');
    const controller = new AbortController();
    readControllers.current.add(controller);
    try {
      return await readCatalogSnapshot(client, teamId, id, controller.signal);
    } finally {
      readControllers.current.delete(controller);
    }
  };
  const show = (id: string, state: Omit<InlineChangeState, 'queued'>) => {
    const rest = waiting.current.get(id);
    const queued = rest?.length
      ? (Object.fromEntries(rest.map(item => [item.field, item.value])) as Partial<
          Record<CatalogField, Value>
        >)
      : undefined;
    const next = queued ? { ...state, queued } : state;
    shownStates.current = { ...shownStates.current, [id]: next };
    setStates(current => ({ ...current, [id]: next }));
  };
  const settle = (
    id: string,
    field: CatalogField,
    value: Value,
    base: CatalogSnapshot,
    snapshot: CatalogSnapshot,
    flow: CatalogUiFlow,
    isUndo: boolean
  ) => {
    publish(id, snapshot);
    // A second press that asked for what is saved by now has nothing left to write.
    const rest = (waiting.current.get(id) ?? []).filter(item => {
      if (!equal(readValue(snapshot, item.field), item.value)) return true;
      item.done.forEach(done => done({ confirmed: true }));
      return false;
    });
    if (rest.length) waiting.current.set(id, rest);
    else waiting.current.delete(id);
    const next = rest[0];
    show(
      id,
      next
        ? { phase: 'pending', field: next.field, intended: next.value }
        : { phase: 'saved', field, intended: value }
    );
    const along = switchedAlong(base, snapshot, [field]).filter(
      item => legacyImages || item.field !== 'refreshImages'
    );
    // An earlier change of the catalog can still be given back: this write left its value alone.
    const stillStands = (item: CatalogUndo) =>
      item.catalogId === id &&
      !item.invalid &&
      item.version === base.profile.version &&
      equal(readValue(snapshot, item.field), item.after) &&
      (item.along ?? []).every(other => readValue(snapshot, other.field) === other.after);
    setUndo(current => {
      const others = current
        .filter(item => !(item.catalogId === id && item.field === field))
        .map(item => (stillStands(item) ? { ...item, version: snapshot.profile.version } : item));
      return isUndo
        ? others
        : [
            ...others,
            {
              catalogId: id,
              field,
              before: readValue(base, field),
              after: value,
              version: snapshot.profile.version,
              ...(along.length ? { along } : {})
            }
          ];
    });
    visibleFlows.current.get(id)?.cancel();
    visibleFlows.current.set(id, flow);
    reload();
    onChanged?.();
  };
  const mutate = async (
    id: string,
    field: CatalogField,
    value: Value,
    undoEntry?: CatalogUndo
  ): Promise<SaveResult> => {
    const epoch = generation.current;
    const active = () => generation.current === epoch && owner.current();
    const obsolete = () => ({
      confirmed: false,
      error: new DOMException('Catalog scope changed', 'AbortError')
    });
    if (!active()) return obsolete();
    if (!legacyImages && field === 'refreshImages')
      return { confirmed: false, error: new TeamApiError('GLOBAL_IMAGE_SETTINGS_RETIRED', false) };
    if (
      locks.current.has(id) ||
      unknownIntents.current.has(id) ||
      !client.patchCatalogUpdateProfile
    )
      return { confirmed: false, error: new TeamApiError('WRONG_STATE', false) };
    const base = snapshotFor(id);
    if (!base) return { confirmed: false, error: new TeamApiError('NOT_FOUND', false) };
    if (!undoEntry && equal(readValue(base, field), value)) {
      if (shownStates.current[id] || waiting.current.has(id))
        show(id, { phase: 'saved', field, intended: value });
      return { confirmed: true };
    }
    let confirmed = false;
    let failure: unknown = new Error('Catalog save outcome is unknown');
    locks.current.add(id);
    const asked = { field, intended: value, ...(undoEntry ? { undoing: true } : {}) };
    show(id, { phase: 'pending', ...asked });
    const flow = beginCatalogUiFlow('profile', {
      count: 1,
      // The number belongs to the growth setting; analytics keeps its closed list of fields.
      field:
        field === 'schedule' ? 'updateInterval' : field === 'growCount' ? 'growProducts' : field
    });
    flow.stage(undoEntry ? 'undo_requested' : 'draft_changed');
    let expected = base;
    let writeSent = false;
    const patch = (
      field === 'schedule'
        ? {
            updateInterval: (value as CatalogScheduleSelection).interval,
            schedule: (value as CatalogScheduleSelection).schedule
          }
        : {
            [field]: value,
            // The server refuses some of these on their own: they go back together, or not at all.
            ...Object.fromEntries(undoEntry?.along?.map(item => [item.field, item.before]) ?? [])
          }
    ) as CatalogUpdateProfilePatch;
    const controller = new AbortController();
    readControllers.current.add(controller);
    const rememberUnknown = () =>
      unknownIntents.current.set(id, {
        base: expected,
        patch,
        field,
        value,
        isUndo: Boolean(undoEntry)
      });
    try {
      if (undoEntry) {
        expected = await read(id);
        if (!active()) {
          flow.cancel();
          return obsolete();
        }
        publish(id, expected);
        if (
          expected.profile.version !== undoEntry.version ||
          !equal(readValue(expected, field), undoEntry.after)
        ) {
          setUndo(current =>
            current.map(item => (item === undoEntry ? { ...item, invalid: true } : item))
          );
          show(id, { phase: 'conflict', field, intended: value, code: 'STALE_RESULT' });
          flow.fail('CONFLICT');
          return { confirmed: false, error: new TeamApiError('STALE_RESULT', false) };
        }
      }
      flow.stage('save_requested');
      const outcome = await saveCatalogProfile({
        base: expected,
        patch,
        write: () => {
          writeSent = true;
          return client.patchCatalogUpdateProfile!(
            teamId,
            id,
            expected.profile.version,
            patch,
            owner.options(controller.signal)
          );
        },
        signal: controller.signal,
        read: () => read(id),
        canContinue: active,
        onStage: stage => flow.stage(stage)
      });
      if (!active()) {
        flow.cancel();
        return obsolete();
      }
      if (outcome.kind === 'unknown') rememberUnknown();
      else unknownIntents.current.delete(id);
      if (outcome.kind === 'confirmed') {
        if ((snapshotFor(id)?.profile.version ?? 0) > outcome.snapshot.profile.version) {
          failure = new TeamApiError('STALE_RESULT', false);
          show(id, { phase: 'conflict', field, intended: value, code: 'STALE_RESULT' });
          setUndo(current =>
            current.map(item => (item.catalogId === id ? { ...item, invalid: true } : item))
          );
          flow.fail('CONFLICT');
          return { confirmed: false, error: failure };
        }

        confirmed = true;
        flow.stage('save_confirmed');
        settle(id, field, value, expected, outcome.snapshot, flow, Boolean(undoEntry));
      } else {
        failure = outcome.error;
        if ('snapshot' in outcome && outcome.snapshot) publish(id, outcome.snapshot);
        const phase =
          outcome.kind === 'rejected' || outcome.kind === 'not_saved' ? 'error' : outcome.kind;
        const code =
          outcome.kind === 'rejected'
            ? outcome.error.code
            : outcome.kind === 'not_saved'
              ? 'NOT_SAVED'
              : outcome.kind === 'conflict'
                ? 'STALE_RESULT'
                : 'UNKNOWN';
        show(id, { phase, ...asked, code });
        flow.fail(
          outcome.kind === 'conflict'
            ? 'CONFLICT'
            : outcome.kind === 'rejected' || outcome.kind === 'not_saved'
              ? outcome.error.code
              : 'UNKNOWN'
        );
      }
    } catch (cause) {
      if (!active()) {
        flow.cancel();
        return obsolete();
      }
      failure = cause;
      if (writeSent) rememberUnknown();
      show(id, {
        phase: writeSent ? 'unknown' : 'error',
        ...asked,
        // Nothing was sent: the settings are the ones on the server.
        code: writeSent ? 'UNKNOWN' : cause instanceof TeamApiError ? cause.code : 'NOT_SAVED'
      });
      flow.fail(writeSent ? 'UNKNOWN' : 'READ_FAILED');
    } finally {
      readControllers.current.delete(controller);
      if (active()) locks.current.delete(id);
    }
    return { confirmed, error: confirmed ? undefined : failure };
  };
  /**
   * Writes one change and then what was asked meanwhile. A failure stops there: the rest is kept
   * beside it, so one «Retry» sends all of it and nothing asked for goes missing without a word.
   */
  const run = async (
    id: string,
    field: CatalogField,
    value: Value,
    undoEntry?: CatalogUndo
  ): Promise<SaveResult> => {
    const epoch = generation.current;
    const result = await mutate(id, field, value, undoEntry);
    if (generation.current !== epoch) return result;
    if (result.confirmed) {
      carryOn(id);
      return result;
    }
    for (const item of waiting.current.get(id) ?? [])
      item.done.splice(0).forEach(done => done(result));
    // Refused before it was sent: what was shown as being saved is not.
    if (!locks.current.has(id) && shownStates.current[id]?.phase === 'pending')
      show(id, { phase: 'error', field, intended: value, code: 'NOT_SAVED' });
    return result;
  };
  const carryOn = (id: string) => {
    if (!owner.current() || locks.current.has(id) || unknownIntents.current.has(id)) return;
    const [next, ...rest] = waiting.current.get(id) ?? [];
    if (!next) {
      const snapshot = snapshotFor(id);
      const left = (unanswered.current.get(id) ?? []).filter(
        state => snapshot && !equal(readValue(snapshot, state.field), state.intended)
      );
      // One at a time, the newest first; the next is shown once this one is answered.
      const shown = left.pop();
      if (left.length) unanswered.current.set(id, left);
      else unanswered.current.delete(id);
      if (shown) show(id, shown);
      return;
    }
    if (rest.length) waiting.current.set(id, rest);
    else waiting.current.delete(id);
    void run(id, next.field, next.value).then(result => next.done.forEach(done => done(result)));
  };
  /**
   * What an earlier failure left beside the row goes on with the next change of the catalog. A
   * write that never arrived is sent again, as «Retry» does; a refusal or a conflict is for the
   * person to answer, so it is only shown again once the rest is saved.
   */
  const keepLeft = (id: string, field: CatalogField) => {
    const items = (waiting.current.get(id) ?? []).filter(
      item => slotOf(item.field) !== slotOf(field)
    );
    const asked = [field, ...items.map(item => item.field)].map(slotOf);
    const older = (unanswered.current.get(id) ?? []).filter(
      state => !asked.includes(slotOf(state.field))
    );
    const left = shownStates.current[id];
    if (left && ['error', 'conflict'].includes(left.phase) && !asked.includes(slotOf(left.field))) {
      if (left.code === 'NOT_SAVED' && !left.undoing)
        items.unshift({ field: left.field, value: left.intended, done: [] });
      // Beside the others, not over them: a second refusal took the first one's place unread.
      else older.push({ ...left, queued: undefined });
    }
    if (older.length) unanswered.current.set(id, older);
    else unanswered.current.delete(id);
    if (items.length) waiting.current.set(id, items);
    else waiting.current.delete(id);
  };
  /** The one way in for a new change: now, or right after the one being written. */
  const submit = (id: string, field: CatalogField, value: Value): Promise<SaveResult> => {
    if (!owner.current())
      return Promise.resolve({
        confirmed: false,
        error: new DOMException('Catalog scope changed', 'AbortError')
      });
    if (unknownIntents.current.has(id))
      return Promise.resolve({ confirmed: false, error: new TeamApiError('WRONG_STATE', false) });
    const free = !locks.current.has(id);
    if (free) {
      keepLeft(id, field);
      if (!waiting.current.has(id)) return run(id, field, value);
    }
    return new Promise(resolve => {
      const items = waiting.current.get(id) ?? [];
      const same = items.find(item => slotOf(item.field) === slotOf(field));
      waiting.current.set(id, [
        ...items.filter(item => item !== same),
        { field, value, done: [...(same?.done ?? []), resolve] }
      ]);
      if (free) return carryOn(id);
      const state = shownStates.current[id];
      if (state) show(id, state);
    });
  };
  const change = async (id: string, field: CatalogField, value: Value) =>
    (await submit(id, field, value)).confirmed;
  const undoChange = async (entry: CatalogUndo) => {
    const id = entry.catalogId;
    if (locks.current.has(id) || unknownIntents.current.has(id)) return false;
    keepLeft(id, entry.field);
    return (await run(id, entry.field, entry.before, entry)).confirmed;
  };
  /** Sends again what did not reach the server, and what was waiting behind it. */
  const retry = async (id: string) => {
    const state = shownStates.current[id];
    if (!state || !['error', 'conflict'].includes(state.phase) || locks.current.has(id)) return;
    const entry = state.undoing
      ? undo.find(item => item.catalogId === id && item.field === state.field && !item.invalid)
      : undefined;
    await run(id, state.field, state.intended, entry);
  };
  /**
   * A save started from a field of the settings window: a refusal belongs to that field and is
   * thrown back to it, so it never stays on the catalog's row after the window closes (prod
   * 2026-12-08: an out-of-range «Варіації відео» left its error on the row). An unknown outcome
   * still stays on the row, where its check lives.
   */
  const changeFromField = async (id: string, field: CatalogField, value: Value) => {
    const result = await submit(id, field, value);
    if (result.confirmed) return;
    setStates(current => {
      const state = current[id];
      if (
        !state ||
        state.field !== field ||
        state.queued ||
        !['error', 'conflict'].includes(state.phase)
      )
        return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
    throw result.error ?? new TeamApiError('PROCESS_RESULT_UNCERTAIN', true);
  };
  const saveSchedule = async (id: string, selection: CatalogScheduleSelection) => {
    const result = await submit(id, 'schedule', selection);
    if (!result.confirmed) throw result.error;
  };
  const reconcile = async (id: string) => {
    const epoch = generation.current;
    const active = () => generation.current === epoch && owner.current();
    if (!active() || locks.current.has(id)) return;
    locks.current.add(id);
    let goesOn = true;
    const flow = beginCatalogUiFlow('profile', { count: 1 });
    flow.stage('readback_requested');
    try {
      const intent = unknownIntents.current.get(id);
      if (intent) {
        const outcome = await saveCatalogProfile({
          base: intent.base,
          patch: intent.patch,
          readOnly: true,
          read: () => read(id),
          canContinue: active
        });
        if (!active()) {
          flow.cancel();
          return;
        }
        if (
          outcome.kind === 'confirmed' &&
          (snapshotFor(id)?.profile.version ?? 0) <= outcome.snapshot.profile.version
        ) {
          unknownIntents.current.delete(id);
          flow.stage('save_confirmed');
          settle(
            id,
            intent.field,
            intent.value,
            intent.base,
            outcome.snapshot,
            flow,
            intent.isUndo
          );
        } else {
          goesOn = false;
          if ('snapshot' in outcome && outcome.snapshot) publish(id, outcome.snapshot);
          const conflict = outcome.kind === 'conflict' || outcome.kind === 'confirmed';
          const missing = outcome.kind === 'not_saved';
          if (conflict || missing) unknownIntents.current.delete(id);
          if (conflict) {
            setUndo(current =>
              current.map(item => (item.catalogId === id ? { ...item, invalid: true } : item))
            );
          }
          show(id, {
            phase: conflict ? 'conflict' : missing ? 'error' : 'unknown',
            field: intent.field,
            intended: intent.value,
            code: conflict ? 'STALE_RESULT' : missing ? 'NOT_SAVED' : 'UNKNOWN',
            ...(intent.isUndo && !conflict ? { undoing: true } : {})
          });
          flow.fail(conflict ? 'CONFLICT' : missing ? outcome.error.code : 'UNKNOWN');
        }
        return;
      }
      const latest = await read(id);
      if (!active()) {
        flow.cancel();
        return;
      }
      publish(id, latest);
      setStates(current => {
        const next = { ...current };
        delete next[id];
        return next;
      });
      visibleFlows.current.set(id, flow);
      reload();
    } catch {
      if (active()) flow.fail('READ_FAILED');
      else flow.cancel();
    } finally {
      if (active()) {
        locks.current.delete(id);
        if (goesOn) carryOn(id);
      }
    }
  };
  // The connection is back: what nobody could say while it was gone is asked by itself.
  const reconcileUnknown = useRef(() => {});
  reconcileUnknown.current = () => {
    for (const id of [...unknownIntents.current.keys()]) void reconcile(id);
  };
  useEffect(() => {
    const online = () => reconcileUnknown.current();
    window.addEventListener('online', online);
    return () => window.removeEventListener('online', online);
  }, []);
  const blocked = (id: string) => locks.current.has(id) || states[id]?.phase === 'unknown';
  const delivered = (id: string) => {
    const flow = visibleFlows.current.get(id);
    flow?.stage('result_visible');
    flow?.complete();
    visibleFlows.current.delete(id);
  };
  useEffect(() => {
    const saved = Object.entries(states).filter(([, state]) => state.phase === 'saved');
    if (!saved.length) return;
    const timer = window.setTimeout(
      () =>
        setStates(current => {
          const next = { ...current };
          for (const [id, state] of saved) if (next[id] === state) delete next[id];
          return next;
        }),
      3000
    );
    return () => window.clearTimeout(timer);
  }, [states]);
  const hasPending = Object.values(states).some(
    state => state.phase === 'pending' || state.phase === 'unknown'
  );
  useEffect(() => {
    if (!hasPending) return;
    const prevent = (event: BeforeUnloadEvent) => {
      if (!owner.current()) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', prevent);
    return () => window.removeEventListener('beforeunload', prevent);
  }, [hasPending, owner]);
  return {
    snapshotFor,
    states,
    undo: legacyImages ? undo : undo.filter(entry => entry.field !== 'refreshImages'),
    change,
    changeFromField,
    saveSchedule,
    reconcile,
    /** Something is being written, or its result is unknown. */
    blocked,
    /** Nothing new is taken until the last result is known; a save on its way is no reason. */
    uncertain: (id: string) => unknownIntents.current.has(id) || states[id]?.phase === 'unknown',
    retry,
    hasPending,
    delivered,
    clearUndo: () => setUndo([]),
    undoChange
  };
}
export type CatalogInlineChanges = ReturnType<typeof useCatalogInlineChanges>;
