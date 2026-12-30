import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyMigrationsAfter,
  createTeamTestDb,
  createUser,
  type TeamTestDb,
  without
} from './support/team-db';

/**
 * 086: the end of a re-stitched video may be a video. The end kind is saved by the owner and by a
 * member; for the picture it leaves the effective settings (and so their digest) byte for byte as
 * they were; a video end draws from the end pool's videos and Soty's shared pool; a shared video is
 * read through a ticket with a use budget.
 */
const BEFORE = '20270105200000_process_retry_takes_over_own_reservation.sql';
const OWNER = '50000000-0000-4000-8000-000000000861';
const MEMBER = '50000000-0000-4000-8000-000000000862';
const STRANGER = '50000000-0000-4000-8000-000000000863';

let db: TeamTestDb;
let team: string;
let root: string;
let ends: string;
let nested: string;
let ordinal = 0;
let digestBefore: string[];

async function material(
  name: string,
  options: { category?: string; parent?: string; size?: number; lifecycle?: string } = {}
) {
  ordinal += 1;
  const content = ordinal.toString(16).padStart(64, '0');
  const size = options.size ?? 9_000_000;
  const object = (
    await db.root<{ id: string }>(
      `insert into public.space_objects(team_id, content_id, byte_size, content_type, r2_key)
       values ($1::uuid, $2::text, $3, 'video/mp4', 't/' || ($1::uuid)::text || '/o/' || $2::text)
       returning id`,
      [team, content, size]
    )
  )[0]!.id;
  const id = (
    await db.root<{ id: string }>(
      `insert into public.team_materials
         (team_id, space_object_id, name, kind, category, mime_type, size_bytes, parent_folder_id, lifecycle, trashed_at)
       values ($1, $2, $3, 'file', $4, 'video/mp4', $5, $6, $7, case when $7 = 'trashed' then now() end)
       returning id`,
      [
        team,
        object,
        name,
        options.category ?? 'video',
        size,
        options.parent ?? root,
        options.lifecycle ?? 'active'
      ]
    )
  )[0]!.id;
  return { id, content };
}

async function folder(name: string, parent: string | null) {
  return (
    await db.root<{ id: string }>(
      `insert into public.team_materials(team_id, name, kind, parent_folder_id)
       values ($1, $2, 'folder', $3) returning id`,
      [team, name, parent]
    )
  )[0]!.id;
}

const defaults = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ operation: 'restitch', sourceMode: 'drive', ...extra });

async function effective(actor: string): Promise<Record<string, unknown>> {
  return (
    await db.root<{ v: Record<string, unknown> }>(
      'select private.effective_restitch_defaults_json($1, $2) v',
      [team, actor]
    )
  )[0]!.v;
}

async function setSources(slot: 'start' | 'end', items: unknown[], user: string | null = null) {
  await db.root('select private.replace_restitch_sources($1, $2, $3, $4::jsonb)', [
    team,
    user,
    slot,
    JSON.stringify(items)
  ]);
}

async function drawTail(actor: string, exclude: string[] = []) {
  return (
    await db.root<{
      v: { own: Array<Record<string, unknown>>; global: Array<Record<string, unknown>> };
    }>('select public.service_draw_restitch_tail_videos($1, $2, $3::uuid[]) v', [
      team,
      actor,
      exclude
    ])
  )[0]!.v;
}

const hash = (n: number) => Uint8Array.from(Buffer.from(n.toString(16).padStart(64, '0'), 'hex'));

beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: BEFORE });
  await createUser(db, { id: OWNER, email: 'owner-086@example.test' });
  await createUser(db, { id: MEMBER, email: 'member-086@example.test' });
  await createUser(db, { id: STRANGER, email: 'stranger-086@example.test' });
  await db.root('insert into public.admin_users(user_id) values ($1)', [OWNER]);
  await db.root(
    'insert into public.storage_r2_pilots(user_id, max_space_bytes) values ($1, 100000000000)',
    [OWNER]
  );
  // A space is R2 from the start: its backend cannot be changed later.
  await db.root('begin');
  team = (
    await db.root<{ id: string }>(
      `insert into public.teams(name, owner_id, storage_backend, storage_pilot)
       values ('End videos', $1, 'r2', true) returning id`,
      [OWNER]
    )
  )[0]!.id;
  await db.root(
    "insert into public.team_members(team_id, user_id, base_role) values ($1, $2, 'admin'), ($1, $3, 'editor')",
    [team, OWNER, MEMBER]
  );
  root = await folder('End videos', null);
  await db.root('update public.teams set storage_root_material_id = $2 where id = $1', [
    team,
    root
  ]);
  await db.root('commit');

  // Settings saved before 086, one for the owner and one for a member with their own.
  await db.asUser(OWNER, 'select public.set_restitch_defaults($1, $2::jsonb)', [team, defaults()]);
  await db.asUser(MEMBER, 'select public.set_member_restitch_defaults($1, $2::jsonb)', [
    team,
    defaults({ fitMode: 'contain' })
  ]);
  digestBefore = [JSON.stringify(await effective(OWNER)), JSON.stringify(await effective(MEMBER))];

  await applyMigrationsAfter(db, BEFORE);

  ends = await folder('Ends', root);
  nested = await folder('Nested', ends);
}, 240_000);

