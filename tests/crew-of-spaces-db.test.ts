import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hasPurchasedSpace, parseSpaceAccess } from '../packages/shared/src/team/tariffs';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/** A team of spaces (20270422110000) on the real migration chain. */

const person = (n: number) => `10000000-0000-4000-8000-00000000e00${n}`;
const [HEAD, BUYER, OTHER, SOTY, STRANGER] = [1, 2, 3, 4, 5].map(person) as [
  string,
  string,
  string,
  string,
  string
];
const EMAILS = { [HEAD]: 'head', [BUYER]: 'buyer', [OTHER]: 'other', [SOTY]: 'soty' };

let db: TeamTestDb;
let home: string;
let buyer: string;
let other: string;

const one = async <T>(sql: string, args: unknown[] = []) =>
  (await db.root<{ v: T }>(sql, args))[0]!.v;
const call = (user: string, sql: string, args: unknown[]) => db.asUser(user, `select ${sql}`, args);
const crew = async () =>
  (
    await db.root<{ team_id: string }>(
      'select team_id from private.crew_spaces where home_id = $1 order by joined_at, team_id',
      [home]
    )
  ).map(row => row.team_id);
const onTeam = (team: string) => one<boolean>('select private.space_on_team($1) as v', [team]);
const tariff = (
  team: string,
  owner: string,
  email: string,
  plan: string,
  ends = 'current_date + 30'
) =>
  db.root(
    `insert into public.space_tariffs (owner_email, owner_id, team_id, plan_code, starts_at, ends_on, source)
     values ($1, $2, $3, $4, now() - interval '40 days', ${ends}, 'manual')`,
    [email, owner, team, plan]
  );
const ask = async (email = 'buyer@example.test') =>
  (await db.asUser<{ id: string }>(HEAD, 'select public.crew_ask($1, $2) as id', [home, email]))[0]!
    .id;
const join = async (user = BUYER, team = buyer, email = 'buyer@example.test') =>
  call(user, 'public.crew_join($1, $2)', [await ask(email), team]);

/** Where the files of a space are: only a space on Soty's storage is in a team. */
const kept = async (team: string, backend: 'r2' | 'drive') => {
  await db.root('set session_replication_role = replica');
  await db.root(
    'update public.teams set storage_backend = $2, storage_pilot = false where id = $1',
    [team, backend]
  );
  await db.root('set session_replication_role = origin');
};

beforeAll(async () => {
  db = await createTeamTestDb();
  for (const [id, name] of [...Object.entries(EMAILS), [STRANGER, 'stranger']] as const)
    await createUser(db, { id, email: `${name}@example.test` });
  const open = async (owner: string, name: string) => {
    await db.root('insert into public.admin_users(user_id) values ($1)', [owner]);
    const [made] = await db.asUser<{ id: string }>(owner, 'select id from public.create_team($1)', [
      name
    ]);
    await db.root('delete from public.admin_users where user_id = $1', [owner]);
    await kept(made!.id, 'r2');
    return made!.id;
  };
  home = await open(HEAD, 'Home');
  buyer = await open(BUYER, 'Buyer');
  other = await open(OTHER, 'Other');
  await db.root('insert into public.admin_users(user_id) values ($1)', [SOTY]);
  const plans = await db.root<{ code: string; invites_allowed: boolean }>(
    'select code, invites_allowed from public.tariff_plans'
  );
  const team = plans.find(plan => plan.invites_allowed)!.code;
  const solo = plans.find(plan => !plan.invites_allowed)!.code;
  await tariff(home, HEAD, 'head@example.test', team);
  await tariff(buyer, BUYER, 'buyer@example.test', solo);
  await tariff(other, OTHER, 'other@example.test', solo);
}, 60_000);
afterAll(() => db?.close());

