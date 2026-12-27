import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * 20270218100000 — the tariff reply says whether a paid tariff is current. It re-creates
 * `private.team_tariff_json`, so it must keep the server calendar and the time seam of the body
 * it replaces.
 */

let harness: TeamTestDb;
const OWNER = '27021800-0000-4000-8000-000000000001';
const MEMBER = '27021800-0000-4000-8000-000000000002';
let team: string;

interface Reply {
  tariffToday?: string;
  state: string;
  current?: boolean;
}

const reply = async (user: string): Promise<Reply> =>
  (
    await harness.root<{ r: Reply }>('select private.team_tariff_json($1, $2) as r', [team, user])
  )[0]!.r;

/** The tariff domain's clock, replaced the way the local acceptance overlay replaces it. */
const clock = (instant: string) =>
  harness.root(
    `create or replace function private.tariff_now() returns timestamptz
     language sql stable security definer set search_path = ''
     as $$ select '${instant}'::timestamptz $$`
  );

beforeAll(async () => {
  harness = await createTeamTestDb();
  await createUser(harness, { id: OWNER, email: 'owner@current.test' });
  await createUser(harness, { id: MEMBER, email: 'member@current.test' });
  team = (
    await harness.root<{ id: string }>(
      `with created as (
         insert into public.teams (name, owner_id) values ('Current', $1) returning id
       ), owner_member as (
         insert into public.team_members (team_id, user_id, base_role)
         select id, $1, 'admin' from created
       )
       select id from created`,
      [OWNER]
    )
  )[0]!.id;
  await harness.root(
    `insert into public.team_members (team_id, user_id, base_role) values ($1, $2, 'editor')`,
    [team, MEMBER]
  );
  await harness.root(
    `insert into public.space_tariffs (owner_email, owner_id, team_id, plan_code, ends_on)
     values ('owner@current.test', $1, $2, 'lead', '2031-03-10')`,
    [OWNER, team]
  );
  // No legacy rule: the state alone then follows the tariff, and `current` must agree with it.
  await harness.root('update public.tariff_settings set legacy_rule_enabled = false');
}, 120_000);

afterAll(async () => {
  await harness?.close();
});

describe('the tariff reply', () => {
  it.each([
    ['2031-03-01T09:00:00Z', '2031-03-01', 'active', true],
    ['2031-03-09T09:00:00Z', '2031-03-09', 'expiring', true],
    ['2031-03-13T09:00:00Z', '2031-03-13', 'grace', true],
    ['2031-03-14T09:00:00Z', '2031-03-14', 'blocked', false]
  ])(
    'at %s keeps the server day, and state and current agree',
    async (instant, today, state, current) => {
      await clock(instant);
      for (const user of [OWNER, MEMBER]) {
        expect(await reply(user)).toMatchObject({ tariffToday: today, state, current });
      }
    }
  );

  it('says current under the legacy rule, where the state hides it', async () => {
    await harness.root('update public.tariff_settings set legacy_rule_enabled = true');
    // The rule holds a space with an administrator among its members.
    const admin = '27021800-0000-4000-8000-000000000003';
    await createUser(harness, { id: admin, email: 'admin@current.test' });
    await harness.root('insert into public.admin_users (user_id) values ($1)', [admin]);
    await harness.root(
      `insert into public.team_members (team_id, user_id, base_role) values ($1, $2, 'admin')`,
      [team, admin]
    );
    await clock('2031-03-13T09:00:00Z');
    const during = await reply(MEMBER);
    await clock('2031-03-14T09:00:00Z');
    const after = await reply(MEMBER);
    expect([during.state, after.state]).toEqual(['legacy', 'legacy']);
    expect([during.current, after.current]).toEqual([true, false]);
  });
});