afterAll(async () => {
  await db?.close();
});

describe('the end kind', () => {
  it('leaves the effective settings of a picture end exactly as they were', async () => {
    expect([
      JSON.stringify(await effective(OWNER)),
      JSON.stringify(await effective(MEMBER))
    ]).toEqual(digestBefore);
    const row = (
      await db.asUser<{ end_kind: string }>(
        OWNER,
        'select * from public.get_restitch_defaults($1)',
        [team]
      )
    )[0]!;
    expect(row.end_kind).toBe('image');
    expect(await effective(OWNER)).not.toHaveProperty('endKind');
  });

  it('is saved by the owner and appears in the effective settings only for a video', async () => {
    await db.asUser(OWNER, 'select public.set_restitch_defaults($1, $2::jsonb)', [
      team,
      defaults({ endKind: 'video' })
    ]);
    expect((await effective(OWNER)).endKind).toBe('video');
    // An absent key is the picture again: the setter writes what the form sent.
    await db.asUser(OWNER, 'select public.set_restitch_defaults($1, $2::jsonb)', [
      team,
      defaults()
    ]);
    expect(await effective(OWNER)).not.toHaveProperty('endKind');
    await db.asUser(OWNER, 'select public.set_restitch_defaults($1, $2::jsonb)', [
      team,
      defaults({ endKind: 'image' })
    ]);
    expect(await effective(OWNER)).not.toHaveProperty('endKind');
  });

  it('is saved by a member for their own settings only', async () => {
    await db.asUser(MEMBER, 'select public.set_member_restitch_defaults($1, $2::jsonb)', [
      team,
      defaults({ endKind: 'video' })
    ]);
    expect((await effective(MEMBER)).endKind).toBe('video');
    expect(await effective(OWNER)).not.toHaveProperty('endKind');
    await db.asUser(MEMBER, 'select public.set_member_restitch_defaults($1, $2::jsonb)', [
      team,
      defaults()
    ]);
    expect(await effective(MEMBER)).not.toHaveProperty('endKind');
  });

  it('refuses any other kind', async () => {
    await expect(
      db.asUser(OWNER, 'select public.set_restitch_defaults($1, $2::jsonb)', [
        team,
        defaults({ endKind: 'audio' })
      ])
    ).rejects.toThrow(/RESTITCH_INVALID/);
    await expect(
      db.asUser(MEMBER, 'select public.set_member_restitch_defaults($1, $2::jsonb)', [
        team,
        defaults({ endKind: 'audio' })
      ])
    ).rejects.toThrow(/RESTITCH_INVALID/);
  });
});

describe('the sources of the end slot', () => {
  it('take a video in the end slot of an R2 space, never in the start slot', async () => {
    const clip = await material('clip.mp4');
    const picture = await material('picture.png', { category: 'image' });
    await setSources('end', [{ materialId: clip.id }]);
    await expect(setSources('start', [{ materialId: clip.id }])).rejects.toThrow(
      /RESTITCH_SOURCES_INVALID/
    );
    await expect(setSources('end', [{ materialId: picture.id }])).resolves.not.toThrow();
    await setSources('start', [{ materialId: picture.id }]);
    await expect(
      setSources('end', [{ materialId: (await material('notes.txt', { category: 'other' })).id }])
    ).rejects.toThrow(/RESTITCH_SOURCES_INVALID/);
    await setSources('start', []);
    await setSources('end', []);
  });
});

