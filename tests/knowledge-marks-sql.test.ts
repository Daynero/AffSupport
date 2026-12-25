import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/*
 * 094 — what a person's marks mean once a place holds a list (20270325140000), on the real
 * migrations: «Більше не показувати» is the person's choice and no new video takes it back; the
 * tick that watching sets by itself does end with the next video; a place whose last unwatched
 * video was removed is finished.
 */

const ADMIN = '09400000-0000-4000-8000-000000000001';
const CHOSE = '09400000-0000-4000-8000-000000000002';
const WATCHED = '09400000-0000-4000-8000-000000000003';

const MIGRATIONS = [
  '20270129400000_knowledge_guide',
  '20270129410000_knowledge_guide_dismiss',
  '20270202100000_knowledge_place_catalog_content',
  '20270202300000_knowledge_place_drop_catalog_sheet',
  '20270325140000_knowledge_place_has_a_list'
];

type Mark = {
  place: string;
  video_version: number;
  opened: boolean;
  completed: boolean;
  dismissed: boolean;
};

let db: PGlite;

async function as(user: string) {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user]);
}

async function one<T>(sql: string, values: unknown[] = []): Promise<T> {
  const { rows } = await db.query<{ value: T }>(`select ${sql} as value`, values);
  return rows[0]!.value;
}

async function add(place: string, youtubeId: string): Promise<number> {
  await as(ADMIN);
  return one<number>('public.admin_save_knowledge_place_video(null, $1, $2, 30, null, null)', [
    place,
    youtubeId
  ]);
}

async function markOf(user: string, place: string): Promise<Mark | undefined> {
  await as(user);
  const state = await one<{ progress: Mark[] }>('public.knowledge_guide_state()');
  return state.progress.find(row => row.place === place);
}

const version = (place: string) =>
  one<number>('(select version from public.knowledge_places where place = $1)', [place]);

const watch = async (user: string, video: number) => {
  await as(user);
  await db.query('select public.knowledge_video_watched($1, 1)', [video]);
};

const mark = async (user: string, place: string, event: string, at?: number) => {
  await as(user);
  await db.query('select public.knowledge_guide_mark($1, $2, $3)', [
    place,
    at ?? (await version(place)),
    event
  ]);
};

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth; create schema private;
    create function auth.uid() returns uuid language sql as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create table auth.users (id uuid primary key, email text);
    create table public.profiles (id uuid primary key);
    create function public.is_admin() returns boolean language sql as
      $$ select auth.uid() = '${ADMIN}'::uuid $$;
    insert into auth.users (id) values ('${ADMIN}'), ('${CHOSE}'), ('${WATCHED}');
  `);
  const apply = (name: string) => db.exec(readFileSync(`supabase/migrations/${name}.sql`, 'utf8'));
  for (const name of MIGRATIONS.slice(0, -1)) await apply(name);
  // Marks left before the list, by the functions of that time.
  await as(ADMIN);
  await db.query("select public.admin_set_knowledge_video('explorer', 'M7lc1UVf-VE', 60)");
  for (const [user, events] of [
    [WATCHED, ['completed']],
    [CHOSE, ['dismissed', 'completed']],
    [ADMIN, ['completed', 'restored', 'dismissed']]
  ] as const)
    for (const event of events) await mark(user, 'explorer', event, 1);
  await apply(MIGRATIONS.at(-1)!);
}, 60_000);

afterAll(async () => {
  await db.close();
});

describe('«Більше не показувати»', () => {
  it('is told apart in the marks left before the list', async () => {
    const { rows } = await db.query<{ user_id: string; dismissed_by_person: boolean }>(
      'select user_id, dismissed_by_person from public.knowledge_guide_progress order by user_id'
    );
    expect(rows).toEqual([
      { user_id: ADMIN, dismissed_by_person: true },
      { user_id: CHOSE, dismissed_by_person: true },
      { user_id: WATCHED, dismissed_by_person: false }
    ]);
  });

  it('ticked by the person holds through a new video; ticked by watching does not', async () => {
    const first = await add('members', 'aaaaaaaaaa1');
    await mark(CHOSE, 'members', 'opened');
    await mark(CHOSE, 'members', 'dismissed');
    await watch(WATCHED, first);
    expect(await markOf(WATCHED, 'members')).toMatchObject({ completed: true, dismissed: true });

    const second = await add('members', 'aaaaaaaaaa2');
    const now = await version('members');
    expect(await markOf(CHOSE, 'members')).toEqual({
      place: 'members',
      video_version: now,
      opened: false,
      completed: false,
      dismissed: true
    });
    // The old row of the one who only watched says nothing about the new version: the pin is back.
    expect((await markOf(WATCHED, 'members'))!.video_version).toBeLessThan(now);

    // Using the place at its new version does not undo the choice either.
    await watch(CHOSE, second);
    expect(await markOf(CHOSE, 'members')).toMatchObject({ video_version: now, dismissed: true });
  });

  it('unticked by the person is theirs to have back', async () => {
    await mark(CHOSE, 'members', 'restored');
    expect(await markOf(CHOSE, 'members')).toMatchObject({ dismissed: false });
    await add('members', 'aaaaaaaaaa3');
    expect((await markOf(CHOSE, 'members'))!.video_version).toBeLessThan(await version('members'));
  });
});

describe('a video that leaves a place', () => {
  it('finishes the place for whoever watched all that remains', async () => {
    const first = await add('tasks', 'bbbbbbbbbb1');
    const second = await add('tasks', 'bbbbbbbbbb2');
    const third = await add('tasks', 'bbbbbbbbbb3');
    await watch(WATCHED, first);
    await watch(WATCHED, second);
    await watch(CHOSE, first);
    expect(await markOf(WATCHED, 'tasks')).toMatchObject({ completed: false, dismissed: false });

    await as(ADMIN);
    await db.query('select public.admin_remove_knowledge_place_video($1)', [third]);
    expect(await markOf(WATCHED, 'tasks')).toMatchObject({ completed: true, dismissed: true });
    expect(await markOf(CHOSE, 'tasks')).toMatchObject({ completed: false, dismissed: false });
  });

  it('counts a new video that came and went before the person saw it', async () => {
    const fourth = await add('tasks', 'bbbbbbbbbb4');
    await as(ADMIN);
    await db.query('select public.admin_remove_knowledge_place_video($1)', [fourth]);
    expect(await markOf(WATCHED, 'tasks')).toMatchObject({
      video_version: await version('tasks'),
      completed: true,
      dismissed: true
    });
  });
});
