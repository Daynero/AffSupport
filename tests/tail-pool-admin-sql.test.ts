import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * 086 follow-up (20270119100000): the admin page operates Soty's shared tail pool through
 * `admin_tail_pool`. A platform administrator lists and retires; anyone else is refused; adding
 * stays with the service role, which registers a name and a poster with the video.
 */
const ADMIN = '50000000-0000-4000-8000-000000000871';
const MEMBER = '50000000-0000-4000-8000-000000000872';
const VIDEO = '08600000-0000-4000-8000-000000000871';
const OLDER = '08600000-0000-4000-8000-000000000872';
const checksum = (n: number) => n.toString(16).padStart(64, '0');

let db: TeamTestDb;

async function add(id: string, n: number, extra: Record<string, unknown> = {}) {
  return (
    await db.root<{ v: { id: string } }>(
      "select public.admin_restitch_global_videos('add', $1::jsonb) v",
      [
        JSON.stringify({
          id,
          durationSeconds: 3600,
          width: 1080,
          height: 1920,
          frameRate: 30,
          sizeBytes: 450_000_000,
          checksum: checksum(n),
          ...extra
        })
      ]
    )
  )[0]!.v;
}

const door = (user: string | null, action: string, payload: Record<string, unknown> = {}) =>
  db.asUser<{ v: Record<string, unknown> }>(
    user,
    'select public.admin_tail_pool($1, $2::jsonb) v',
    [action, JSON.stringify(payload)]
  );

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: ADMIN, email: 'tail-admin@example.test' });
  await createUser(db, { id: MEMBER, email: 'tail-member@example.test' });
  await db.root('insert into public.admin_users(user_id) values ($1)', [ADMIN]);
  await add(OLDER, 1);
  await db.root(
    "update private.restitch_global_videos set added_at = now() - interval '1 day' where id = $1",
    [OLDER]
  );
  await add(VIDEO, 2, { name: 'Sea.mp4', poster: 'data:image/jpeg;base64,AAAA' });
}, 180_000);
afterAll(async () => {
  await db?.close();
});

describe('admin_tail_pool', () => {
  it('lists the ready videos for an administrator, newest first, with name and poster', async () => {
    const answer = (await door(ADMIN, 'list'))[0]!.v as { videos: Array<Record<string, unknown>> };
    expect(answer.videos.map(video => video.id)).toEqual([VIDEO, OLDER]);
    expect(answer.videos[0]).toMatchObject({
      name: 'Sea.mp4',
      poster: 'data:image/jpeg;base64,AAAA',
      issuedCount: 0
    });
    expect(answer.videos[1]).toMatchObject({ name: null, poster: null });
    expect((await door(ADMIN, 'authorize'))[0]!.v).toEqual({ ok: true });
  });

  it('refuses anyone who is not a platform administrator', async () => {
    for (const action of ['authorize', 'list', 'retire'])
      await expect(door(MEMBER, action, { id: VIDEO })).rejects.toThrow(/PERMISSION_DENIED/u);
    await expect(door(null, 'list')).rejects.toThrow();
  });

  it('retires a video: it leaves the list and is never drawn again, the row stays', async () => {
    expect((await door(ADMIN, 'retire', { id: OLDER }))[0]!.v).toEqual({
      id: OLDER,
      state: 'retired'
    });
    const answer = (await door(ADMIN, 'list'))[0]!.v as { videos: Array<{ id: string }> };
    expect(answer.videos.map(video => video.id)).toEqual([VIDEO]);
    const rows = await db.root<{ state: string }>(
      'select state from private.restitch_global_videos where id = $1',
      [OLDER]
    );
    expect(rows).toEqual([{ state: 'retired' }]);
    await expect(door(ADMIN, 'retire', { id: 'not-a-uuid' })).rejects.toThrow(/INVALID_INPUT/u);
  });

  it('keeps adding with the service role and refuses a poster that is not a small JPEG', async () => {
    await expect(
      add('08600000-0000-4000-8000-000000000873', 3, { poster: 'javascript:alert(1)' })
    ).rejects.toThrow();
    const privileged = async (role: string, signature: string) =>
      (
        await db.root<{ ok: boolean }>(
          "select has_function_privilege($1, $2::regprocedure, 'execute') ok",
          [role, signature]
        )
      )[0]!.ok;
    expect(await privileged('authenticated', 'public.admin_tail_pool(text,jsonb)')).toBe(true);
    expect(await privileged('anon', 'public.admin_tail_pool(text,jsonb)')).toBe(false);
    expect(
      await privileged('authenticated', 'public.admin_restitch_global_videos(text,jsonb)')
    ).toBe(false);
  });
});
