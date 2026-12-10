import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * 20261231900000: the admin's list of Soty storage limits — everyone with an override or an R2
 * space, the limit in force, the ledger's usage — and the limit changed by account, not by email.
 * Against a real Postgres with every migration applied; PGlite runs as a superuser, so grants are
 * read from the catalog.
 */

const ADMIN = '05319000-0000-4000-8000-000000000001';
const PILOT = '05319000-0000-4000-8000-000000000002';
const PLAIN = '05319000-0000-4000-8000-000000000003';
const IDLE = '05319000-0000-4000-8000-000000000004';
const FORMER = '05319000-0000-4000-8000-000000000005';
const DRIVE = '05319000-0000-4000-8000-000000000006';
const GB = 1_000_000_000;

type Row = {
  user_id: string;
  email: string;
  pilot: boolean;
  max_space_bytes: string;
  max_spaces: number;
  owned_spaces: number;
  used_bytes: string;
  largest_space_bytes: string;
  added_at: string | null;
  registered_at: string | null;
};

let db: TeamTestDb;

/** A space, with bytes in the ledger; triggers off, as the ledger's own writers are not under test. */
async function space(owner: string, backend: 'r2' | 'drive', bytes: number, status = 'active') {
  const id = crypto.randomUUID();
  await db.root('set session_replication_role = replica');
  try {
    await db.root(
      'insert into public.teams(id,name,owner_id,storage_backend,status) values($1,$2,$3,$4,$5)',
      [id, `Space ${id.slice(0, 8)}`, owner, backend, status]
    );
    await db.root(
      "insert into public.space_storage_usage(team_id,category,bytes,objects) values($1,'materials',$2,1)",
      [id, bytes]
    );
  } finally {
    await db.root('set session_replication_role = origin');
  }
}

const list = () => db.asUser<Row>(ADMIN, 'select * from public.admin_list_storage_r2_pilots_v2()');

beforeAll(async () => {
  db = await createTeamTestDb();
  for (const [id, email] of [
    [ADMIN, 'admin@usage.invalid'],
    [PILOT, 'pilot@usage.invalid'],
    [PLAIN, 'plain@usage.invalid'],
    [IDLE, 'idle@usage.invalid'],
    [FORMER, 'former@usage.invalid'],
    [DRIVE, 'drive@usage.invalid']
  ] as const)
    await createUser(db, { id, email });
  await db.root('insert into public.admin_users(user_id) values($1)', [ADMIN]);
  await db.root(
    `insert into public.storage_r2_pilots(user_id,max_space_bytes,max_spaces,removed_at) values
      ($1,100000000000,3,null),($2,50000000000,1,null),($3,70000000000,2,now())`,
    [PILOT, IDLE, FORMER]
  );
  await space(PILOT, 'r2', 5 * GB);
  await space(PILOT, 'r2', 2 * GB);
  await space(PILOT, 'r2', 40 * GB, 'archived');
  await space(PLAIN, 'r2', 10 * GB);
  await space(DRIVE, 'drive', 3 * GB);
}, 240_000);

afterAll(async () => {
  await db?.close();
});

describe('admin_list_storage_r2_pilots_v2', () => {
  it('lists overrides and owners of Soty storage spaces, the fullest first', async () => {
    const rows = await list();
    expect(rows.map(row => row.email)).toEqual([
      'plain@usage.invalid',
      'pilot@usage.invalid',
      'idle@usage.invalid'
    ]);
  });

  it('sums the active spaces from the ledger and names the largest', async () => {
    const pilot = (await list()).find(row => row.user_id === PILOT)!;
    expect(pilot).toMatchObject({
      pilot: true,
      max_space_bytes: '100000000000',
      max_spaces: 3,
      owned_spaces: 2,
      used_bytes: String(7 * GB),
      largest_space_bytes: String(5 * GB)
    });
    expect(pilot.added_at).not.toBeNull();
    expect(pilot.registered_at).not.toBeNull();
  });

  it('gives someone on the usual limit 1 space of 25 GB', async () => {
    const plain = (await list()).find(row => row.user_id === PLAIN)!;
    expect(plain).toMatchObject({
      pilot: false,
      max_space_bytes: '25000000000',
      max_spaces: 1,
      owned_spaces: 1,
      used_bytes: String(10 * GB),
      largest_space_bytes: String(10 * GB),
      added_at: null
    });
  });

  it('shows an override with no spaces as empty', async () => {
    const idle = (await list()).find(row => row.user_id === IDLE)!;
    expect(idle).toMatchObject({ pilot: true, owned_spaces: 0, used_bytes: '0' });
  });

  it('is for administrators only', async () => {
    await expect(
      db.asUser(PLAIN, 'select * from public.admin_list_storage_r2_pilots_v2()')
    ).rejects.toThrow('Administrator access required');
  });
});