describe('joining', () => {
  it('is asked for by the head alone, and only on a team tariff', async () => {
    await expect(call(BUYER, 'public.crew_ask($1, $2)', [home, 'x@example.test'])).rejects.toThrow(
      'PERMISSION_DENIED'
    );
    await expect(call(BUYER, 'public.crew_ask($1, $2)', [buyer, 'x@example.test'])).rejects.toThrow(
      'WRONG_STATE'
    );
    await expect(call(HEAD, 'public.crew_ask($1, $2)', [home, 'not an email'])).rejects.toThrow(
      'INVALID_INPUT'
    );
  });

  it('says nothing about whether there is such a person', async () => {
    expect(await ask('nobody@example.test')).toMatch(/^[0-9a-f-]{36}$/u);
  });

  it('is not for a space whose files are on Google Drive', async () => {
    const asked = await ask();
    const offered = async () =>
      (
        await db.asUser<{ v: { spaces: { id: string }[] }[] }>(
          BUYER,
          'select public.my_crew_asks() as v'
        )
      )[0]!.v[0]!.spaces.map(space => space.id);
    expect(await offered()).toEqual([buyer]);
    await kept(buyer, 'drive');
    expect(await offered()).toEqual([]);
    await expect(call(BUYER, 'public.crew_join($1, $2)', [asked, buyer])).rejects.toThrow(
      'NOT_FOUND'
    );
    expect(await one('select private.crew_verdict($1, $2) as v', [home, buyer])).toBe('drive');
    await kept(buyer, 'r2');
  });

  it('of a space moved off Google Drive is with the tariff its owner pays for the old one', async () => {
    const old = buyer;
    const made = async (name: string) => {
      await db.root('insert into public.admin_users(user_id) values ($1)', [BUYER]);
      const [space] = await db.asUser<{ id: string }>(
        BUYER,
        'select id from public.create_team($1)',
        [name]
      );
      await db.root('delete from public.admin_users where user_id = $1', [BUYER]);
      await kept(space!.id, 'r2');
      return space!.id;
    };
    const dry = (teams: string[]) =>
      db.asUser<{ space_id: string; plan_id: string; verdict: string }>(
        SOTY,
        'select * from public.admin_crew_add_spaces($1, $2, true)',
        [home, teams]
      );
    const pairs = async () =>
      (
        await db.asUser<{ plan_id: string; space_id: string | null; choose: boolean }>(
          SOTY,
          'select plan_id, space_id, choose from public.admin_crew_candidates()'
        )
      ).filter(row => row.plan_id === old);
    const plans = () =>
      db.root('select * from public.space_tariffs where team_id = $1 order by id', [old]);
    const before = await plans();

    await kept(old, 'drive');
    expect(await pairs()).toEqual([{ plan_id: old, space_id: null, choose: false }]);
    const moved = await made('Buyer (R2)');
    expect(await pairs()).toEqual([{ plan_id: old, space_id: moved, choose: false }]);
    expect(await dry([old, moved])).toEqual(
      [
        { space_id: old, plan_id: old, verdict: 'drive' },
        { space_id: moved, plan_id: old, verdict: 'add' }
      ].sort((a, b) => (a.space_id < b.space_id ? -1 : 1))
    );

    // Two of them for one tariff: a person picks, and neither has it by itself.
    const second = await made('Buyer, one more');
    expect((await pairs()).map(row => row.choose)).toEqual([true, true]);
    expect((await dry([moved, second])).map(row => row.verdict)).toEqual(['choose', 'choose']);
    await expect(
      db.asUser(SOTY, 'select * from public.admin_crew_add_spaces($1, $2, false)', [
        home,
        [moved, second]
      ])
    ).rejects.toThrow('WRONG_STATE');
    expect(await crew()).not.toContain(moved);
    expect(await one('select private.crew_plan_at($1, now()) as v', [moved])).toBeNull();
    // The copy of the old space is known for one.
    await db.root('set session_replication_role = replica');
    await db.root(
      `insert into private.space_copy_runs (source_team_id, target_team_id, actor_id, idempotency_key)
       values ($1, $2, $3, 'crew-of-spaces-copy-01')`,
      [old, moved, BUYER]
    );
    await db.root('set session_replication_role = origin');
    expect(await one('select private.crew_plan_at($1, now()) as v', [moved])).toBe(old);
    expect(await one('select private.crew_plan_at($1, now()) as v', [second])).toBeNull();

    // The other one was picked: it is on the team with that tariff, and the tariff is nobody else's.
    await join(BUYER, second);
    expect(await onTeam(second)).toBe(true);
    expect(await onTeam(moved)).toBe(false);
    expect((await dry([moved, second])).map(row => [row.space_id, row.verdict]).sort()).toEqual(
      [
        [moved, 'no_tariff'],
        [second, 'already']
      ].sort()
    );
    await call(BUYER, 'public.crew_leave($1)', [second]);
    expect(await onTeam(second)).toBe(false);
    expect(await one('select private.crew_plan_at($1, now()) as v', [moved])).toBe(old);

    // In and out leave the record of the tariff as it was.
    expect(await plans()).toEqual(before);
    // With people in the old plan the copy is on the team by itself, in no team of spaces.
    const plan = (code: string) =>
      db.root('update public.space_tariffs set plan_code = $2 where team_id = $1', [old, code]);
    const solo = (before[0] as { plan_code: string }).plan_code;
    await plan(
      await one<string>('select code as v from public.tariff_plans where invites_allowed limit 1')
    );
    expect(await onTeam(moved)).toBe(true);
    expect(await onTeam(second)).toBe(false);
    await plan(solo);
    await db.root('delete from private.space_copy_runs where target_team_id = $1', [moved]);
    await db.root('set session_replication_role = replica');
    await db.root("update public.teams set status = 'archived' where id = any($1)", [
      [moved, second]
    ]);
    await db.root('delete from private.crew_past');
    await db.root('set session_replication_role = origin');
    await kept(old, 'r2');
  });

  it('is agreed to by the person asked, with a space of their own', async () => {
    const asked = await ask();
    await expect(call(OTHER, 'public.crew_join($1, $2)', [asked, other])).rejects.toThrow(
      'NOT_FOUND'
    );
    await expect(call(BUYER, 'public.crew_join($1, $2)', [asked, other])).rejects.toThrow(
      'PERMISSION_DENIED'
    );
    expect(await onTeam(buyer)).toBe(false);
    await call(BUYER, 'public.crew_join($1, $2)', [asked, buyer]);
    expect((await crew()).sort()).toEqual([home, buyer].sort());
    expect(await onTeam(buyer)).toBe(true);
    expect(await onTeam(other)).toBe(false);
    // The same press again changes nothing.
    await call(BUYER, 'public.crew_join($1, $2)', [asked, buyer]);
    expect((await crew()).sort()).toEqual([home, buyer].sort());
  });

  it('lets whoever has no tariff of their own ask for what only a bought space may', async () => {
    const may = async () => {
      const [row] = await db.asUser<{ v: unknown }>(
        BUYER,
        'select public.get_my_space_access() as v'
      );
      return hasPurchasedSpace(parseSpaceAccess(row!.v)!);
    };
    const ends = (days: number) =>
      db.root(
        'update public.space_tariffs set ends_on = current_date + $2::int where team_id = $1',
        [buyer, days]
      );
    await db.root('begin');
    await ends(-30);
    expect(await may()).toBe(false);
    // The space lives on the plan of the head.
    await db.root(
      `insert into private.crew_shares as s (team_id, home_id, gb, held_from)
       values ($1, $2, 30, current_date)
       on conflict (team_id) do update set held_from = excluded.held_from`,
      [buyer, home]
    );
    expect(await may()).toBe(true);
    await db.root('rollback');
  });

  it('stands in the history of the head, in words every site reads', async () => {
    const [last] = await db.root<{ action: string; target: Record<string, string> }>(
      `select action, target from public.team_audit_events where team_id = $1 order by occurred_at desc limit 1`,
      [home]
    );
    expect(last).toEqual({ action: 'crew.joined', target: { note: 'Buyer' } });
  });

  it('opens no file of the space to the head', async () => {
    expect(
      await db.asUser(HEAD, 'select id from public.team_materials where team_id = $1', [buyer])
    ).toEqual([]);
    expect(await one('select private.can($1, $2, $3) as v', [buyer, 'view', HEAD])).toBe(false);
  });

  it('is refused by the tariff in one place', async () => {
    await db.root(`create or replace function private.crew_refusal(p_home uuid, p_teams uuid[])
      returns text language sql stable security definer set search_path = '' as $$ select 'NO_PLACE'::text $$`);
    await expect(join(OTHER, other, 'other@example.test')).rejects.toThrow('NO_PLACE');
    await db.root(`create or replace function private.crew_refusal(p_home uuid, p_teams uuid[])
      returns text language sql stable security definer set search_path = '' as $$ select null::text $$`);
    expect(await crew()).not.toContain(other);
  });
});

