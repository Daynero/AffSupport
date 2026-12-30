import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ProjectRefused,
  ProjectServerMissing,
  type ProjectServer
} from '../apps/web/src/api/studio-projects';
import { blankData, mergeProjectData } from '../apps/web/src/inserts/project';
import { studioDevice } from '../apps/web/src/studio/device';
import type { MovieRecord } from '../apps/web/src/studio/export/types';
import {
  RETRY_MS,
  SEND_DELAY_MS,
  SEND_EVERY_MS,
  SyncedProjects,
  type ProjectSyncOptions
} from '../apps/web/src/studio/project/sync';
import { keptProjects, saveAsNew } from '../apps/web/src/studio/project/store';
import { ProjectUnreachable } from '../apps/web/src/studio/project/types';
import {
  ProjectSession,
  renameProject,
  type ProjectBlueprint
} from '../apps/web/src/studio/project/useProject';
import { MemoryStudioDatabase, replaceStudioDatabase } from '../apps/web/src/studio/store/db';

/** The server as `20270111100000_studio_projects.sql` behaves; its own test is `studio-projects-db`. */
class Cloud {
  rows = new Map<
    string,
    {
      tool: string;
      summary: string;
      data: string;
      revision: number;
      seq: number;
      device: string;
      removed: boolean;
    }
  >();
  seq = 0;
  saves = 0;
  down = false;
  missing = false;
  /** The next save is written, and its answer does not come back. */
  loses = false;
  refuses = new Set<string>();
  /** Reads under way now, and the most there were at one moment. */
  reading = 0;
  peak = 0;

  server(device: string): ProjectServer {
    const reached = () => {
      if (this.missing) throw new ProjectServerMissing();
      if (this.down) throw new Error('TEAM_TRANSPORT_UNAVAILABLE');
    };
    return {
      changes: async after => {
        reached();
        return [...this.rows]
          .filter(([, row]) => row.seq > after)
          .sort(([, a], [, b]) => a.seq - b.seq)
          .slice(0, 2)
          .map(([id, { tool, revision, seq, device, removed, summary }]) => ({
            ...{ id, tool, revision, seq, device, removed },
            summary: JSON.parse(summary) as unknown
          }));
      },
      open: async id => {
        reached();
        this.reading += 1;
        this.peak = Math.max(this.peak, this.reading);
        // Another read can start while this one is answered.
        for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
        this.reading -= 1;
        const row = this.rows.get(id);
        if (!row || row.removed) return null;
        const { tool, revision, seq, device, summary, data } = row;
        return {
          ...{ id, tool, revision, seq, device },
          summary: JSON.parse(summary) as unknown,
          data: JSON.parse(data) as unknown
        };
      },
      save: async ({ id, base, tool, summary, data }) => {
        reached();
        if (this.refuses.has(id)) throw new ProjectRefused();
        const row = this.rows.get(id);
        if (row && row.revision !== base) {
          const { revision, device, removed } = row;
          return { state: 'conflict', revision, device, removed };
        }
        this.saves += 1;
        const revision = base + 1;
        this.rows.set(id, {
          ...{ tool, revision, device, removed: false, seq: ++this.seq },
          summary: JSON.stringify(summary),
          data: JSON.stringify(data)
        });
        if (this.loses) {
          this.loses = false;
          throw new Error('TEAM_TRANSPORT_UNAVAILABLE');
        }
        return { state: 'saved', revision };
      },
      remove: async id => {
        reached();
        const row = this.rows.get(id);
        if (!row || row.removed) return;
        this.rows.set(id, {
          ...{ ...row, device, summary: '{}', data: '{}', removed: true },
          revision: row.revision + 1,
          seq: ++this.seq
        });
      }
    };
  }
}

interface Work {
  text: string;
  /** Stands for what is not the person's work: it changes by itself. */
  seen: number;
}

