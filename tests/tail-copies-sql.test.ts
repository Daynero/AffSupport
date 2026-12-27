import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * 19.12 (20270119800000): ready copies of the shared tail videos. The administrator's agent makes
 * them through `admin_restitch_tail_copies`; a shared candidate carries its ready copies; the
 * video's ticket reads them; demand comes with the same ticket. Copies made on demand share a
 * ceiling and the least recently taken go first; base copies never.
 */
const ADMIN = '50000000-0000-4000-8000-000000000981';
const ANNA = '50000000-0000-4000-8000-000000000982';
const BOHDAN = '50000000-0000-4000-8000-000000000983';
const VIDEO = '08600000-0000-4000-8000-000000000981';
const OTHER = '08600000-0000-4000-8000-000000000982';
const SHAPE = '1080x1080@60/1:8:cover:r4';
const RARE = '1080x1920@30/1:8:cover:r4';
const copyId = (n: number) => `0c000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const sha = (n: number) => n.toString(16).padStart(64, 'a');
const hash = (n: number) => Uint8Array.from(Buffer.from(n.toString(16).padStart(64, '0'), 'hex'));

let db: TeamTestDb;

const copies = async (action: string, payload: Record<string, unknown>) =>
  (
    await db.root<{ v: Record<string, unknown> }>(
      'select public.admin_restitch_tail_copies($1, $2::jsonb) v',
      [action, JSON.stringify(payload)]
    )
  )[0]!.v;

async function make(
  n: number,
  shapeKey: string,
  extra: { video?: string; kind?: 'base' | 'demand'; sizeBytes?: number } = {}
) {
  const begun = await copies('begin', {
    id: copyId(n),
    videoId: extra.video ?? VIDEO,
    shapeKey,
    kind: extra.kind ?? 'base',
    coverMs: 600_000,
    frames: 36_000,
    sizeBytes: extra.sizeBytes ?? 20_000_000,
    sha256: sha(n),
    madeBy: ADMIN
  });
  await copies('ready', { id: copyId(n) });
  return begun;
}

const state = async (n: number) =>
  (
    await db.root<{ state: string; retire_reason: string | null }>(
      'select state, retire_reason from private.restitch_tail_copies where id = $1',
      [copyId(n)]
    )
  )[0];

async function addVideo(id: string, n: number) {
  await db.root("select public.admin_restitch_global_videos('add', $1::jsonb)", [
    JSON.stringify({
      id,
      durationSeconds: 3600,
      width: 1080,
      height: 1920,
      frameRate: 30,
      sizeBytes: 450_000_000,
      checksum: n.toString(16).padStart(64, '0')
    })
  ]);
}

const issue = (n: number, actor: string, uses = 5, minutes = 60) =>
  db.root('select public.service_issue_restitch_tail_ticket($1, null, $2, $3, $4, $5, $6)', [
    actor,
    VIDEO,
    hash(n),
    new Date(Date.now() + minutes * 60_000).toISOString(),
    uses,
    16_777_216
  ]);

beforeAll(async () => {
  db = await createTeamTestDb();
  for (const [id, email] of [
    [ADMIN, 'copies-admin@example.test'],
    [ANNA, 'copies-anna@example.test'],
    [BOHDAN, 'copies-bohdan@example.test']
  ] as const)
    await createUser(db, { id, email });
  await db.root('insert into public.admin_users(user_id) values ($1)', [ADMIN]);
  await addVideo(VIDEO, 1);
  await addVideo(OTHER, 2);
}, 180_000);
afterAll(async () => {
  await db?.close();
});

describe('ready copies of the shared tail videos', () => {
  it('a shared candidate carries its ready copies, not the ones still uploading', async () => {
    await make(1, SHAPE);
    await copies('begin', {
      id: copyId(2),
      videoId: VIDEO,
      shapeKey: '720x720@30/1:8:cover:r4',
      kind: 'base',
      coverMs: 600_000,
      frames: 18_000,
      sizeBytes: 9_000_000,
      sha256: sha(2)
    });
    const drawn = (
      await db.root<{ v: { copies: unknown[] } }>(
        'select private.restitch_tail_copies_json($1) v',
        [VIDEO]
      )
    )[0]!.v as unknown as Array<Record<string, unknown>>;
    expect(drawn).toEqual([
      {
        id: copyId(1),
        shapeKey: SHAPE,
        coverMs: 600_000,
        frames: 36_000,
        sizeBytes: 20_000_000,
        sha256: sha(1)
      }
    ]);
  });

  it('keeps one live copy of a shape: a second begin is a conflict', async () => {
    await expect(make(3, SHAPE)).rejects.toThrow(/CONFLICT/u);
  });

  it('lets the administrator who began an upload begin it again, but nobody else', async () => {
    const begin = (n: number, madeBy: string) =>
      copies('begin', {
        id: copyId(n),
        videoId: OTHER,
        shapeKey: '1440x1440@30/1:8:cover:r4',
        kind: 'base',
        coverMs: 600_000,
        frames: 18_000,
        sizeBytes: 9_000_000,
        sha256: sha(n),
        madeBy
      });
    await begin(5, ADMIN);
    await expect(begin(6, ANNA)).rejects.toThrow(/CONFLICT/u);
    await begin(7, ADMIN);
    expect(await state(5)).toEqual({ state: 'retired', retire_reason: 'abandoned' });
    expect((await state(7))!.state).toBe('uploading');
    await copies('abort', { id: copyId(7) });
  });

  it('refuses a malformed shape or a kind it does not know', async () => {
    await expect(
      copies('begin', {
        id: copyId(4),
        videoId: OTHER,
        shapeKey: '1080x1080@60',
        kind: 'base',
        coverMs: 1,
        frames: 1,
        sizeBytes: 1,
        sha256: sha(4)
      })
    ).rejects.toThrow(/INVALID_INPUT/u);
    await expect(make(4, SHAPE, { video: OTHER, kind: 'pinned' as never })).rejects.toThrow(
      /INVALID_INPUT/u
    );
  });

  it('reads a copy with the video ticket and counts the take only once', async () => {
    await issue(11, ANNA);
    const take = (count: boolean) =>
      db.root<{ v: Record<string, unknown> }>(
        'select public.service_take_restitch_tail_copy_ticket($1, $2, $3) v',
        [hash(11), copyId(1), count]
      );
    expect((await take(true))[0]!.v).toMatchObject({
      objectKey: `tail/c1/${VIDEO}/${copyId(1)}`,
      sizeBytes: 20_000_000,
      copyId: copyId(1),
      contentId: sha(1)
    });
    await take(false);
    const row = (
      await db.root<{ taken_count: number }>(
        'select taken_count from private.restitch_tail_copies where id = $1',
        [copyId(1)]
      )
    )[0]!;
    expect(row.taken_count).toBe(1);
    // A copy of another video, or one not ready, is not this ticket's.
    await expect(
      db.root('select public.service_take_restitch_tail_copy_ticket($1, $2, false)', [
        hash(11),
        copyId(2)
      ])
    ).rejects.toThrow(/NOT_FOUND/u);
  });

  it('records demand once a person, shape and hour, and the list counts people and reports', async () => {
    await issue(21, ANNA);
    await issue(22, BOHDAN);
    const report = (n: number, shape = RARE) =>
      db.root<{ v: { recorded: boolean } }>(
        'select public.service_report_tail_copy_demand($1, $2) v',
        [hash(n), shape]
      );
    expect((await report(21))[0]!.v).toEqual({ recorded: true });
    expect((await report(21))[0]!.v).toEqual({ recorded: false });
    await report(22);
    await expect(report(21, 'nonsense')).rejects.toThrow(/INVALID_INPUT/u);
    await expect(report(404)).rejects.toThrow(/NOT_FOUND/u);
    const list = await copies('list', {});
    expect(list.demand).toEqual([
      expect.objectContaining({ shapeKey: RARE, people: 2, reports: 2 })
    ]);
    expect(list.ceilingBytes).toBe(20_000_000_000);
  });

  it('evicts the least recently taken copies made on demand, never a base copy', async () => {
    // Two demand copies that fill the ceiling between them.
    await make(31, '810x1080@60/1:8:cover:r4', { kind: 'demand', sizeBytes: 9_000_000_000 });
    await make(32, '1440x2560@30/1:8:cover:r4', { kind: 'demand', sizeBytes: 9_000_000_000 });
    // 32 was made an hour ago and never taken; 31 was made earlier still, but taken just now.
    await db.root(
      "update private.restitch_tail_copies set ready_at = clock_timestamp() - interval '2 hours', last_taken_at = clock_timestamp() where id = $1",
      [copyId(31)]
    );
    await db.root(
      "update private.restitch_tail_copies set ready_at = clock_timestamp() - interval '1 hour' where id = $1",
      [copyId(32)]
    );
    const begun = await make(33, RARE, { kind: 'demand', sizeBytes: 5_000_000_000 });
    expect(await state(32)).toEqual({ state: 'retired', retire_reason: 'evicted' });
    expect((await state(31))!.state).toBe('ready');
    expect((await state(1))!.state).toBe('ready');
    expect(begun.delete).toEqual(expect.arrayContaining([`tail/c1/${VIDEO}/${copyId(32)}`]));
    // Nothing fits a copy larger than the ceiling itself.
    await expect(
      make(34, '608x1080@30/1:8:cover:r4', { kind: 'demand', sizeBytes: 21_000_000_000 })
    ).rejects.toThrow(/TOO_LARGE/u);
  });

  it('a retired video takes its copies with it, and the page sees copies and demand', async () => {
    const page = (action: string, payload: Record<string, unknown> = {}) =>
      db.asUser<{ v: Record<string, unknown> }>(
        ADMIN,
        'select public.admin_tail_pool($1, $2::jsonb) v',
        [action, JSON.stringify(payload)]
      );
    const view = (await page('copies'))[0]!.v as {
      copies: Array<{ id: string }>;
      demand: unknown[];
    };
    expect(view.copies.map(copy => copy.id)).toContain(copyId(1));
    expect(view.demand).toHaveLength(1);
    await page('retire', { id: VIDEO });
    expect(await state(1)).toEqual({ state: 'retired', retire_reason: 'video_retired' });
    await expect(
      db.asUser(ANNA, "select public.admin_tail_pool('copies', '{}'::jsonb)")
    ).rejects.toThrow(/PERMISSION_DENIED/u);
  });

  it('keeps the copies and demand functions to the service role', async () => {
    const privileged = async (role: string, signature: string) =>
      (
        await db.root<{ ok: boolean }>(
          'select has_function_privilege($1, $2::regprocedure, $3) ok',
          [role, signature, 'execute']
        )
      )[0]!.ok;
    for (const signature of [
      'public.admin_restitch_tail_copies(text,jsonb)',
      'public.service_report_tail_copy_demand(bytea,text)',
      'public.service_take_restitch_tail_copy_ticket(bytea,uuid,boolean)'
    ]) {
      expect(await privileged('service_role', signature)).toBe(true);
      expect(await privileged('authenticated', signature)).toBe(false);
      expect(await privileged('anon', signature)).toBe(false);
    }
    expect(await privileged('authenticated', 'private.restitch_tail_copies_json(uuid)')).toBe(
      false
    );
  });

  it('retires copies of an older recipe when one of a newer recipe begins', async () => {
    await make(41, '720x720@30/1:8:cover:r3', { video: OTHER });
    await make(42, '720x720@30/1:8:cover:r5', { video: OTHER });
    expect(await state(41)).toEqual({ state: 'retired', retire_reason: 'old_recipe' });
  });
});
