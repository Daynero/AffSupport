import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb, without } from './support/team-db';

/** The inserts of a team (20270422120000) on the real migration chain. */

const person = (n: number) => `10000000-0000-4000-8000-00000000f00${n}`;
const HEAD = person(1);
const DESIGNER = person(2);
const EDITOR = person(3);
const BUYER = person(4);
const STRANGER = person(5);
const VERSION = 1;

let db: TeamTestDb;
let home: string;
let buyer: string;
let root: string;
const folders: Record<string, string> = {};
const clips: Record<string, { id: string; content: string }> = {};

const v = async <T>(sql: string, args: unknown[] = []) =>
  (await db.root<{ v: T }>(sql, args))[0]!.v;
const as = async <T>(user: string, sql: string, args: unknown[]) =>
  (await db.asUser<{ v: T }>(user, `select ${sql} as v`, args))[0]!.v;
const sha = (n: number) => n.toString(16).padStart(64, '0');

interface Review {
  roots: {
    id: string;
    name: string;
    state: string;
    leaving: boolean;
    folders: number;
    clips: number;
    changes: Record<string, { count: number; names: string[] }>;
  }[];
  folders: number;
  clips: number;
  waiting: number;
  preparing: number;
  left: number;
  changed: boolean;
  ready: { clips: number; version: number } | null;
  run: {
    by: string | null;
    job: string | null;
    done: number;
    later: boolean;
    live: boolean;
  } | null;
}
interface Inserts {
  resume: boolean;
  team: boolean;
  manage: boolean;
  folders: string[];
  sources: {
    teamId: string;
    space: string | null;
    version: number;
    roots: {
      id: string;
      name: string;
      description: string;
      groups: { id: string; path: string[]; clips: number }[];
    }[];
  }[];
}
const review = () => as<Review>(DESIGNER, 'public.space_inserts_review($1, $2)', [home, VERSION]);
const inserts = (user: string, team: string) =>
  as<Inserts>(user, 'public.space_inserts($1)', [team]);
/** What the sorting at the end of a run writes down. */
const sorted = () =>
  plain(
    `insert into private.space_clip_sorted (team_id, folder_id, content_id, by_hand)
     select $1, s.folder_id, s.content_id, false from private.space_insert_state($1, $2) as s where s.seen
     on conflict do nothing`,
    [home, VERSION]
  );
const refresh = () =>
  as<{ version: number; clips: number }>(DESIGNER, 'public.refresh_space_inserts($1, $2)', [
    home,
    VERSION
  ]);
const names = async (user = BUYER, team = buyer) =>
  (await inserts(user, team)).sources.flatMap(source =>
    source.roots.flatMap(one => one.groups.map(group => `${group.path.join('/')}: ${group.clips}`))
  );

/** A row as the services write it, whose id is answered. */
const put = async (sql: string, args: unknown[]) => (await plain<{ v: string }>(sql, args))[0]!.v;

async function folder(name: string, parent: string | null): Promise<string> {
  const id = await put(
    `insert into public.team_materials (team_id, parent_folder_id, name, kind, lifecycle)
     values ($1, $2, $3, 'folder', 'active') returning id as v`,
    [home, parent, name]
  );
  folders[name] = id;
  return id;
}

let made = 0;
/** A video of the space with its picture, as an upload leaves it. */
async function clip(
  name: string,
  parent: string,
  options: { picture?: boolean; seen?: boolean } = {}
) {
  made += 1;
  const content = sha(made);
  const object = await put(
    `insert into public.space_objects (team_id, kind, content_id, byte_size, content_type, r2_key, state, duration_ms)
     values ($1, 'original', $2, 1000, 'video/mp4', $3, 'committed', 4000) returning id as v`,
    [home, content, `t/${home}/o/${content}`]
  );
  if (options.picture !== false)
    await plain(
      `insert into public.space_objects
         (team_id, kind, content_id, byte_size, content_type, r2_key, state, derivative_of, variant, recipe_version)
       values ($1, 'derivative', $2, 100, 'image/webp', $3, 'committed', $4, 'sprite', 2)`,
      [home, content, `t/${home}/d/${content}/2/sprite`, object]
    );
  const id = await put(
    `insert into public.team_materials (team_id, parent_folder_id, name, kind, category, lifecycle, space_object_id)
     values ($1, $2, $3, 'file', 'video', 'active', $4) returning id as v`,
    [home, parent, name, object]
  );
  clips[name] = { id, content };
  if (options.seen !== false) await look([content]);
  return clips[name]!;
}
const look = (contents: string[]) =>
  v('select public.service_space_clip_looks_save($1, $2, $3::jsonb) as v', [
    home,
    VERSION,
    JSON.stringify(
      contents.map(contentId => ({
        contentId,
        look: { shows: 'x', action: 'y', subject: 'z', tags: ['a'], text: '', sure: 0.9 }
      }))
    )
  ]);