/** One side's work, when only one side changed it; the larger `seen` of the two. */
const merge: ProjectSyncOptions['merge'] = async (_, was, ours, theirs) => {
  const [before, here, there] = [was, ours, theirs] as Work[];
  const side =
    here!.text === before!.text ? 'theirs' : there!.text === before!.text ? 'ours' : null;
  if (!side) return null;
  const kept = side === 'ours' ? here! : there!;
  const seen = Math.max(here!.seen, there!.seen);
  return { side, data: seen === kept.seen ? (side === 'ours' ? ours : theirs) : { ...kept, seen } };
};

let cloud = new Cloud();
let restore = () => {};

/** A browser of the person's: its own records and its own name. */
function computer(name: string, options: Partial<ProjectSyncOptions> = {}) {
  const device = `device-${name}`;
  const beside: string[] = [];
  const make = () =>
    new SyncedProjects(name, {
      server: cloud.server(device),
      device,
      merge,
      onBeside: ({ name }) => beside.push(name),
      ...options
    });
  return { store: make(), beside, reload: make };
}

const project = (id: string, text: string, extra: object = {}) => ({
  id,
  tool: 'inserts',
  name: id,
  cover: null,
  variations: 1,
  durationMs: null,
  ready: [],
  createdAt: 1,
  revision: 0,
  data: { text, seen: 0 } satisfies Work,
  ...extra
});

/** Opens what the store has and saves it with another text. */
async function edit(store: SyncedProjects, id: string, change: Partial<Work> & { name?: string }) {
  const { name, ...data } = change;
  const found = await store.open<Work>(id);
  if (!found) throw new Error(`no project ${id}`);
  return store.save({ ...found, name: name ?? found.name, data: { ...found.data, ...data } });
}

const texts = async (store: SyncedProjects) =>
  Object.fromEntries(
    await Promise.all(
      (await store.list()).map(async ({ id, name }) => [
        name,
        (await store.open<Work>(id))?.data.text
      ])
    )
  ) as Record<string, string>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  restore = replaceStudioDatabase(new MemoryStudioDatabase());
  cloud = new Cloud();
});
afterEach(() => {
  restore();
  vi.useRealTimers();
});