describe('admin_set_storage_r2_pilot', () => {
  it('raises the usual limit of a person by account and records it', async () => {
    await db.asUser(ADMIN, 'select public.admin_set_storage_r2_pilot($1,$2,$3)', [
      PLAIN,
      200 * GB,
      4
    ]);
    const plain = (await list()).find(row => row.user_id === PLAIN)!;
    expect(plain).toMatchObject({ pilot: true, max_space_bytes: String(200 * GB), max_spaces: 4 });
    const events = await db.root<{ action: string; max_spaces: number }>(
      'select action,max_spaces from private.storage_r2_pilot_events where user_id=$1 order by id',
      [PLAIN]
    );
    expect(events).toEqual([{ action: 'add', max_spaces: 4 }]);
  });

  it('changes an existing override in place, keeping when it was added', async () => {
    const before = (await list()).find(row => row.user_id === PILOT)!;
    await db.asUser(ADMIN, 'select public.admin_set_storage_r2_pilot($1,$2,$3)', [
      PILOT,
      300 * GB,
      5
    ]);
    const after = (await list()).find(row => row.user_id === PILOT)!;
    expect(after).toMatchObject({ max_space_bytes: String(300 * GB), max_spaces: 5 });
    expect(after.added_at).toEqual(before.added_at);
    const last = await db.root<{ action: string }>(
      'select action from private.storage_r2_pilot_events where user_id=$1 order by id desc limit 1',
      [PILOT]
    );
    expect(last[0]!.action).toBe('update');
  });

  it('brings a removed override back', async () => {
    await db.asUser(ADMIN, 'select public.admin_set_storage_r2_pilot($1,$2,$3)', [
      FORMER,
      30 * GB,
      1
    ]);
    const former = (await list()).find(row => row.user_id === FORMER)!;
    expect(former).toMatchObject({ pilot: true, max_space_bytes: String(30 * GB) });
  });

  it('refuses limits outside the range, an unknown account and a non-administrator', async () => {
    const set = (user: string, target: string, bytes: number, spaces: number | null) =>
      db.asUser(user, 'select public.admin_set_storage_r2_pilot($1,$2,$3)', [
        target,
        bytes,
        spaces
      ]);
    await expect(set(ADMIN, PILOT, 0, 1)).rejects.toThrow('INVALID_INPUT');
    await expect(set(ADMIN, PILOT, 10995116277761, 1)).rejects.toThrow('INVALID_INPUT');
    await expect(set(ADMIN, PILOT, GB, 0)).rejects.toThrow('INVALID_INPUT');
    await expect(set(ADMIN, PILOT, GB, 51)).rejects.toThrow('INVALID_INPUT');
    await expect(set(ADMIN, PILOT, GB, null)).rejects.toThrow('INVALID_INPUT');
    await expect(set(ADMIN, crypto.randomUUID(), GB, 1)).rejects.toThrow(
      'STORAGE_R2_PILOT_UNKNOWN_EMAIL'
    );
    await expect(set(PLAIN, PLAIN, GB, 50)).rejects.toThrow('Administrator access required');
  });
});

it('is callable by a signed-in person only, beside the functions the released web calls', async () => {
  const rows = await db.root<{ fn: string; anon: boolean; authed: boolean }>(
    `select fn, has_function_privilege('anon', fn, 'execute') as anon,
            has_function_privilege('authenticated', fn, 'execute') as authed
       from unnest(array[
         'public.admin_list_storage_r2_pilots_v2()',
         'public.admin_set_storage_r2_pilot(uuid,bigint,integer)',
         'public.admin_list_storage_r2_pilots()',
         'public.admin_add_storage_r2_pilot(text,bigint,integer)'
       ]) as fn`
  );
  expect(rows.every(row => !row.anon && row.authed)).toBe(true);
  const definers = await db.root<{ name: string; definer: boolean; config: string[] }>(
    `select proname as name, prosecdef as definer, proconfig as config from pg_proc
      where proname in ('admin_list_storage_r2_pilots_v2','admin_set_storage_r2_pilot')`
  );
  expect(definers).toHaveLength(2);
  for (const fn of definers) {
    expect(fn.definer).toBe(true);
    expect(fn.config).toContain('search_path=""');
  }
});
