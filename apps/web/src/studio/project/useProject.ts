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
 * - a tab that was left behind (`stale`) writes nothing; what it holds is dropped only when
 *   the person asks to read the newer project (`retry`);
 * - a project whose data this version cannot read (`unreadable`) is never written over.
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { uniqueProjectName } from './store';
import type { ProjectSaveState, ProjectStore, ReadyVideo, StudioProject } from './types';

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
}

export interface ProjectPatch<Data> {
  /** The person's own name for it; empty gives the video's name back. */
  name?: string;
  /** Merged over the data, or a function from the data as it is now to the new data. */
  data?: Partial<Data> | ((data: Data) => Data);
}

export interface ProjectModel<Data> {
  /** `unreadable`: the stored project is not one this version can open; nothing is written. */
  state: 'opening' | 'ready' | 'unreadable';
  project: StudioProject<Data> | null;
  saved: ProjectSaveState;
  /**
   * Goes up when the project is read from the store anew: what a screen made from the data it
   * read before (a history of edits) is of another project then, and is made again.
   */
  epoch: number;
  /** `live`: a pointer is still down, so the change is shown but not kept until a settled one. */
  update(patch: ProjectPatch<Data>, live?: boolean): void;
  /** After `failed`: writes again. After `stale`: reads the newer project, dropping this one. */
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
  #dirty = false;
  #saving = false;
  #stale = false;
  #failed = false;
  #disposed = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** Changes made before the project was open; applied in order the moment it is. */
  #early: { patch: ProjectPatch<Data>; live: boolean }[] = [];
  #detach: (() => void) | null = null;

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

  /** Opens the project; a missing one is a new one that is made when its video arrives. */
  async start(): Promise<void> {
    this.#attach();
    let record: StudioProject<unknown> | null = null;
    let broken = false;
    try {
      record = await this.store.open<unknown>(this.id);
    } catch {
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
      this.#revision = record.revision;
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
    this.#shown = null;
    this.#dirty = true;
    this.#publish('ready');
    this.#schedule();
  }

  /** After `failed`: write again now. After `stale`: read the newer project. */
  retry(): void {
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
    void this.#pump();
  }

  /** Leaves the screen: what is waiting is written now, and the write finishes by itself. */
  dispose(): void {
    if (this.#disposed) return;
    this.flush();
    this.#disposed = true;
    clearTimeout(this.#retryTimer);
    this.#detach?.();
    this.#detach = null;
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
    } else if (after && (!before || name === '' || name === withoutExtension(before.name))) {
      // Named after the video until the person gives it a name of their own.
      name = withoutExtension(after.name);
    }
    return { ...base, name, data, ...this.blueprint.summary(data) };
  }

  #saveable(): boolean {
    return Boolean(this.#committed && this.blueprint.video(this.#committed.data));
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
    if (this.#saving) return;
    this.#saving = true;
    try {
      while (this.#dirty && !this.#stale && this.#committed && this.#saveable()) {
        let project = this.#committed;
        if (this.#revision === 0) project = await this.#withFreeName(project);
        this.#dirty = false;
        const { updatedAt, ...record } = project;
        void updatedAt;
        let result: { state: ProjectSaveState; revision: number };
        try {
          result = await this.store.save<Data>({ ...record, revision: this.#revision });
        } catch {
          result = { state: 'failed', revision: this.#revision };
        }
        if (result.state === 'saved') {
          this.#revision = result.revision;
          this.#failed = false;
        } else if (result.state === 'stale') {
          this.#stale = true;
          this.#failed = false;
        } else {
          // Nothing was written: it stays to be written, and is tried again.
          this.#failed = true;
          this.#dirty = true;
          this.#armRetry();
          break;
        }
      }
    } finally {
      this.#saving = false;
      this.#publish('ready');
    }
  }

  /**
   * A new project called after its video takes «(2)», «(3)» when another project already has
   * that name. Asked once, before the first save; a name that cannot be checked is kept.
   */
  async #withFreeName(project: StudioProject<Data>): Promise<StudioProject<Data>> {
    if (!project.name) return project;
    let others: string[];
    try {
      others = (await this.store.list()).filter(entry => entry.id !== this.id).map(e => e.name);
    } catch {
      return project;
    }
    // A change made while the list was read is in `committed`, and is the one to save.
    const now = this.#committed ?? project;
    const name = uniqueProjectName(project.name, others);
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
      const data = this.blueprint.parse(record.data);
      if (data === null) {
        this.#publish('unreadable', null);
        return;
      }
      this.#committed = { ...record, data };
      this.#revision = record.revision;
      this.#dirty = false;
      this.#epoch += 1;
    } else {
      // Removed in the other tab. What is here is the person's work, so it is made again.
      this.#revision = 0;
      this.#dirty = true;
    }
    this.#shown = null;
    this.#stale = false;
    this.#publish('ready');
    if (this.#dirty) this.flush();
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
