import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * A person's Studio projects on the server (20270111100000), on the real migration chain: only
 * the author reaches them, a save made from an old revision writes nothing, what changed is
 * asked for by number, and a removed project is heard of and can be written again.
 */

const A = '08700000-0000-4000-8000-00000000e001';
const B = '08700000-0000-4000-8000-00000000e002';
const id = (n: number) => `08700000-0000-4000-8000-0000000003${String(n).padStart(2, '0')}`;
const HOME = 'browser-home';
const OFFICE = 'browser-office';

let db: TeamTestDb;
let team: string;
let other: string;

interface Change {
  id: string;
  tool: string;
  summary: string;
  revision: string | number;
  seq: string | number;
  device: string;
  removed: boolean;
}
const changes = (user: string | null, after = 0, owner = user, on = team) =>
  db.asUser<Change>(user, 'select * from public.studio_projects($1::uuid, $2::uuid, $3)', [
    owner,
    on,
    after
  ]);
const open = (user: string, project: string) =>
  db.asUser<{ data: string; revision: string | number }>(
    user,
    'select * from public.studio_project($1::uuid, $2::uuid, $3)',
    [user, team, project]
  );
const save = async (
  user: string,
  project: string,
  base: number,
  data: string,
  { device = HOME, owner = user, on = team, tool = 'inserts' } = {}
) =>
  (
    await db.asUser<{ answer: Record<string, unknown> }>(
      user,
      `select public.studio_project_save($1::uuid, $2::uuid, $3, $4, $5, '{"name":"Cut"}', $6, $7)
         as answer`,
      [owner, on, project, base, tool, data, device]
    )
  )[0]!.answer;
const remove = (user: string, project: string) =>
  db.asUser(user, 'select public.studio_project_remove($1::uuid, $2::uuid, $3, $4)', [
    user,
    team,
    project,
    HOME
  ]);

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: A, email: 'studio-a@example.test' });
  await createUser(db, { id: B, email: 'studio-b@example.test' });
  await db.root('insert into public.admin_users(user_id) values ($1)', [A]);
  const created = async (name: string) =>
    (await db.asUser<{ id: string }>(A, `select id from public.create_team('${name}')`))[0]!.id;
  team = await created('Studio');
  other = await created('Studio other');
  // B may run tools in the first space and is nobody in the other one.
  await db.root(
    "insert into public.team_members(team_id, user_id, base_role) values ($1, $2, 'editor')",
    [team, B]
  );
}, 240_000);
afterAll(async () => db?.close());

describe('studio projects on the server', () => {
  it('keeps a project and gives it back whole', async () => {
    expect(await save(A, id(1), 0, '{"v":1}')).toEqual({
      state: 'saved',
      revision: 1,
      device: HOME
    });
    expect(await save(A, id(1), 1, '{"v":2}')).toMatchObject({ state: 'saved', revision: 2 });
    const [row] = await open(A, id(1));
    expect(row).toMatchObject({ data: '{"v":2}' });
    expect(Number(row!.revision)).toBe(2);
  });

  it('writes nothing over a newer revision, and says whose it is', async () => {
    expect(await save(A, id(1), 1, '{"v":"late"}', { device: OFFICE })).toEqual({
      state: 'conflict',
      revision: 2,
      device: HOME,
      removed: false
    });
    expect((await open(A, id(1)))[0]!.data).toBe('{"v":2}');
  });

  it('tells what changed since a number, each project once, in order', async () => {
    await save(A, id(2), 0, '{}');
    const all = await changes(A);
    expect(all.map(row => row.id)).toEqual([id(1), id(2)]);
    const last = Number(all.at(-1)!.seq);
    expect(await changes(A, last)).toEqual([]);
    await save(A, id(1), 2, '{"v":3}');
    expect((await changes(A, last)).map(row => [row.id, Number(row.revision)])).toEqual([
      [id(1), 3]
    ]);
  });

  it('is the author’s alone', async () => {
    expect(await changes(B)).toEqual([]);
    expect(await open(B, id(1))).toEqual([]);
    await remove(B, id(1));
    expect(await open(A, id(1))).toHaveLength(1);
    // The same id of another person is another project.
    await save(B, id(1), 0, '{"v":"b"}');
    expect((await open(A, id(1)))[0]!.data).toBe('{"v":3}');
    // Nobody writes or reads in another person's name, as a stranger, or signed out.
    await expect(save(B, id(1), 1, '{}', { owner: A })).rejects.toThrow('PERMISSION_DENIED');
    await expect(changes(B, 0, A)).rejects.toThrow('PERMISSION_DENIED');
    await expect(save(B, id(1), 0, '{}', { on: other })).rejects.toThrow('PERMISSION_DENIED');
    await expect(changes(null, 0, A)).rejects.toThrow(/PERMISSION_DENIED|permission denied/);
    const [grants] = await db.root(
      `select has_table_privilege('authenticated', 'private.studio_projects', 'select') as reads,
              has_function_privilege('anon', 'public.studio_projects(uuid,uuid,bigint)', 'execute')
                as signed_out,
              has_function_privilege('authenticated', 'public.studio_projects(uuid,uuid,bigint)',
                'execute') as signed_in`
    );
    expect(grants).toEqual({ reads: false, signed_out: false, signed_in: true });
  });

  it('empties a removed project, tells of it, and lets it be written again', async () => {
    const last = Number((await changes(A)).at(-1)!.seq);
    await remove(A, id(2));
    await remove(A, id(2));
    const [row, ...rest] = await changes(A, last);
    expect(rest).toEqual([]);
    expect(row).toMatchObject({ id: id(2), removed: true, summary: '{}' });
    expect(Number(row!.revision)).toBe(2);
    expect(await open(A, id(2))).toEqual([]);
    // A browser that had not heard of it is told, and writes it again when it knows.
    expect(await save(A, id(2), 1, '{"v":"mine"}', { device: OFFICE })).toMatchObject({
      state: 'conflict',
      revision: 2,
      removed: true
    });
    expect(await save(A, id(2), 2, '{"v":"mine"}', { device: OFFICE })).toMatchObject({
      state: 'saved',
      revision: 3
    });
    expect((await open(A, id(2)))[0]!.data).toBe('{"v":"mine"}');
  });

  it('makes a project the server has no row of, whatever revision the browser had', async () => {
    expect(await save(A, id(3), 7, '{}')).toMatchObject({ state: 'saved', revision: 8 });
  });

  it('refuses what is not a project', async () => {
    await expect(save(A, id(4), 0, 'x'.repeat(4_194_305))).rejects.toThrow(
      'STUDIO_PROJECT_TOO_LARGE'
    );
    await expect(save(A, id(4), 0, '{}', { tool: 'No Tool' })).rejects.toThrow('INVALID_INPUT');
    await expect(save(A, id(4), 0, '{}', { device: '?' })).rejects.toThrow('INVALID_INPUT');
    await expect(save(A, id(4), -1, '{}')).rejects.toThrow('INVALID_INPUT');
    await expect(save(A, 'a/b c d e', 0, '{}')).rejects.toThrow('INVALID_INPUT');
  });
});
