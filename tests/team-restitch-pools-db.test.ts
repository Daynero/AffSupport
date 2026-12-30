import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyMigrationsAfter,
  createTeamTestDb,
  createUser,
  type TeamTestDb
} from './support/team-db';

/**
 * The levels a re-stitch draws from (20270424120000) on the real migration chain: the team's files, the
 * space's, a person's own. The database is filled before the migration, as in production, so the first
 * thing asked is whether anything read differently after it.
 */

const BEFORE = '20270424119999';
const NAME = '20270424120000_team_restitch_pools.sql';
const person = (n: number) => `10000000-0000-4000-8000-00000000d00${n}`;
/** The head, the content manager and an editor of the head's space; the buyer, two of theirs; a stranger. */
const [HEAD, DESIGNER, EDITOR, BUYER, MATE, LONER, STRANGER] = [1, 2, 3, 4, 5, 6, 7].map(
  person
) as [string, string, string, string, string, string, string];

type Mode = 'own' | 'both' | 'shared';
type Slot = 'start' | 'end';
interface Group {
  level: string;
  images: number;
  videos: number;
  imagesOff: number;
  videosOff: number;
  takenImages: number;
  takenVideos: number;
}
interface Pools {
  owner: boolean;
  settings: string;
  endKind: string;
  home: string | null;
  manages: boolean;
  start: { groups: Group[]; mode: Mode; canChoose: boolean };
  end: { groups: Group[]; mode: Mode; canChoose: boolean };
}
interface Screen {
  slot: Slot;
  materialId: string;
  teamId?: string;
}

let db: TeamTestDb;
let home: string;
let buyer: string;
let alone: string;
let before: { read: string; defs: Record<string, string> };
const files: Record<string, { id: string; content: string; team: string }> = {};

const v = async <T>(sql: string, args: unknown[] = []) =>
  (await db.root<{ v: T }>(`select ${sql} as v`, args))[0]!.v;
const as = async <T>(user: string, sql: string, args: unknown[]) =>
  (await db.asUser<{ v: T }>(user, `select ${sql} as v`, args))[0]!.v;
const plain = async <T = unknown>(sql: string, args: unknown[] = []) => {
  await db.root('set session_replication_role = replica');
  try {
    return await db.root<T>(sql, args);
  } finally {
    await db.root('set session_replication_role = origin');
  }
};
const put = async (sql: string, args: unknown[]) => (await plain<{ v: string }>(sql, args))[0]!.v;
const hex = (n: number, length: number) => n.toString(16).padStart(length, '0');

const roots: Record<string, string> = {};
const folder = (team: string, parent: string | null, name: string) =>
  put(
    `insert into public.team_materials (team_id, parent_folder_id, name, kind, lifecycle)
     values ($1, $2, $3, 'folder', 'active') returning id as v`,
    [team, parent, name]
  );

let made = 0;
/** A picture or a video of a space, as an upload leaves it. `same`: the bytes of another file. */
async function file(team: string, name: string, parent = roots[team], same?: string) {
  made += 1;
  const video = name.endsWith('.mp4');
  const kind = video ? 'video' : name.endsWith('.png') ? 'image' : 'other';
  const n = same ? Number.parseInt(files[same]!.content, 16) : made;
  const object = await put(
    `insert into public.space_objects (team_id, kind, content_id, byte_size, content_type, r2_key, state, md5)
     values ($1, 'original', $2, 1000, $3, $4, 'committed', $5) returning id as v`,
    [team, hex(n, 64), video ? 'video/mp4' : 'image/png', `t/${team}/o/${hex(n, 64)}`, hex(n, 32)]
  );
  const id = await put(
    `insert into public.team_materials
       (team_id, parent_folder_id, name, kind, category, mime_type, size_bytes, lifecycle, space_object_id)
     values ($1, $2, $3, 'file', $4, $5, 1000, 'active', $6) returning id as v`,
    [team, parent, name, kind, video ? 'video/mp4' : 'image/png', object]
  );
  files[name] = { id, content: hex(n, video ? 64 : 32), team };
}

const list = (...names: string[]) =>
  JSON.stringify(names.map(name => ({ materialId: files[name]!.id })));
/** What is drawn from, as «level:name», in the order it is read. */
const pool = async (team: string, user: string | null, name: Slot | 'video') =>
  (
    await db.root<{ v: string }>(
      `select level || ':' || name as v from private.restitch_pool($1, $2, $3)`,
      [team, user, name]
    )
  ).map(row => row.v);
const pools = (user: string, team: string) => as<Pools>(user, 'public.restitch_pools($1)', [team]);
const choose = (user: string, team: string, slot: Slot, mode: Mode) =>
  as<Pools>(user, 'public.set_restitch_pool_choice($1, $2, $3)', [team, slot, mode]);
const off = (user: string, team: string, names: string[], value = true) =>
  as<Pools>(user, 'public.set_restitch_pool_off($1, $2, $3)', [
    team,
    names.map(name => files[name]!.content),
    value
  ]);
const mine = (user: string, team: string, slot: Slot, ...names: string[]) =>
  as(user, 'public.save_my_restitch_sources($1, $2, $3::jsonb)', [team, slot, list(...names)]);
