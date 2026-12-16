/**
 * One open project and its saving. A tool reads `project.data` and changes it with `update`;
 * the saving is the Studio's: 300 ms after the last change, at once when the page is hidden
 * or left, never while a drag is still going, never for a project that has no video yet.
 *
 * The session lives outside React (a plain object with a subscription) so a save that is
 * still running when the screen closes finishes on its own, and so the rules can be tested
 * without drawing anything.
 *
 * Three things the person's work depends on:
 * - one save at a time, each from what the project is when it starts, so a change made while
 *   a save runs is never skipped and a slower write never lands over a newer one;
 * - what was saved in another tab meanwhile is made one with what is here, where only one of the
 *   two changed the work. Where both did, this one is left behind (`stale`) and writes nothing;
 *   what it holds is dropped only when the person asks to read the newer project (`retry`);
 * - a project whose data this version cannot read (`unreadable`) is never written over, and one
 *   that only the server has is not taken for a new one while the server does not answer
 *   (`unreachable`).
 *
 * A version made in another tab or on another computer is put on screen by itself, when nothing
 * here is being changed (`atRest`); the store looks at the same before it puts it in place of
 * what it keeps. A screen is made again only for other work, and not while it is making
 * something: an export that waits its turn would go with it.
 *
 * A project that is open, on screen or working out of sight, is changed through its session and
 * never past it: a write it does not know of would leave it behind, and what it makes next (a
 * finished export) would not be kept. `renameProject` is that rule for the home.
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { projectWorking, subscribeStudioWork } from '../activity';
import { freeProjectName } from './store';
import {
  ProjectUnreachable,
  type ProjectSaveState,
  type ProjectStore,
  type ReadyVideo,
  type StudioProject
} from './types';

/** What a tool says about its data, so the Studio can keep, name and list it. */
export interface ProjectBlueprint<Data> {
  tool: string;
  /** The data of a project that has just been made. */
  blank(): Data;
  /** Reads what was stored; null for anything this version does not understand. */
  parse(raw: unknown): Data | null;
  /** The video the project is made of; null while there is none, and then nothing is saved. */
  video(data: Data): { name: string } | null;
  /** What the list shows under the name. */
  summary(data: Data): {
    cover: string | null;
    variations: number;
    durationMs: number | null;
    ready: readonly ReadyVideo[];
  };
  /**
   * What of the data is the person's work, to be compared. A screen goes on as it is when only
   * the rest was changed elsewhere; without this any change makes it again.
   */
  work?(data: Data): string;
  /** One project out of two that were the same at `was`; null when both changed the work. */
  merge?(
    was: unknown,
    ours: unknown,
    theirs: unknown
  ): { side: 'ours' | 'theirs'; data: unknown } | null;
}

export interface ProjectPatch<Data> {
  /** The person's own name for it; empty gives the video's name back. */
  name?: string;
  /** Merged over the data, or a function from the data as it is now to the new data. */
  data?: Partial<Data> | ((data: Data) => Data);
}

export interface ProjectModel<Data> {
  /**
   * `unreadable`: the stored project is not one this version can open; nothing is written.
   * `unreachable`: it was made on another computer and could not be read from the server.
   */
  state: 'opening' | 'ready' | 'unreadable' | 'unreachable';
  project: StudioProject<Data> | null;
  saved: ProjectSaveState;
  /**
   * Goes up when other work is read from the store: what a screen made from the data it read
   * before (a history of edits) is of another project then, and is made again.
   */
  epoch: number;
  /** `live`: a pointer is still down, so the change is shown but not kept until a settled one. */
  update(patch: ProjectPatch<Data>, live?: boolean): void;
  /**
   * After `failed`: writes again. After `stale`: reads the newer project, dropping this one.
   * After `unreachable`: asks for it again.
   */
  retry(): void;
}

interface Snapshot<Data> {
  state: ProjectModel<Data>['state'];
  project: StudioProject<Data> | null;
  saved: ProjectSaveState;
  epoch: number;
}

export const SAVE_DELAY_MS = 300;
/** A failed save is tried again by itself after this long. */
export const SAVE_RETRY_MS = 10_000;

