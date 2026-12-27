import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseClipLook, parseClipSights } from '../packages/shared/src/clip-looks';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * Clip looks and themes (20270325100000), on the real migration chain in a database of its own:
 * who may read, move and have the model asked; the state of a clip; the newest look; a place a
 * person gave is never written over; the sorting lease; a purged file takes what was seen in it;
 * the attachment-cleanup coverage stays whole. What nobody pressed for stops at nine clips a day,
 * and a paid job that did a part of its work gives the rest of its price back, once.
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

interface BatchClip {
  contentId: string;
  spriteId: string;
  key: string;
  contentType: string;
  bytes: number;
}
const batch = (
  user: string,
  contents: string[],
  job = 'job-1',
  { pressed = true, version = 1, folder = FOLDER } = {}
) =>
  service<{ clips: BatchClip[] }>(
    `service_space_clip_looks_batch($1::uuid, $2::uuid, $3::uuid, $4::text[], $5::text,
                                    $6::integer, $7::boolean)`,
    [user, team, folder, contents, job, version, pressed]
  );

const release = (job: string) =>
  service('service_space_clip_looks_release($1::uuid, $2::uuid, $3::text)', [OWNER, team, job]);

const blind = (job: string, sprites: string[]) =>
  service('service_space_clip_looks_blind($1::uuid, $2::uuid, $3::text, $4::uuid[])', [
    OWNER,
    team,
    job,
    sprites
  ]);

const setAuto = (user: string, on: boolean, folder = FOLDER) =>
  db.asUser(user, 'select public.set_space_clip_auto($1::uuid, $2::uuid[], $3::boolean)', [
    team,
    [folder],
    on
  ]);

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