const crewSet = (user: string, slot: Slot, ...names: string[]) =>
  as<{ taking: number; spaces: number; videos: number }>(
    user,
    'public.set_crew_restitch_sources($1, $2, $3::jsonb)',
    [home, slot, list(...names)]
  );
const draw = (user: string, team: string, exclude: string[] = []) =>
  as<{ screens: Screen[] }>(user, 'public.draw_restitch_pool_screens($1, null, $2::uuid[])', [
    team,
    exclude
  ]);
const effective = (team: string, user: string) =>
  v<Record<string, unknown>>('private.effective_restitch_defaults_json($1, $2)', [team, user]);
const version = (team: string, user: string) =>
  v<string>('private.launch_restitch_settings_version($1, $2)', [team, user]);
const basis = (catalog: string) => v<string>('private.catalog_restitch_basis($1)', [catalog]);
const settings = (team: string, extra: Record<string, unknown> = {}) =>
  as(BUYER, 'public.set_restitch_defaults($1, $2::jsonb)', [
    team,
    JSON.stringify({ operation: 'restitch', sourceMode: 'drive', ...extra })
  ]);
const start = (value: Pools) => value.start.groups.map(one => [one.level, one.takenImages]);

const trashed = (value: boolean, ...names: string[]) =>
  plain(
    `update public.team_materials set lifecycle = case when $2 then 'trashed' else 'active' end,
       trashed_at = case when $2 then now() end where id = any($1)`,
    [names.map(name => files[name]!.id), value]
  );

const catalogs: Record<string, string> = {};
/** A catalog of the buyer's space, made by somebody. */
async function catalog(name: string, by: string | null) {
  await file(buyer, name);
  const { id } = files[name]!;
  await plain(
    `insert into public.team_product_catalogs
       (material_id, team_id, source_link, product_count, sheet_url, settings_snapshot, video_link, created_by)
     values ($1, $2, 'https://l.test/' || $3, 5, 'https://s.test/' || $3, '{}', 'https://v.test/' || $3, $4)`,
    [id, buyer, name, by]
  );
  catalogs[name] = id;
}

const defs = async () =>
  Object.fromEntries(
    (
      await db.root<{ name: string; def: string }>(
        `select p.oid::regprocedure::text as name,
                pg_get_functiondef(p.oid) || coalesce(array_to_string(
                  array(select acl::text from unnest(p.proacl) as acl order by 1), ','), '') as def
           from pg_proc as p join pg_namespace as n on n.oid = p.pronamespace
          where n.nspname in ('public', 'private') and p.prokind = 'f'`
      )
    ).map(row => [row.name, row.def])
  );
/** Everything a release of this must leave as it was, for everybody in every space. */
const read = async () => {
  const all: unknown[] = [];
  for (const [team, people] of [
    [home, [HEAD, DESIGNER, EDITOR]],
    [buyer, [BUYER, MATE, LONER]],
    [alone, [STRANGER]]
  ] as const)
    for (const user of people)
      all.push([await effective(team, user), await version(team, user), await tails(team, user)]);
  for (const id of Object.values(catalogs)) all.push(await basis(id));
  return JSON.stringify(all);
};
const tails = async (team: string, user: string) =>
  (
    await v<{ own: { materialId: string; teamId?: string }[] }>(
      'public.service_draw_restitch_tail_videos($1, $2)',
      [team, user]
    )
  ).own
    .map(one => [one.materialId, one.teamId ?? null] as const)
    .sort((a, b) => a[0].localeCompare(b[0]));

beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: BEFORE });
  for (const [id, name] of [
    [HEAD, 'head'],
    [DESIGNER, 'designer'],
    [EDITOR, 'editor'],
    [BUYER, 'buyer'],
    [MATE, 'mate'],
    [LONER, 'loner'],
    [STRANGER, 'stranger']
  ] as const)
    await createUser(db, { id, email: `${name}@example.test`, displayName: name });
  const open = async (owner: string, name: string) => {
    await db.root('insert into public.admin_users(user_id) values ($1)', [owner]);
    const id = await as<string>(owner, '(public.create_team($1)).id', [name]);
    await db.root('delete from public.admin_users where user_id = $1', [owner]);
    roots[id] = await folder(id, null, 'Root');
    await plain(
      `update public.teams set storage_backend = 'r2', storage_pilot = false, storage_root_material_id = $2
        where id = $1`,
      [id, roots[id]]
    );
    return id;
  };
  home = await open(HEAD, 'Home');
  buyer = await open(BUYER, 'Buyer');
  alone = await open(STRANGER, 'Alone');
  await plain(
    `insert into public.team_members (team_id, user_id, base_role, status) values
      ($1, $2, 'editor', 'active'), ($1, $3, 'editor', 'active'),
      ($4, $5, 'editor', 'active'), ($4, $6, 'editor', 'active')`,
    [home, DESIGNER, EDITOR, buyer, MATE, LONER]
  );
  for (const [team, owner, name, plan, extra] of [
    [home, HEAD, 'head', 'lead', 3],
    [buyer, BUYER, 'buyer', 'solo', 5],
    [alone, STRANGER, 'stranger', 'solo', 0]
  ] as const)
    await db.root(
      `insert into public.space_tariffs (owner_email, owner_id, team_id, plan_code, extra_seats, starts_at, ends_on, source)
       values ($1, $2, $3, $4, $5, now() - interval '90 days', current_date + 30, 'manual')`,
      [`${name}@example.test`, owner, team, plan, extra]
    );
  await as(HEAD, 'public.set_member_duty($1, $2, $3)', [home, DESIGNER, 'content']);

  const shared = await folder(home, roots[home]!, 'Shared');
  files.Shared = { id: shared, content: '', team: home };
  for (const name of ['c1.png', 'c2.png', 'c1.mp4']) await file(home, name, shared);
  await file(home, 'secret.png');
  for (const name of ['s1.png', 's2.png', 's1.mp4']) await file(buyer, name);
  for (const name of ['m1.png', 'm1.mp4', 'l1.png']) await file(buyer, name);
  await file(alone, 'a1.png');

  // As people have it before: the owner's pool, a member with settings and files of their own, and one
  // whose files lie unused because they went back to the owner's settings.
  await settings(buyer);
  await as(BUYER, 'public.set_restitch_sources($1, $2, $3::jsonb)', [
    buyer,
    'start',
    list('s1.png', 's2.png')
  ]);
  await as(BUYER, 'public.set_restitch_sources($1, $2, $3::jsonb)', [
    buyer,
    'end',
    list('s2.png', 's1.mp4')
  ]);
  await as(MATE, 'public.set_member_restitch_defaults($1, $2::jsonb)', [
    buyer,
    JSON.stringify({ operation: 'restitch', sourceMode: 'drive', endKind: 'video' })
  ]);
  await as(MATE, 'public.set_member_restitch_sources($1, $2, $3::jsonb)', [
    buyer,
    'start',
    list('m1.png')
  ]);
  await as(LONER, 'public.set_member_restitch_sources($1, $2, $3::jsonb)', [
    buyer,
    'start',
    list('l1.png')
  ]);
  await as(LONER, 'public.set_member_restitch_use_owner($1, true)', [buyer]);
  await catalog('old.csv', MATE);

  const ask = await as<string>(HEAD, 'public.crew_ask($1, $2)', [home, 'buyer@example.test']);
  await as(BUYER, 'public.crew_join($1, $2)', [ask, buyer]);

  before = { read: await read(), defs: await defs() };
  await applyMigrationsAfter(db, BEFORE, '20270424120001');
}, 240_000);
afterAll(() => db?.close());

describe('the migration', () => {
  it('leaves what everybody has byte for byte, and the cleanup of tasks covered', async () => {
    expect(await read()).toBe(before.read);
    expect(await v('private.task_cleanup_coverage_verified()')).toBe(true);
    expect(
      await v(
        `(select count(*)::integer from pg_trigger where tgname = 'task_cleanup_reference_fence'
            and tgrelid = 'private.crew_restitch_sources'::regclass)`
      )
    ).toBe(1);
  });

  it('reads the old choices as they were', async () => {
    expect(await pool(buyer, BUYER, 'start')).toEqual(['space:s1.png', 'space:s2.png']);
    expect(await pool(buyer, MATE, 'start')).toEqual(['mine:m1.png']);
    // Settings of one's own and no file: nothing of anybody's, Soty's standard ending.
    expect(await pool(buyer, MATE, 'end')).toEqual([]);
    expect(await pool(buyer, LONER, 'start')).toEqual(['space:s1.png', 'space:s2.png']);
    const [strict, unused] = [await pools(MATE, buyer), await pools(LONER, buyer)];
    expect(strict.start).toMatchObject({ mode: 'own', canChoose: true });
    // Files that lie unused are told as what they are, and can be taken up.
    expect(unused.start).toMatchObject({ mode: 'shared', canChoose: true });
    expect(start(unused)).toEqual([
      ['mine', 0],
      ['space', 2]
    ]);
  });

  it('shows no team level before the team has files, nor to a space that is on no team', async () => {
    expect((await pools(BUYER, buyer)).home).toBeNull();
    expect((await pools(BUYER, buyer)).start.groups.map(one => one.level)).toEqual(['space']);
    expect((await pools(STRANGER, alone)).start.groups.map(one => one.level)).toEqual(['space']);
  });

  it('keeps its tables and its functions from people', async () => {
    for (const table of ['crew_restitch_sources', 'restitch_pool_choices', 'restitch_pool_offs'])
      for (const role of ['anon', 'authenticated', 'service_role'])
        expect(
          await v('has_table_privilege($1, $2, $3)', [role, `private.${table}`, 'select']),
          `${role} ${table}`
        ).toBe(false);
    const may = (role: string, call: string) =>
      v<boolean>('has_function_privilege($1, $2, $3)', [role, call, 'execute']);
    expect(await may('authenticated', 'public.restitch_pools(uuid)')).toBe(true);
    expect(await may('anon', 'public.restitch_pools(uuid)')).toBe(false);
    expect(
      await may('authenticated', 'public.service_draw_catalog_restitch(uuid,uuid,uuid[])')
    ).toBe(false);
    expect(
      await may('service_role', 'public.service_draw_catalog_restitch(uuid,uuid,uuid[])')
    ).toBe(true);
    expect(await may('authenticated', 'private.restitch_pool(uuid,uuid,text)')).toBe(false);
  });
});

