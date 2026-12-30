/**
 * One person's projects on every computer they work on (087): the copies this browser keeps
 * (store.ts), kept level with the server's (api/studio-projects.ts).
 *
 * Work never waits for the network. A project is opened from this browser and saved into it;
 * the server is told a moment later, and is asked what the person's other computers did when
 * the Studio is opened and when its tab is looked at again. Without a connection, or with a
 * server that has no such functions yet, everything works as on one computer.
 *
 * Nothing is lost:
 * - a save names the server's revision it was made from. When another computer has written
 *   since, the two versions are made one where only one of them changed the work; where both
 *   did, the other one is put beside this one as a project of its own, and this one, which the
 *   person is looking at, goes on;
 * - what arrives never lands on a change that was not sent yet, nor on a project that is being
 *   changed in this tab or is making something;
 * - a project removed on another computer goes from here too, unless the person changed it here
 *   since: an export that ended meanwhile does not bring it back.
 */

import {
  ProjectRefused,
  ProjectServerMissing,
  type ProjectChange,
  type ProjectServer,
  type ServerProject
} from '../../api/studio-projects';
import { projectWorking } from '../activity';
import { studioAttempt } from '../diagnostics';
import {
  keptProjects,
  projectStore,
  putBeside,
  summaryOf,
  type KeptProject,
  type KeptProjects
} from './store';
import {
  ProjectUnreachable,
  READY_LIMIT,
  type ProjectStore,
  type ReadyVideo,
  type StudioProject,
  type StudioProjectSummary
} from './types';
import { begunId, wasBegun } from './begun';
import { projectAtRest } from './useProject';

/** A change is sent this long after it was made, and then at most this often while work goes on. */
export const SEND_DELAY_MS = 2_000;
export const SEND_EVERY_MS = 6_000;
/** Coming back to the tab looks for other computers' changes at most this often. */
export const LOOK_EVERY_MS = 10_000;
/** A round that failed is tried again after this, then after twice that, up to ten minutes. */
export const RETRY_MS = 20_000;
/** How long a project, and a first list, are waited for before the person is told. */
const OPEN_WAIT_MS = 10_000;
const LIST_WAIT_MS = 25_000;
/** Another tab's round is waited for this long. */
const TAB_WAIT_MS = 30_000;
/** The newest projects of other computers are read before they are asked for. */
const READ_AHEAD = 12;
/** How many of them are read at the same moment: the first visit is not one read after another. */
const READ_TOGETHER = 4;

export interface ProjectSyncOptions {
  server: ProjectServer;
  /** This browser, as the server knows it (studio/device.ts). */
  device: string;
  /**
   * One project out of two that were the same at `was`: whose work it is, with its data (`ours`
   * itself when there is nothing to add to it). Null when both sides changed the work.
   */
  merge?(
    tool: string,
    was: unknown,
    ours: unknown,
    theirs: unknown
  ): Promise<{ side: 'ours' | 'theirs'; data: unknown } | null>;
  /** Another version of a project, of another computer or tab, was put beside it: this one. */
  onBeside?(project: StudioProjectSummary): void;
}

/** Changed here since the server was told. */
const unsent = (project: KeptProject) =>
  !project.removed && project.data !== undefined && project.sent !== project.revision;

/** Nobody is changing the project in this tab, and nothing is being made in it. */
const atRest = (id: string) => projectAtRest(id) && !projectWorking(id);

type Shown = Pick<
  StudioProject,
  'name' | 'cover' | 'variations' | 'durationMs' | 'ready' | 'createdAt' | 'updatedAt'
>;

