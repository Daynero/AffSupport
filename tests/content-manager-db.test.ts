import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { olderSiteTakesInvitation, olderSiteTakesMember } from './support/people-of-older-sites';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * The content manager (20270422100000, 20270422105000) on the real migration chain: an editor for every reader that
 * is out, with a duty beside it that takes accounts and launches away in the database itself.
 */

const OWNER = '10000000-0000-4000-8000-00000000d001';
const DESIGNER = '10000000-0000-4000-8000-00000000d002';
const EDITOR = '10000000-0000-4000-8000-00000000d003';
const INVITED = '10000000-0000-4000-8000-00000000d004';
const AGENT = '10000000-0000-4000-8000-00000000da01';
const LAUNCH = '10000000-0000-4000-8000-00000000dc01';

let db: TeamTestDb;
let team: string;

const duties = async (user: string) =>
  (
    await db.asUser<{ value: { mine: string | null; members: string[] } }>(
      user,
      'select public.space_duties($1) as value',
      [team]
    )
  )[0]!.value;
const member = async (user: string) =>
  (
    await db.root<{
      base_role: string;
      duty: string | null;
      permission_overrides: Record<string, boolean>;
    }>(
      `select base_role, duty, permission_overrides from public.team_members
        where team_id = $1 and user_id = $2`,
      [team, user]
    )
  )[0]!;
const give = (actor: string, user: string, duty: string | null) =>
  db.asUser(actor, 'select public.set_member_duty($1, $2, $3)', [team, user, duty]);
const account = (user: string) =>
  db.asUser(user, 'select * from public.create_team_account($1, $2)', [team, user]);

beforeAll(async () => {
  // Without what comes after this part: the last test takes the part back.
  db = await createTeamTestDb({ throughMigration: '20270422999999' });
  for (const [id, email] of [
    [OWNER, 'owner@example.test'],
    [DESIGNER, 'designer@example.test'],
    [EDITOR, 'editor@example.test'],
    [INVITED, 'invited@example.test']
  ] as const)
    await createUser(db, { id, email });
  // Opening a space asks for a tariff; a Soty administrator needs none.
  await db.root('insert into public.admin_users(user_id) values ($1)', [OWNER]);
  const [made] = await db.asUser<{ id: string }>(
    OWNER,
    "select id from public.create_team('Crew')"
  );
  team = made!.id;
  await db.root('set session_replication_role = replica');
  await db.root(
    `insert into public.team_members (team_id, user_id, base_role, status) values
      ($1, $2, 'viewer', 'active'), ($1, $3, 'editor', 'active')`,
    [team, DESIGNER, EDITOR]
  );
  await db.root('set session_replication_role = origin');
}, 60_000);
afterAll(() => db?.close());