const plain = async <T = unknown>(sql: string, args: unknown[] = []) => {
  await db.root('set session_replication_role = replica');
  try {
    return await db.root<T>(sql, args);
  } finally {
    await db.root('set session_replication_role = origin');
  }
};

/** On Soty's storage under this folder, or on Google Drive. */
const stored = (team: string, under: string | null) =>
  plain(
    `update public.teams set storage_backend = case when $2::uuid is null then 'drive' else 'r2' end,
       storage_pilot = false, storage_root_material_id = $2 where id = $1`,
    [team, under]
  );

beforeAll(async () => {
  db = await createTeamTestDb();
  for (const [id, name] of [
    [HEAD, 'head'],
    [DESIGNER, 'designer'],
    [EDITOR, 'editor'],
    [BUYER, 'buyer'],
    [STRANGER, 'stranger']
  ] as const)
    await createUser(db, { id, email: `${name}@example.test` });
  const open = async (owner: string, name: string) => {
    await db.root('insert into public.admin_users(user_id) values ($1)', [owner]);
    const id = await as<string>(owner, '(public.create_team($1)).id', [name]);
    await db.root('delete from public.admin_users where user_id = $1', [owner]);
    return id;
  };
  home = await open(HEAD, 'Home');
  buyer = await open(BUYER, 'Buyer');
  await plain(
    `insert into public.team_members (team_id, user_id, base_role, status) values
      ($1, $2, 'editor', 'active'), ($1, $3, 'editor', 'active')`,
    [home, DESIGNER, EDITOR]
  );
  for (const [team, owner, name, plan, extra] of [
    [home, HEAD, 'head', 'lead', 3],
    [buyer, BUYER, 'buyer', 'solo', 0]
  ] as const)
    await db.root(
      `insert into public.space_tariffs (owner_email, owner_id, team_id, plan_code, extra_seats, starts_at, ends_on, source)
       values ($1, $2, $3, $4, $5, now() - interval '90 days', current_date + 30, 'manual')`,
      [`${name}@example.test`, owner, team, plan, extra]
    );
  await as(HEAD, 'public.set_member_duty($1, $2, $3)', [home, DESIGNER, 'content']);
  root = await folder('Root', null);
  await stored(home, root);
  await plain(
    "update public.teams set storage_backend = 'r2', storage_pilot = false where id = $1",
    [buyer]
  );
  await folder('Animals', root);
  await folder('Cats', folders.Animals!);
  await folder('Empty', folders.Animals!);
  await folder('Nature', root);
  await clip('dog.mp4', folders.Animals!);
  await clip('cat.mp4', folders.Cats!);
  await clip('sea.mp4', folders.Nature!, { seen: false });
  await clip('hill.mp4', folders.Nature!, { picture: false, seen: false });
}, 60_000);
afterAll(() => db?.close());

describe('picking the folders', () => {
  const add = (user: string, ids: string[]) =>
    as(user, 'public.add_space_insert_roots($1, $2)', [home, ids]);

  it('is for the owner and the content manager', async () => {
    await expect(add(EDITOR, [folders.Animals!])).rejects.toThrow('PERMISSION_DENIED');
    await expect(add(STRANGER, [folders.Animals!])).rejects.toThrow('PERMISSION_DENIED');
    await expect(
      as(BUYER, 'public.add_space_insert_roots($1, $2)', [buyer, [folders.Animals!]])
    ).rejects.toThrow('WRONG_STATE');
    // Nor of a space on Google Drive: nobody else reads its files.
    await stored(home, null);
    await expect(add(HEAD, [folders.Animals!])).rejects.toThrow('WRONG_STATE');
    await stored(home, root);
    await add(DESIGNER, [folders.Animals!, folders.Nature!]);
    // One that lies in a picked one is there already.
    await add(DESIGNER, [folders.Cats!]);
    expect((await review()).roots.map(one => [one.name, one.folders, one.clips])).toEqual([
      ['Animals', 2, 2],
      ['Nature', 1, 2]
    ]);
  });

  it('shows what is new, what waits to be looked at and what has no picture yet', async () => {
    const now = await review();
    expect(now).toMatchObject({ waiting: 1, preparing: 1, left: 3000, changed: true, ready: null });
    expect(now.roots.map(one => one.changes.added?.count)).toEqual([2, 1]);
  });

  it('gives the team nothing until the button is pressed', async () => {
    expect(await names(HEAD, home)).toEqual([]);
  });
});

