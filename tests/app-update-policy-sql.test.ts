import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * 098: how insistently pages remind about an update, against a real Postgres with every
 * migration applied. PGlite runs as a superuser, so grants are read from the catalog.
 */
const ADMIN = '98000000-0000-4000-8000-000000000001';
const PERSON = '98000000-0000-4000-8000-000000000002';

let harness: TeamTestDb;

beforeAll(async () => {
  harness = await createTeamTestDb();
  await createUser(harness, { id: ADMIN, email: 'admin@example.test', displayName: 'Admin' });
  await createUser(harness, { id: PERSON, email: 'person@example.test', displayName: 'Person' });
  await harness.root('insert into public.admin_users (user_id) values ($1)', [ADMIN]);
}, 60_000);

afterAll(async () => {
  await harness?.close();
});

const policy = async (user: string) =>
  (
    await harness.asUser<{ policy: unknown }>(user, 'select public.app_update_policy() as policy')
  )[0]!.policy;
const set = (user: string, below: string | null, days: number | null) =>
  harness.asUser(user, 'select public.admin_set_app_update_policy($1, $2)', [below, days]);

describe('the update reminder policy', () => {
  it('starts with the defaults the page itself uses', async () => {
    expect(await policy(PERSON)).toEqual({ remindBelow: null, remindAfterDays: 14 });
  });

  it('is changed by an administrator only, and everyone reads the change', async () => {
    await expect(set(PERSON, '1.8.0', 7)).rejects.toThrow('Administrator access required');
    await set(ADMIN, ' 1.8.0 ', 7);
    expect(await policy(PERSON)).toEqual({ remindBelow: '1.8.0', remindAfterDays: 7 });
    await set(ADMIN, '', 0);
    expect(await policy(PERSON)).toEqual({ remindBelow: null, remindAfterDays: 0 });
  });

  it('refuses what a page could not read', async () => {
    for (const version of ['1.8', 'v1.8.5', '1.8.5-beta', '01.8.5'])
      await expect(set(ADMIN, version, 7)).rejects.toThrow('APP_UPDATE_POLICY_VERSION');
    for (const days of [-1, 366, null])
      await expect(set(ADMIN, null, days)).rejects.toThrow('APP_UPDATE_POLICY_DAYS');
    expect(await policy(PERSON)).toEqual({ remindBelow: null, remindAfterDays: 0 });
  });

  it('keeps the table closed to browsers and the functions closed to strangers', async () => {
    const grants = await harness.root(
      `select grantee from information_schema.role_table_grants
       where table_schema = 'public' and table_name = 'app_update_settings'
         and grantee in ('anon', 'authenticated')`
    );
    expect(grants).toEqual([]);
    const open = await harness.root<{ anon: boolean; person: boolean }>(
      `select has_function_privilege('anon', oid, 'execute') as anon,
              has_function_privilege('authenticated', oid, 'execute') as person
       from pg_proc where proname in ('app_update_policy', 'admin_set_app_update_policy')`
    );
    expect(open).toEqual([
      { anon: false, person: true },
      { anon: false, person: true }
    ]);
  });
});