describe('the space’s own videos', () => {
  let pick: { a: string; b: string; nestedFile: string; loose: string };

  beforeAll(async () => {
    const a = await material('a.mp4', { parent: ends });
    const b = await material('b.MOV', { parent: ends });
    await material('._hidden.mp4', { parent: ends });
    await material('.DS_Store.mp4', { parent: ends });
    await material('not-a-video.txt', { parent: ends, category: 'other' });
    await material('gone.mp4', { parent: ends, lifecycle: 'trashed' });
    await material('empty.mp4', { parent: ends, size: 0 });
    await material('wrong-extension.avi', { parent: ends });
    const nestedFile = await material('deep.webm', { parent: nested });
    const loose = await material('loose.mkv');
    await setSources('end', [{ materialId: ends }, { materialId: loose.id }]);
    pick = { a: a.id, b: b.id, nestedFile: nestedFile.id, loose: loose.id };
  });

  it('counts the chosen files and the content of the chosen folders, hidden ones left out', async () => {
    const counted = (
      await db.asUser<{ v: { count: number; sources: Record<string, number> } }>(
        OWNER,
        "select public.restitch_pool_videos($1, 'owner') v",
        [team]
      )
    )[0]!.v;
    expect(counted.count).toBe(4);
    expect(counted.sources).toEqual({ [ends]: 3, [pick.loose]: 1 });
  });

  it('answers a stranger nothing and a member their own pool', async () => {
    await expect(
      db.asUser(STRANGER, "select public.restitch_pool_videos($1, 'owner') v", [team])
    ).rejects.toThrow(/RESTITCH_FORBIDDEN/);
    await expect(
      db.asUser(OWNER, "select public.restitch_pool_videos($1, 'team') v", [team])
    ).rejects.toThrow(/RESTITCH_INVALID/);
    const own = (
      await db.asUser<{ v: { count: number } }>(
        MEMBER,
        "select public.restitch_pool_videos($1, 'self') v",
        [team]
      )
    )[0]!.v;
    expect(own.count).toBe(0);
  });

  it('draws only the pool’s videos, in shape, never an excluded one', async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 12; i++) {
      const drawn = await drawTail(OWNER);
      expect(drawn.own.length).toBeLessThanOrEqual(6);
      for (const entry of drawn.own) {
        seen.add(entry.materialId as string);
        expect(entry.contentId).toMatch(/^[0-9a-f]{64}$/);
        expect(entry.sizeBytes).toBeGreaterThan(0);
        expect(typeof entry.name).toBe('string');
      }
    }
    expect([...seen].sort()).toEqual([pick.a, pick.b, pick.nestedFile, pick.loose].sort());
    const without = await drawTail(OWNER, [pick.a, pick.b, pick.nestedFile]);
    expect(without.own.map(entry => entry.materialId)).toEqual([pick.loose]);
    expect((await drawTail(OWNER, [pick.a, pick.b, pick.nestedFile, pick.loose])).own).toEqual([]);
  });

  it('draws a member with settings of their own from their own pool', async () => {
    await db.asUser(MEMBER, 'select public.set_member_restitch_defaults($1, $2::jsonb)', [
      team,
      defaults({ endKind: 'video' })
    ]);
    expect((await drawTail(MEMBER)).own).toEqual([]);
    const mine = await material('mine.mp4', { parent: root });
    await setSources('end', [{ materialId: mine.id }], MEMBER);
    expect((await drawTail(MEMBER)).own.map(entry => entry.materialId)).toEqual([mine.id]);
    expect((await drawTail(OWNER)).own.map(entry => entry.materialId)).not.toContain(mine.id);
    await setSources('end', [], MEMBER);
    await db.asUser(MEMBER, 'select public.set_member_restitch_defaults($1, $2::jsonb)', [
      team,
      defaults()
    ]);
  });

  it('counts a pool of videos as the end’s own pool for a video end, and draws no picture for it', async () => {
    // Pictures in the start slot only, videos in the end slot.
    const start = await material('start.png', { category: 'image' });
    await setSources('start', [{ materialId: start.id }]);
    await db.asUser(OWNER, 'select public.set_restitch_defaults($1, $2::jsonb)', [
      team,
      defaults({ endKind: 'video' })
    ]);
    const video = await effective(OWNER);
    expect(video.endEnabled).toBe(true);
    expect(video).not.toHaveProperty('automaticEndFrame');
    expect((video.builtin as { end: boolean }).end).toBe(false);

    await db.asUser(OWNER, 'select public.set_restitch_defaults($1, $2::jsonb)', [
      team,
      defaults()
    ]);
    // The picture end finds no picture of its own and the standard one stands in, as it always did.
    expect((await effective(OWNER)).builtin).toMatchObject({ end: true });
    await setSources('start', []);
  });

  it('does not refuse a draw with no picture when the end is a video', async () => {
    await setSources('start', []);
    await db.asUser(OWNER, 'select public.set_restitch_defaults($1, $2::jsonb)', [
      team,
      defaults({ endKind: 'video' })
    ]);
    const drawn = (
      await db.root<{ v: { screens: unknown[] } }>(
        'select public.service_draw_restitch_screens($1, $2) v',
        [team, OWNER]
      )
    )[0]!.v;
    expect(drawn.screens).toEqual([]);
    await db.asUser(OWNER, 'select public.set_restitch_defaults($1, $2::jsonb)', [
      team,
      defaults()
    ]);
    await db.asUser(OWNER, 'select public.set_restitch_defaults($1, $2::jsonb)', [
      team,
      defaults()
    ]);
  });
});