describe('the version the team takes', () => {
  it('is every clip that was looked at', async () => {
    expect(await refresh()).toEqual({ version: 1, clips: 2 });
    expect(await names(EDITOR, home)).toEqual(['Animals: 1', 'Animals/Cats: 1']);
    expect(await refresh()).toEqual({ version: 1, clips: 2 });
    await look([clips['sea.mp4']!.content]);
    expect(await names(EDITOR, home)).toHaveLength(2);
    expect(await refresh()).toEqual({ version: 2, clips: 3 });
    expect(await names(EDITOR, home)).toEqual(['Animals: 1', 'Animals/Cats: 1', 'Nature: 1']);
  });

  it('tells what changed since, by name', async () => {
    await plain("update public.team_materials set name = 'kitten.mp4' where id = $1", [
      clips['cat.mp4']!.id
    ]);
    await plain('update public.team_materials set parent_folder_id = $2 where id = $1', [
      clips['dog.mp4']!.id,
      folders.Cats
    ]);
    await clip('owl.mp4', folders.Cats!);
    await plain(
      "update public.team_materials set lifecycle = 'trashed', trashed_at = now() where id = $1",
      [clips['sea.mp4']!.id]
    );
    const { roots, changed } = await review();
    expect(changed).toBe(true);
    expect(roots[0]!.changes).toEqual({
      added: { count: 1, names: ['owl.mp4'] },
      renamed: { count: 1, names: ['kitten.mp4'] },
      moved: { count: 1, names: ['dog.mp4'] }
    });
    expect(roots[1]!.changes).toEqual({ removed: { count: 1, names: ['sea.mp4'] } });
    // What is gone is out at once, what is new waits for the button.
    expect(await names(EDITOR, home)).toEqual(['Animals/Cats: 2']);
    await refresh();
    // Not sorted yet: the button stays.
    expect((await review()).changed).toBe(true);
    await sorted();
    expect((await review()).changed).toBe(false);
    expect(await names(EDITOR, home)).toEqual(['Animals/Cats: 3']);
  });

  it('keeps a folder until the next refresh, and takes it back', async () => {
    const leave = (on: boolean) =>
      as(DESIGNER, 'public.set_space_insert_root($1, $2, $3)', [home, folders.Animals, on]);
    await leave(true);
    expect((await review()).roots[0]).toMatchObject({ leaving: true });
    expect(await names(EDITOR, home)).toHaveLength(1);
    await leave(false);
    expect((await review()).changed).toBe(false);
    // Never given to anybody: it goes at once.
    await as(DESIGNER, 'public.set_space_insert_root($1, $2, true)', [home, folders.Nature]);
    expect((await review()).roots.map(one => one.name)).toEqual(['Animals']);
  });

  it('carries the words of the designer', async () => {
    const say = (words: string) =>
      as(DESIGNER, 'public.set_space_insert_root($1, $2, null, $3)', [
        home,
        folders.Animals,
        words
      ]);
    await expect(say('x'.repeat(161))).rejects.toThrow('INVALID_INPUT');
    await say(' Cute ones ');
    expect((await inserts(EDITOR, home)).sources[0]!.roots[0]!.description).toBe('Cute ones');
  });

  it('is one person at work at a time, and says who', async () => {
    const hold = (user: string, job: string, state: string, done = 1) =>
      as<Review['run']>(user, 'public.hold_space_inserts($1, $2, $3, $4, 9)', [
        home,
        job,
        state,
        done
      ]);
    const resume = async (user: string) => (await inserts(user, home)).resume;
    expect(await hold(DESIGNER, 'job-one-1', 'start')).toMatchObject({
      by: null,
      job: 'job-one-1'
    });
    expect(await hold(HEAD, 'job-two-2', 'start', 5)).toMatchObject({
      by: 'designer',
      job: null,
      done: 1
    });
    expect(await hold(HEAD, 'job-two-2', 'stop')).toMatchObject({ by: 'designer', live: true });
    expect(await hold(DESIGNER, 'job-one-1', 'later')).toMatchObject({ later: true, live: false });
    expect([await resume(DESIGNER), await resume(HEAD)]).toEqual([true, false]);
    expect(await hold(HEAD, 'job-two-2', 'start')).toMatchObject({ by: null, job: 'job-two-2' });
    expect(await resume(DESIGNER)).toBe(false);
    // Stopped from another tab: the one at work is told by its next word, and does not begin again.
    expect(await hold(HEAD, 'job-of-another-tab', 'stop')).toBeNull();
    expect(await hold(HEAD, 'job-two-2', 'run')).toBeNull();
  });
});