/** A project is called after its video until the person gives it a name of their own. */
export const withoutExtension = (name: string) => name.replace(/\.[A-Za-z0-9]{1,5}$/u, '').trim();

/** The video's own name, with the number that a second project of one name takes. */
const calledAfter = (name: string, video: string) => {
  const own = withoutExtension(video);
  return name.startsWith(own) && /^( \(\d+\))?$/u.test(name.slice(own.length));
};

/** The projects open in this tab, by id. */
const openSessions = new Map<string, Pick<ProjectSession<unknown>, 'rename' | 'atRest'>>();

/** Nothing of project `id` is being changed or written in this tab. */
export const projectAtRest = (id: string): boolean => openSessions.get(id)?.atRest ?? true;

/** Gives a project a name from outside it; an open one takes the name itself. */
export async function renameProject(
  store: ProjectStore,
  id: string,
  name: string
): Promise<ProjectSaveState> {
  const taken = await openSessions.get(id)?.rename(name);
  if (taken) return taken;
  const source = await store.open(id);
  return source ? (await store.save({ ...source, name })).state : 'failed';
}

export class ProjectSession<Data> {
  readonly id: string;
  #listeners = new Set<() => void>();
  #snapshot: Snapshot<Data> = { state: 'opening', project: null, saved: 'saved', epoch: 0 };
  #epoch = 0;
  /** What is saved: every settled change is in it. */
  #committed: StudioProject<Data> | null = null;
  /** `committed` with the live changes of a drag over it; null when none. */
  #shown: StudioProject<Data> | null = null;
  #revision = 0;
  /** The project as it was in the store at `revision`; null while it is not there. */
  #level: Pick<StudioProject<unknown>, 'name' | 'data'> | null = null;
  /** The store has come to a newer one, which is read as soon as nothing goes on here. */
  #behind = false;
  /** The name in the store; null while the project is not there. */
  #storedName: string | null = null;
  /** The name the person typed; it stays as typed, even when another project has it. */
  #typedName: string | null = null;
  #dirty = false;
  #opened: Promise<void> | null = null;
  #saving: Promise<void> | null = null;
  #stale = false;
  #failed = false;
  #disposed = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** Changes made before the project was open; applied in order the moment it is. */
  #early: { patch: ProjectPatch<Data>; live: boolean }[] = [];
  #detach: (() => void) | null = null;
  #unsubscribe: (() => void)[] = [];

  constructor(
    private readonly store: ProjectStore,
    id: string,
    private readonly blueprint: ProjectBlueprint<Data>
  ) {
    this.id = id;
  }

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  readonly get = (): Snapshot<Data> => this.#snapshot;