describe('the duty', () => {
  it('is given by the owner, and the role an older site reads stays editor', async () => {
    await give(OWNER, DESIGNER, 'content');
    expect(await member(DESIGNER)).toMatchObject({
      base_role: 'editor',
      duty: 'content',
      permission_overrides: { delete: true }
    });
    expect(await duties(DESIGNER)).toMatchObject({ mine: 'content', members: [DESIGNER] });
    expect((await duties(EDITOR)).mine).toBeNull();
  });

  it('is not given by somebody who does not run the people', async () => {
    await expect(give(EDITOR, EDITOR, 'content')).rejects.toThrow('PERMISSION_DENIED');
    await expect(give(DESIGNER, DESIGNER, null)).rejects.toThrow('PERMISSION_DENIED');
    await expect(give(OWNER, DESIGNER, 'chief')).rejects.toThrow('INVALID_INPUT');
  });

  it('keeps accounts out of reach, for whichever screen asks', async () => {
    await account(EDITOR);
    await expect(account(DESIGNER)).rejects.toThrow('PERMISSION_DENIED');
    expect(
      await db.asUser(DESIGNER, 'select * from public.list_team_account_two_factor_seeds($1)', [
        team
      ])
    ).toEqual([]);
  });

  it('leaves the people readable for the sites that are out', async () => {
    const people = await db.asUser(OWNER, 'select * from public.list_team_members($1)', [team]);
    expect(people).toHaveLength(3);
    expect(people.filter(row => !olderSiteTakesMember(row))).toEqual([]);
  });

  /** Every reader the accounts and launches pages have, as the page of any site asks it. */
  const READERS = {
    accounts: 'select * from public.list_team_accounts($1)',
    archive: 'select public.list_team_account_archive($1) as v',
    keys: 'select * from public.list_team_account_two_factor_accounts($1)',
    overview: `select public.get_team_accounts_overview($1, '2026-12-01', '2026-12-31', 'Europe/Kyiv') as v`,
    finance: `select public.get_team_agent_finance($1, '2026-12-01', '2026-12-31', 'Europe/Kyiv') as v`,
    finance2: `select public.get_team_agent_finance_v2($1, '2026-12-01', '2026-12-31', 'Europe/Kyiv') as v`,
    history: `select public.list_team_agent_finance_history($1, '${AGENT}') as v`,
    legacy: 'select public.list_team_agent_finance_legacy($1) as v',
    launches: 'select public.list_launches($1) as v',
    dictionaries: 'select public.list_launch_dictionaries($1) as v',
    defaults: 'select public.get_launch_defaults($1) as v',
    batches: 'select public.list_launch_batches($1) as v'
  };
  /** The space's own name and number, and the moment of the answer, are not what is compared. */
  const answers = async (user: string, space: string) => {
    const said: Record<string, unknown> = {};
    for (const [name, sql] of Object.entries(READERS))
      said[name] = JSON.parse(
        JSON.stringify(await db.asUser(user, sql, [space])).replace(
          /"(generatedAt|teamId|teamName)":"[^"]*"/g,
          '"$1":""'
        )
      );
    return said;
  };

  it('is answered about accounts and launches what an empty space answers', async () => {
    const [empty] = await db.asUser<{ id: string }>(
      OWNER,
      "select id from public.create_team('Empty')"
    );
    await db.root('set session_replication_role = replica');
    await db.root(
      `insert into public.team_account_agents (id, team_id, account_id, agent_id, created_by)
       select $2, $1, id, '1234567890', $3 from public.team_accounts where team_id = $1 limit 1`,
      [team, AGENT, OWNER]
    );
    await db.root(
      `insert into public.team_launches (id, team_id, created_by, draft_config) values ($2, $1, $3, '{}')`,
      [team, LAUNCH, OWNER]
    );
    await db.root(
      `insert into public.team_launch_offers (team_id, name, normalized_key, created_by) values ($1, 'Offer', 'offer', $2)`,
      [team, OWNER]
    );
    await db.root('set session_replication_role = origin');

    const nothing = await answers(OWNER, empty!.id);
    const editor = await answers(EDITOR, team);
    expect(await answers(DESIGNER, team)).toEqual(nothing);
    for (const full of ['accounts', 'overview', 'finance', 'finance2', 'dictionaries', 'launches'])
      expect(editor[full], full).not.toEqual(nothing[full]);

    const launch = (user: string) =>
      db.asUser(user, 'select public.get_launch($1, $2)', [team, LAUNCH]);
    await expect(launch(DESIGNER)).rejects.toThrow('NOT_FOUND');
    await expect(launch(EDITOR)).resolves.toHaveLength(1);
  });

  it('is told nothing by the tables themselves either', async () => {
    const count = async (user: string) => {
      const rows = await db.db.transaction(async tx => {
        await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [user]);
        await tx.query('set local role authenticated');
        return (
          await tx.query<{ a: number; b: number }>(
            `select (select count(id) from public.team_accounts)::int as a,
                    (select count(id) from public.team_account_agents)::int as b`
          )
        ).rows;
      });
      return rows[0];
    };
    expect(await count(DESIGNER)).toEqual({ a: 0, b: 0 });
    expect(await count(EDITOR)).toEqual({ a: 1, b: 1 });
  });

  it('starts no launch, by hand or through a worker', async () => {
    const start = (run: () => Promise<unknown>) =>
      expect(run()).rejects.toThrow('PERMISSION_DENIED');
    await start(() =>
      db.root('insert into public.team_launches (team_id, created_by) values ($1, $2)', [
        team,
        DESIGNER
      ])
    );
    await start(() =>
      db.asUser(
        DESIGNER,
        `select public.create_launch_dictionary($1, 'offers', 'Mine', '10000000-0000-4000-8000-00000000df01')`,
        [team]
      )
    );
  });

  it('follows an invitation, which an older site reads as an editor’s', async () => {
    await db.root('set session_replication_role = replica');
    await db.root(
      `insert into public.team_invitations
         (id, team_id, inviter_id, target_email, initial_role, duty, accept_token_hash, state, expires_at)
       values ('10000000-0000-4000-8000-00000000de01', $1, $2, 'invited@example.test', 'editor',
         'content', decode(repeat('00', 32), 'hex'), 'pending', now() + interval '1 day')`,
      [team, OWNER]
    );
    await db.root('set session_replication_role = origin');
    const [row] = await db.root('select * from public.team_invitations where team_id = $1', [team]);
    expect(olderSiteTakesInvitation(row!)).toBe(true);
    // The person is told what they are asked to be, and what they are; nobody else is.
    const told = async (user: string) =>
      (await db.asUser<{ v: string[] }>(user, 'select public.my_duties() as v'))[0]!.v;
    expect(await told(INVITED)).toEqual([row!.id]);
    expect(await told(OWNER)).toEqual([]);
    await db.asUser(INVITED, 'select * from public.accept_invitation($1)', [row!.id]);
    expect(await member(INVITED)).toMatchObject({
      base_role: 'editor',
      duty: 'content',
      permission_overrides: { delete: true }
    });
    expect(await told(INVITED)).toEqual([team]);
  });

  it('is given with the place to whoever is added at once, or nobody is added', async () => {
    const ADDED = '10000000-0000-4000-8000-00000000ad01';
    await createUser(db, { id: ADDED, email: 'added@example.test' });
    const add = (actor: string) =>
      db.root<{ user_id: string; role: string; permission_overrides: Record<string, boolean> }>(
        "select * from public.service_direct_add_content_manager($1, $2, 'added@example.test')",
        [actor, team]
      );
    await expect(add(EDITOR)).rejects.toThrow('PERMISSION_DENIED');
    await db.db.exec(`create function pg_temp.fail() returns trigger language plpgsql as
        $$ begin raise exception 'NO_DUTY'; end $$;
      create trigger zz_fail before update on public.team_members for each row
        when (new.duty is not null) execute function pg_temp.fail();`);
    await expect(add(OWNER)).rejects.toThrow('NO_DUTY');
    expect(await member(ADDED)).toBeUndefined();
    await db.root('drop trigger zz_fail on public.team_members');
    const [added] = await add(OWNER);
    expect(added).toMatchObject({
      user_id: ADDED,
      role: 'editor',
      permission_overrides: { delete: true }
    });
    expect(await member(ADDED)).toMatchObject({ base_role: 'editor', duty: 'content' });
    const [open] = await db.root<{ user: boolean; service: boolean }>(
      `select has_function_privilege('authenticated', f, 'execute') as user,
              has_function_privilege('service_role', f, 'execute') as service
         from (values ('public.service_direct_add_content_manager(uuid,uuid,text)')) as one(f)`
    );
    expect(open).toEqual({ user: false, service: true });
    await db.root('delete from public.team_members where user_id = $1', [ADDED]);
  });

  it('goes with the role, changed by a site that knows nothing of it', async () => {
    await db.asUser(OWNER, `select public.update_membership($1, $2, 'viewer', '{}'::jsonb)`, [
      team,
      DESIGNER
    ]);
    expect(await member(DESIGNER)).toMatchObject({ base_role: 'viewer', duty: null });
  });
});