describe('the inserts of a space', () => {
  const gives = async (team: string) =>
    (
      await db.root<{ on: boolean; asked: boolean; keeps: boolean }>(
        `select gives_inserts as on, gives_asked_at is not null as asked,
                coalesce(gave_until > now() + interval '6 days', false) as keeps
           from private.crew_spaces where team_id = $1`,
        [team]
      )
    )[0]!;

  it('are given by their owner, and only asked for by the head', async () => {
    await expect(call(BUYER, 'public.crew_answer_gives($1, true)', [buyer])).rejects.toThrow(
      'WRONG_STATE'
    );
    await call(HEAD, 'public.crew_set_gives($1, $2, true)', [home, buyer]);
    expect(await gives(buyer)).toEqual({ on: false, asked: true, keeps: false });
    await expect(call(HEAD, 'public.crew_answer_gives($1, true)', [buyer])).rejects.toThrow(
      'PERMISSION_DENIED'
    );
    await call(BUYER, 'public.crew_answer_gives($1, true)', [buyer]);
    expect(await gives(buyer)).toEqual({ on: true, asked: false, keeps: false });
  });

  it('are read for a week after they are given no more', async () => {
    await call(BUYER, 'public.crew_answer_gives($1, false)', [buyer]);
    expect(await gives(buyer)).toEqual({ on: false, asked: false, keeps: true });
  });

  it('of the head are given by the head', async () => {
    expect(await gives(home)).toMatchObject({ on: true });
    await call(HEAD, 'public.crew_set_gives($1, $1, false)', [home]);
    expect(await gives(home)).toMatchObject({ on: false });
    await call(HEAD, 'public.crew_set_gives($1, $1, true)', [home]);
  });
});