describe('a person’s projects on two computers', () => {
  it('shows on the second what was made on the first, and the other way round', async () => {
    const [a, b] = [computer('a'), computer('b')];
    for (const id of ['one', 'two', 'three']) await a.store.save(project(id, `${id} of a`));
    await a.store.sync();
    expect(await texts(b.store)).toEqual({
      one: 'one of a',
      two: 'two of a',
      three: 'three of a'
    });

    await edit(b.store, 'two', { text: 'changed on b', name: 'Second' });
    await b.store.sync();
    await a.store.sync(true);
    expect(await texts(a.store)).toEqual({
      one: 'one of a',
      Second: 'changed on b',
      three: 'three of a'
    });
    // Each project was written once, and the change once: what arrives is not sent back.
    await a.store.sync(true);
    await b.store.sync(true);
    expect(cloud.saves).toBe(4);
  });

  it('lists what it has not read yet, and reads it when it is opened', async () => {
    const [a, b] = [computer('a'), computer('b')];
    for (let index = 0; index < 15; index += 1) {
      vi.setSystemTime(1_000 + index);
      await a.store.save(project(`p${index}`, `${index}`));
    }
    await a.store.sync();
    await b.store.sync(true);
    cloud.down = true;
    expect(await b.store.list()).toHaveLength(15);
    // The newest are here already; an older one has to be asked for.
    expect((await b.store.open<Work>('p14'))?.data.text).toBe('14');
    await expect(b.store.open('p0')).rejects.toBeInstanceOf(ProjectUnreachable);
    cloud.down = false;
    expect((await b.store.open<Work>('p0'))?.data.text).toBe('0');
  });

  it('reads what it has not read in turns of four, all of them', async () => {
    const [a, b] = [computer('a'), computer('b')];
    for (let index = 0; index < 9; index += 1) {
      vi.setSystemTime(1_000 + index);
      await a.store.save(project(`p${index}`, `${index}`));
    }
    await a.store.sync();
    cloud.peak = 0;
    await b.store.sync(true);
    expect(cloud.peak).toBe(4);
    cloud.down = true;
    expect(await texts(b.store)).toEqual(
      Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`p${index}`, `${index}`]))
    );
  });

  it('takes one project out of two changes when one side changed only what is not the work', async () => {
    const [a, b] = [computer('a'), computer('b')];
    await a.store.save(project('p', 'first'));
    await a.store.sync();
    await b.store.sync(true);

    await edit(a.store, 'p', { seen: 7 });
    await edit(b.store, 'p', { text: 'work of b', name: 'Named on b' });
    await a.store.sync();
    await b.store.sync(true);
    await a.store.sync(true);
    for (const { store, beside } of [a, b]) {
      const [only, ...others] = await store.list();
      expect(others).toEqual([]);
      expect(only?.name).toBe('Named on b');
      expect((await store.open<Work>('p'))?.data).toEqual({ text: 'work of b', seen: 7 });
      expect(beside).toEqual([]);
    }
  });

  it('keeps both versions when both sides changed the work, and the one on screen goes on', async () => {
    const [a, b] = [computer('a'), computer('b')];
    await a.store.save(project('p', 'first', { name: 'Clip' }));
    await a.store.sync();
    await b.store.sync(true);

    await edit(a.store, 'p', { text: 'of a' });
    await edit(b.store, 'p', { text: 'of b' });
    await a.store.sync();
    await b.store.sync(true);
    expect((await b.store.open<Work>('p'))?.data.text).toBe('of b');
    expect(b.beside).toEqual(['Clip (2)']);
    await a.store.sync(true);
    await b.store.sync(true);
    for (const { store } of [a, b])
      expect(await texts(store)).toEqual({ Clip: 'of b', 'Clip (2)': 'of a' });
    expect(a.beside).toEqual([]);
    // It is settled: nothing more is written.
    const written = cloud.saves;
    await a.store.sync(true);
    await b.store.sync(true);
    expect(cloud.saves).toBe(written);
  });

  it('keeps a version once, though two computers put it beside at the same moment', async () => {
    const all = ['a', 'b', 'c'].map(name => computer(name));
    const [a, b, c] = all.map(({ store }) => store) as [SyncedProjects, ...SyncedProjects[]];
    await a.save(project('p', 'first', { name: 'Clip' }));
    await a.sync();
    await Promise.all([b!.sync(true), c!.sync(true)]);
    for (const { store } of all)
      await edit(store, 'p', { text: `of ${all.findIndex(x => x.store === store)}` });
    await a.sync();
    // Both find the first one's version there, and neither knows of the other.
    await Promise.all([b!.sync(), c!.sync()]);
    for (let round = 0; round < 2; round += 1) for (const { store } of all) await store.sync(true);
    for (const { store } of all)
      expect(Object.values(await texts(store)).sort()).toEqual(['of 0', 'of 1', 'of 2']);
  });

  it('goes on from its own save whose answer was lost, without a second version', async () => {
    const a = computer('a');
    cloud.loses = true;
    await a.store.save(project('p', 'first'));
    await a.store.sync();
    await edit(a.store, 'p', { text: 'second' });
    await a.store.sync();
    expect(await texts(a.store)).toEqual({ p: 'second' });
    expect(JSON.parse(cloud.rows.get('p')!.data)).toEqual({ text: 'second', seen: 0 });
    expect(a.beside).toEqual([]);
  });

  it('takes away on the second what was removed on the first, changed there since or not', async () => {
    const [a, b] = [computer('a'), computer('b')];
    await a.store.save(project('gone', 'x'));
    await a.store.save(project('changed', 'x'));
    await a.store.sync();
    await b.store.sync(true);

    await a.store.remove('gone');
    await a.store.remove('changed');
    expect(await a.store.list()).toEqual([]);
    await edit(b.store, 'changed', { text: 'saved too late' });
    await a.store.sync();
    await b.store.sync(true);
    await a.store.sync(true);
    for (const { store } of [a, b]) expect(await texts(store)).toEqual({});
    // What is left of a removed one says nothing of it.
    for (const id of ['gone', 'changed'])
      expect(cloud.rows.get(id)).toMatchObject({ removed: true, summary: '{}', data: '{}' });
  });

  it('sends again what the server has no word of', async () => {
    const a = computer('a');
    await a.store.save(project('p', 'first'));
    await a.store.sync();
    cloud.rows.clear();
    await a.reload().sync(true);
    expect(cloud.rows.has('p')).toBe(true);
  });
});

