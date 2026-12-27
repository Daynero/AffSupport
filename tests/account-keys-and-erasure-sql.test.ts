import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * What a member may take away or destroy (20270228120000): the keys behind 2FA codes, a file by its
 * public address, and accounts, agents and tags for good. The arithmetic of the code is checked by
 * supabase/tests/database/account-two-factor-code.test.sql: PGlite has no HMAC-SHA-1.
 */

const OWNER = '27022812-0000-4000-8000-000000000001';
const EDITOR = '27022812-0000-4000-8000-000000000002';
const VIEWER = '27022812-0000-4000-8000-000000000003';
const STRANGER = '27022812-0000-4000-8000-000000000004';
const SEED = 'JBSWY3DPEHPK3PXP';

let db: TeamTestDb;
let team: string;

beforeAll(async () => {
  db = await createTeamTestDb();
  for (const [id, name] of [
    [OWNER, 'owner'],
    [EDITOR, 'editor'],
    [VIEWER, 'viewer'],
    [STRANGER, 'stranger']
  ] as const)
    await createUser(db, { id, email: `${name}@keys.test`, displayName: name });
  await db.root('insert into public.admin_users (user_id) values ($1)', [OWNER]);
  team = (
    await db.asUser<{ id: string }>(OWNER, 'select id from public.create_team($1)', ['Keys'])
  )[0]!.id;
  await db.root(
    `insert into public.team_members (team_id, user_id, base_role)
     values ($1, $2, 'editor'), ($1, $3, 'viewer')`,
    [team, EDITOR, VIEWER]
  );
}, 60_000);

afterAll(async () => {
  await db?.close();
});

const allow = (user: string, overrides: object) =>
  db.root(
    'update public.team_members set permission_overrides = $3 where team_id = $1 and user_id = $2',
    [team, user, JSON.stringify(overrides)]
  );

async function makeAccount(name: string): Promise<string> {
  const [row] = await db.asUser<{ id: string }>(
    EDITOR,
    'select id from public.create_team_account($1, $2)',
    [team, name]
  );
  return row!.id;
}

describe('2FA keys', () => {
  let account: string;
  const read = (user: string, name: string, args: unknown[] = [team, account]) =>
    db.asUser<Record<string, unknown>>(
      user,
      `select * from public.${name}(${args.map((_, index) => `$${index + 1}`).join(', ')})`,
      args
    );

  beforeAll(async () => {
    account = await makeAccount('With a key');
    await db.asUser(EDITOR, 'select public.set_team_account_two_factor_seed($1, $2, $3)', [
      team,
      account,
      SEED
    ]);
  });

  it('gives a viewer the code and never the key', async () => {
    expect(await read(VIEWER, 'list_team_account_two_factor_accounts', [team])).toEqual([
      { account_id: account }
    ]);
    const [answer] = await read(VIEWER, 'get_team_account_two_factor_code');
    expect(answer!.code).toMatch(/^\d{6}$/u);
    expect(answer!.expires_in_ms).toBeGreaterThan(0);
    expect(answer!.expires_in_ms).toBeLessThanOrEqual(30_000);
    expect(Object.keys(answer!)).toEqual(['code', 'expires_in_ms']);
    await expect(read(VIEWER, 'get_team_account_two_factor_seed')).rejects.toThrow(
      /PERMISSION_DENIED/u
    );
    // A page from before this still gets its list of accounts, only without the keys.
    expect(await read(VIEWER, 'list_team_account_two_factor_seeds', [team])).toEqual([]);
    await expect(
      db.asUser(VIEWER, 'select public.set_team_account_two_factor_seed($1, $2, $3)', [
        team,
        account,
        null
      ])
    ).rejects.toThrow(/PERMISSION_DENIED/u);
  });

  it('gives the key to who manages the accounts', async () => {
    expect(await read(EDITOR, 'get_team_account_two_factor_seed')).toEqual([
      { get_team_account_two_factor_seed: SEED }
    ]);
    expect(await read(EDITOR, 'list_team_account_two_factor_seeds', [team])).toEqual([
      { account_id: account, secret: SEED }
    ]);
    const bare = await makeAccount('Without a key');
    expect(await read(EDITOR, 'get_team_account_two_factor_seed', [team, bare])).toEqual([
      { get_team_account_two_factor_seed: null }
    ]);
    await expect(read(EDITOR, 'get_team_account_two_factor_code', [team, bare])).rejects.toThrow(
      /NOT_FOUND/u
    );
  });

  it('answers nobody outside the space, and no account of another one', async () => {
    for (const name of [
      'get_team_account_two_factor_code',
      'get_team_account_two_factor_seed'
    ] as const)
      await expect(read(STRANGER, name)).rejects.toThrow(/PERMISSION_DENIED/u);
    await expect(read(STRANGER, 'list_team_account_two_factor_accounts', [team])).rejects.toThrow(
      /PERMISSION_DENIED/u
    );
    const [other] = await db.asUser<{ id: string }>(
      OWNER,
      'select id from public.create_team($1)',
      ['Another']
    );
    for (const name of [
      'get_team_account_two_factor_code',
      'get_team_account_two_factor_seed'
    ] as const)
      await expect(read(OWNER, name, [other!.id, account])).rejects.toThrow(/NOT_FOUND/u);
  });
});