describe('another space of the team', () => {
  const facts = (user: string, ids: string[]) =>
    db.asUser(user, 'select * from public.space_insert_facts($1, $2)', [home, ids]);
  const reader = (user: string) =>
    v<string | null>('select public.service_space_insert_reader($1, $2) as v', [user, home]);
  const file = (user: string, id: string) =>
    v<{ name: string; contentId: string } | null>(
      'select public.service_space_insert_file($1, $2, $3) as v',
      [user, home, id]
    );
  let tickets = 0;
  /** What a ticket of the local app opens, asked for by this person. */
  const ticket = async (user: string, id: string, purpose = 'download_range') => {
    const hash = sha(0xabc000 + (tickets += 1));
    await v(
      `select public.issue_team_transfer_grant(decode($1, 'hex'), null, $2, $3, $5, $4, null, null, 1024,
         now() + interval '5 minutes', 5) as v`,
      [hash, home, user, id, purpose]
    );
    const rows = await db.root<{ material_id: string }>(
      "select material_id from public.consume_team_transfer_grant(decode($1, 'hex'), $2)",
      [hash, purpose]
    );
    return rows[0]?.material_id ?? null;
  };
  const later = (days: number) =>
    db.root(`update private.crew_past set until = until - make_interval(days => $1)`, [days]);

  it('takes nothing before it joins', async () => {
    expect((await inserts(BUYER, buyer)).team).toBe(false);
    expect(await names()).toEqual([]);
    await expect(facts(BUYER, [clips['owl.mp4']!.id])).rejects.toThrow('PERMISSION_DENIED');
    expect(await reader(BUYER)).toBeNull();
    expect(await file(BUYER, clips['owl.mp4']!.id)).toBeNull();
    expect(await ticket(BUYER, clips['owl.mp4']!.id)).toBeNull();
  });

  it('takes them once it has joined, with no way to anything else of the space', async () => {
    const ask = await as<string>(HEAD, 'public.crew_ask($1, $2)', [home, 'buyer@example.test']);
    await as(BUYER, 'public.crew_join($1, $2)', [ask, buyer]);
    const [source] = (await inserts(BUYER, buyer)).sources;
    expect(source).toMatchObject({ teamId: home, space: 'Home' });
    expect(await names()).toEqual(['Animals/Cats: 3']);
    const { folders: listed } = await as<{ folders: { clips: { name: string }[] }[] }>(
      BUYER,
      'public.space_insert_clips($1, $2, $3)',
      [buyer, home, [folders.Cats]]
    );
    expect(listed[0]!.clips.map(one => one.name)).toEqual(['dog.mp4', 'kitten.mp4', 'owl.mp4']);
    expect(await facts(BUYER, [clips['owl.mp4']!.id, clips['hill.mp4']!.id])).toHaveLength(1);
    expect(await reader(BUYER)).toMatch(/^\d+$/u);
    expect(await reader(STRANGER)).toBeNull();
    const [owl, hill] = [clips['owl.mp4']!, clips['hill.mp4']!];
    expect(await file(BUYER, owl.id)).toMatchObject({ name: 'owl.mp4', contentId: owl.content });
    expect(await file(BUYER, hill.id)).toBeNull();
    expect(await file(STRANGER, owl.id)).toBeNull();
    // The local app downloads the clip, and does nothing else with it.
    expect(await ticket(BUYER, owl.id)).toBe(owl.id);
    expect(await ticket(BUYER, hill.id)).toBeNull();
    expect(await ticket(BUYER, owl.id, 'preview_range')).toBeNull();
    expect(await ticket(STRANGER, owl.id)).toBeNull();
    expect(
      await db
        .asUser(BUYER, 'select public.space_inserts_review($1, 1)', [home])
        .catch(e => e.message)
    ).toBe('PERMISSION_DENIED');
    // The head sees nothing of the buyer's, who gives nothing.
    expect((await inserts(HEAD, home)).sources.map(one => one.teamId)).toEqual([home]);
    await expect(
      as(HEAD, 'public.space_insert_clips($1, $2, $3)', [home, buyer, []])
    ).rejects.toThrow('PERMISSION_DENIED');
  });

  it('reads for a week what is given no more', async () => {
    await as(HEAD, 'public.crew_set_gives($1, $1, false)', [home]);
    expect(await names()).toEqual([]);
    expect(await facts(BUYER, [clips['owl.mp4']!.id])).toHaveLength(1);
    await db.root(
      "update private.crew_spaces set gave_until = now() - interval '1 second' where team_id = $1",
      [home]
    );
    await expect(facts(BUYER, [clips['owl.mp4']!.id])).rejects.toThrow('PERMISSION_DENIED');
    await as(HEAD, 'public.crew_set_gives($1, $1, true)', [home]);
  });

  it('reads for a week what was taken out of the folders', async () => {
    await plain('update public.team_materials set parent_folder_id = $2 where id = $1', [
      clips['owl.mp4']!.id,
      root
    ]);
    await refresh();
    expect(await names()).toEqual(['Animals/Cats: 2']);
    expect(await facts(BUYER, [clips['owl.mp4']!.id])).toHaveLength(1);
    await db.root('update private.space_insert_clips set until = now() where until is not null');
    expect(await facts(BUYER, [clips['owl.mp4']!.id])).toHaveLength(0);
  });

  it('begins that week when the clip is moved, with nobody pressing anything', async () => {
    const [cat, dog] = [clips['cat.mp4']!.id, clips['dog.mp4']!.id];
    const out = async () =>
      (
        await db.root<{ name: string }>(
          'select name from private.space_insert_clips where out_at is not null order by name'
        )
      ).map(one => one.name);
    const move = (id: string, to: string) =>
      db.root('update public.team_materials set parent_folder_id = $2 where id = $1', [id, to]);
    const before = await out();
    const given = await facts(BUYER, [dog]);
    expect(given).toHaveLength(1);
    // The clip itself, there and back.
    await move(dog, root);
    expect(await out()).toEqual([...before, 'dog.mp4']);
    expect(await facts(BUYER, [dog])).toHaveLength(1);
    await db.root("update private.space_insert_clips set out_at = out_at - interval '8 days'");
    expect(await facts(BUYER, [dog])).toHaveLength(0);
    expect(await file(BUYER, dog)).toBeNull();
    await move(dog, folders.Cats!);
    expect(await out()).toEqual(before);
    expect(await facts(BUYER, [dog])).toEqual(given);
    // A whole folder of them, and what the designer is told of it.
    await move(folders.Cats!, root);
    expect(await out()).toContain('dog.mp4');
    expect((await review()).changed).toBe(true);
    await move(folders.Cats!, folders.Animals!);
    expect(await out()).toEqual(before);
    // From one picked place to another it is not out.
    await move(cat, folders.Animals!);
    await move(cat, folders.Cats!);
    expect(await out()).toEqual(before);
  });

  it('reads nothing from the trash, from that very moment', async () => {
    const dog = clips['dog.mp4']!.id;
    const lifecycle = (to: string) =>
      plain(
        `update public.team_materials set lifecycle = $2,
           trashed_at = case when $2 = 'trashed' then now() end where id = $1`,
        [dog, to]
      );
    expect(await file(BUYER, dog)).not.toBeNull();
    await lifecycle('trashed');
    expect(await facts(BUYER, [dog])).toHaveLength(0);
    expect(await file(BUYER, dog)).toBeNull();
    await lifecycle('active');
    expect(await facts(BUYER, [dog])).toHaveLength(1);
  });

  it('is told of the head, and the head of the spaces, in numbers', async () => {
    const seen = await as<Record<string, unknown>>(BUYER, 'public.crew_overview($1)', [buyer]);
    expect(seen).toEqual({
      role: 'joined',
      head: 'head',
      home: 'Home',
      gives: 'off',
      clips: 0,
      spaces: 2,
      bySoty: false,
      since: expect.any(String),
      tell: false
    });
    const head = await as<{ spaces: Record<string, unknown>[] }>(HEAD, 'public.crew_overview($1)', [
      home
    ]);
    expect(head.spaces.map(one => [one.name, one.owner, one.gives, one.clips, one.lapsed])).toEqual(
      [
        ['Home', 'head', 'on', 2, false],
        ['Buyer', 'buyer', 'off', null, false]
      ]
    );
    expect(await as(EDITOR, 'public.crew_overview($1)', [home])).toEqual({ role: 'none' });
  });

  it('reads for a week after it has left', async () => {
    await as(BUYER, 'public.crew_leave($1)', [buyer]);
    expect(await names()).toEqual([]);
    expect(await facts(BUYER, [clips['dog.mp4']!.id])).toHaveLength(1);
    await later(8);
    await expect(facts(BUYER, [clips['dog.mp4']!.id])).rejects.toThrow('PERMISSION_DENIED');
  });
});