describe('the files of the team', () => {
  it('are kept by the head and the content manager alone', async () => {
    for (const user of [EDITOR, BUYER, STRANGER])
      await expect(crewSet(user, 'start', 'c1.png')).rejects.toThrow('PERMISSION_DENIED');
    await expect(
      as(BUYER, 'public.set_crew_restitch_sources($1, $2, $3::jsonb)', [
        buyer,
        'start',
        list('s1.png')
      ])
    ).rejects.toThrow('WRONG_STATE');
  });

  it('are files of the head’s space, and a video only at the end', async () => {
    await expect(crewSet(DESIGNER, 'start', 's1.png')).rejects.toThrow('RESTITCH_SOURCES_INVALID');
    await expect(crewSet(DESIGNER, 'start', 'c1.mp4')).rejects.toThrow('RESTITCH_SOURCES_INVALID');
    await expect(
      as(DESIGNER, 'public.set_crew_restitch_sources($1, $2, $3::jsonb)', [
        home,
        'start',
        '[{"materialId":"nonsense"}]'
      ])
    ).rejects.toThrow('RESTITCH_SOURCES_INVALID');
  });

  it('do not reach a space that has its own and never said to add them', async () => {
    const versions = [await version(buyer, BUYER), await version(buyer, LONER)];
    const kept = await basis(catalogs['old.csv']!);
    // The head's own space is one of the two, and it has no files of its own.
    expect(await crewSet(DESIGNER, 'start', 'Shared')).toMatchObject({ spaces: 2, taking: 1 });
    expect(await pool(buyer, BUYER, 'start')).toEqual(['space:s1.png', 'space:s2.png']);
    expect([await version(buyer, BUYER), await version(buyer, LONER)]).toEqual(versions);
    expect(await basis(catalogs['old.csv']!)).toBe(kept);
    const seen = await pools(BUYER, buyer);
    expect(seen).toMatchObject({ home, owner: true, manages: false });
    expect(seen.start).toMatchObject({ mode: 'own', canChoose: true });
    expect(start(seen)).toEqual([
      ['space', 2],
      ['crew', 0]
    ]);
    expect(await pools(HEAD, home)).toMatchObject({ manages: true });
  });

  it('go into a space’s re-stitch by the word of its owner', async () => {
    await expect(choose(BUYER, buyer, 'start', 'all' as Mode)).rejects.toThrow('RESTITCH_INVALID');
    expect(start(await choose(BUYER, buyer, 'start', 'both'))).toEqual([
      ['space', 2],
      ['crew', 2]
    ]);
    // To everybody who takes the space's files; whoever has only their own is not touched.
    expect(await pool(buyer, LONER, 'start')).toEqual([
      'space:s1.png',
      'space:s2.png',
      'crew:c1.png',
      'crew:c2.png'
    ]);
    expect(await pool(buyer, MATE, 'start')).toEqual(['mine:m1.png']);
    await choose(BUYER, buyer, 'start', 'shared');
    expect(await pool(buyer, BUYER, 'start')).toEqual(['crew:c1.png', 'crew:c2.png']);
    expect(await crewSet(DESIGNER, 'start', 'Shared')).toMatchObject({ taking: 2 });
    // «Shared» with nothing shared is one's own still, not an empty ending.
    await crewSet(DESIGNER, 'start');
    expect(await pool(buyer, BUYER, 'start')).toEqual(['space:s1.png', 'space:s2.png']);
    await crewSet(DESIGNER, 'start', 'Shared');
  });

  it('are taken where a space has nothing of its own, pictures and videos apart', async () => {
    await choose(BUYER, buyer, 'end', 'own');
    await crewSet(DESIGNER, 'end', 'c2.png', 'c1.mp4');
    expect(await pool(buyer, BUYER, 'end')).toEqual(['space:s2.png']);
    await as(BUYER, 'public.set_restitch_sources($1, $2, $3::jsonb)', [
      buyer,
      'end',
      list('s2.png')
    ]);
    expect(await pool(buyer, BUYER, 'video')).toEqual(['crew:c1.mp4']);
    expect(await pool(buyer, BUYER, 'end')).toEqual(['space:s2.png']);
    expect(await tails(buyer, BUYER)).toEqual([[files['c1.mp4']!.id, home]]);
    await as(BUYER, 'public.set_restitch_sources($1, $2, $3::jsonb)', [
      buyer,
      'end',
      list('s2.png', 's1.mp4')
    ]);
    expect(await tails(buyer, BUYER)).toEqual([[files['s1.mp4']!.id, null]]);
  });

  it('count once when a nearer level has the same picture', async () => {
    await file(home, 'twin.png', files.Shared!.id, 's1.png');
    await choose(BUYER, buyer, 'start', 'both');
    expect(await pool(buyer, BUYER, 'start')).toEqual([
      'space:s1.png',
      'space:s2.png',
      'crew:c1.png',
      'crew:c2.png'
    ]);
    await trashed(true, 'twin.png');
  });
});