describe('taking it back', () => {
  it('leaves the database as it was, and nobody with more than they were given', async () => {
    const before = await createTeamTestDb({ throughMigration: '20270421999999' });
    const state = async (of: TeamTestDb) => ({
      functions: await of.root(
        `select p.oid::regprocedure::text as name, md5(pg_get_functiondef(p.oid)) as body
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname in ('public', 'private') and p.prokind = 'f'
            -- Holds the moment its database was built, so no two databases have the same.
            and p.proname <> 'space_trash_repaired_at' order by 1`
      ),
      policies: await of.root('select tablename, policyname, qual from pg_policies order by 1, 2'),
      triggers: await of.root(
        'select tgname, tgrelid::regclass::text as on_table from pg_trigger where not tgisinternal order by 2, 1'
      ),
      columns: await of.root(
        `select table_name, column_name from information_schema.columns
          where table_schema in ('public', 'private') order by 1, 2`
      )
    });
    const was = await state(before);
    await before.close();
    for (const file of [
      '20270422120000_team_inserts',
      '20270422110000_crew_of_spaces',
      '20270422105000_content_manager_reads',
      '20270422100000_content_manager'
    ])
      await db.db.exec(readFileSync(`supabase/rollback/${file}.sql`, 'utf8'));
    const now = await state(db);
    for (const part of ['functions', 'policies', 'triggers', 'columns'] as const) {
      const lines = (of: typeof was) => new Set(of[part].map(row => JSON.stringify(row)));
      const [a, b] = [lines(was), lines(now)];
      expect(
        [...b].filter(line => !a.has(line)),
        `${part} left over`
      ).toEqual([]);
      expect(
        [...a].filter(line => !b.has(line)),
        `${part} lost`
      ).toEqual([]);
    }
    expect(
      await db.root(
        'select base_role from public.team_members where team_id = $1 and user_id = $2',
        [team, INVITED]
      )
    ).toEqual([{ base_role: 'viewer' }]);
  }, 60_000);
});