describe('leaving', () => {
  it('is in the hands of the owner, and the team ends with the last who joined', async () => {
    await expect(call(OTHER, 'public.crew_leave($1)', [buyer])).rejects.toThrow(
      'PERMISSION_DENIED'
    );
    await call(BUYER, 'public.crew_leave($1)', [buyer]);
    await call(BUYER, 'public.crew_leave($1)', [buyer]);
    // Whoever is still waited for keeps the team; taken back, they end it.
    expect(await crew()).toEqual([home]);
    for (const { id } of await db.root<{ id: string }>(
      'select id from private.crew_shares where home_id = $1 and team_id is null',
      [home]
    ))
      await call(HEAD, 'public.crew_take_back($1)', [id]);
    expect(await crew()).toEqual([]);
    expect(await onTeam(buyer)).toBe(false);
    expect(
      await one('select count(*)::int as v from private.crew_past where home_id = $1', [home])
    ).toBe(2);
  });

  it('is in the hands of the head', async () => {
    await join();
    await expect(call(BUYER, 'public.crew_remove($1, $2)', [home, buyer])).rejects.toThrow(
      'PERMISSION_DENIED'
    );
    await call(HEAD, 'public.crew_remove($1, $2)', [home, buyer]);
    expect(await crew()).toEqual([]);
  });

  it('comes with the end of the head tariff, for whoever joined', async () => {
    await join();
    const at = (moment: string) =>
      one<boolean>(`select private.space_on_team_at($1, ${moment}) as v`, [buyer]);
    expect(await at("now() + interval '20 days'")).toBe(true);
    expect(await at("now() + interval '40 days'")).toBe(false);
  });

  it('comes with a deleted space, and a deleted head ends the team', async () => {
    await call(BUYER, 'public.delete_space($1)', [buyer]);
    expect(await crew()).toEqual([]);
    await join(OTHER, other, 'other@example.test');
    await ask('later@example.test');
    await call(HEAD, 'public.delete_space($1)', [home]);
    expect(await crew()).toEqual([]);
    expect(await onTeam(other)).toBe(false);
    expect(await one('select count(*)::int as v from private.crew_shares')).toBe(0);
    await db.root("update public.teams set status = 'active' where id = any($1)", [[home, buyer]]);
    await db.root('delete from private.space_removals');
    await db.root('update public.space_tariffs set team_id = $1 where owner_id = $2', [home, HEAD]);
    await db.root('update public.space_tariffs set team_id = $1 where owner_id = $2', [
      buyer,
      BUYER
    ]);
  });
});