  get atRest(): boolean {
    return !(this.#dirty || this.#saving || this.#shown || this.#stale || this.#failed);
  }

  /** Opens the project; a missing one is a new one that is made when its video arrives. */
  start(): Promise<void> {
    openSessions.set(this.id, this);
    return (this.#opened ??= this.#open());
  }

  async #open(): Promise<void> {
    this.#attach();
    if (!this.#unsubscribe.length)
      this.#unsubscribe = [
        this.store.subscribe(arrived => {
          if (arrived === this.id) void this.#renew();
        }),
        // Asked a moment later: between two of its labels a project looks idle.
        subscribeStudioWork(() => {
          if (this.#behind) setTimeout(() => void this.#catchUp());
        })
      ];
    let record: StudioProject<unknown> | null = null;
    let broken = false;
    try {
      record = await this.store.open<unknown>(this.id);
    } catch (error) {
      if (this.#disposed) return;
      if (error instanceof ProjectUnreachable) {
        this.#opened = null;
        this.#publish('unreachable', null);
        return;
      }
      // Storage cannot be read: work goes on in memory and says it was not kept.
      broken = true;
    }
    if (this.#disposed) return;
    if (record) {
      const data = this.blueprint.parse(record.data);
      if (data === null) {
        this.#publish('unreadable', null);
        return;
      }
      this.#committed = { ...record, data };
      this.#level = record;
      this.#revision = record.revision;
      this.#storedName = record.name;
    } else {
      const now = Date.now();
      const data = this.blueprint.blank();
      this.#committed = {
        id: this.id,
        tool: this.blueprint.tool,
        name: '',
        ...this.blueprint.summary(data),
        createdAt: now,
        updatedAt: now,
        revision: 0,
        data
      };
      this.#revision = 0;
      this.#failed = broken;
      this.#dirty = false;
    }
    const early = this.#early;
    this.#early = [];
    for (const entry of early) this.update(entry.patch, entry.live);
    this.#publish('ready');
    if (broken) this.#armRetry();
  }

  update(patch: ProjectPatch<Data>, live = false): void {
    if (this.#disposed) return;
    if (!this.#committed) {
      this.#early.push({ patch, live });
      return;
    }
    if (live) {
      this.#shown = this.#applied(this.#shown ?? this.#committed, patch);
      this.#publish('ready');
      return;
    }
    // A settled change carries the whole result of a drag, so what was shown over it is let go.
    this.#committed = this.#applied(this.#committed, patch);
    if (patch.name !== undefined) this.#typedName = patch.name.trim() || null;
    this.#shown = null;
    this.#dirty = true;
    this.#publish('ready');
    this.#schedule();
  }

  /** The person's name for it, written now; null when this session may not write the project. */
  async rename(name: string): Promise<ProjectSaveState | null> {
    await this.#opened;
    if (this.#disposed || this.#stale || !this.#committed) return null;
    this.update({ name });
    this.flush();
    await this.#saving;
    return this.#savedState();
  }

  /** After `failed`: write again now. After `stale` or `unreachable`: read the project. */
  retry(): void {
    if (!this.#disposed && this.#snapshot.state === 'unreachable') {
      this.#publish('opening', null);
      void this.start();
    }
    if (this.#disposed || !this.#committed) return;
    if (this.#stale) void this.#reread();
    else {
      this.#dirty = true;
      this.flush();
    }
  }

  /** Starts saving what is not saved yet, without waiting for the delay. */
  flush(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    // With something due the pump waits for the store before it ends, so it is kept here first.
    if (!this.#saving && this.#due()) this.#saving = this.#pump();
  }

  /** Leaves the screen: what is waiting is written now, and the write finishes by itself. */
  dispose(): void {
    if (this.#disposed) return;
    this.flush();
    this.#disposed = true;
    if (openSessions.get(this.id) === this) openSessions.delete(this.id);
    clearTimeout(this.#retryTimer);
    this.#detach?.();
    this.#detach = null;
    for (const stop of this.#unsubscribe) stop();
    this.#listeners.clear();
  }

  // ------------------------------------------------------------ inside

  #applied(base: StudioProject<Data>, patch: ProjectPatch<Data>): StudioProject<Data> {
    const data =
      typeof patch.data === 'function'
        ? patch.data(base.data)
        : patch.data
          ? { ...base.data, ...patch.data }
          : base.data;
    const before = this.blueprint.video(base.data);
    const after = this.blueprint.video(data);
    let name = base.name;
    if (patch.name !== undefined) {
      name = patch.name.trim() || (after ? withoutExtension(after.name) : '');
    } else if (
      after &&
      (!name || (before && before.name !== after.name && calledAfter(name, before.name)))
    ) {
      // Named after the video until the person gives it a name of their own.
      name = withoutExtension(after.name);
    }
    return { ...base, name, data, ...this.blueprint.summary(data) };
  }

  #saveable(): boolean {
    return Boolean(this.#committed && this.blueprint.video(this.#committed.data));
  }

  /** Something waits to be written, and this session may write it. */
  #due(): boolean {
    return this.#dirty && !this.#stale && this.#saveable();
  }

  #schedule(): void {
    clearTimeout(this.#timer);
    if (!this.#saveable() || this.#stale) return;
    this.#timer = setTimeout(() => this.flush(), SAVE_DELAY_MS);
  }

  #armRetry(): void {
    clearTimeout(this.#retryTimer);
    this.#retryTimer = setTimeout(() => {
      if (this.#failed && !this.#disposed) this.flush();
    }, SAVE_RETRY_MS);
  }

  async #pump(): Promise<void> {
    try {
      while (this.#due() && this.#committed) {
        const project = await this.#named(this.#committed);
        this.#dirty = false;
        const state = await this.#write(project).catch(() => 'failed' as const);
        this.#failed = state === 'failed';
        if (state === 'stale') this.#stale = true;
        if (state === 'failed') {
          // Nothing was written: it stays to be written, and is tried again.
          this.#dirty = true;
          this.#armRetry();
          break;
        }
      }
    } finally {
      this.#saving = null;
      this.#publish('ready');
      void this.#catchUp();
    }
  }

  async #write(project: StudioProject<Data>): Promise<ProjectSaveState> {
    const { state, revision } = await this.store.save({ ...project, revision: this.#revision });
    if (state === 'saved') {
      this.#level = project;
      this.#revision = revision;
      this.#storedName = project.name;
    }
    return state === 'stale' ? this.#join() : state;
  }

  /**
   * The project was saved elsewhere since. Where only one of the two changed the work, they are
   * made one: here, and what is more than was saved there waits to be written (`dirty`), or past
   * a screen that has to go on as it is. `stale` when both did.
   */
  async #join(): Promise<ProjectSaveState> {
    const theirs = await this.store.open<unknown>(this.id);
    const [was, ours] = [this.#level, this.#committed];
    const merged =
      was && ours && theirs && this.blueprint.merge?.(was.data, ours.data, theirs.data);
    const data = merged && this.blueprint.parse(merged.data);
    if (!data) return 'stale';
    const name = ours.name === was.name ? theirs.name : ours.name;
    const joined = { ...theirs, ...this.blueprint.summary(data), name, data };
    const more = merged.data !== theirs.data || name !== theirs.name;
    if (!this.#mustWait(data)) {
      this.#put(joined, theirs);
      this.#dirty = more;
      return 'saved';
    }
    this.#behind = true;
    if (!more) return 'saved';
    const { state } = await this.store.save(joined);
    if (state !== 'stale') return state;
    // Saved elsewhere once more: the next round joins the two.
    this.#dirty = true;
    return 'saved';
  }

  /**
   * A project called after its video takes «(2)», «(3)» when another one already has that name.
   * Asked only before such a name is written for the first time.
   */
  async #named(project: StudioProject<Data>): Promise<StudioProject<Data>> {
    const automatic = withoutExtension(this.blueprint.video(project.data)?.name ?? '');
    if (project.name !== automatic || [this.#storedName, this.#typedName].includes(automatic))
      return project;
    const name = await freeProjectName(this.store, project.name, this.id);
    // A change made while the list was read is in `committed`, and is the one to save.
    const now = this.#committed ?? project;
    if (name === project.name || now.name !== project.name) return now;
    this.#committed = { ...now, name };
    this.#publish('ready');
    return this.#committed;
  }

  async #reread(): Promise<void> {
    let record: StudioProject<unknown> | null;
    try {
      record = await this.store.open<unknown>(this.id);
    } catch {
      return;
    }
    if (this.#disposed || !this.#stale) return;
    if (record) {
      this.#take(record);
      return;
    }
    // Removed in the other tab. What is here is the person's work, so it is made again.
    this.#gone();
    this.#dirty = true;
    this.#shown = null;
    this.#stale = false;
    this.#publish('ready');
    this.flush();
  }

  /** A change made elsewhere is in the store. */
  async #renew(): Promise<void> {
    if (this.#snapshot.state === 'unreachable') this.retry();
    this.#behind = true;
    await this.#catchUp();
  }

  /** Reads what was changed elsewhere, unless something goes on here: then it is asked again. */
  async #catchUp(): Promise<void> {
    if (!this.#behind || !this.#committed || !this.atRest) return;
    let record: StudioProject<unknown> | null;
    try {
      record = await this.store.open<unknown>(this.id);
    } catch {
      return;
    }
    // Changed here while it was read: the save joins the two.
    if (this.#disposed || !this.atRest) return;
    if (record && record.revision !== this.#revision) {
      const data = this.blueprint.parse(record.data);
      if (data === null || !this.#mustWait(data)) this.#take(record);
      return;
    }
    this.#behind = false;
    // Removed there. It stays on screen, and the next change here makes it again.
    if (!record) this.#gone();
  }

  #sameWork(data: Data): boolean {
    const { work } = this.blueprint;
    return Boolean(work && this.#committed && work(this.#committed.data) === work(data));
  }

  /** `data` would make the screen again, and what goes on in it would stop with it. */
  #mustWait(data: Data): boolean {
    return (this.#shown !== null || projectWorking(this.id)) && !this.#sameWork(data);
  }

  /** The project as it is in the store now, in place of what was open. */
  #take(record: StudioProject<unknown>): void {
    const data = this.blueprint.parse(record.data);
    if (data === null) this.#publish('unreadable', null);
    else this.#put({ ...record, data }, record);
  }

  /** `project`, made from what is in the store (`level`), is what is open now. */
  #put(project: StudioProject<Data>, level: StudioProject<unknown>): void {
    if (!this.#sameWork(project.data)) {
      this.#epoch += 1;
      this.#shown = null;
    }
    this.#committed = project;
    this.#level = level;
    this.#revision = level.revision;
    this.#storedName = level.name;
    this.#dirty = false;
    this.#stale = false;
    this.#behind = false;
    this.#publish('ready');
  }

  /** The store has no such project now. */
  #gone(): void {
    this.#level = null;
    this.#revision = 0;
    this.#storedName = null;
  }

  #savedState(): ProjectSaveState {
    return this.#stale ? 'stale' : this.#failed ? 'failed' : 'saved';
  }

  #publish(state: Snapshot<Data>['state'], project?: StudioProject<Data> | null): void {
    if (this.#disposed) return;
    const shown = project === undefined ? (this.#shown ?? this.#committed) : project;
    this.#snapshot = {
      state,
      project: shown && { ...shown, revision: this.#revision },
      saved: this.#savedState(),
      epoch: this.#epoch
    };
    for (const listener of [...this.#listeners]) listener();
  }

  /** The page leaving or hiding writes what is waiting; a failed or stale save warns on leaving. */
  #attach(): void {
    if (typeof window === 'undefined' || this.#detach) return;
    const hidden = () => {
      if (document.visibilityState === 'hidden') this.flush();
    };
    const leave = () => this.flush();
    const warn = (event: BeforeUnloadEvent) => {
      if (!this.#stale && !this.#failed) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('pagehide', leave);
    window.addEventListener('beforeunload', warn);
    document.addEventListener('visibilitychange', hidden);
    this.#detach = () => {
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('visibilitychange', hidden);
    };
  }
}

const NO_SESSION = (): (() => void) => () => undefined;
const OPENING: Snapshot<never> = { state: 'opening', project: null, saved: 'saved', epoch: 0 };

/**
 * Opens project `id` of `store`. While it opens, `state` is `opening` and `project` is null; a
 * project that does not exist yet is a blank one, made the moment its video is chosen.
 */
export function useProject<Data>(
  store: ProjectStore,
  id: string,
  blueprint: ProjectBlueprint<Data>
): ProjectModel<Data> {
  const [session, setSession] = useState<ProjectSession<Data> | null>(null);
  const kept = useRef(blueprint);
  kept.current = blueprint;
  const live = useRef<ProjectSession<Data> | null>(null);

  useEffect(() => {
    const next = new ProjectSession<Data>(store, id, kept.current);
    live.current = next;
    setSession(next);
    void next.start();
    return () => {
      next.dispose();
      if (live.current === next) live.current = null;
    };
  }, [store, id]);

  // A session of the project that was open before is not shown for this one.
  const current = session?.id === id ? session : null;
  const snapshot = useSyncExternalStore(
    current ? current.subscribe : NO_SESSION,
    current ? current.get : () => OPENING,
    () => OPENING
  ) as Snapshot<Data>;

  const update = useCallback(
    (patch: ProjectPatch<Data>, liveChange = false) => live.current?.update(patch, liveChange),
    []
  );
  const retry = useCallback(() => live.current?.retry(), []);
  return { ...snapshot, update, retry };
}