async function sights(user: string | null, folders: string[] = [FOLDER], version = 1) {
  const [row] = await db.asUser<{ value: unknown }>(
    user,
    'select public.space_clip_sights($1::uuid, $2::uuid[], $3::integer) as value',
    [team, folders, version]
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
  it('is planned as a folder of some hundreds, not of the thousand Postgres takes', async () => {
    const [row] = await db.root<{ rows: number }>(
      "select prorows::integer as rows from pg_proc where proname = 'space_folder_clips'"
    );
    expect(row).toEqual({ rows: 200 });
  });

  it('shows a member the live videos of a folder, and nobody else', async () => {
    const [folder] = await sights(VIEWER);
    expect(folder).toMatchObject({
      id: FOLDER,
      auto: false,
      autoNew: true,
      autoLeft: 9,
      editable: false,
      themes: []
    });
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
      spriteId: expect.any(String),
      contentId: hex('2'),
      key: `t/${team}/d/${hex('2')}/2/sprite`,
      contentType: 'image/webp',
      bytes: 200
    });
    expect((await sights(OWNER))[0]!.auto).toBe(true);
    // It goes on by itself only for the one who pressed.
    expect((await sights(VIEWER))[0]!.auto).toBe(false);
    expect(await begin()).toEqual({ state: 'nothing' });
  });

  it('holds a clip for one job until it is let go or its time runs out', async () => {
    const held = async (job: string) =>
      (await batch(OWNER, [hex('1')], job)).clips.map(clip => clip.contentId);
    expect(await held('job-1')).toEqual([hex('1')]);
    expect(await held('job-2')).toEqual([]);
    await release('job-1');
    expect(await held('job-2')).toEqual([hex('1')]);
    await db.root("update private.space_clip_looking set until = now() - interval '1 second'");
    expect(await held('job-3')).toEqual([hex('1')]);
  });

  it('does not go on by itself after a stop, whatever a press of another tab still does', async () => {
    await db.root('delete from private.space_clip_looking');
    await expect(setAuto(STRANGER, false)).rejects.toThrow(/PERMISSION_DENIED/u);
    await expect(setAuto(VIEWER, true)).rejects.toThrow(/PERMISSION_DENIED/u);
    await setAuto(OWNER, false);
    expect((await sights(OWNER))[0]!.auto).toBe(false);
    const alone = { pressed: false };
    expect((await batch(OWNER, [hex('1')], 'job-4', alone)).clips).toEqual([]);

    expect((await batch(OWNER, [hex('1')], 'job-5')).clips).toHaveLength(1);
    expect((await sights(OWNER))[0]!.auto).toBe(false);
    await release('job-5');

    await setAuto(OWNER, true);
    expect((await batch(OWNER, [hex('1')], 'job-6', alone)).clips).toHaveLength(1);
    await release('job-6');
  });

  it('tries another sprite when one cannot be read, and the same one a day later', async () => {
    const [clip] = (await batch(OWNER, [hex('1')], 'job-7')).clips;
    await blind('job-7', [clip!.spriteId]);
    expect((await clipOf('1')).state).toBe('no_picture');
    expect((await batch(OWNER, [hex('1')], 'job-8')).clips).toEqual([]);

    await db.root("update private.space_clip_blind set until = now() - interval '1 second'");
    expect((await clipOf('1')).state).toBe('waiting');

    await db.root("update private.space_clip_blind set until = now() + interval '1 day'");
    await replica(() =>
      db.root(
        `insert into public.space_objects(team_id, kind, content_id, byte_size, content_type,
                                          r2_key, derivative_of, recipe_version, variant)
         values ($1::uuid, 'derivative', $2::text, 300, 'image/webp',
                 't/' || $1::text || '/d/' || $2::text || '/3/sprite', $3::uuid, 3, 'sprite')`,
        [team, hex('1'), obj(1)]
      )
    );
    expect((await batch(OWNER, [hex('1')], 'job-8')).clips).toMatchObject([
      { contentId: hex('1'), bytes: 300 }
    ]);
    await release('job-8');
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
    // Another question may be answered where the last one was not; what was seen stays seen.
    const asked = await batch(OWNER, [hex('1'), hex('2')], 'job-9', { version: 2 });
    expect(asked.clips.map(clip => clip.contentId)).toEqual([hex('2')]);
    const [newer] = await sights(OWNER, [FOLDER], 2);
    expect(newer!.clips.map(clip => clip.state)).toEqual(['seen', 'waiting', 'no_picture']);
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
    expect(grants).toEqual(Array(6).fill({ anon: false, member: false }));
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

describe('clips looked at without a press', () => {
  const MANY = '09700000-0000-4000-8000-0000000000a2';
  const content = (n: number) => n.toString(16).padStart(64, 'c');
  const all = Array.from({ length: 24 }, (_, n) => content(n));
  const alone = { pressed: false, folder: MANY };
  const left = async () => (await sights(OWNER, [MANY]))[0]!.autoLeft;
  const given = async (contents: string[], job: string, how: object = alone) =>
    (await batch(OWNER, contents, job, how)).clips.map(clip => clip.contentId);

  beforeAll(async () => {
    await replica(async () => {
      await db.root(
        `insert into public.team_materials(id, team_id, parent_folder_id, name, kind)
         values ($1, $2, $3, 'Many', 'folder')`,
        [MANY, team, ROOT]
      );
      await db.root(
        `with file as (
           insert into public.space_objects(team_id, content_id, byte_size, content_type, r2_key)
           select $1::uuid, c, 1000, 'video/mp4', 't/' || $1::text || '/o/' || c from unnest($2::text[]) as c
           returning id, content_id
         ), sprite as (
           insert into public.space_objects(team_id, kind, content_id, byte_size, content_type,
                                            r2_key, derivative_of, recipe_version, variant)
           select $1::uuid, 'derivative', content_id, 100, 'image/webp',
                  't/' || $1::text || '/d/' || content_id || '/1/sprite', id, 1, 'sprite' from file
         )
         insert into public.team_materials(team_id, parent_folder_id, name, kind, category,
                                           mime_type, space_object_id)
         select $1::uuid, $3::uuid, content_id, 'file', 'video', 'video/mp4', id from file`,
        [team, all, MANY]
      );
    });
  });

  it('are none until the person has it on', async () => {
    expect(await given(all, 'auto-0')).toEqual([]);
    await setAuto(OWNER, true, MANY);
  });

  it('are nine a day at most, whatever number of tabs asks', async () => {
    expect(await given(all.slice(0, 6), 'auto-1')).toHaveLength(6);
    expect(await left()).toBe(3);
    // Another tab, with clips of its own.
    expect(await given(all.slice(6, 15), 'auto-2')).toHaveLength(3);
    expect(await left()).toBe(0);
    expect(await given(all.slice(15), 'auto-3')).toEqual([]);
    // The same job asked again is given what it was given, and nothing over it.
    expect(await given(all.slice(0, 6), 'auto-1')).toEqual(all.slice(0, 6));
    expect(await left()).toBe(0);
  });

  it('do not count what was given back, and count what was kept', async () => {
    await release('auto-2');
    expect(await left()).toBe(3);
    await save(1, [{ contentId: all[0], look: LOOK }]);
    // The other tab with the same key has paid, and is about to keep the rest.
    await service("service_ai_job_claim($1::uuid, 'clip_looks', 'clip_looks:auto-1-0000', 2)", [
      OWNER
    ]);
    await db.root(
      "update private.space_clip_looking set holder = holder || '-0000' where holder like '%:auto-1'"
    );
    await db.root(
      "update private.space_clip_auto_looks set holder = holder || '-0000' where holder like '%:auto-1'"
    );
    await release('auto-1-0000');
    expect(await left()).toBe(3);
    await service('service_ai_job_fail($1::uuid, $2)', [OWNER, 'clip_looks:auto-1-0000']);
    await release('auto-1-0000');
    expect(await left()).toBe(6);
  });

  it('are none of what was pressed for', async () => {
    expect(await given(all.slice(1, 10), 'press-1', { folder: MANY })).toHaveLength(9);
    expect(await left()).toBe(6);
    await release('press-1');
    expect(await left()).toBe(6);
  });

  it('begin anew the next day', async () => {
    expect(await given(all.slice(1, 10), 'auto-4')).toHaveLength(6);
    expect(await left()).toBe(0);
    await db.root('update private.space_clip_auto_looks set day = day - 1');
    await db.root('delete from private.space_clip_looking');
    expect(await left()).toBe(9);
    expect(await given(all.slice(10, 19), 'auto-5')).toHaveLength(9);
    expect(await left()).toBe(0);
  });

  it('do not spend the day on a picture that cannot be read', async () => {
    const held = (await batch(OWNER, all.slice(10, 19), 'auto-5', alone)).clips;
    await blind(
      'auto-5',
      held.slice(0, 3).map(clip => clip.spriteId)
    );
    expect(await left()).toBe(3);
  });

  it('cost what nine at once cost, even when they come one by one', async () => {
    await db.root('delete from private.space_clip_auto_looks');
    await db.root('delete from private.space_clip_looking');
    const got: number[] = [];
    for (const [at, one] of all.slice(1, 6).entries())
      got.push((await given([one], `single-${at}`)).length);
    expect(got).toEqual([1, 1, 1, 0, 0]);
  });
});

describe('a paid job that did a part of its work', () => {
  const key = 'clip_looks:part-0000001';
  const credits = async () => {
    const [row] = await db.root<{ daily: number; bonus: number }>(
      `select (private.ai_credits_snapshot($1::uuid) ->> 'daily')::integer as daily,
              private.ai_bonus_balance($1::uuid) as bonus`,
      [OWNER]
    );
    return row!;
  };
  const run = async (op: string, price: number) => {
    await service("service_ai_job_claim($1::uuid, 'clip_looks', $2, $3)", [OWNER, op, price]);
    await service("service_ai_credit_debit($1::uuid, $2, 'clip_looks', $3, 'v1', null, 0.02)", [
      OWNER,
      op,
      price
    ]);
  };
  const finish = (op: string, charge: number) =>
    service(`service_ai_job_finish_part($1::uuid, $2, '{"looks": []}'::jsonb, $3)`, [
      OWNER,
      op,
      charge
    ]);

  beforeAll(async () => {
    await db.root(
      `update private.ai_settings
       set base_daily_grant = 100, no_plan_daily_grant = 100, price_version = 'v1'`
    );
    await db.root(
      `insert into private.ai_budget_months (month, limit_usd)
       values (private.ai_month_of(private.kyiv_today()), 100)
       on conflict (month) do update set limit_usd = 100`
    );
  });

  it('gives the rest of the price back once, and keeps its result', async () => {
    const before = await credits();
    await run(key, 3);
    expect((await credits()).daily).toBe(before.daily - 3);
    await finish(key, 1);
    expect((await credits()).daily).toBe(before.daily - 1);
    await finish(key, 1);
    await service('service_ai_job_fail($1::uuid, $2)', [OWNER, key]);
    await db.root("update private.ai_jobs set updated_at = now() - interval '1 hour'");
    await db.root('select private.refund_stale_ai_jobs()');
    expect((await credits()).daily).toBe(before.daily - 1);
    expect(
      await service("service_ai_job_claim($1::uuid, 'clip_looks', $2, 3)", [OWNER, key])
    ).toEqual({ state: 'done', result: { looks: [] } });
  });

  it('gives nothing back for a job that ended without it', async () => {
    const before = await credits();
    await run('clip_looks:part-0000002', 3);
    await service('service_ai_job_fail($1::uuid, $2)', [OWNER, 'clip_looks:part-0000002']);
    await finish('clip_looks:part-0000002', 1);
    expect(await credits()).toEqual(before);
    await expect(finish('clip_looks:part-0000002', 0)).rejects.toThrow(/INVALID_INPUT/u);
  });

  it('gives the bonus back first: the grant of the day was spent before it', async () => {
    await db.root('insert into private.ai_credit_bonuses (user_id, amount) values ($1, 10)', [
      OWNER
    ]);
    const { daily } = await credits();
    await run('clip_looks:part-0000003', daily - 1);
    await run('clip_looks:part-0000004', 3);
    expect(await credits()).toEqual({ daily: 0, bonus: 8 });
    await finish('clip_looks:part-0000004', 2);
    expect(await credits()).toEqual({ daily: 0, bonus: 9 });
  });
});