describe('a person’s own files', () => {
  it('go alone until they say otherwise, whatever settings they use', async () => {
    await mine(LONER, buyer, 'start', 'l1.png');
    // What stood is written down first: their files lay unused, so they still do.
    expect(await pool(buyer, LONER, 'start')).toHaveLength(4);
    await choose(LONER, buyer, 'start', 'own');
    expect(await pool(buyer, LONER, 'start')).toEqual(['mine:l1.png']);
    await choose(LONER, buyer, 'start', 'both');
    expect(await pool(buyer, LONER, 'start')).toEqual([
      'mine:l1.png',
      'space:s1.png',
      'space:s2.png',
      'crew:c1.png',
      'crew:c2.png'
    ]);
    await choose(BUYER, buyer, 'start', 'own');
    expect(await pool(buyer, LONER, 'start')).toEqual([
      'mine:l1.png',
      'space:s1.png',
      'space:s2.png'
    ]);
    await choose(LONER, buyer, 'start', 'shared');
    expect(await pool(buyer, LONER, 'start')).toEqual(['space:s1.png', 'space:s2.png']);
  });

  it('leave the end nobody came to with Soty’s standard one', async () => {
    const written = () =>
      v<string[]>(
        `(select coalesce(array_agg(slot || ':' || mode order by slot), '{}')
            from private.restitch_pool_choices where team_id = $1 and user_id = $2)`,
        [buyer, MATE]
      );
    expect(await written()).toEqual([]);
    const end = async () => [await pool(buyer, MATE, 'end'), await pool(buyer, MATE, 'video')];
    expect(await end()).toEqual([[], []]);
    // A picture for the start says nothing of the end.
    await mine(MATE, buyer, 'start', 'm1.png');
    expect(await written()).toEqual(['start:own']);
    expect(await end()).toEqual([[], []]);
    expect((await pools(MATE, buyer)).end).toMatchObject({ mode: 'own', canChoose: true });
    // Files put there and taken away are the person's word: from here on the nearest level goes.
    await mine(MATE, buyer, 'end', 'm1.png');
    expect(await pool(buyer, MATE, 'end')).toEqual(['mine:m1.png']);
    await mine(MATE, buyer, 'end');
    expect(await written()).toEqual(['end:own', 'start:own']);
    expect(await pool(buyer, MATE, 'end')).toEqual(await pool(buyer, BUYER, 'end'));
  });

  it('stay as they go when the settings go over to the owner’s and back', async () => {
    const drawn = await pool(buyer, MATE, 'start');
    await as(MATE, 'public.set_my_restitch_use_owner($1, true)', [buyer]);
    expect(await pool(buyer, MATE, 'start')).toEqual(drawn);
    expect((await pools(MATE, buyer)).settings).toBe('space');
    await as(MATE, 'public.set_my_restitch_use_owner($1, false)', [buyer]);
    expect(await pool(buyer, MATE, 'start')).toEqual(drawn);
    expect((await pools(MATE, buyer)).settings).toBe('mine');
    await expect(as(BUYER, 'public.set_my_restitch_use_owner($1, true)', [buyer])).rejects.toThrow(
      'RESTITCH_FORBIDDEN'
    );
  });

  it('do not turn the settings of one’s own on', async () => {
    await mine(LONER, buyer, 'end', 'm1.mp4');
    expect((await pools(LONER, buyer)).settings).toBe('space');
    expect(await pool(buyer, LONER, 'video')).toEqual(['mine:m1.mp4']);
    // Without a picture of one's own the space's goes: the nearest level is asked for each kind.
    expect(await pool(buyer, LONER, 'end')).toEqual(['space:s2.png']);
  });
});