/** What the list shows of a project, kept here or as another browser wrote it. */
function shownOf(summary: unknown): Shown {
  const row = (summary && typeof summary === 'object' ? summary : {}) as Partial<Shown>;
  const number = (value: unknown, instead: number) =>
    typeof value === 'number' && Number.isFinite(value) ? value : instead;
  return {
    name: typeof row.name === 'string' ? row.name : '',
    cover: typeof row.cover === 'string' ? row.cover : null,
    variations: number(row.variations, 0),
    durationMs: typeof row.durationMs === 'number' ? row.durationMs : null,
    ready: Array.isArray(row.ready) ? row.ready : [],
    createdAt: number(row.createdAt, 0),
    updatedAt: number(row.updatedAt, 0)
  };
}

/** The finished videos of both sides, newest first. */
function bothReady(a: readonly ReadyVideo[], b: readonly ReadyVideo[]): ReadyVideo[] {
  const seen = new Set<string>();
  return [...a, ...b]
    .sort((x, y) => y.at - x.at)
    .filter(video => !seen.has(video.id) && seen.add(video.id))
    .slice(0, READY_LIMIT);
}

/** The server's version as a record here. */
function versionOf({ id, tool, summary, data, revision }: ServerProject): KeptProject {
  return { ...shownOf(summary), id, tool, data, revision: 1, base: revision };
}

function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('TIMEOUT')), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** One tab of the browser at a time: they keep the same records. */
async function alone(scope: string, work: () => Promise<void>): Promise<void> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks) return work();
  await locks.request(`soty-studio/${scope}`, { signal: AbortSignal.timeout(TAB_WAIT_MS) }, work);
}

export class SyncedProjects implements ProjectStore {
  readonly #options: ProjectSyncOptions;
  readonly #scope: string;
  readonly #kept: KeptProjects;
  readonly #here: ProjectStore;
  /** Ids given out for projects that are not saved yet: no other computer has them. */
  readonly #begun = new Set<string>();
  readonly #sentAt = new Map<string, number>();
  /** Revisions the server would not take: not offered again until the project changes. */
  readonly #refused = new Map<string, number>();
  /** What a round has to see to; one that looks for news goes over every project. */
  #touched = new Set<string>();
  /** The last change of the server's heard here; 0 asks for all there are. */
  #heard = 0;
  /** All there are were heard. */
  #level = false;
  /** The server has no such functions: this browser is all there is. */
  #missing = false;
  #lookedAt = -Infinity;
  #running: Promise<void> | null = null;
  #again = false;
  #look = false;
  #failures = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #due = 0;

  constructor(scope: string, options: ProjectSyncOptions) {
    this.#options = options;
    this.#scope = scope;
    this.#kept = keptProjects(scope);
    this.#here = projectStore(scope, this.#kept);
  }

  // ------------------------------------------------------------ the store

