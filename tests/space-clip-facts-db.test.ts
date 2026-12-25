import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * Studio clip facts (20270109100000), on the real migration chain in a database of its own: a
 * member gets length, frame size, name and note of live files in one call; a stranger is
 * refused; a trashed, missing, folder or foreign row never comes back; more than 500 is refused.
 */

const OWNER = '08700000-0000-4000-8000-00000000d001';
const STRANGER = '08700000-0000-4000-8000-00000000d002';
const ROOT = '08700000-0000-4000-8000-0000000000a0';
const hex = (digit: string) => digit.repeat(64);
const id = (n: number) => `08700000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const obj = (n: number) => `08700000-0000-4000-8000-0000000002${String(n).padStart(2, '0')}`;

interface Fact {
  id: string;
  content_id: string | null;
  name: string;
  duration_ms: string | number | null;
  width: number | null;
  height: number | null;
  note: string | null;
}

let db: TeamTestDb;
let team: string;
let otherTeam: string;

async function replica<T>(run: () => Promise<T>): Promise<T> {
  await db.root('set session_replication_role = replica');
  try {
    return await run();
  } finally {
    await db.root('set session_replication_role = origin');
  }
}

const facts = (user: string | null, ids: string[], on = team) =>
  db.asUser<Fact>(user, 'select * from public.space_clip_facts($1::uuid, $2::uuid[])', [on, ids]);

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: OWNER, email: 'clip-facts-a@example.test' });
  await createUser(db, { id: STRANGER, email: 'clip-facts-b@example.test' });
  await db.root('insert into public.admin_users(user_id) values ($1)', [OWNER]);
  team = (await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('Facts')"))[0]!
    .id;
  otherTeam = (
    await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('Facts other')")
  )[0]!.id;
  await replica(async () => {
    await db.root(
      "update public.teams set storage_backend = 'r2', storage_pilot = false where id = any($1::uuid[])",
      [[team, otherTeam]]
    );
    await db.root(
      "insert into public.team_materials(id, team_id, name, kind) values ($1, $2, 'Root', 'folder')",
      [ROOT, team]
    );
    await db.root('update public.teams set storage_root_material_id = $1 where id = $2', [
      ROOT,
      team
    ]);
    // 1: measured file with a note; 2: nothing recorded yet; 3: in the trash; 4: missing.
    const files: [number, string, number | null, number | null, number | null, string | null][] = [
      [1, 'one.mp4', 12_345, 1080, 1920, 'sea, calm'],
      [2, 'two.mp4', null, null, null, null],
      [3, 'three.mp4', 5000, 640, 360, null],
      [4, 'four.mp4', 5000, 640, 360, null]
    ];
    for (const [n, name, duration, width, height, note] of files) {
      await db.root(
        `insert into public.space_objects(id, team_id, content_id, byte_size, content_type, r2_key,
                                          state, duration_ms, width, height)
         values ($1::uuid, $2::uuid, $3::text, 1000, 'video/mp4', 't/' || $2::text || '/o/' || $3::text,
                'committed', $4::bigint, $5::integer, $6::integer)`,
        [obj(n), team, hex(String(n)), duration, width, height]
      );
      await db.root(
        `insert into public.team_materials(id, team_id, parent_folder_id, name, kind, category,
                                           mime_type, space_object_id, note)
         values ($1, $2, $3, $4, 'file', 'video', 'video/mp4', $5, $6)`,
        [id(n), team, ROOT, name, obj(n), note]
      );
    }
    await db.root(
      "update public.team_materials set lifecycle = 'trashed', trashed_at = now() where id = $1",
      [id(3)]
    );
    await db.root(
      "update public.team_materials set lifecycle = 'missing', missing_at = now() where id = $1",
      [id(4)]
    );
    await db.root(
      "insert into public.team_materials(id, team_id, parent_folder_id, name, kind) values ($1, $2, $3, 'Folder', 'folder')",
      [id(5), team, ROOT]
    );
  });
}, 240_000);
afterAll(async () => db?.close());

describe('space_clip_facts', () => {
  it('gives a member the facts and the note of live files, in one call', async () => {
    const rows = await facts(OWNER, [id(1), id(2)]);
    const one = rows.find(row => row.id === id(1))!;
    expect(one).toMatchObject({ content_id: hex('1'), name: 'one.mp4', width: 1080, height: 1920 });
    expect(Number(one.duration_ms)).toBe(12_345);
    expect(one.note).toBe('sea, calm');
    // No length recorded: it comes back null, for the browser to measure.
    expect(rows.find(row => row.id === id(2))).toMatchObject({
      content_id: hex('2'),
      duration_ms: null,
      note: null
    });
  });

  it('returns the same note as get_team_material_note', async () => {
    const [note] = await db.asUser<{ value: string | null }>(
      OWNER,
      'select public.get_team_material_note($1, $2) as value',
      [team, id(1)]
    );
    expect((await facts(OWNER, [id(1)]))[0]!.note).toBe(note!.value);
  });

  it('refuses a person who is not in the space, and nobody at all', async () => {
    await expect(facts(STRANGER, [id(1)])).rejects.toThrow(/PERMISSION_DENIED/u);
    await expect(facts(null, [id(1)])).rejects.toThrow(/PERMISSION_DENIED/u);
  });

  it('leaves out trashed, missing, folder, unknown and foreign rows', async () => {
    const ids = [id(1), id(3), id(4), id(5), ROOT, '08700000-0000-4000-8000-0000000009ff'];
    expect((await facts(OWNER, ids)).map(row => row.id)).toEqual([id(1)]);
    // The same ids asked through another space are not that space's files.
    expect(await facts(OWNER, [id(1)], otherTeam)).toEqual([]);
  });

  it('refuses more than 500 at once and takes exactly 500', async () => {
    const many = (count: number) =>
      Array.from(
        { length: count },
        (_, n) => `08700000-0000-4000-9000-${String(n).padStart(12, '0')}`
      );
    await expect(facts(OWNER, many(501))).rejects.toThrow(/INVALID_INPUT/u);
    expect(await facts(OWNER, many(500))).toEqual([]);
  });

  it('is closed to anon and public, open to signed-in users', async () => {
    const rows = await db.root<{ anon: boolean; authenticated: boolean }>(
      `select has_function_privilege('anon', $1, 'execute') anon,
              has_function_privilege('authenticated', $1, 'execute') authenticated`,
      ['public.space_clip_facts(uuid,uuid[])']
    );
    expect(rows[0]).toEqual({ anon: false, authenticated: true });
  });
});