describe('switched off', () => {
  it('is for whoever switched it off and for nobody else', async () => {
    await choose(BUYER, buyer, 'start', 'both');
    const now = await off(LONER, buyer, ['s1.png', 'c1.png']);
    expect(now.start.groups).toMatchObject([
      { level: 'mine', imagesOff: 0 },
      { level: 'space', images: 2, imagesOff: 1, takenImages: 1 },
      { level: 'crew', images: 2, imagesOff: 1, takenImages: 1 }
    ]);
    expect(await pool(buyer, LONER, 'start')).toEqual(['space:s2.png', 'crew:c2.png']);
    expect(await pool(buyer, BUYER, 'start')).toHaveLength(4);
    await off(BUYER, buyer, ['c2.png']);
    expect(await pool(buyer, BUYER, 'start')).toEqual([
      'space:s1.png',
      'space:s2.png',
      'crew:c1.png'
    ]);
    await off(BUYER, buyer, ['c2.png'], false);
    await off(LONER, buyer, ['s1.png', 'c1.png'], false);
    expect(await pool(buyer, LONER, 'start')).toHaveLength(4);
  });

  it('is only what a person is shown, never the files of the space’s owner', async () => {
    await expect(off(LONER, buyer, ['secret.png'])).rejects.toThrow('NOT_FOUND');
    await expect(off(BUYER, buyer, ['s1.png'])).rejects.toThrow('NOT_FOUND');
    await expect(off(STRANGER, alone, ['c1.png'])).rejects.toThrow('NOT_FOUND');
    await expect(off(LONER, buyer, [])).rejects.toThrow('INVALID_INPUT');
  });

  it('all of it is Soty’s standard ending, not the files of another level', async () => {
    const taking = async () =>
      (await as<{ taking: number }>(HEAD, 'public.crew_restitch_sources($1)', [home])).taking;
    await choose(BUYER, buyer, 'start', 'shared');
    const taken = await taking();
    await off(BUYER, buyer, ['c1.png', 'c2.png']);
    expect(await pool(buyer, BUYER, 'start')).toEqual([]);
    expect((await effective(buyer, BUYER)).builtin).toMatchObject({ start: true });
    // Nor is the space counted among those who take the team's files.
    expect(await taking()).toBe(taken - 1);
    await off(BUYER, buyer, ['c1.png', 'c2.png'], false);
    expect(await taking()).toBe(taken);
    expect((await effective(buyer, BUYER)).builtin).toMatchObject({ start: false });
  });
});

describe('the draw', () => {
  it('says in which space a picture of the team lies', async () => {
    const { screens } = await draw(BUYER, buyer);
    expect(screens.find(one => one.slot === 'start')).toMatchObject({ teamId: home });
    expect(screens.find(one => one.slot === 'end')).not.toHaveProperty('teamId');
  });

  it('tells a page opened before the team’s files to reload, and gives it the others', async () => {
    const old = (exclude: string[] = []) =>
      as<{ screens: Screen[] }>(BUYER, 'public.draw_restitch_screens($1, $2::uuid[])', [
        buyer,
        exclude
      ]);
    await expect(old()).rejects.toThrow('RESTITCH_CLIENT_OUTDATED');
    await choose(BUYER, buyer, 'start', 'both');
    for (let n = 0; n < 12; n += 1)
      expect((await old()).screens.every(one => one.teamId === undefined)).toBe(true);
  });

  it('is for the people of the space', async () => {
    await expect(draw(STRANGER, buyer)).rejects.toThrow('RESTITCH_FORBIDDEN');
    await expect(pools(STRANGER, buyer)).rejects.toThrow('RESTITCH_FORBIDDEN');
    await expect(
      as(STRANGER, 'public.restitch_pool_files($1, $2, $3)', [buyer, 'crew', 'start'])
    ).rejects.toThrow('RESTITCH_FORBIDDEN');
  });
});

describe('the files of a level', () => {
  const look = (user: string, team: string, level: string, slot: Slot) =>
    as<{ total: number; files: { name: string; teamId: string; kind: string; off: boolean }[] }>(
      user,
      'public.restitch_pool_files($1, $2, $3)',
      [team, level, slot]
    );

  it('are shown one by one with the folders opened, and what is off', async () => {
    await off(LONER, buyer, ['c2.png']);
    const { files: shown, total } = await look(LONER, buyer, 'crew', 'start');
    expect(total).toBe(2);
    expect(shown.map(one => [one.name, one.teamId, one.off])).toEqual([
      ['c1.png', home, false],
      ['c2.png', home, true]
    ]);
    await off(LONER, buyer, ['c2.png'], false);
    expect((await look(LONER, buyer, 'crew', 'end')).files.map(one => one.kind)).toEqual([
      'image',
      'video'
    ]);
    await expect(look(BUYER, buyer, 'mine', 'start')).rejects.toThrow('RESTITCH_INVALID');
    expect(await look(STRANGER, alone, 'crew', 'start')).toEqual({ files: [], total: 0 });
  });

  it('stand in the order their keeper put them in, a folder with all it holds', async () => {
    const names = async () =>
      (await look(LONER, buyer, 'crew', 'start')).files.map(one => one.name);
    await file(home, 'b0.png');
    await crewSet(DESIGNER, 'start', 'Shared', 'b0.png');
    expect(await names()).toEqual(['c1.png', 'c2.png', 'b0.png']);
    await crewSet(DESIGNER, 'start', 'b0.png', 'Shared');
    expect(await names()).toEqual(['b0.png', 'c1.png', 'c2.png']);
    await crewSet(DESIGNER, 'start', 'Shared');
    expect(await names()).toEqual(['c1.png', 'c2.png']);
  });
});