describe('many spaces at once', () => {
  const add = (user: string, teams: string[], dry: boolean) =>
    db.asUser<{ space_id: string; verdict: string }>(
      user,
      'select * from public.admin_crew_add_spaces($1, $2, $3)',
      [home, teams, dry]
    );

  it('are put in by a Soty administrator alone', async () => {
    await expect(add(HEAD, [buyer], true)).rejects.toThrow('PERMISSION_DENIED');
    await expect(db.asUser(HEAD, 'select * from public.admin_crew_candidates()')).rejects.toThrow(
      'PERMISSION_DENIED'
    );
    expect(
      (
        await db.asUser<{ space_id: string }>(SOTY, 'select * from public.admin_crew_candidates()')
      ).map(row => row.space_id)
    ).toEqual(expect.arrayContaining([home, buyer, other]));
  });

  it('are first told about, then put in, and a second press changes nothing', async () => {
    const said = await add(SOTY, [buyer, other], true);
    expect(said.map(row => row.verdict)).toEqual(['add', 'add']);
    expect(await crew()).toEqual([]);
    await add(SOTY, [buyer, other], false);
    expect(await crew()).toHaveLength(3);
    expect((await add(SOTY, [buyer, other], false)).map(row => row.verdict)).toEqual([
      'already',
      'already'
    ]);
    expect(
      await db.asUser(SOTY, 'select public.admin_crew_remove_spaces($1, $2) as v', [
        home,
        [buyer, other]
      ])
    ).toEqual([{ v: 2 }]);
    expect(await crew()).toEqual([]);
  });
});

it('keeps its tables and its rules away from every account', async () => {
  expect(
    await one(`select count(*)::int as v from pg_class c join pg_namespace n on n.oid = c.relnamespace,
        unnest(array['anon', 'authenticated', 'service_role']) as r(name)
      where n.nspname = 'private' and c.relname ~ '^crew_' and c.relkind = 'r'
        and (has_table_privilege(r.name, c.oid, 'select, insert, update, delete') or not c.relrowsecurity)`)
  ).toBe(0);
  const open = await db.root<{ name: string }>(
    `select p.oid::regprocedure::text as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where p.proname ~ '(crew|space_home|space_on_team|person_label)'
        and (has_function_privilege('anon', p.oid, 'execute')
          or (n.nspname = 'private' and has_function_privilege('authenticated', p.oid, 'execute')))`
  );
  // Half of the address, for whoever opens the link before the sign-in.
  expect(open).toEqual([{ name: 'crew_place_hint(uuid)' }]);
});

it('is taken out by its rollback and goes back in', async () => {
  const crew = '20270422110000_crew_of_spaces';
  const inserts = '20270422120000_team_inserts';
  const trial = '20270423100000_team_tariff_trial';
  const shares = '20270423110000_team_shares';
  const analytics = '20270423130000_team_trial_analytics';
  const pools = '20270424120000_team_restitch_pools';
  const people = '20270430100000_team_people';
  const places = '20270430110000_team_people_places';
  const quiet = '20270504110000_a_quiet_place_in_a_team';
  const file = (path: string, name: string) => readFileSync(`supabase/${path}/${name}.sql`, 'utf8');
  const covered = () => one('select private.task_cleanup_coverage_verified() as v');
  expect(await covered()).toBe(true);
  // What stands on it goes first.
  await db.root('delete from private.crew_shares');
  for (const name of [quiet, places, people, pools, analytics, shares, trial, inserts, crew])
    await db.db.exec(file('rollback', name));
  expect(await covered()).toBe(true);
  expect(
    await one(`select count(*)::int as v from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public', 'private') and p.proname ~ '(crew|space_on_team|space_home)'`)
  ).toBe(0);
  for (const name of [crew, inserts, trial, shares, analytics, pools, people, places, quiet])
    await db.db.exec(`begin; ${file('migrations', name)} commit;`);
  expect(await covered()).toBe(true);
});