describe('looking within the tariff', () => {
  const batch = (user: string, job: string, contents: string[], place = folders.Cats) =>
    v<{ clips: { contentId: string }[] }>(
      'select public.service_crew_looks_batch($1, $2, $3, $4, $5, $6) as v',
      [user, home, place, contents, job, VERSION]
    );
  const take = (user: string, job: string, contents: string[]) =>
    v<string>('select public.service_crew_looks_take($1, $2, $3, $4, 0.01) as v', [
      user,
      home,
      contents,
      job
    ]);
  const settle = (user: string, job: string, kept: boolean) =>
    v('select public.service_crew_looks_settle($1, $2, $3, $4) as v', [user, home, job, kept]);
  const counted = () => v<number>('select count(*)::int as v from private.crew_looks');
  const limit = (count: number) =>
    db.root('update private.billing_price_rules set team_clips_month = $1', [count]);

  it('takes no чарунки, and leaves no word to go on by itself', async () => {
    const fox = await clip('fox.mp4', folders.Cats!, { seen: false });
    expect((await batch(DESIGNER, 'press-one', [fox.content])).clips).toHaveLength(1);
    expect(await v('select count(*)::int as v from private.space_clip_auto')).toBe(0);
    expect(await take(DESIGNER, 'press-one', [fox.content])).toBe('included');
    expect(await v('select count(*)::int as v from private.ai_credit_ledger')).toBe(0);
    expect(
      await v(
        "select count(*)::int as v from private.ai_month_holds where op_key like 'crew_looks:%'"
      )
    ).toBe(1);
    expect((await review()).left).toBe(2999);
  });

  it('is one job for two presses at once', async () => {
    const { content } = clips['fox.mp4']!;
    // The same press sent twice, and another person's press while it runs.
    expect(await take(DESIGNER, 'press-one', [content])).toBe('running');
    expect((await batch(HEAD, 'press-two', [content])).clips).toEqual([]);
    expect(await take(HEAD, 'press-two', [content])).toBe('running');
    expect(await counted()).toBe(1);
  });

  it('counts nothing for a job that failed', async () => {
    await settle(DESIGNER, 'press-one', false);
    expect(await counted()).toBe(0);
    expect(await v('select count(*)::int as v from private.ai_month_holds')).toBe(0);
    await v('select public.service_space_clip_looks_release($1, $2, $3) as v', [
      DESIGNER,
      home,
      'press-one'
    ]);
  });

  it('hands out nothing, and counts nothing, for a press asked again after its answer was lost', async () => {
    const emu = await clip('emu.mp4', folders.Cats!, { seen: false });
    const before = await counted();
    const left = (await review()).left;
    expect((await batch(DESIGNER, 'press-lost', [emu.content])).clips).toHaveLength(1);
    expect(await take(DESIGNER, 'press-lost', [emu.content])).toBe('included');
    await look([emu.content]);
    await settle(DESIGNER, 'press-lost', true);
    expect((await batch(DESIGNER, 'press-lost', [emu.content])).clips).toEqual([]);
    expect(await counted()).toBe(before + 1);
    expect((await review()).left).toBe(left - 1);
    expect(await v('select count(*)::int as v from private.ai_credit_ledger')).toBe(0);
    await db.root('delete from private.crew_looks where content_id = $1', [emu.content]);
    await db.root('delete from public.team_materials where name = $1', ['emu.mp4']);
  });

  it('counts a clip once by what is in it, and stops at the limit of the month', async () => {
    const { content } = clips['fox.mp4']!;
    await batch(HEAD, 'press-three', [content]);
    expect(await take(HEAD, 'press-three', [content])).toBe('included');
    await settle(HEAD, 'press-three', true);
    await limit(1);
    // Asked again, it is not a new one.
    expect(await take(HEAD, 'press-three', [content])).toBe('included');
    await settle(HEAD, 'press-three', true);
    const yak = await clip('yak.mp4', folders.Cats!, { seen: false });
    await batch(HEAD, 'press-four', [yak.content]);
    expect(await take(HEAD, 'press-four', [yak.content])).toBe('paid');
    expect(await counted()).toBe(1);
    await db.root("update private.crew_looks set month = month - interval '1 month'");
    expect(await take(HEAD, 'press-four', [yak.content])).toBe('included');
    await settle(HEAD, 'press-four', true);
    await limit(3000);
  });

  it('is only for the folders of the team, and those who keep them', async () => {
    const { content } = clips['yak.mp4']!;
    await expect(batch(EDITOR, 'press-five', [content])).rejects.toThrow('PERMISSION_DENIED');
    await expect(batch(DESIGNER, 'press-six', [content], folders.Nature)).rejects.toThrow(
      'PERMISSION_DENIED'
    );
    expect(await take(EDITOR, 'press-five', [content])).toBe('paid');
  });

  it('is not for a space that keeps its inserts to itself', async () => {
    const ask = await as<string>(HEAD, 'public.crew_ask($1, $2)', [home, 'buyer@example.test']);
    await as(BUYER, 'public.crew_join($1, $2)', [ask, buyer]);
    const left = (team: string) => v<number>('select private.space_inserts_left($1) as v', [team]);
    const press = () =>
      v<string>('select public.service_crew_looks_take($1, $2, $3, $4, 0.01) as v', [
        BUYER,
        buyer,
        [clips['yak.mp4']!.content],
        'press-six'
      ]);
    expect(await left(home)).toBeGreaterThan(0);
    expect(await left(buyer)).toBe(0);
    expect(await press()).toBe('paid');
    // Given to the team by their owner, they are looked at within the month of the team.
    await as(HEAD, 'public.crew_set_gives($1, $2, true)', [home, buyer]);
    await as(BUYER, 'public.crew_answer_gives($1, true)', [buyer]);
    expect(await left(buyer)).toBe(await left(home));
    expect(await press()).not.toBe('paid');
  });
});