describe('the way into the head’s space', () => {
  let tickets = 0;
  const ticket = async (user: string, name: string, purpose = 'download_range') => {
    const hash = hex(0xdef000 + (tickets += 1), 64);
    await v(
      `public.issue_team_transfer_grant(decode($1, 'hex'), null, $2, $3, $5, $4, null, null, 1024,
         now() + interval '5 minutes', 5)`,
      [hash, home, user, files[name]!.id, purpose]
    );
    const rows = await db.root<{ material_id: string }>(
      "select material_id from public.consume_team_transfer_grant(decode($1, 'hex'), $2)",
      [hash, purpose]
    );
    return rows[0]?.material_id ?? null;
  };
  const readable = (user: string, name: string) =>
    v<unknown>('public.service_space_insert_file($1, $2, $3)', [user, home, files[name]!.id]);

  it('is for the files of the team’s re-stitch, and to read them', async () => {
    for (const user of [BUYER, MATE])
      for (const name of ['c1.png', 'c1.mp4']) {
        expect(await ticket(user, name)).toBe(files[name]!.id);
        expect(await readable(user, name)).not.toBeNull();
      }
    expect(await ticket(BUYER, 'secret.png')).toBeNull();
    expect(await readable(BUYER, 'secret.png')).toBeNull();
    expect(await ticket(BUYER, 'c1.png', 'preview_range')).toBeNull();
    expect(await ticket(STRANGER, 'c1.png')).toBeNull();
    expect(await readable(STRANGER, 'c1.png')).toBeNull();
  });

  it('shuts, with the level, when the space leaves the team or the file goes', async () => {
    await trashed(true, 'c1.png');
    expect(await ticket(BUYER, 'c1.png')).toBeNull();
    expect(await pool(buyer, BUYER, 'start')).not.toContain('crew:c1.png');
    await trashed(false, 'c1.png');
    const [row] = await db.root<{ was: unknown }>(
      'select to_jsonb(c) as was from private.crew_spaces as c where team_id = $1',
      [buyer]
    );
    await as(BUYER, 'public.crew_leave($1)', [buyer]);
    expect(await pool(buyer, BUYER, 'start')).toEqual(['space:s1.png', 'space:s2.png']);
    expect((await pools(BUYER, buyer)).start).toMatchObject({ canChoose: false });
    expect(await ticket(BUYER, 'c1.png')).toBeNull();
    expect(await readable(BUYER, 'c1.png')).toBeNull();
    await plain(
      'insert into private.crew_spaces select * from jsonb_populate_record(null::private.crew_spaces, $1::jsonb)',
      [JSON.stringify(row!.was)]
    );
    await plain('delete from private.crew_past where team_id = $1', [buyer]);
    expect(await pool(buyer, BUYER, 'start')).toContain('crew:c1.png');
  });
});