describe('the shared pool', () => {
  const checksum = (n: number) => n.toString(16).padStart(64, '0');
  const add = async (n: number, extra: Record<string, unknown> = {}) =>
    (
      await db.root<{ v: { id: string; objectKey: string } }>(
        'select public.admin_restitch_global_videos($1, $2::jsonb) v',
        [
          'add',
          JSON.stringify({
            durationSeconds: 600,
            width: 1280,
            height: 720,
            frameRate: 30,
            sizeBytes: 12_000_000,
            checksum: checksum(n),
            ...extra
          })
        ]
      )
    )[0]!.v;
  let one: { id: string; objectKey: string };
  let two: { id: string; objectKey: string };

  beforeAll(async () => {
    one = await add(1);
    two = await add(2);
  });

  it('keeps each video under its own key and adds the same id once', async () => {
    expect(one.objectKey).toBe(`tail/v1/${one.id}`);
    const again = await add(1, { id: one.id });
    expect(again).toEqual(one);
    await expect(add(9, { id: one.id })).rejects.toThrow(/CONFLICT/);
    await expect(add(3, { durationSeconds: 0 })).rejects.toThrow();
    await expect(add(3, { checksum: 'abc' })).rejects.toThrow();
  });

  it('draws only ready videos, never an excluded one', async () => {
    const ids = new Set<string>();
    for (let i = 0; i < 10; i++)
      for (const entry of (await drawTail(OWNER)).global) ids.add(entry.videoId as string);
    expect([...ids].sort()).toEqual([one.id, two.id].sort());
    const shaped = (await drawTail(OWNER)).global[0]!;
    expect(shaped.contentId).toMatch(/^[0-9a-f]{64}$/);
    expect(shaped.durationSeconds).toBe(600);
    expect((await drawTail(OWNER, [one.id])).global.map(entry => entry.videoId)).toEqual([two.id]);

    const retired = (
      await db.root<{ v: { state: string } }>(
        'select public.admin_restitch_global_videos($1, $2::jsonb) v',
        ['retire', JSON.stringify({ id: two.id })]
      )
    )[0]!.v;
    expect(retired.state).toBe('retired');
    for (let i = 0; i < 5; i++)
      expect((await drawTail(OWNER)).global.map(entry => entry.videoId)).toEqual([one.id]);
    // Retiring twice is still retired; an unknown id is not found.
    await db.root('select public.admin_restitch_global_videos($1, $2::jsonb)', [
      'retire',
      JSON.stringify({ id: two.id })
    ]);
    await expect(
      db.root('select public.admin_restitch_global_videos($1, $2::jsonb)', [
        'retire',
        JSON.stringify({ id: '50000000-0000-4000-8000-0000000008ff' })
      ])
    ).rejects.toThrow(/NOT_FOUND/);
  });

  it('lists every video with its counters', async () => {
    const list = (
      await db.root<{ v: Array<Record<string, unknown>> }>(
        "select public.admin_restitch_global_videos('list', '{}'::jsonb) v"
      )
    )[0]!.v;
    expect(list.map(entry => entry.state).sort()).toEqual(['ready', 'retired']);
    expect(list[0]).toMatchObject({ issuedCount: 0, liveTickets: 0 });
  });

  it('hands a ticket out for N reads and then refuses it', async () => {
    const issue = (n: number, video = one.id, minutes = 60, uses = 3) =>
      db.root('select public.service_issue_restitch_tail_ticket($1, $2, $3, $4, $5, $6, $7)', [
        OWNER,
        team,
        video,
        hash(n),
        new Date(Date.now() + minutes * 60_000).toISOString(),
        uses,
        33_554_432
      ]);
    const take = async (n: number) =>
      (
        await db.root<{ v: Record<string, unknown> }>(
          'select public.service_take_restitch_tail_ticket($1) v',
          [hash(n)]
        )
      )[0]!.v;
    await issue(101);
    for (let i = 0; i < 3; i++)
      expect(await take(101)).toMatchObject({
        objectKey: one.objectKey,
        sizeBytes: 12_000_000,
        maxRangeBytes: 33_554_432,
        videoId: one.id,
        contentId: '0'.repeat(63) + '1'
      });
    await expect(take(101)).rejects.toThrow(/EXPIRED/);
    await expect(take(404)).rejects.toThrow(/NOT_FOUND/);

    // A ticket whose time has passed.
    await issue(102);
    await db.root(
      "update private.restitch_tail_tickets set expires_at = clock_timestamp() - interval '1 minute' where token_hash = $1",
      [hash(102)]
    );
    await expect(take(102)).rejects.toThrow(/EXPIRED/);

    // A retired video is neither handed out nor read.
    await issue(103);
    await expect(issue(104, two.id)).rejects.toThrow(/NOT_FOUND/);
    await expect(take(103)).resolves.toBeTruthy();
    await db.root(
      "select public.admin_restitch_global_videos('retire', jsonb_build_object('id', $1::text))",
      [one.id]
    );
    await expect(take(103)).rejects.toThrow(/NOT_FOUND/);

    const counted = (
      await db.root<{ issued_count: string }>(
        'select issued_count from private.restitch_global_videos where id = $1',
        [one.id]
      )
    )[0]!;
    // Three tickets were issued; the one for a retired video was refused and counted for nobody.
    expect(Number(counted.issued_count)).toBe(3);
  });

  it('sweeps tickets spent a day ago when the next one is issued', async () => {
    await db.root(
      "update private.restitch_global_videos set state = 'ready', retired_at = null where id = $1",
      [one.id]
    );
    await db.root(
      "update private.restitch_tail_tickets set expires_at = clock_timestamp() - interval '2 days'"
    );
    await db.root(
      'select public.service_issue_restitch_tail_ticket($1, null, $2, $3, $4, 1, 1024)',
      [OWNER, one.id, hash(200), new Date(Date.now() + 60_000).toISOString()]
    );
    const left = await db.root<{ n: string }>(
      'select count(*) n from private.restitch_tail_tickets'
    );
    expect(Number(left[0]!.n)).toBe(1);
  });
});

