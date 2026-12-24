import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseClipLook, parseClipSights } from '../packages/shared/src/clip-looks';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * Clip looks and themes (20270325100000), on the real migration chain in a database of its own:
 * who may read, move and have the model asked; the state of a clip; the newest look; a place a
 * person gave is never written over; the sorting lease; a purged file takes what was seen in it;
 * the attachment-cleanup coverage stays whole.
 */

const OWNER = '09700000-0000-4000-8000-00000000d001';
const STRANGER = '09700000-0000-4000-8000-00000000d002';
const VIEWER = '09700000-0000-4000-8000-00000000d003';
const ROOT = '09700000-0000-4000-8000-0000000000a0';
const FOLDER = '09700000-0000-4000-8000-0000000000a1';
const hex = (digit: string) => digit.repeat(64);
const id = (n: number) => `09700000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const obj = (n: number) => `09700000-0000-4000-8000-0000000002${String(n).padStart(2, '0')}`;

const LOOK = {
  shows: 'red pills on a table',
  action: '',
  subject: 'pills',
  tags: ['medicine', 'pills'],
  text: '',
  sure: 0.5
};

let db: TeamTestDb;
let team: string;

async function replica<T>(run: () => Promise<T>): Promise<T> {
  await db.root('set session_replication_role = replica');
  try {
    return await run();
  } finally {
    await db.root('set session_replication_role = origin');
  }
}

/** One service function, called as the Edge Function calls it. */
async function service<T>(call: string, params: unknown[]): Promise<T> {
  const [row] = await db.root<{ value: T }>(`select public.${call} as value`, params);
  return row!.value;
}

const batch = (user: string, contents: string[], job = 'job-1') =>
  service<{ clips: { contentId: string; key: string; contentType: string; bytes: number }[] }>(
    'service_space_clip_looks_batch($1::uuid, $2::uuid, $3::uuid, $4::text[], $5::text)',
    [user, team, FOLDER, contents, job]
  );

const save = (version: number, looks: unknown[]) =>
  service('service_space_clip_looks_save($1::uuid, $2::integer, $3::jsonb)', [
    team,
    version,
    JSON.stringify(looks)
  ]);

const begin = (user = OWNER) =>
  service<{
    state: string;
    lease?: string;
    folder?: string;
    themes?: { id: string; name: string }[];
    clips?: { contentId: string; look: unknown; sorted: boolean }[];
  }>('service_space_clip_sort_begin($1::uuid, $2::uuid, $3::uuid)', [user, team, FOLDER]);

const sortSave = (lease: string, themes: unknown[], clips: unknown[], done: boolean) =>
  service<{ id: string; name: string }[] | null>(
    'service_space_clip_sort_save($1::uuid, $2::uuid, $3::uuid, $4::jsonb, $5::jsonb, $6::boolean)',
    [team, FOLDER, lease, JSON.stringify(themes), JSON.stringify(clips), done]
  );

async function sights(user: string | null, folders: string[] = [FOLDER]) {
  const [row] = await db.asUser<{ value: unknown }>(
    user,
    'select public.space_clip_sights($1::uuid, $2::uuid[]) as value',
    [team, folders]
  );
  return parseClipSights(row!.value)!;
}

const clipOf = async (content: string) =>
  (await sights(OWNER))[0]!.clips.find(clip => clip.contentId === hex(content))!;

const move = (user: string, content: string, theme: string | null) =>
  db.asUser(user, 'select public.move_space_clip($1::uuid, $2::uuid, $3, $4::uuid)', [
    team,
    FOLDER,
    hex(content),
    theme
  ]);

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: OWNER, email: 'clip-looks-a@example.test' });
  await createUser(db, { id: STRANGER, email: 'clip-looks-b@example.test' });
  await createUser(db, { id: VIEWER, email: 'clip-looks-c@example.test' });
  await db.root('insert into public.admin_users(user_id) values ($1)', [OWNER]);
  team = (await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('Looks')"))[0]!
    .id;
  await replica(async () => {
    await db.root(
      "update public.teams set storage_backend = 'r2', storage_pilot = false where id = $1",
      [team]
    );
    await db.root(
      "insert into public.team_members(team_id, user_id, base_role) values ($1, $2, 'viewer')",
      [team, VIEWER]
    );
    await db.root(
      "insert into public.team_materials(id, team_id, name, kind) values ($1, $2, 'Root', 'folder')",
      [ROOT, team]
    );
    await db.root('update public.teams set storage_root_material_id = $1 where id = $2', [
      ROOT,
      team
    ]);
    await db.root(
      `insert into public.team_materials(id, team_id, parent_folder_id, name, kind)
       values ($1, $2, $3, 'Inserts', 'folder')`,
      [FOLDER, team, ROOT]
    );
    // 1 and 2: videos with a sprite; 3: a video without one; 4: in the trash; 5: a picture.
    const files: [number, string, boolean][] = [
      [1, 'video/mp4', true],
      [2, 'video/mp4', true],
      [3, 'video/mp4', false],
      [4, 'video/mp4', true],
      [5, 'image/png', true]
    ];
    for (const [n, type, sprite] of files) {
      await db.root(
        `insert into public.space_objects(id, team_id, content_id, byte_size, content_type, r2_key)
         values ($1::uuid, $2::uuid, $3::text, 1000, $4, 't/' || $2::text || '/o/' || $3::text)`,
        [obj(n), team, hex(String(n)), type]
      );
      await db.root(
        `insert into public.team_materials(id, team_id, parent_folder_id, name, kind, category,
                                           mime_type, space_object_id)
         values ($1, $2, $3, $4, 'file', 'video', $5, $6)`,
        [id(n), team, FOLDER, `${n}.mp4`, type, obj(n)]
      );
      // Two recipes of the same sprite: the newer one is the one to show.
      for (const recipe of sprite ? [1, 2] : [])
        await db.root(
          `insert into public.space_objects(team_id, kind, content_id, byte_size, content_type,
                                            r2_key, derivative_of, recipe_version, variant)
           values ($1::uuid, 'derivative', $2::text, $5, 'image/webp',
                   't/' || $1::text || '/d/' || $2::text || '/' || $4::text || '/sprite',
                   $3::uuid, $4::integer, 'sprite')`,
          [team, hex(String(n)), obj(n), recipe, 100 * recipe]
        );
    }
    await db.root(
      "update public.team_materials set lifecycle = 'trashed', trashed_at = now() where id = $1",
      [id(4)]
    );
  });
}, 240_000);
afterAll(async () => db?.close());

describe('clip looks and themes', () => {
  it('shows a member the live videos of a folder, and nobody else', async () => {
    const [folder] = await sights(VIEWER);
    expect(folder).toMatchObject({ id: FOLDER, started: false, editable: false, themes: [] });
    expect((await sights(OWNER))[0]!.editable).toBe(true);
    expect(folder!.clips.map(clip => [clip.materialId, clip.state])).toEqual([
      [id(1), 'waiting'],
      [id(2), 'waiting'],
      [id(3), 'no_picture']
    ]);
    await expect(sights(STRANGER)).rejects.toThrow(/PERMISSION_DENIED/u);
    await expect(sights(null)).rejects.toThrow(/PERMISSION_DENIED/u);
    await expect(sights(OWNER, Array<string>(61).fill(FOLDER))).rejects.toThrow(/INVALID_INPUT/u);
  });

  it('has the model asked only for one who may edit', async () => {
    for (const user of [STRANGER, VIEWER]) {
      await expect(batch(user, [hex('1')])).rejects.toThrow(/PERMISSION_DENIED/u);
      await expect(begin(user)).rejects.toThrow(/PERMISSION_DENIED/u);
      await expect(move(user, '1', null)).rejects.toThrow(/PERMISSION_DENIED/u);
    }
  });

  it('hands out the newest sprite of the asked clips that have no look', async () => {
    const asked = ['2', '1', '3', '4', '5', '9', '1'].map(hex);
    const { clips } = await batch(OWNER, asked);
    expect(clips.map(clip => clip.contentId)).toEqual([hex('1'), hex('2')]);
    expect(clips[1]).toEqual({
      contentId: hex('2'),
      key: `t/${team}/d/${hex('2')}/2/sprite`,
      contentType: 'image/webp',
      bytes: 200
    });
    expect((await sights(OWNER))[0]!.started).toBe(true);
    // It goes on by itself only for the one who asked.
    expect((await sights(VIEWER))[0]!.started).toBe(false);
    expect(await begin()).toEqual({ state: 'nothing' });
  });

  it('holds a clip for one job until it is let go or its time runs out', async () => {
    const held = async (job: string) =>
      (await batch(OWNER, [hex('1')], job)).clips.map(clip => clip.contentId);
    expect(await held('job-1')).toEqual([hex('1')]);
    expect(await held('job-2')).toEqual([]);
    await service('service_space_clip_looks_release($1::uuid, $2::uuid, $3::text)', [
      OWNER,
      team,
      'job-1'
    ]);
    expect(await held('job-2')).toEqual([hex('1')]);
    await db.root("update private.space_clip_looking set until = now() - interval '1 second'");
    expect(await held('job-3')).toEqual([hex('1')]);
  });

  it('does not go on by itself after a stop', async () => {
    const stop = (user: string) =>
      db.asUser(user, 'select public.stop_space_clip_looks($1::uuid, $2::uuid[])', [
        team,
        [FOLDER]
      ]);
    await expect(stop(STRANGER)).rejects.toThrow(/PERMISSION_DENIED/u);
    await stop(OWNER);
    expect((await sights(OWNER))[0]!.started).toBe(false);
  });

  it('keeps one look of a version, a refusal too, and reads the newest', async () => {
    await save(1, [
      { contentId: hex('1'), look: LOOK },
      { contentId: hex('2'), look: null },
      { contentId: hex('9'), look: LOOK }
    ]);
    await save(1, [{ contentId: hex('1'), look: null }]);
    expect((await clipOf('1')).state).toBe('seen');
    expect((await clipOf('2')).state).toBe('refused');
    expect((await batch(OWNER, [hex('1'), hex('2')])).clips).toEqual([]);
    const rows = await db.root('select content_id from private.space_clip_looks');
    expect(rows).toHaveLength(2);

    await save(2, [{ contentId: hex('2'), look: LOOK }]);
    expect((await clipOf('2')).state).toBe('seen');
  });

  it('leases the sorting of a folder and keeps what was placed first', async () => {
    const claimed = await begin();
    expect(claimed).toMatchObject({ state: 'claimed', folder: 'Inserts', themes: [] });
    expect(claimed.clips!.map(clip => [clip.contentId, clip.sorted])).toEqual([
      [hex('1'), false],
      [hex('2'), false]
    ]);
    expect(parseClipLook(claimed.clips![0]!.look)).toEqual(LOOK);
    expect(await begin()).toEqual({ state: 'busy' });

    const lease = claimed.lease!;
    // Somebody whose lease was taken over writes nothing.
    expect(await sortSave(ROOT, [{ name: 'X', family: 'X', about: '' }], [], true)).toBeNull();
    // Placed while there were no themes: asked about again as soon as there are.
    await sortSave(lease, [], [{ contentId: hex('2'), theme: null }], false);
    expect((await clipOf('2')).sorted).toBe(true);
    const themes = (await sortSave(
      lease,
      [
        { name: 'Pills', family: 'Medicine', about: 'pills' },
        { name: 'pills', family: 'Medicine', about: 'the same one' },
        { name: 'Capsules', family: 'Medicine', about: 'capsules' }
      ],
      [],
      false
    ))!;
    expect(themes.map(theme => theme.name)).toEqual(['Capsules', 'Pills']);
    const [capsules, pills] = themes;
    expect((await clipOf('2')).sorted).toBe(false);

    await move(OWNER, '1', capsules!.id);
    await sortSave(
      lease,
      [],
      [
        { contentId: hex('1'), theme: 'Pills' },
        { contentId: hex('2'), theme: 'nobody has this' }
      ],
      false
    );
    expect(await clipOf('1')).toMatchObject({ theme: capsules!.id, sorted: true });
    expect(await clipOf('2')).toMatchObject({ theme: null, sorted: false });

    await sortSave(lease, [], [{ contentId: hex('2'), theme: 'PILLS' }], true);
    expect(await clipOf('2')).toMatchObject({ theme: pills!.id, sorted: true });
    expect(await begin()).toEqual({ state: 'nothing' });

    await move(OWNER, '2', null);
    expect(await clipOf('2')).toMatchObject({ theme: null, sorted: true });
    await expect(move(OWNER, '4', null)).rejects.toThrow(/INVALID_INPUT/u);
    await expect(move(OWNER, '1', ROOT)).rejects.toThrow(/INVALID_INPUT/u);
  });

  it('gives twenty leases a day', async () => {
    await db.root('delete from private.space_clip_sorted');
    await db.root('update private.space_clip_folders set sort_tries = 20');
    expect(await begin()).toEqual({ state: 'spent' });
    await db.root('update private.space_clip_folders set sort_day = sort_day - 1');
    expect((await begin()).state).toBe('claimed');
    const [row] = await db.root('select sort_tries from private.space_clip_folders');
    expect(row).toEqual({ sort_tries: 1 });
  });

  it('forgets what was seen in a purged file', async () => {
    const [{ lease }] = await db.root<{ lease: string }>(
      'select sort_lease as lease from private.space_clip_folders'
    );
    await sortSave(lease, [], [{ contentId: hex('1'), theme: null }], true);
    await db.root(
      "update public.space_objects set state = 'purged', purged_at = now() where id = $1",
      [obj(1)]
    );
    for (const table of ['space_clip_looks', 'space_clip_sorted']) {
      const rows = await db.root(`select 1 from private.${table} where content_id = $1`, [
        hex('1')
      ]);
      expect(rows).toEqual([]);
    }
    expect((await db.root('select 1 from private.space_clip_looks')).length).toBeGreaterThan(0);
  });

  it('is closed to everyone but through its functions, and leaves cleanup covered', async () => {
    const [covered] = await db.root<{ ok: boolean }>(
      'select private.task_cleanup_coverage_verified() as ok'
    );
    expect(covered!.ok).toBe(true);
    const grants = await db.root<{ anon: boolean; member: boolean }>(
      `select has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as member
       from pg_proc p where p.proname like 'service\\_space\\_clip\\_%'`
    );
    expect(grants).toEqual(Array(5).fill({ anon: false, member: false }));
    const open = await db.root<{ name: string }>(
      `select c.relname as name from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'private' and c.relname like 'space\\_clip\\_%' and c.relkind = 'r'
         and (has_table_privilege('authenticated', c.oid, 'select')
           or has_table_privilege('anon', c.oid, 'select'))`
    );
    expect(open).toEqual([]);
  });
});
