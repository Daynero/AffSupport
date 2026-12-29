import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * The content manager (20270422100000) on the real migration chain: an editor for every reader that
 * is out, with a duty beside it that takes accounts and launches away in the database itself.
 */

const OWNER = '10000000-0000-4000-8000-00000000d001';
const DESIGNER = '10000000-0000-4000-8000-00000000d002';
const EDITOR = '10000000-0000-4000-8000-00000000d003';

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
  db = await createTeamTestDb();
  for (const [id, email] of [
    [OWNER, 'owner@example.test'],
    [DESIGNER, 'designer@example.test'],
    [EDITOR, 'editor@example.test']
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

  it('goes with the role, changed by a site that knows nothing of it', async () => {
    await db.asUser(OWNER, `select public.update_membership($1, $2, 'viewer', '{}'::jsonb)`, [
      team,
      DESIGNER
    ]);
    expect(await member(DESIGNER)).toMatchObject({ base_role: 'viewer', duty: null });
  });
});