describe('a catalog', () => {
  const who = (id: string, old: string | null) =>
    v<string | null>('private.catalog_restitch_person($1, $2)', [id, old]);
  const author = (user: string, id: string) =>
    as<{ who: string | null; name: string | null; end: string | null }>(
      user,
      'public.catalog_restitch_author($1, $2)',
      [buyer, id]
    );
  const role = (user: string, base: string) =>
    plain('update public.team_members set base_role = $3 where team_id = $1 and user_id = $2', [
      buyer,
      user,
      base
    ]);

  beforeAll(async () => {
    await catalog('new.csv', LONER);
  });

  it('made before keeps whom it had; a new one follows whoever made it', async () => {
    expect(await who(catalogs['old.csv']!, BUYER)).toBe(BUYER);
    expect(await who(catalogs['old.csv']!, MATE)).toBe(MATE);
    for (const at of [BUYER, MATE, null]) expect(await who(catalogs['new.csv']!, at)).toBe(LONER);
    expect(await author(BUYER, catalogs['new.csv']!)).toEqual({
      who: 'person',
      name: 'loner',
      end: null
    });
    expect(await author(LONER, catalogs['new.csv']!)).toEqual({ who: 'me', name: null, end: null });
    expect(await author(LONER, catalogs['old.csv']!)).toEqual({ who: null, name: null, end: null });
    // The end it was given when it was made stands over the settings of today.
    const intent = await put(
      `insert into private.catalog_generation_intents
         (team_id, video_material_id, actor_id, request_key, request_digest, request_payload, variant, checkpoint)
       values ($1::uuid, $2::uuid, $3::uuid, 'catalog:end', repeat('0', 64), $4::jsonb, 1,
               jsonb_build_object('materialId', $2::uuid)) returning id as v`,
      [
        buyer,
        catalogs['new.csv']!,
        LONER,
        JSON.stringify({ restitchEnabled: true, restitchTail: 'video' })
      ]
    );
    expect(await author(LONER, catalogs['new.csv']!)).toMatchObject({ who: 'me', end: 'video' });
    await plain('delete from private.catalog_generation_intents where id = $1', [intent]);
    // Whoever's request it is asked in: a round pressed by another is of the same person.
    const asked = await basis(catalogs['new.csv']!);
    for (const user of [BUYER, MATE, LONER])
      expect(
        await as<string>(user, 'private.catalog_restitch_basis($1)', [catalogs['new.csv']!])
      ).toBe(asked);
    await expect(author(STRANGER, catalogs['new.csv']!)).rejects.toThrow('RESTITCH_FORBIDDEN');
  });

  it('goes over to the owner when its author can no longer work here', async () => {
    await role(LONER, 'viewer');
    expect(await who(catalogs['new.csv']!, MATE)).toBe(BUYER);
    expect(await author(LONER, catalogs['new.csv']!)).toEqual({
      who: 'space',
      name: null,
      end: null
    });
    await role(LONER, 'editor');
  });

  it('is made over when what its person draws from has changed, and not before', async () => {
    const id = catalogs['new.csv']!;
    await choose(LONER, buyer, 'start', 'shared');
    let was = await basis(id);
    const changed = async (value: boolean, label: string) => {
      const next = await basis(id);
      expect(next !== was, label).toBe(value);
      was = next;
    };
    await off(BUYER, buyer, ['c1.png']);
    await mine(MATE, buyer, 'start', 'm1.png', 's1.png');
    await changed(false, 'what others do for themselves');
    await file(home, 'c3.png', files.Shared!.id);
    await changed(false, 'a file more in a folder');
    await off(LONER, buyer, ['c1.png']);
    await changed(true, 'a picture switched off');
    await crewSet(DESIGNER, 'start', 'Shared', 'secret.png');
    await changed(true, 'the team’s list');
    await choose(LONER, buyer, 'start', 'both');
    await changed(true, 'the choice');
    await mine(LONER, buyer, 'start', 'l1.png', 'm1.png');
    await changed(true, 'one’s own list');
    await crewSet(DESIGNER, 'start', 'Shared');
    await off(LONER, buyer, ['c1.png'], false);
    await off(BUYER, buyer, ['c1.png'], false);
  });

  it('is drawn on the server with the files of its person', async () => {
    const id = catalogs['new.csv']!;
    await choose(LONER, buyer, 'start', 'own');
    await mine(LONER, buyer, 'start', 'l1.png');
    const drawn = await v<{ defaults: Record<string, unknown>; draw: { screens: Screen[] } }>(
      'public.service_draw_catalog_restitch($1, $2, $3::uuid[])',
      [buyer, id, []]
    );
    expect(drawn.draw.screens.find(one => one.slot === 'start')!.materialId).toBe(
      files['l1.png']!.id
    );
    const videos = await v<{ own: { materialId: string }[] }>(
      'public.service_draw_catalog_tails($1, $2, $3::uuid[])',
      [buyer, id, []]
    );
    expect(videos.own.map(one => one.materialId)).toEqual([files['m1.mp4']!.id]);
    await expect(
      v('public.service_draw_catalog_restitch($1, $2, $3::uuid[])', [alone, id, []])
    ).rejects.toThrow('RESTITCH_INVALID');
  });

  it('whose files are gone while it is made ends with Soty’s, and is not refused', async () => {
    const id = catalogs['new.csv']!;
    const set = await put(
      `insert into private.space_catalog_variant_sets
         (id, team_id, actor_id, source_material_id, source_content_id, settings, settings_digest,
          variant_count, round_catalog_id, round_segment, state)
       values (gen_random_uuid(), $1, $2, $3, $4, $5::jsonb, $6, 1, $7, 0, 'preparing') returning id as v`,
      [
        buyer,
        BUYER,
        files['s1.mp4']!.id,
        hex(1, 64),
        JSON.stringify(await effective(buyer, LONER)),
        hex(2, 64),
        id
      ]
    );
    const take = (exclude: string[] = []) =>
      v<{ defaults: { automaticEndFrame?: boolean }; draw: { screens: Screen[] } }>(
        'public.service_draw_space_variant_restitch($1, $2, $3::uuid[])',
        [buyer, set, exclude]
      );
    // Asked for by a round: with the files of the catalog's person, not of whoever runs it.
    expect((await take()).draw.screens.find(one => one.slot === 'start')!.materialId).toBe(
      files['l1.png']!.id
    );
    await trashed(true, 'l1.png', 's1.png', 's2.png');
    await choose(LONER, buyer, 'start', 'own');
    await choose(BUYER, buyer, 'start', 'own');
    await crewSet(DESIGNER, 'start');
    await crewSet(DESIGNER, 'end');
    const dry = await take();
    expect(dry.defaults.automaticEndFrame).toBe(true);
    expect(dry.draw.screens).toEqual([]);
    // A computer that could not read what it was given must be heard, not answered with an ending.
    await expect(take([files['s2.png']!.id])).rejects.toThrow('RESTITCH_POOL_EMPTY');
    await trashed(false, 'l1.png', 's1.png', 's2.png');
    await plain('delete from private.space_catalog_variant_sets where id = $1', [set]);
  });
});

it('is taken out by its rollback, every function as it was, and goes back in', async () => {
  const sql = (path: string) => readFileSync(`supabase/${path}/${NAME}`, 'utf8');
  await db.db.exec(sql('rollback'));
  const after = await defs();
  expect(Object.keys(after).sort()).toEqual(Object.keys(before.defs).sort());
  for (const [name, def] of Object.entries(before.defs)) expect(after[name], name).toBe(def);
  expect(await v('private.task_cleanup_coverage_verified()')).toBe(true);
  await db.db.exec(`begin; ${sql('migrations')} commit;`);
  expect(await v('private.task_cleanup_coverage_verified()')).toBe(true);
  expect(await pool(buyer, BUYER, 'start')).toEqual(['space:s1.png', 'space:s2.png']);
});
