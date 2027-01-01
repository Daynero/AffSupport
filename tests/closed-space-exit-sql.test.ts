import { readFileSync } from 'node:fs';
import { isFolderPage } from '@video-compressor/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { changes, snapshotDatabase, WORKING_STUBS } from './support/database-snapshot';
import { applyMigrationsAfter, createTeamTestDb, type TeamTestDb } from './support/team-db';
import { trialWorld } from './support/team-trial';

/**
 * 20270430120000 — the owner of a space no plan opens takes the files out and deletes it. Everything
 * else stays shut, to the owner as to everybody; and a space Soty closed on purpose has no way out.
 */

const BEFORE = '20270430110001';
const NAME = '20270430120000_closed_space_exit';
/** The same deletion in calls that end in time: what a person meets is the body this one leaves. */
const SHORT = '20270502100000_a_closed_space_deletes_in_short_calls';

let db: TeamTestDb;
const world = trialWorld(() => db, 30_000);
const { person, space, own, refusal, count, value, asPerson, staff, uuid } = world;
let seq = 0;
const next = () => uuid(900_000 + (seq += 1));

interface Files {
  backend: string;
  driveFolderId: string | null;
  total: number;
  rows: { id: string; name: string; kind: string; contentId: string | null }[];
}
interface Gone {
  deleted: number;
  held: number;
  remaining: number;
}