describe('a public link', () => {
  const link = (user: string) =>
    db.asUser(user, 'select public.space_share_link_get_or_create($1, $2)', [
      team,
      crypto.randomUUID()
    ]);

  it('takes the permission to download', async () => {
    // Past the permission, a file that is not there.
    await expect(link(VIEWER)).rejects.toThrow(/NOT_FOUND/u);
    await allow(VIEWER, { download: false });
    await expect(link(VIEWER)).rejects.toThrow(/FORBIDDEN/u);
    await allow(VIEWER, {});
  });
});

describe('erasing for good', () => {
  it('refuses an editor an account and an agent, and lets them archive', async () => {
    const account = await makeAccount('Kept');
    const [agent] = await db.asUser<{ id: string }>(
      EDITOR,
      "select (public.add_team_account_agent($1, $2, $3)->>'id') as id",
      [team, account, '1001']
    );
    const eraseAgent = () =>
      db.asUser(EDITOR, 'select * from public.delete_team_account_agent($1, $2)', [
        team,
        agent!.id
      ]);
    const eraseAccount = () =>
      db.asUser(EDITOR, 'select * from public.delete_team_account($1, $2)', [team, account]);
    await expect(eraseAgent()).rejects.toThrow(/PERMISSION_DENIED/u);
    await expect(eraseAccount()).rejects.toThrow(/PERMISSION_DENIED/u);
    await allow(EDITOR, { delete: true });
    await expect(eraseAgent()).resolves.toEqual([{ ok: true }]);
    await expect(eraseAccount()).resolves.toEqual([{ ok: true }]);
    await allow(EDITOR, {});
  });

  const tag = async (name: string, scope = 'task') =>
    (
      await db.asUser<{ id: string }>(
        EDITOR,
        'select id from public.create_team_label($1, $2, $3, $4)',
        [team, name, 'red', scope]
      )
    )[0]!.id;
  const remove = (user: string, id: string) =>
    db.asUser(user, 'select * from public.delete_team_label($1, $2)', [team, id]);
  const restore = (user: string, id: string) =>
    db.asUser(user, 'select * from public.restore_team_label($1, $2)', [team, id]);
  const erase = (user: string, id: string) =>
    db.asUser(user, 'select * from public.erase_removed_team_label($1, $2)', [team, id]);
  const removed = (user: string, scope = 'task') =>
    db.asUser<{ id: string; name: string; usage_count: string | number }>(
      user,
      'select * from public.list_removed_team_labels($1, $2)',
      [team, scope]
    );

  it('brings a removed tag back onto what carried it', async () => {
    const id = await tag('Hot');
    const tasks: string[] = [];
    for (const title of ['One', 'Two']) {
      const [task] = await db.asUser<{ id: string }>(
        EDITOR,
        'select id from public.create_team_task($1, $2)',
        [team, title]
      );
      tasks.push(task!.id);
      await db.asUser(EDITOR, 'select public.attach_team_task_label($1, $2, $3)', [
        team,
        task!.id,
        id
      ]);
    }
    await remove(EDITOR, id);
    expect(await removed(EDITOR)).toMatchObject([{ id, name: 'Hot' }]);
    expect(Number((await removed(EDITOR))[0]!.usage_count)).toBe(2);
    // One of the two is gone by the time it comes back.
    await db.root('delete from public.team_tasks where id = $1', [tasks[1]]);
    await restore(EDITOR, id);
    expect(await removed(EDITOR)).toEqual([]);
    const links = await db.root(
      'select task_id from public.team_task_label_links where label_id = $1',
      [id]
    );
    expect(links).toEqual([{ task_id: tasks[0] }]);
    await remove(EDITOR, id);
    await allow(EDITOR, { delete: true });
    await erase(EDITOR, id);
    await allow(EDITOR, {});
  });

  it('brings back the tag of an agent', async () => {
    const id = await tag('Paid', 'agent');
    const account = await makeAccount('Tagged');
    const [agent] = await db.asUser<{ id: string }>(
      EDITOR,
      "select (public.add_team_account_agent($1, $2, $3)->>'id') as id",
      [team, account, '2002']
    );
    await db.asUser(EDITOR, 'select public.attach_team_agent_label($1, $2, $3)', [
      team,
      agent!.id,
      id
    ]);
    await remove(EDITOR, id);
    await restore(EDITOR, id);
    expect(
      await db.root('select agent_row_id from public.team_agent_labels where label_id = $1', [id])
    ).toEqual([{ agent_row_id: agent!.id }]);
  });

  it('keeps the name for whoever took it since', async () => {
    const id = await tag('Busy');
    await remove(EDITOR, id);
    await tag('busy');
    await expect(restore(EDITOR, id)).rejects.toThrow(/NAME_CONFLICT/u);
    expect((await removed(EDITOR)).map(row => row.id)).toEqual([id]);
  });

  it('erases a tag only for who may delete, and tells a viewer nothing', async () => {
    const id = await tag('Gone');
    await expect(remove(VIEWER, id)).rejects.toThrow(/PERMISSION_DENIED/u);
    await expect(erase(OWNER, id)).rejects.toThrow(/NOT_FOUND/u);
    await remove(EDITOR, id);
    await expect(erase(EDITOR, id)).rejects.toThrow(/PERMISSION_DENIED/u);
    await expect(removed(VIEWER)).rejects.toThrow(/PERMISSION_DENIED/u);
    await expect(restore(VIEWER, id)).rejects.toThrow(/PERMISSION_DENIED/u);
    await erase(OWNER, id);
    await expect(restore(EDITOR, id)).rejects.toThrow(/NOT_FOUND/u);
  });

  it('leaves the cleanup of attachments covered', async () => {
    expect(await db.root('select private.task_cleanup_coverage_verified() as covered')).toEqual([
      { covered: true }
    ]);
  });
});