it('ends with the tariff, and comes back with it', async () => {
  await db.root(
    "update public.space_tariffs set ends_on = current_date - 5, starts_at = now() - interval '60 days' where team_id = $1",
    [home]
  );
  // A space with no tariff is closed whole, as it was before.
  await expect(inserts(EDITOR, home)).rejects.toThrow('PERMISSION_DENIED');
  await expect(review()).rejects.toThrow('PERMISSION_DENIED');
  expect(await v('select private.inserts_manage($1, $2) as v', [home, DESIGNER])).toBe(false);
  await db.root('update public.space_tariffs set ends_on = current_date + 30 where team_id = $1', [
    home
  ]);
  expect(await names(EDITOR, home)).toHaveLength(1);
});

it('is taken out by its rollback and goes back in', async () => {
  const file = (path: string) =>
    readFileSync(`supabase/${path}/20270422120000_team_inserts.sql`, 'utf8');
  // What was laid on it later comes off first.
  await without(db, '20270424120000_team_restitch_pools.sql', async () => {
    await db.db.exec(file('rollback'));
    const left = await db.root<{ name: string }>(
      `select p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('public', 'private')
          and p.prosrc ~ '(space_insert_(roots|sets|clips|tree|state|given|run)|crew_looks|insert_sources|inserts_manage|reads_insert)'`
    );
    expect(left).toEqual([]);
    await db.db.exec(`begin; ${file('migrations')} commit;`);
  });
  expect(await v('select private.task_cleanup_coverage_verified() as v')).toBe(true);
});