  async list() {
    const here = await this.#here.list();
    if (here.length || this.#level || this.#missing) return here;
    // The first visit from this computer: what the server has is waited for.
    await within(LIST_WAIT_MS, this.sync(true)).catch(() => undefined);
    const found = await this.#here.list();
    // «There are none» is said only by the one who knows.
    if (!found.length && !this.#level && !this.#missing) throw new ProjectUnreachable();
    return found;
  }

  async open<Data>(id: string) {
    const found = await this.#kept.get(id);
    const behind = found
      ? found.newer !== undefined && !found.removed && !unsent(found)
      : !this.begun(id);
    if (behind && !this.#missing) {
      try {
        await within(OPEN_WAIT_MS, this.#read(id));
      } catch (error) {
        this.#missing ||= error instanceof ProjectServerMissing;
        // An older version kept here is worked on, and settled with the newer one when sent.
        const refused = this.#missing || error instanceof ProjectRefused;
        if (found ? found.data === undefined : !refused) throw new ProjectUnreachable();
      }
    }
    return this.#here.open<Data>(id);
  }

  async save<Data>(project: Omit<StudioProject<Data>, 'updatedAt'>, how?: { aside?: boolean }) {
    const result = await this.#here.save(project, how);
    if (result.state === 'saved') {
      const since = Date.now() - (this.#sentAt.get(project.id) ?? 0);
      // Behind another tab or on the way out there may be no later.
      const leaving = typeof document !== 'undefined' && document.visibilityState === 'hidden';
      this.#touch(project.id, leaving ? 0 : Math.max(SEND_DELAY_MS, SEND_EVERY_MS - since));
    }
    return result;
  }

  async beside(version: StudioProject) {
    return this.#besideNow(await this.#here.beside(version));
  }

  async remove(id: string) {
    await this.#kept.change(id, found =>
      // The server is told, even of one it may not have: it may be on its way there now.
      found ? { ...summaryOf(found), base: found.base, removed: true } : undefined
    );
    this.#kept.changed(id);
    this.#touch(id, 0);
  }

  begin() {
    const id = begunId();
    this.#begun.add(id);
    return id;
  }

  begun(id: string) {
    return this.#begun.has(id) || wasBegun(id);
  }

  refresh(): void {
    if (Date.now() - this.#lookedAt < LOOK_EVERY_MS) return;
    this.#lookedAt = Date.now();
    void this.sync(true);
  }

  subscribe(listener: (arrived?: string) => void) {
    return this.#kept.subscribe(listener);
  }

  /** While the Studio is there: looks now, and whenever the person or the network comes back. */
  watch(): () => void {
    const seen = () => {
      if (document.visibilityState === 'visible') this.refresh();
      // Leaving: what waits for its moment goes now.
      else if (this.#timer !== undefined) void this.sync();
    };
    const online = () => {
      this.#lookedAt = -Infinity;
      this.refresh();
    };
    document.addEventListener('visibilitychange', seen);
    window.addEventListener('focus', seen);
    window.addEventListener('online', online);
    this.refresh();
    return () => {
      document.removeEventListener('visibilitychange', seen);
      window.removeEventListener('focus', seen);
      window.removeEventListener('online', online);
      if (this.#timer !== undefined) void this.sync();
    };
  }

  // ------------------------------------------------------------ level with the server

  /**
   * One round: what was taken away here is told, what changed there is heard when `look` asks
   * for it, what changed here is sent, and the newest of what is only there is read. Resolves
   * when it is over, however it went; a round asked for during another one follows it.
   */
  sync(look = false): Promise<void> {
    if (this.#missing) return Promise.resolve();
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#look ||= look;
    this.#again = true;
    return (this.#running ??= this.#rounds().finally(() => {
      this.#running = null;
    }));
  }

  async #rounds(): Promise<void> {
    while (this.#again) {
      this.#again = false;
      const look = this.#look;
      this.#look = false;
      try {
        await alone(this.#scope, () => this.#round(look));
        this.#failures = 0;
      } catch (error) {
        if (error instanceof ProjectServerMissing) this.#missing = true;
        // Refused whole (no access to the space's tools now): nothing to wait for or try again.
        else if (error instanceof ProjectRefused) this.#level = true;
        else {
          // Cut short somewhere: the next one goes over everything.
          this.#look = true;
          this.#wake(Math.min(RETRY_MS * 2 ** this.#failures, 600_000));
          this.#failures += 1;
        }
        return;
      }
    }
  }

  /** The next round sees to project `id`, in `delay` at the latest. */
  #touch(id: string, delay: number): void {
    this.#touched.add(id);
    // Without a connection the next try has its time already.
    if (!this.#failures || this.#timer === undefined) this.#wake(delay);
  }

  #wake(delay: number): void {
    if (this.#missing) return;
    const due = Date.now() + delay;
    if (this.#timer !== undefined && this.#due <= due) return;
    clearTimeout(this.#timer);
    this.#due = due;
    this.#timer = setTimeout(() => void this.sync(), delay);
  }

  async #round(look: boolean): Promise<void> {
    const touched = this.#touched;
    this.#touched = new Set();
    if (look) await this.#listen();
    const projects = look
      ? await this.#kept.all()
      : (await Promise.all([...touched].map(id => this.#kept.get(id)))).filter(
          project => project !== undefined
        );
    projects.sort((a, b) => b.updatedAt - a.updatedAt);

    for (const { id, removed } of projects) {
      if (!removed) continue;
      await this.#options.server.remove(id);
      // Left alone when the project was made again in the meantime.
      await this.#kept.change(id, found => (found?.removed ? null : undefined));
    }
    for (const { id, revision } of projects.filter(unsent))
      try {
        await this.#send(id);
      } catch (error) {
        if (!(error instanceof ProjectRefused)) throw error;
        // This one stays here; the others go on.
        this.#refused.set(id, revision);
        studioAttempt('project', 'server')('failed', 'failed');
      }
    const behind = projects.filter(project => project.newer !== undefined && !unsent(project));
    const ahead = behind.slice(0, READ_AHEAD);
    // In turns of a few, the newest first; one that fails ends the round, as it did.
    for (let from = 0; from < ahead.length; from += READ_TOGETHER)
      await Promise.all(
        ahead.slice(from, from + READ_TOGETHER).map(({ id }) => {
          if (atRest(id)) return this.#read(id);
          this.#touch(id, SEND_EVERY_MS);
          return undefined;
        })
      );
  }

  /** Hears what changed on the server since the last time, all of it the first time. */
  async #listen(): Promise<void> {
    const whole = this.#heard === 0;
    const there = new Set<string>();
    let news = false;
    for (;;) {
      const changes = await this.#options.server.changes(this.#heard);
      for (const change of changes) {
        there.add(change.id);
        if (await this.#hear(change)) news = true;
        this.#heard = change.seq;
      }
      if (!changes.length) break;
    }
    // Whoever waits to know whether there is anything learns it now.
    if (!this.#level) news = true;
    this.#level = true;
    if (whole)
      for (const { id, base } of await this.#kept.all())
        if (base !== undefined && !there.has(id))
          // The server had it once and has no word of it now: it is sent there again.
          await this.#kept.change(id, found =>
            found ? { ...found, base: undefined, sent: undefined } : undefined
          );
    if (news) this.#kept.announce();
  }

  /** One change on the server; true when the list here is another one for it. */
  async #hear(change: ProjectChange): Promise<boolean> {
    const { id, tool, revision, device, removed } = change;
    let news = false;
    let gone = false;
    await this.#kept.change(id, found => {
      if (!found && removed) return undefined;
      if (found?.removed || revision <= Math.max(found?.base ?? 0, found?.newer ?? 0))
        return undefined;
      // This browser's own save, whose answer was lost: what waits is made from it.
      if (found && device === this.#options.device) return { ...found, base: revision };
      // Changed here too: settled when it is sent.
      if (found && unsent(found)) return undefined;
      if (found && removed) {
        gone = atRest(id);
        // What goes on in it here ends first: then it is asked for, and is not there (`#read`).
        return gone ? null : { ...found, newer: revision };
      }
      news = true;
      return {
        ...(found ?? { id, tool, revision: 0 }),
        ...shownOf(change.summary),
        newer: revision
      };
    });
    if (gone) this.#kept.announce(id);
    return news;
  }

  /** Takes the server's version, unless something here was not sent or goes on now. */
  async #read(id: string): Promise<void> {
    const theirs = await this.#options.server.open(id);
    let arrived = false;
    await this.#kept.change(id, found => {
      if (found && (found.removed || unsent(found) || !atRest(id))) return undefined;
      if (!theirs) {
        // Removed there since it was heard of.
        arrived = found?.newer !== undefined;
        return arrived ? null : undefined;
      }
      if (found?.data !== undefined && theirs.revision <= (found.base ?? 0))
        return { ...found, newer: undefined };
      arrived = true;
      const revision = (found?.revision ?? 0) + 1;
      return { ...versionOf(theirs), revision, sent: revision };
    });
    if (arrived) this.#kept.announce(id);
  }

  /** Sends what waits in a project, settling it first when another computer changed it too. */
  async #send(id: string): Promise<void> {
    for (let tries = 0; tries < 5; tries += 1) {
      const ours = await this.#kept.get(id);
      if (!ours || !unsent(ours) || this.#refused.get(id) === ours.revision) return;
      const { tool, name, data, revision } = ours;
      const answer = await this.#options.server.save({
        ...{ id, tool, data },
        base: ours.base ?? 0,
        summary: shownOf(ours)
      });
      if (answer.state === 'saved') {
        this.#sentAt.set(id, Date.now());
        await this.#kept.change(id, found => {
          if (!found) return undefined;
          const { revision: base } = answer;
          if (found.removed) return { ...found, base };
          // Changed again while it was on its way: what was sent is what both sides have.
          const was = found.revision === revision ? undefined : { name, data };
          return { ...found, base, sent: revision, was, newer: undefined };
        });
        return;
      }
      if (answer.removed && ours.aside) {
        // Removed there, and nothing here is the person's: it goes, unless it was changed since.
        let gone = false;
        await this.#kept.change(id, found => {
          gone = found?.revision === revision && !found.removed;
          return gone ? null : undefined;
        });
        if (!gone) continue;
        this.#kept.announce(id);
        return;
      }
      if (answer.device === this.#options.device || answer.removed)
        await this.#kept.change(id, found => found && { ...found, base: answer.revision });
      else if (!(await this.#settle(ours))) return;
    }
  }

  /** Two computers changed the project. False: not now, somebody is working in it. */
  async #settle(ours: KeptProject): Promise<boolean> {
    const { id, was } = ours;
    const theirs = await this.#options.server.open(id);
    // Removed in between: the next try is told so.
    if (!theirs) return true;
    const version = versionOf(theirs);
    const { base } = version;
    // One version that two computers put beside at once is the same there and here.
    const same = JSON.stringify(ours.data) === JSON.stringify(theirs.data);
    const merged = same
      ? { side: 'ours' as const, data: ours.data }
      : was && this.#options.merge
        ? await this.#options.merge(ours.tool, was.data, ours.data, theirs.data)
        : null;
    const name = merged && ours.name === was?.name ? version.name : ours.name;
    if (!merged)
      this.#besideNow(
        await putBeside(this.#kept, `${id}/${base}`, { ...version, base: undefined })
      );
    if (!merged || (merged.data === ours.data && name === ours.name)) {
      // What is here goes on as it is, made from their revision now.
      await this.#kept.change(id, found => found && { ...found, base });
      return true;
    }
    let busy = false;
    let settled = false;
    await this.#kept.change(id, found => {
      // Changed here while the two were compared: the next try compares again.
      if (!found || found.removed || found.revision !== ours.revision) return undefined;
      busy = !atRest(id);
      if (busy) return undefined;
      settled = true;
      const revision = found.revision + 1;
      const level = merged.data === theirs.data && name === version.name;
      return {
        ...found,
        ...shownOf(merged.side === 'theirs' ? version : ours),
        name,
        ready: bothReady(ours.ready, version.ready),
        updatedAt: Math.max(ours.updatedAt, version.updatedAt),
        data: merged.data,
        revision,
        base,
        sent: level ? revision : found.sent,
        was: level ? undefined : { name: version.name, data: theirs.data },
        newer: undefined
      };
    });
    if (busy) this.#touch(id, SEND_EVERY_MS);
    if (settled) this.#kept.announce(id);
    return !busy;
  }

  /** A version was put beside its project: it is new to the server, and the person is told. */
  #besideNow(made: StudioProjectSummary | null): StudioProjectSummary | null {
    if (!made) return null;
    if (this.#running) {
      // A round of its own follows this one.
      this.#touched.add(made.id);
      this.#again = true;
    } else this.#touch(made.id, 0);
    this.#options.onBeside?.(made);
    return made;
  }
}