describe('who may call what', () => {
  const privileged = async (role: string, signature: string) =>
    (
      await db.root<{ ok: boolean }>('select has_function_privilege($1, $2::regprocedure, $3) ok', [
        role,
        signature,
        'execute'
      ])
    )[0]!.ok;

  it('keeps the service functions to the service role', async () => {
    for (const signature of [
      'public.service_draw_restitch_tail_videos(uuid,uuid,uuid[])',
      'public.service_issue_restitch_tail_ticket(uuid,uuid,uuid,bytea,timestamptz,integer,integer)',
      'public.service_take_restitch_tail_ticket(bytea)',
      'public.admin_restitch_global_videos(text,jsonb)'
    ]) {
      expect(await privileged('service_role', signature)).toBe(true);
      expect(await privileged('authenticated', signature)).toBe(false);
      expect(await privileged('anon', signature)).toBe(false);
    }
  });

  it('gives members the count and nothing else', async () => {
    expect(await privileged('authenticated', 'public.restitch_pool_videos(uuid,text)')).toBe(true);
    expect(await privileged('anon', 'public.restitch_pool_videos(uuid,text)')).toBe(false);
    expect(await privileged('authenticated', 'private.restitch_pool_videos_r2(uuid,uuid)')).toBe(
      false
    );
  });

  it('shows the private tables to nobody but the owner of the database', async () => {
    for (const table of ['private.restitch_global_videos', 'private.restitch_tail_tickets']) {
      for (const role of ['anon', 'authenticated', 'service_role']) {
        const granted = (
          await db.root<{ ok: boolean }>("select has_table_privilege($1, $2, 'select') ok", [
            role,
            table
          ])
        )[0]!.ok;
        expect(granted).toBe(false);
      }
      const rls = (
        await db.root<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
          'select relrowsecurity, relforcerowsecurity from pg_class where oid = $1::regclass',
          [table]
        )
      )[0]!;
      expect(rls).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    }
  });
});

describe('applying the migrations twice', () => {
  it('changes nothing', async () => {
    const before = JSON.stringify(await effective(OWNER));
    // The levels of a re-stitch were laid on the same body later, and come off first.
    await without(db, '20270424120000_team_restitch_pools.sql', () =>
      applyMigrationsAfter(db, '20270108000000', '20270108120000')
    );
    expect(JSON.stringify(await effective(OWNER))).toBe(before);
    const row = (
      await db.root<{ n: string }>('select count(*) n from private.restitch_global_videos')
    )[0]!;
    expect(Number(row.n)).toBe(2);
  });
});