/** A space with a folder, a file in it and a file beside it. */
async function filled(owner: string) {
  const team = await space(owner);
  const root = next();
  const folder = next();
  const put = (id: string, parent: string | null, name: string, kind: string, object?: string) =>
    db.root(
      `insert into public.team_materials (id, team_id, parent_folder_id, name, kind, category, mime_type, space_object_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        team,
        parent,
        name,
        kind,
        kind === 'file' ? 'video' : null,
        kind === 'file' ? 'video/mp4' : null,
        object ?? null
      ]
    );
  const file = async (parent: string, name: string) => {
    const [id, object] = [next(), next()];
    const content = String(seq).padStart(64, 'a');
    await db.root(
      `insert into public.space_objects (id, team_id, content_id, byte_size, content_type, r2_key, state)
       values ($1, $2::uuid, $3::text, 1000, 'video/mp4', 't/' || $2::text || '/o/' || $3::text, 'committed')`,
      [object, team, content]
    );
    await put(id, parent, name, 'file', object);
    return id;
  };
  await put(root, null, 'Root', 'folder');
  await db.root('update public.teams set storage_root_material_id = $2 where id = $1', [
    team,
    root
  ]);
  await put(folder, root, 'Folder', 'folder');
  return {
    team,
    root,
    folder,
    inner: await file(folder, 'inner.mp4'),
    outer: await file(root, 'outer.mp4')
  };
}
async function closed() {
  const user = await person();
  return { user, ...(await filled(user)) };
}
const files = (user: string | null, team: string, folder: string | null = null) =>
  asPerson<Files>(user, 'public.closed_space_files($1, $2)', [team, folder]);
/** What the page is told of a space before it leaves its team. */
const told = (team: string) =>
  value<{ kind: string; exit: boolean }>('private.crew_back($1)', [team]);
const erase = (user: string | null, team: string, ids: string[]) =>
  asPerson<Gone>(user, 'public.closed_space_delete_files($1, $2)', [team, ids]);
const reader = (user: string, team: string) =>
  value<string | null>('public.service_closed_space_reader($1, $2)', [user, team]);
const remove = (user: string, team: string) =>
  db.asUser(user, 'select ok from public.delete_space($1)', [team]);
const preview = (user: string, team: string) =>
  asPerson<Record<string, unknown>>(user, 'public.get_space_removal_preview($1)', [team]);
const exit = async (user: string, team: string) =>
  (
    await asPerson<{ teams: { teamId: string; accessState: string; exit: boolean }[] }>(
      user,
      'public.get_my_space_access()'
    )
  ).teams.find(one => one.teamId === team);
const join = (team: string, user: string, role = 'admin') =>
  db.root('insert into public.team_members (team_id, user_id, base_role) values ($1, $2, $3)', [
    team,
    user,
    role
  ]);
/** The ways out and what the page is told: all there, or none. */
async function ways(user: string, team: string, id: string) {
  const open = (work: Promise<unknown>) =>
    work.then(
      () => true,
      () => false
    );
  return {
    told: (await exit(user, team))?.exit ?? false,
    list: await open(files(user, team)),
    read: (await reader(user, team)) !== null,
    erase: await open(erase(user, team, [id])),
    preview: await open(preview(user, team)),
    remove: await open(remove(user, team))
  };
}
const ALL = { told: true, list: true, read: true, erase: true, preview: true, remove: true };
const NONE = { told: false, list: false, read: false, erase: false, preview: false, remove: false };
const planOf = (team: string) =>
  value<string>(
    '(select id from public.space_tariffs where team_id = $1 order by created_at desc limit 1)',
    [team]
  );
/** As the admin page ends a plan: the same transaction flag its service sets. */
const end = async (team: string, now: boolean) => endPlan(await planOf(team), now);
const endPlan = async (plan: string, now: boolean) => {
  const admin = await staff();
  await db.root("select set_config('soty.tariff_mutation', 'on', false)");
  try {
    await asPerson(admin, 'public.admin_end_space_tariff($1, $2)', [plan, now]);
  } finally {
    await db.root("select set_config('soty.tariff_mutation', 'off', false)");
  }
};

beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: '20270502100001' });
  await db.root('update public.tariff_settings set legacy_rule_enabled = false');
}, 240_000);
afterAll(() => db?.close());

describe('the owner of a space no plan opens', () => {
  it('sees the files, folder by folder', async () => {
    const c = await closed();
    expect(await exit(c.user, c.team)).toMatchObject({ accessState: 'blocked', exit: true });
    const top = await files(c.user, c.team);
    expect(top).toMatchObject({ backend: 'r2', total: 2, driveFolderId: null });
    // The page reads it with the guard every folder is read with.
    expect(isFolderPage(top)).toBe(true);
    expect(top.rows.map(row => [row.name, row.kind])).toEqual([
      ['Folder', 'folder'],
      ['outer.mp4', 'video']
    ]);
    expect(top.rows[1]!.contentId).toMatch(/^[0-9a-f]{64}$/u);
    expect((await files(c.user, c.team, c.folder)).rows.map(row => row.id)).toEqual([c.inner]);
  });

  it('gets the epoch a download is signed with, the one the host of files asks for', async () => {
    const c = await closed();
    const signed = await reader(c.user, c.team);
    expect(signed).toMatch(/^\d+$/);
    expect(signed).toBe(await value('public.service_space_read_epoch($1)', [c.team]));
  });

  it('deletes files for good, a folder with what is in it, and may ask twice', async () => {
    const c = await closed();
    expect(await erase(c.user, c.team, [c.folder])).toEqual({ deleted: 2, held: 0, remaining: 0 });
    expect(await count('public.team_materials where id = any($1)', [[c.folder, c.inner]])).toBe(0);
    expect(await erase(c.user, c.team, [c.folder])).toEqual({ deleted: 0, held: 0, remaining: 0 });
    expect((await files(c.user, c.team)).rows.map(row => row.id)).toEqual([c.outer]);
    // The bytes go the way those of an emptied trash go.
    expect(await count('public.space_object_purges where team_id = $1', [c.team])).toBe(1);
    expect(
      await count(
        "public.team_audit_events where team_id = $1 and action = 'closed_space.files_deleted'",
        [c.team]
      )
    ).toBe(1);
  });

  it('deletes a big folder in portions: files first, the folder last, nothing left in between', async () => {
    const c = await closed();
    const slow = next();
    await db.root(
      `insert into public.team_materials (id, team_id, parent_folder_id, name, kind, category, mime_type, space_object_id)
       select case n when 1 then $3::uuid else gen_random_uuid() end, $1, $2::text, 'big-' || n || '.mp4', 'file', 'video', 'video/mp4', o.space_object_id
         from generate_series(1, 119) as n, public.team_materials as o where o.id = $4`,
      [c.team, c.folder, slow, c.inner]
    );
    // One file takes nearly all the time a call gives itself, and only in a trigger that waits for the
    // end of the call: the call has to see that time and to end with the portion the file is in.
    await db.root(`create function private.test_slow() returns trigger language plpgsql as
      $$ begin perform pg_sleep(3.1); return null; end $$`);
    await db.root(`create constraint trigger test_slow after update on public.team_materials
      deferrable initially deferred for each row
      when (new.name = 'big-1.mp4' and new.lifecycle = 'trashed') execute function private.test_slow()`);
    // The files go in the order of their ids: the slow one has to be in the first 25 of 120.
    const order = await value<number>(
      '(select count(*)::int from public.team_materials where parent_folder_id = $1 and id < $2)',
      [c.folder, slow]
    );
    expect(order).toBeLessThan(25);
    try {
      expect(await erase(c.user, c.team, [c.folder])).toEqual({
        deleted: 25,
        held: 0,
        remaining: 96
      });
      // What is left is where it was: a call that got lost, or a page that was closed, hides nothing.
      expect((await files(c.user, c.team)).rows.map(row => row.id)).toContain(c.folder);
      expect((await files(c.user, c.team, c.folder)).total).toBe(95);
      expect(
        await count("public.team_materials where team_id = $1 and lifecycle = 'trashed'", [c.team])
      ).toBe(0);
      // Asked again, it goes on from there. How many calls that takes is the machine's affair.
      let gone = 0;
      for (let left = 96; left > 0;) {
        const done = await erase(c.user, c.team, [c.folder]);
        expect(done.deleted).toBeGreaterThan(0);
        expect(done.held).toBe(0);
        gone += done.deleted;
        left = done.remaining;
      }
      expect(gone).toBe(96);
    } finally {
      await db.root('drop trigger test_slow on public.team_materials');
      await db.root('drop function private.test_slow()');
    }
    expect((await files(c.user, c.team)).rows.map(row => row.id)).toEqual([c.outer]);
  }, 60_000);

  it('does not delete the root, nothing, too much, or a file of another space', async () => {
    const c = await closed();
    const other = await closed();
    for (const ids of [[c.root], [], Array.from({ length: 101 }, () => c.outer)])
      expect(await refusal(erase(c.user, c.team, ids))).toContain('INVALID_INPUT');
    expect(await erase(c.user, c.team, [other.outer])).toMatchObject({ deleted: 0 });
    expect(await count('public.team_materials where id = $1', [other.outer])).toBe(1);
  });

  it('deletes the space, with people in it too, and may bring it back', async () => {
    const c = await closed();
    await join(c.team, await person());
    expect(await preview(c.user, c.team)).toMatchObject({
      role: 'owner',
      files: 2,
      otherMembers: 1
    });
    expect(await remove(c.user, c.team)).toEqual([{ ok: true }]);
    expect(await remove(c.user, c.team)).toEqual([{ ok: true }]);
    expect(await refusal(files(c.user, c.team))).toContain('PERMISSION_DENIED');
    const back = await db.asUser(c.user, 'select * from public.restore_space($1)', [c.team]);
    expect(back).toEqual([{ ok: true, workspace_open: false }]);
    expect((await files(c.user, c.team)).total).toBe(2);
  });

  it('deletes every space of an owner whose plans all ran out, and keeps both plans', async () => {
    const one = await closed();
    const two = { user: one.user, ...(await filled(one.user)) };
    for (const c of [one, two]) await own(c.team, c.user, 'lead', -4);
    const plans = [await planOf(one.team), await planOf(two.team)];
    expect(new Set(plans).size).toBe(2);
    for (const c of [one, two]) expect(await remove(c.user, c.team)).toEqual([{ ok: true }]);
    expect(
      await count('public.space_tariffs where id = any($1) and team_id is null', [plans])
    ).toBe(2);
  });

  it('is told where the folder is when the files are on Google Drive', async () => {
    const user = await person();
    const [{ id: team }] = (await db.root<{ id: string }>(
      `with made as (insert into public.teams (name, owner_id, storage_backend) values ('Drive', $1, 'drive') returning id),
            member as (insert into public.team_members (team_id, user_id, base_role) select id, $1, 'admin' from made)
       select id from made`,
      [user]
    )) as [{ id: string }];
    expect(await files(user, team)).toMatchObject({ backend: 'drive', total: 0, rows: [] });
    expect(await reader(user, team)).toBeNull();
    expect(await refusal(erase(user, team, [next()]))).toContain('STORAGE_BACKEND_MISMATCH');
    expect(await remove(user, team)).toEqual([{ ok: true }]);
  });
});

describe('what stays shut', () => {
  it('is every right there is, for the owner too', async () => {
    const c = await closed();
    for (const right of [
      'view',
      'download',
      'upload',
      'edit',
      'delete',
      'process',
      'manage_members',
      'manage_metadata'
    ]) {
      expect([right, await value('private.can($1, $2, $3)', [c.team, right, c.user])]).toEqual([
        right,
        false
      ]);
      // What every route of space-storage asks first: uploads, processing, catalogs, links.
      expect(
        await value('public.service_space_storage_context($1, $2, $3)', [c.team, c.user, right])
      ).toMatchObject({ workspaceAllowed: false, allowed: false });
      expect(
        await refusal(
          db.root('select private.require_space_actor($1, $2, $3)', [c.team, c.user, right])
        )
      ).toContain('PERMISSION_DENIED');
    }
    expect(await value('private.team_role($1, $2)', [c.team, c.user])).toBeNull();
  });

  const MUTATIONS = ['rename', 'move', 'copy', 'create_folder', 'trash', 'restore'];
  it.each(MUTATIONS)('%s of files', async action => {
    const c = await closed();
    const input = {
      action,
      name: 'x',
      materialIds: action === 'create_folder' ? [] : [c.outer],
      targetFolderId: c.folder
    };
    expect(
      await refusal(
        db.root('select public.service_mutate_space_materials($1, $2, $3)', [c.user, c.team, input])
      )
    ).toContain('PERMISSION_DENIED');
  });

  const CALLS: [string, string, (c: Awaited<ReturnType<typeof closed>>) => unknown[]][] = [
    ['the Explorer', 'public.list_team_folder_page($1)', c => [c.team]],
    ['its people', '(select count(*) from public.list_team_members($1))', c => [c.team]],
    ['an invitation', "public.create_invitation($1, 'a@b.test', 'viewer', '\\x00')", c => [c.team]],
    ['a new name', "(select count(*) from public.rename_team($1, 'New'))", c => [c.team]],
    ['a label', "public.create_team_label($1, 'team', 'Label', 'blue')", c => [c.team]],
    [
      'a label on a file',
      'public.set_team_material_labels($1, $2, $3, $3)',
      c => [c.team, [c.outer], []]
    ],
    ['a link to share', 'public.space_share_link_get_or_create($1, $2)', c => [c.team, c.outer]],
    ['the assistant', 'public.assistant_new_dialog($1)', c => [c.team]],
    [
      'a launch dictionary',
      "public.create_launch_dictionary($1, 'offers', 'Offer', null)",
      c => [c.team]
    ]
  ];
  it.each(CALLS)('%s', async (_, call, args) => {
    const c = await closed();
    expect(await refusal(asPerson(c.user, call, args(c)))).toMatch(
      /PERMISSION_DENIED|FORBIDDEN|NOT_FOUND|WRONG_STATE/u
    );
  });

  const SERVICE: [string, string, (c: Awaited<ReturnType<typeof closed>>) => unknown[]][] = [
    ['the trash', 'public.service_empty_space_trash($1, $2, null::uuid[])', c => [c.user, c.team]],
    [
      'a deletion the usual way',
      "public.service_delete_space_materials_for_good($1, $2, jsonb_build_object('action', 'trash', 'materialIds', array[$3::uuid]))",
      c => [c.user, c.team, c.outer]
    ]
  ];
  it.each(SERVICE)('%s', async (_, call, args) => {
    const c = await closed();
    expect(await refusal(value(call, args(c)))).toContain('PERMISSION_DENIED');
  });

  it('is every table a page reads by itself', async () => {
    const c = await closed();
    // As Supabase grants them; the policies are what shuts the rows.
    await db.root(
      'grant select on public.teams, public.team_materials, public.team_members to authenticated'
    );
    const seen = async () => {
      await db.db.exec(
        `set role authenticated; select set_config('request.jwt.claim.sub', '${c.user}', false)`
      );
      try {
        const all = ['teams', 'team_materials', 'team_members'].map(async table => {
          const column = table === 'teams' ? 'id' : 'team_id';
          const sql = `select count(*)::int as n from public.${table} where ${column} = $1`;
          return ((await db.db.query(sql, [c.team])).rows[0] as { n: number }).n;
        });
        return await Promise.all(all);
      } finally {
        await db.db.exec("reset role; select set_config('request.jwt.claim.sub', '', false)");
      }
    };
    expect(await seen()).toEqual([0, 0, 0]);
    await own(c.team, c.user, 'lead', 30);
    expect(await seen()).toEqual([1, 4, 1]);
  });

  it('asks the right in six places and nowhere else', async () => {
    const asked = await db.root<{ name: string }>(
      `select n.nspname || '.' || p.proname as name from pg_proc as p join pg_namespace as n on n.oid = p.pronamespace
        where p.prosrc like '%closed_space_owner%' order by 1`
    );
    expect(asked.map(row => row.name)).toEqual([
      'public.closed_space_delete_files',
      'public.closed_space_files',
      'public.delete_space',
      'public.get_my_space_access',
      'public.get_space_removal_preview',
      'public.service_closed_space_reader'
    ]);
    expect(
      await count(
        "pg_policies where coalesce(qual, '') || coalesce(with_check, '') like '%closed_space%'"
      )
    ).toBe(0);
  });
});

describe('who has no way out', () => {
  it('is everybody but the owner', async () => {
    const c = await closed();
    const member = await person();
    await join(c.team, member);
    for (const user of [member, await person(), await staff()])
      expect(await ways(user, c.team, c.outer)).toEqual(NONE);
    expect(await refusal(files(null, c.team))).toMatch(/PERMISSION_DENIED|permission denied/u);
    expect(await ways(c.user, c.team, c.outer)).toEqual(ALL);
  });

  it('is the owner of an open space: the usual ways are theirs', async () => {
    const c = await closed();
    await own(c.team, c.user, 'lead', 30);
    await join(c.team, await person());
    // What goes with a space is told to the owner of an open one as it always was.
    expect(await ways(c.user, c.team, c.outer)).toEqual({ ...NONE, preview: true });
    expect(await refusal(remove(c.user, c.team))).toContain('OWNER_TRANSFER_REQUIRED');
  });

  it('is an owner whose account is blocked', async () => {
    const c = await closed();
    await db.root("update public.profiles set account_status = 'blocked' where id = $1", [c.user]);
    expect(await refusal(files(c.user, c.team))).toContain('PERMISSION_DENIED');
    expect(await reader(c.user, c.team)).toBeNull();
    expect(await refusal(erase(c.user, c.team, [c.outer]))).toContain('PERMISSION_DENIED');
    expect(await refusal(remove(c.user, c.team))).toContain('NOT_FOUND');
  });

  it('is an owner the storage was taken from', async () => {
    const c = await closed();
    await db.root('update public.teams set storage_pilot = true where id = $1', [c.team]);
    await db.root(
      'insert into public.storage_r2_pilots (user_id, max_space_bytes, max_spaces, removed_at) values ($1, 1000000000, 1, now())',
      [c.user]
    );
    expect(await ways(c.user, c.team, c.outer)).toEqual(NONE);
  });

  it('is an owner whose plan an administrator ended at once', async () => {
    const c = await closed();
    await own(c.team, c.user, 'lead', 30);
    await end(c.team, true);
    expect(await value('private.team_workspace_allowed($1)', [c.team])).toBe(false);
    expect(await ways(c.user, c.team, c.outer)).toEqual(NONE);
    // The plan after it ran out by itself: that decision is over.
    await own(c.team, c.user, 'lead', -10);
    await db.root(
      "update public.space_tariffs set revoked_at = now() - interval '30 days' where team_id = $1 and revoked_at is not null",
      [c.team]
    );
    await db.root(
      `update public.space_tariff_events as e set after = e.after || jsonb_build_object('revokedAt', t.revoked_at)
         from public.space_tariffs as t where t.id = e.tariff_id and t.team_id = $1 and e.kind = 'ended_now'`,
      [c.team]
    );
    expect(await ways(c.user, c.team, c.outer)).toEqual(ALL);
  });
});

describe('a plan an administrator ended while its space was deleted', () => {
  const back = (user: string, team: string) =>
    db.asUser(user, 'select * from public.restore_space($1)', [team]);

  it('leaves no way out of the space brought back', async () => {
    const c = await closed();
    await own(c.team, c.user, 'lead', 30);
    const plan = await planOf(c.team);
    await remove(c.user, c.team);
    expect(
      await value('(select team_id from public.space_tariffs where id = $1)', [plan])
    ).toBeNull();
    await endPlan(plan, true);
    expect(await back(c.user, c.team)).toEqual([{ ok: true, workspace_open: false }]);
    expect(await ways(c.user, c.team, c.outer)).toEqual(NONE);
    expect(await told(c.team)).toMatchObject({ kind: 'closes', exit: false });
    // Another plan after it, that ran out by itself: that decision is over.
    await own(c.team, c.user, 'lead', -4);
    await db.root('update public.space_tariffs set bound_at = now() where team_id = $1', [c.team]);
    expect(await ways(c.user, c.team, c.outer)).toEqual(ALL);
  });

  it('leaves it when the days of the plan ran out while it waited', async () => {
    const c = await closed();
    await own(c.team, c.user, 'lead', -4);
    await remove(c.user, c.team);
    await back(c.user, c.team);
    expect(await ways(c.user, c.team, c.outer)).toEqual(ALL);
  });
});

it('says before a space leaves its team whether its files can be taken out', async () => {
  const c = await closed();
  expect(await told(c.team)).toMatchObject({ kind: 'closes', exit: true });
  await own(c.team, c.user, 'lead', 30);
  expect(await told(c.team)).toMatchObject({ kind: 'plan' });
  await end(c.team, true);
  expect(await told(c.team)).toMatchObject({ kind: 'closes', exit: false });
  const pilot = await closed();
  await db.root('update public.teams set storage_pilot = true where id = $1', [pilot.team]);
  expect(await told(pilot.team)).toMatchObject({ kind: 'closes', exit: false });
});

describe('a plan that ended otherwise', () => {
  it('leaves the way out: its days ran out', async () => {
    const c = await closed();
    await own(c.team, c.user, 'lead', -4);
    expect(await ways(c.user, c.team, c.outer)).toEqual(ALL);
  });

  it('leaves it when the last day was made today, once the days of grace are over', async () => {
    const c = await closed();
    await own(c.team, c.user, 'lead', 30);
    await end(c.team, false);
    expect(await exit(c.user, c.team)).toMatchObject({ accessState: 'allowed', exit: false });
    await db.root('update public.space_tariffs set ends_on = ends_on - 4 where team_id = $1', [
      c.team
    ]);
    expect(await ways(c.user, c.team, c.outer)).toEqual(ALL);
  });

  it('leaves it when the money was given back', async () => {
    const c = await closed();
    await own(c.team, c.user, 'lead', 30);
    await db.root('update public.space_tariffs set revoked_at = now() where team_id = $1', [
      c.team
    ]);
    expect(await ways(c.user, c.team, c.outer)).toEqual(ALL);
  });
});

it('goes back to what was there', async () => {
  const back = await createTeamTestDb({ throughMigration: BEFORE });
  try {
    await back.db.exec(WORKING_STUBS);
    const was = await snapshotDatabase(back);
    await applyMigrationsAfter(back, BEFORE, '20270430120001');
    expect(changes(was, await snapshotDatabase(back))).not.toEqual([]);
    await back.db.exec(readFileSync(`supabase/rollback/${NAME}.sql`, 'utf8'));
    expect(changes(was, await snapshotDatabase(back))).toEqual([]);
  } finally {
    await back.close();
  }
}, 240_000);

it('the short calls go back letter for letter, run twice, and refuse a body they do not know', async () => {
  const at = await createTeamTestDb({ throughMigration: '20270430120001' });
  const body = async () =>
    (
      await at.root<{ md5: string }>(
        `select md5(pg_get_functiondef('public.closed_space_delete_files(uuid, uuid[])'::regprocedure)) as md5`
      )
    )[0]!.md5;
  const [lay, take] = ['migrations', 'rollback'].map(kind =>
    readFileSync(`supabase/${kind}/${SHORT}.sql`, 'utf8')
  ) as [string, string];
  try {
    const was = await body();
    await at.db.exec(lay);
    const laid = await body();
    expect(laid).not.toBe(was);
    await at.db.exec(lay);
    expect(await body()).toBe(laid);
    for (let twice = 0; twice < 2; twice += 1) {
      await at.db.exec(take);
      expect(await body()).toBe(was);
    }
    // `set constraints all deferred` gives back what a call began with only while this holds.
    const [other] = await at.root<{ n: number }>(
      'select count(*)::int as n from pg_constraint where condeferrable and not condeferred'
    );
    expect(other!.n).toBe(0);
    await at.db
      .exec(`create or replace function public.closed_space_delete_files(p_team uuid, p_ids uuid[])
      returns jsonb language sql as $$ select '{}'::jsonb $$`);
    const strange = await body();
    for (const file of [lay, take]) {
      await expect(at.db.exec(file)).rejects.toThrow('CLOSED_SPACE_DELETE_BODY_MOVED');
      await at.db.exec('rollback');
      expect(await body()).toBe(strange);
    }
  } finally {
    await at.close();
  }
}, 120_000);