describe('work without the server', () => {
  it('goes on from what is here, and is sent when the server is back', async () => {
    const a = computer('a');
    cloud.down = true;
    await a.store.save(project('p', 'first'));
    await a.store.sync(true);
    await edit(a.store, 'p', { text: 'second' });
    expect(await texts(a.store)).toEqual({ p: 'second' });
    expect(cloud.saves).toBe(0);
    cloud.down = false;
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(JSON.parse(cloud.rows.get('p')!.data)).toMatchObject({ text: 'second' });
  });

  it('is the same as ever with a server that has no such functions', async () => {
    cloud.missing = true;
    const a = computer('a');
    expect(await a.store.list()).toEqual([]);
    await a.store.save(project('p', 'first'));
    await edit(a.store, 'p', { text: 'second' });
    expect(await texts(a.store)).toEqual({ p: 'second' });
    expect(await a.store.open('never-made')).toBeNull();
    await a.store.remove('p');
    expect(await a.store.list()).toEqual([]);
  });

  it('says that the list could not be read, not that there is nothing', async () => {
    const [a, b] = [computer('a'), computer('b')];
    await a.store.save(project('p', 'first'));
    await a.store.sync();
    cloud.down = true;
    const heard = vi.fn();
    b.store.subscribe(heard);
    await expect(b.store.list()).rejects.toBeInstanceOf(ProjectUnreachable);
    cloud.down = false;
    cloud.rows.clear();
    // The round that came by itself tells that it knows now, though there is nothing to show.
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    await b.store.sync();
    expect(heard).toHaveBeenCalled();
    expect(await b.store.list()).toEqual([]);
  });

  it('asks nobody for a project that is only being made', async () => {
    const a = computer('a');
    cloud.down = true;
    expect(await a.store.open(a.store.begin())).toBeNull();
    await expect(a.store.open('somewhere-else')).rejects.toBeInstanceOf(ProjectUnreachable);
  });

  it('keeps here the one the server refuses, sends the others, and offers it again once changed', async () => {
    const a = computer('a');
    cloud.refuses.add('large');
    await a.store.save(project('large', 'x'));
    await a.store.save(project('p', 'y'));
    await a.store.sync();
    await a.store.sync(true);
    expect([...cloud.rows.keys()]).toEqual(['p']);
    expect(await texts(a.store)).toEqual({ large: 'x', p: 'y' });
    cloud.refuses.clear();
    await edit(a.store, 'large', { text: 'smaller' });
    await a.store.sync();
    expect(cloud.rows.has('large')).toBe(true);
  });
});

