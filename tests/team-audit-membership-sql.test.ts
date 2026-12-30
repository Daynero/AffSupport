import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyMigrationsAfter,
  createTeamTestDb,
  createUser,
  type TeamTestDb
} from './support/team-db';

const BEFORE = '20270424120000_team_restitch_pools.sql';
const FIX = '20270425100000_team_audit_membership.sql';
const id = (n: number) => `10000000-0000-4000-8000-00000000a0${String(n).padStart(2, '0')}`;
const PEOPLE = {
  owner: id(1),
  admin: id(2),
  editor: id(3),
  viewer: id(4),
  removed: id(5),
  left: id(6),
  stranger: id(7),
  blocked: id(8)
} as const;
type Person = keyof typeof PEOPLE | 'nobody';

const BODY =
  "select pg_get_functiondef('public.list_team_audit_events(uuid,integer,timestamptz)'::regprocedure) as body";

/**
 * Functions a person may call that keep `private.team_role` in a variable and refuse by comparing it.
 * The role is null outside the space, and `if null then raise` does not raise: the null must be named.
 */
const UNGUARDED = `
  with held as (
    select p.oid::regprocedure::text as signature, p.prosrc as src,
      (regexp_matches(p.prosrc, '(\\w+)(?:\\s+text)?\\s*:=\\s*private\\.team_role\\(', 'g'))[1] as role
    from pg_proc as p join pg_namespace as n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.prosecdef
      and (has_function_privilege('authenticated', p.oid, 'execute')
        or has_function_privilege('anon', p.oid, 'execute'))
  )
  select distinct signature from held
  where src ~ ('\\m' || role || '\\s*(not\\s+in\\M|<>|!=)')
    and src !~ ('\\m' || role || '\\s+is\\s+null\\M')
  order by 1`;

describe('the history of a space is for its owner and admins', () => {
  let db: TeamTestDb;
  let team: string;

  const read = async (who: Person): Promise<string> => {
    try {
      const rows = await db.asUser(
        who === 'nobody' ? null : PEOPLE[who],
        'select * from public.list_team_audit_events($1, 50)',
        [team]
      );
      return rows.length > 0 ? 'read' : 'empty';
    } catch (error) {
      return (error as Error).message;
    }
  };
  const body = async () => (await db.root<{ body: string }>(BODY))[0]!.body;
  const unguarded = async () =>
    (await db.root<{ signature: string }>(UNGUARDED)).map(row => row.signature);

  let bodyBefore: string;

  beforeAll(async () => {
    db = await createTeamTestDb({ throughMigration: BEFORE });
    for (const [name, user] of Object.entries(PEOPLE))
      await createUser(db, { id: user, email: `${name}@example.test` });
    // The space of a service administrator is open without a plan.
    await db.root('insert into public.admin_users (user_id) values ($1)', [PEOPLE.owner]);
    team = (
      await db.asUser<{ id: string }>(PEOPLE.owner, "select id from public.create_team('Home')")
    )[0]!.id;
    for (const [name, role] of [
      ['admin', 'admin'],
      ['editor', 'editor'],
      ['viewer', 'viewer'],
      ['removed', 'admin'],
      ['left', 'admin'],
      ['blocked', 'admin']
    ] as const)
      await db.root(
        "insert into public.team_members (team_id, user_id, base_role, status) values ($1, $2, $3, 'active')",
        [team, PEOPLE[name], role]
      );
    await db.asUser(PEOPLE.owner, 'select * from public.remove_member($1, $2)', [
      team,
      PEOPLE.removed
    ]);
    await db.asUser(PEOPLE.left, 'select * from public.leave_team($1)', [team]);
    await db.root("update public.profiles set account_status = 'blocked' where id = $1", [
      PEOPLE.blocked
    ]);
    bodyBefore = await body();
  });
  afterAll(() => db.close());

  const OUTSIDE = ['stranger', 'removed', 'left', 'blocked', 'nobody'] as const;

  it('was open to everybody outside the space before the migration', async () => {
    for (const who of OUTSIDE) expect([who, await read(who)]).toEqual([who, 'read']);
    expect(await unguarded()).toEqual([
      'list_team_audit_events(uuid,integer,timestamp with time zone)'
    ]);
  });

  it('refuses them after it, and answers the members as before', async () => {
    await applyMigrationsAfter(db, BEFORE);
    for (const who of [...OUTSIDE, 'editor', 'viewer'] as const)
      expect([who, await read(who)]).toEqual([who, 'PERMISSION_DENIED']);
    for (const who of ['owner', 'admin'] as const)
      expect([who, await read(who)]).toEqual([who, 'read']);
  });

  it('leaves no function that compares a role without naming its null', async () => {
    expect(await unguarded()).toEqual([]);
  });

  it('changes that condition only, and the rollback gives the old body back', async () => {
    expect(await body()).toBe(
      bodyBefore.replace('if caller_role not in', 'if caller_role is null or caller_role not in')
    );
    await db.db.exec(readFileSync(`supabase/rollback/${FIX}`, 'utf8'));
    expect(await body()).toBe(bodyBefore);
  });
});