describe('when a change is sent', () => {
  it('is soon after it was made, then at most every few seconds, and nothing waits at the end', async () => {
    const a = computer('a');
    await a.store.save(project('p', '0'));
    await vi.advanceTimersByTimeAsync(SEND_DELAY_MS);
    expect(cloud.saves).toBe(1);
    for (let index = 1; index <= 10; index += 1) {
      await edit(a.store, 'p', { text: `${index}` });
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(cloud.saves).toBe(1 + Math.floor(10_000 / SEND_EVERY_MS));
    await vi.advanceTimersByTimeAsync(SEND_EVERY_MS);
    expect(JSON.parse(cloud.rows.get('p')!.data)).toMatchObject({ text: '10' });
    const written = cloud.saves;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(cloud.saves).toBe(written);
  });
});

describe('a project that is open while another computer changes it', () => {
  const blueprint: ProjectBlueprint<Work> = {
    tool: 'inserts',
    blank: () => ({ text: '', seen: 0 }),
    parse: raw => raw as Work,
    video: data => (data.text ? { name: 'Clip.mp4' } : null),
    summary: () => ({ cover: null, variations: 0, durationMs: null, ready: [] })
  };
  const sessions: ProjectSession<Work>[] = [];
  const open = async (store: SyncedProjects, id: string) => {
    const session = new ProjectSession(store, id, blueprint);
    sessions.push(session);
    await session.start();
    return session;
  };
  const textOf = (session: ProjectSession<Work>) => session.get().project?.data.text;
  afterEach(() => sessions.splice(0).forEach(session => session.dispose()));

  /** `p` on both computers, open on the first. */
  async function both() {
    const [a, b] = [computer('a'), computer('b')];
    await a.store.save(project('p', 'first'));
    await a.store.sync();
    await b.store.sync(true);
    return { a, b, session: await open(a.store, 'p') };
  }

  it('shows the new version by itself, and goes on from it', async () => {
    const { a, b, session } = await both();
    const { epoch } = session.get();
    await edit(b.store, 'p', { text: 'of b' });
    await b.store.sync();
    await a.store.sync(true);
    await vi.waitFor(() => expect(textOf(session)).toBe('of b'));
    expect(session.get().epoch).toBe(epoch + 1);

    session.update({ data: { text: 'then of a' } });
    session.flush();
    await vi.waitFor(() => expect(session.atRest).toBe(true));
    expect(session.get().saved).toBe('saved');
    await a.store.sync();
    await b.store.sync(true);
    expect(await texts(b.store)).toEqual({ p: 'then of a' });
  });

  it('is not replaced under a drag, and what was dragged is kept', async () => {
    const { a, b, session } = await both();
    session.update({ data: { text: 'dragging' } }, true);
    await edit(b.store, 'p', { text: 'of b' });
    await b.store.sync();
    await a.store.sync(true);
    expect(textOf(session)).toBe('dragging');

    session.update({ data: { text: 'dropped' } });
    session.flush();
    await vi.waitFor(() => expect(session.atRest).toBe(true));
    expect(session.get().saved).toBe('saved');
    await a.store.sync();
    expect(textOf(session)).toBe('dropped');
    expect(await texts(a.store)).toEqual({ p: 'dropped', 'p (2)': 'of b' });
  });

  it('is kept beside when another tab of this browser had taken the new version in', async () => {
    const { a, b, session } = await both();
    await edit(b.store, 'p', { text: 'of b' });
    await b.store.sync();
    // That tab does not know what goes on here, and what it keeps is this one's too.
    await keptProjects('a').change('p', found => {
      const revision = found!.revision + 1;
      return { ...found!, data: { text: 'of b', seen: 0 }, revision, base: 2, sent: revision };
    });
    session.update({ data: { text: 'of a' } });
    session.flush();
    await vi.waitFor(() => expect(session.atRest).toBe(true));
    expect(textOf(session)).toBe('of a');
    expect(a.beside).toEqual(['p (2)']);
    await a.store.sync();
    await b.store.sync(true);
    for (const { store } of [a, b])
      expect(await texts(store)).toEqual({ p: 'of a', 'p (2)': 'of b' });
  });

  it('goes when what went on in it here is over, if it was removed there meanwhile', async () => {
    const { a, b, session } = await both();
    session.update({ data: { text: 'dragging' } }, true);
    await b.store.remove('p');
    await b.store.sync();
    await a.store.sync(true);
    expect(await a.store.list()).toHaveLength(1);
    session.dispose();
    const heard = vi.fn();
    a.store.subscribe(heard);
    await vi.advanceTimersByTimeAsync(SEND_EVERY_MS);
    expect(await a.store.list()).toEqual([]);
    expect(heard).toHaveBeenCalledWith('p');
  });

  /** What the second window did when the walk of 30.12 brought a removed montage back. */
  const removedThere = async (b: { store: SyncedProjects }) => {
    await b.store.remove('p');
    await b.store.sync();
  };
  const settledDown = async (session: ProjectSession<Work>) => {
    session.flush();
    await vi.waitFor(() => expect(session.atRest).toBe(true));
  };

  it('stays removed when this window, which has not heard of it, saves by itself', async () => {
    const { a, b, session } = await both();
    await removedThere(b);
    // Nobody looks at this window; files of the space went, and the page reads its folders again.
    await vi.advanceTimersByTimeAsync(60_000);
    session.update({ data: { seen: 1 } });
    await settledDown(session);
    await a.store.sync();
    await vi.waitFor(() => expect(session.get().removed).toBe(true));
    expect(session.get().saved).toBe('saved');
    expect(cloud.rows.get('p')).toMatchObject({ removed: true });
    await a.store.sync(true);
    await b.store.sync(true);
    for (const { store } of [a, b]) expect(await store.list()).toEqual([]);
  });

  it('stays removed when a change here had not been sent yet', async () => {
    const { a, b, session } = await both();
    session.update({ data: { text: 'not sent yet' } });
    await settledDown(session);
    await removedThere(b);
    await a.store.sync(true);
    await vi.waitFor(() => expect(session.get().removed).toBe(true));
    expect(cloud.rows.get('p')).toMatchObject({ removed: true });
    expect(await a.store.list()).toEqual([]);
    expect(textOf(session)).toBe('not sent yet');
  });

  it('is told of the removal with nothing changed here, and writes nothing after it', async () => {
    const { a, b, session } = await both();
    await removedThere(b);
    await a.store.sync(true);
    await vi.waitFor(() => expect(session.get().removed).toBe(true));
    const { saves } = cloud;
    session.update({ data: { text: 'done after it' } });
    session.retry();
    await settledDown(session);
    expect(await renameProject(a.store, 'p', 'Another name')).toBe('failed');
    await a.store.sync(true);
    expect(cloud.saves).toBe(saves);
    expect(await a.store.list()).toEqual([]);
    expect(textOf(session)).toBe('done after it');
  });

  it('is kept as a new one with all that was done here, and the old one stays removed', async () => {
    const { a, b, session } = await both();
    await removedThere(b);
    await a.store.sync(true);
    await vi.waitFor(() => expect(session.get().removed).toBe(true));
    session.update({ data: { text: 'done after it' } });
    const id = await saveAsNew(a.store, session.get().project!);
    expect(id).not.toBe('p');
    session.dispose();
    await a.store.sync();
    await b.store.sync(true);
    for (const { store } of [a, b]) expect(await texts(store)).toEqual({ p: 'done after it' });
    expect(cloud.rows.get('p')).toMatchObject({ removed: true });
    expect((await open(a.store, id)).get().removed).toBe(false);
  });

  it('stays removed when it was taken away in another tab of this browser', async () => {
    const { a, session } = await both();
    await a.reload().remove('p');
    session.update({ data: { text: 'too late' } });
    await settledDown(session);
    await vi.waitFor(() => expect(session.get().removed).toBe(true));
    await a.store.sync(true);
    expect(cloud.rows.get('p')).toMatchObject({ removed: true });
    expect(await a.store.list()).toEqual([]);
  });

  it('is not taken for a removed one while it is only being made', async () => {
    const a = computer('a');
    const session = await open(a.store, a.store.begin());
    keptProjects('a').announce(session.id);
    await vi.advanceTimersByTimeAsync(0);
    expect(session.get().removed).toBe(false);
    session.update({ data: { text: 'made' } });
    await settledDown(session);
    expect(await a.store.list()).toHaveLength(1);
  });

  it('stays removed when an export ends in it here', async () => {
    const { a, b, session } = await both();
    // The export goes on while the other computer removes the project.
    session.update({ data: { text: 'dragging' } }, true);
    await b.store.remove('p');
    await b.store.sync();
    await a.store.sync(true);
    session.update({ data: { text: 'exported' } });
    session.flush();
    await vi.waitFor(() => expect(session.atRest).toBe(true));
    await a.store.sync();
    expect(await a.store.list()).toEqual([]);
    expect(cloud.rows.get('p')).toMatchObject({ removed: true });
    // Nor by what the export adds after that.
    session.update({ data: { text: 'exported twice' } });
    session.flush();
    await a.store.sync();
    expect(await a.store.list()).toEqual([]);
  });

  it('is not taken for a new one when it cannot be reached, and opens on “Repeat”', async () => {
    const [a, b] = [computer('a'), computer('b')];
    await a.store.save(project('p', 'first'));
    await a.store.sync();
    cloud.down = true;
    const session = await open(b.store, 'p');
    expect(session.get()).toMatchObject({ state: 'unreachable', project: null });
    cloud.down = false;
    session.retry();
    await vi.waitFor(() => expect(session.get().state).toBe('ready'));
    expect(textOf(session)).toBe('first');
  });
});

describe('two versions of an auto-inserts project', () => {
  const made = (id: string, device?: string): MovieRecord => ({
    ...{ id, target: 'space', index: 0, started: 1, finishedAt: Number(id), folderId: null },
    ...(device ? { device } : {}),
    result: { state: 'done', name: `${id}.mp4`, materialId: id } as MovieRecord['result']
  });
  const was = { ...blankData(), results: [made('1')] };
  const wished = (wish: string) => ({ ...was, recipe: { ...was.recipe, wish } });

  it('are one where only one side changed the work, with the exports of both', () => {
    const ours = { ...was, results: [made('3'), made('1')] };
    const theirs = { ...wished('faster'), results: [made('2'), made('1')] };
    const merged = mergeProjectData(was, ours, theirs);
    expect(merged?.side).toBe('theirs');
    expect(merged?.data).toMatchObject({
      recipe: { wish: 'faster' },
      results: [{ id: '3' }, { id: '2' }, { id: '1' }]
    });
    // Nothing to add to ours: it is handed back itself, so nothing on screen is made again.
    const mine = wished('slower');
    expect(mergeProjectData(was, mine, { ...was, variation: 0 })).toEqual({
      side: 'ours',
      data: mine
    });
    expect(mergeProjectData(was, mine, was)?.data).toBe(mine);
  });

  it('are two when both sides changed the work, or one cannot be read', () => {
    expect(mergeProjectData(was, wished('faster'), wished('slower'))).toBeNull();
    expect(mergeProjectData(was, was, { version: 3 })).toBeNull();
    // The same change made on both sides is one.
    expect(mergeProjectData(was, wished('faster'), wished('faster'))).not.toBeNull();
  });

  it('keep the export that runs here, and drop the old word of one that has ended', () => {
    const job = (id: string, device: string) => ({
      ...{ id, target: 'space' as const, index: 0, started: 1, folderId: null, device }
    });
    const [mine, other] = [job('m', studioDevice()), job('o', 'another-browser')];
    const jobOf = (before: object, ours: object, theirs: object) =>
      (
        mergeProjectData({ ...was, ...before }, { ...was, ...ours }, { ...wished('x'), ...theirs })
          ?.data as typeof was
      ).job;
    const none = { job: null };
    expect(jobOf(none, { job: mine }, { job: other })).toEqual(mine);
    expect(jobOf({ job: mine }, none, { job: mine })).toBeNull();
    expect(jobOf({ job: other }, { job: other }, none)).toBeNull();
    expect(jobOf(none, none, { job: other })).toEqual(other);
    // Started in another tab of this browser, and ended there while this one still follows it.
    expect(jobOf(none, none, { job: mine })).toEqual(mine);
    expect(jobOf({ job: mine }, { job: mine }, { ...none, results: [made('m')] })).toBeNull();
  });
});
