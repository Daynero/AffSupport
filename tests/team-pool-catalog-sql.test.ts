import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createTeamTestDb, type TeamTestDb } from './support/team-db';
import { GB, pool, type Team } from './support/team-pool';

/**
 * 20270331120000: a catalog that will not fit a person's share is told before it starts, with what
 * is already started counted; and the pool as the analytics CLI reads it.
 */
let db: TeamTestDb;
let p: ReturnType<typeof pool>;

beforeAll(async () => {
  db = await createTeamTestDb();
  p = pool(db);
}, 240_000);
beforeEach(async () => {
  await p.openPaying();
});
afterAll(async () => {
  await db?.close();
});

const uuid = () => p.one<string>('select gen_random_uuid()::text as r');
interface Asked {
  restitchEnabled?: boolean;
  videoVariationCount?: number;
  creatives?: { materialId: string; copies: number }[];
}
const request = (t: Team, video: string, asked: Asked) => ({
  teamId: t.id,
  videoMaterialId: video,
  productCount: 3,
  catalogVideoProtocolVersion: 1,
  ...asked
});
const restitched = (videoVariationCount: number): Asked => ({
  restitchEnabled: true,
  videoVariationCount
});

/** Whoever makes the catalogs: a creation goes on only in the hands that hold it. */
const WORKER = '97000000-0000-4000-9000-000000000001';
/** Starts a catalog, as the edge does; answers its creation's id. */
async function start(t: Team, who: string, video: string, asked: Asked, key = `key-${p.hex()}`) {
  const made = await p.one<{ id: string }>(
    'select public.service_begin_catalog_intent($1, $2, $3, $4, $5::jsonb, $6) as r',
    [t.id, video, who, key, JSON.stringify(request(t, video, asked)), WORKER]
  );
  return made.id;
}
async function batch(t: Team, who: string, key: string, rows: [string, Asked][]) {
  return p.one<{ rows: unknown[] }>(
    'select public.service_admit_quick_catalogs($1, $2, $3, $4::jsonb) as r',
    [t.id, who, key, JSON.stringify(rows.map(([video, asked]) => request(t, video, asked)))]
  );
}
/** The numbers of a refusal, in gigabytes; anything else that happens fails the test. */
async function refusal(work: Promise<unknown>) {
  const error = await work.then(
    () => null,
    (cause: unknown) => cause as { message: string; detail?: string }
  );
  expect(error?.message).toBe('STORAGE_QUOTA_EXCEEDED');
  const { needBytes, freeBytes, share } = JSON.parse(error!.detail!) as Record<string, string>;
  return { need: Number(needBytes) / GB, free: Number(freeBytes) / GB, share };
}
const settle = (intent: string, state: string) =>
  db.root('update private.catalog_generation_intents set state = $2 where id = $1', [
    intent,
    state
  ]);
const count = (table: string, t: Team) =>
  p.one<number>(`select count(*)::int as r from private.${table} where team_id = $1`, [t.id]);

it('refuses a catalog whose videos and copies will not fit the share, and writes nothing', async () => {
  const t = await p.team(2);
  await p.member(t, 'buyer');
  const video = await p.store(t, t.owner, 4);
  expect(await p.room(t, t.owner)).toBe(26);

  expect(await refusal(start(t, t.owner, video, restitched(4)))).toEqual({
    need: 32,
    free: 26,
    share: true
  });
  expect(await count('catalog_generation_intents', t)).toBe(0);
  await start(t, t.owner, video, restitched(3));
  expect(await count('catalog_generation_intents', t)).toBe(1);
});

it('counts what is already started, until it is made or canceled', async () => {
  const t = await p.team(2);
  await p.member(t, 'buyer');
  const video = await p.store(t, t.owner, 4);
  const key = `key-${p.hex()}`;
  const first = await start(t, t.owner, video, restitched(3), key);
  expect((await refusal(start(t, t.owner, video, restitched(1)))).free).toBe(2);
  // The same creation goes on: it is not asked again, though its own videos fill the share.
  expect(await start(t, t.owner, video, restitched(3), key)).toBe(first);

  await settle(first, 'canceled');
  const second = await start(t, t.owner, video, restitched(3));
  // A creation nobody has touched for a day holds nothing.
  await db.root(
    "update private.catalog_generation_intents set updated_at = now() - interval '25 hours' where id = $1",
    [second]
  );
  await start(t, t.owner, video, restitched(3));
});

it('counts a variation that is made by its file and by the copy still to come', async () => {
  const t = await p.team(2);
  await p.member(t, 'buyer');
  const video = await p.store(t, t.owner, 4);
  const intent = await start(t, t.owner, video, restitched(3));
  const promised = async () =>
    Number(
      await p.one<string>('select private.catalog_promised($1, $2, true)::text as r', [
        t.id,
        t.owner
      ])
    ) / GB;
  const set = await uuid();
  await p.one(
    `select public.service_admit_space_catalog_variants($1, $2, $3, $4, $5,
       array[gen_random_uuid(), gen_random_uuid(), gen_random_uuid()], '{}', $6) as r`,
    [t.id, t.owner, intent, set, video, p.hex()]
  );
  expect(await promised()).toBe(24);
  // The upload of one holds its file already: what is left to promise is its public copy.
  const operation = await p.one<string>(
    `insert into public.team_operations (team_id, actor_id, kind, state, source_material_id, idempotency_key, request_nonce)
     values ($1, $2, 'process', 'running', $3, $4, $4) returning id::text as r`,
    [t.id, t.owner, video, p.hex()]
  );
  await db.root(
    'update private.space_catalog_variants set operation_id = $2 where set_id = $1 and ordinal = 2',
    [set, operation]
  );
  const upload = await p.admit(t, t.owner, 4, p.hex(), {
    ingress: 'agent_output',
    idempotencyKey: `process_output_${operation}`
  });
  expect(upload.kind).toBe('session');
  expect(await promised()).toBe(20);
  await db.root(
    `update public.space_storage_reservations set state = 'released', settled_at = now() where team_id = $1`,
    [t.id]
  );
  expect(await promised()).toBe(24);
  // The first is ready: its file is in the ledger now, its public copy is not.
  const made = await p.store(t, t.owner, 5);
  await db.root(
    'update private.space_catalog_variants set output_material_id = $2 where set_id = $1 and ordinal = 0',
    [set, made]
  );
  expect(await promised()).toBe(5 + 16);
  // One that failed for good will take nothing.
  await db.root(
    'update private.space_catalog_variants set attempt = 3 where set_id = $1 and ordinal = 1',
    [set]
  );
  expect(await promised()).toBe(5 + 8);
});

it('a launch that is canceled lets its place go at once', async () => {
  const t = await p.team(2);
  await p.member(t, 'buyer');
  const video = await p.store(t, t.owner, 4);
  const launch = await p.one<string>(
    'insert into public.team_launches (team_id, created_by) values ($1, $2) returning id as r',
    [t.id, t.owner]
  );
  const revision = await p.one<string>(
    `insert into public.team_launch_revisions (team_id, launch_id, revision_no, result_kind, config,
       sources, original_url, generated_url, sub_values, created_by)
     values ($1, $2, 1, 'generated', '{}', '{}', 'https://offer.test/', 'https://offer.test/', '{}', $3)
     returning id as r`,
    [t.id, launch, t.owner]
  );
  const generation = await p.one<string>(
    `insert into public.team_launch_generations (team_id, launch_id, revision_id, actor_id, request_key,
       request_digest, input_version)
     values ($1, $2, $3, $4, $5, 'digest', 'v1') returning id as r`,
    [t.id, launch, revision, t.owner, `key-${p.hex()}`]
  );
  await start(t, t.owner, video, restitched(3), `launch:${generation}:catalog`);
  expect((await refusal(start(t, t.owner, video, restitched(3)))).free).toBe(2);
  await db.root(
    "update public.team_launch_generations set state = 'cancel_requested' where id = $1",
    [generation]
  );
  await start(t, t.owner, video, restitched(3));
});

it('a video deleted for good and brought again is counted once', async () => {
  const t = await p.team(2);
  await p.member(t, 'buyer');
  const content = p.hex();
  const gone = await p.store(t, t.owner, 4, content);
  await p.trash(t, gone);
  await p.empty(t, gone);
  await db.root(
    "update public.space_objects set state = 'purged', purged_at = now() where team_id = $1 and content_id = $2",
    [t.id, content]
  );
  const video = await p.store(t, t.owner, 4, content);
  const intent = await start(t, t.owner, video, restitched(1));
  await p.one(
    `select public.service_admit_space_catalog_variants($1, $2, $3, gen_random_uuid(), $4,
       array[gen_random_uuid()], '{}', $5) as r`,
    [t.id, t.owner, intent, video, p.hex()]
  );
  expect(
    await p.one<number>(
      'select count(*)::int as r from public.space_objects where team_id = $1 and content_id = $2',
      [t.id, content]
    )
  ).toBe(2);
  expect(
    Number(
      await p.one<string>('select private.catalog_promised($1, $2, true)::text as r', [
        t.id,
        t.owner
      ])
    ) / GB
  ).toBe(8);
});

it('a video used as it is needs one public copy, and none when the space has it', async () => {
  const t = await p.team(2);
  await p.member(t, 'buyer');
  const video = await p.store(t, t.owner, 16);
  expect(await refusal(start(t, t.owner, video, {}))).toEqual({ need: 16, free: 14, share: true });
  await db.root(
    "update private.catalog_video_r2_config set enabled = true, public_origin = 'https://videos.test', policy_confirmed_at = clock_timestamp()"
  );
  await p.store(t, t.owner, 9);
  const small = await p.store(t, t.owner, 2);
  expect(await p.copy(t, await p.catalog(t, t.owner, small))).toBeTruthy();
  expect(await p.room(t, t.owner)).toBe(1);
  await start(t, t.owner, small, {});
});

it('divides the variations of several videos by their copies', async () => {
  const t = await p.team(2);
  await p.member(t, 'buyer');
  const big = await p.store(t, t.owner, 6);
  const small = await p.store(t, t.owner, 2);
  const needs = (asked: Asked) =>
    p
      .one<string>('select private.catalog_needs($1, $2::jsonb)::text as r', [
        t.id,
        JSON.stringify(request(t, big, asked))
      ])
      .then(bytes => Number(bytes) / GB);
  const creatives = [
    { materialId: big, copies: 1 },
    { materialId: small, copies: 3 }
  ];
  expect(await needs({ creatives, ...restitched(4) })).toBe(2 * (6 + 3 * 2));
  // One video given twice is one copy.
  expect(await needs({ creatives: [...creatives, { materialId: small, copies: 1 }] })).toBe(8);
  expect(await needs({ creatives: [{ materialId: await uuid(), copies: 1 }] })).toBe(0);
});

it('asks for all of a quick batch at once, and each row again of what is left before it', async () => {
  const t = await p.team(2);
  await p.member(t, 'buyer');
  const video = await p.store(t, t.owner, 4);
  const row: [string, Asked] = [video, restitched(1)];
  expect(await refusal(batch(t, t.owner, await uuid(), [row, row, row, row]))).toEqual({
    need: 32,
    free: 26,
    share: true
  });
  expect(await count('quick_catalog_attempts', t)).toBe(0);
  expect(await count('quick_catalog_rows', t)).toBe(0);

  const key = await uuid();
  await batch(t, t.owner, key, [row, row, row]);
  expect((await batch(t, t.owner, key, [row, row, row])).rows).toHaveLength(3);
  // Rows that wait are promised to whoever adds another batch.
  expect((await refusal(batch(t, t.owner, await uuid(), [row]))).free).toBe(2);

  const keys = await db.root<{ key: string }>(
    `select 'product-catalog:' || child_key as key from private.quick_catalog_rows
      where team_id = $1 order by ordinal`,
    [t.id]
  );
  await start(t, t.owner, video, row[1], keys[0]!.key);
  await start(t, t.owner, video, row[1], keys[1]!.key);
  // Somebody filled the share meanwhile: only the row that does not fit fails.
  await p.store(t, t.owner, 4);
  expect((await refusal(start(t, t.owner, video, row[1], keys[2]!.key))).free).toBe(6);
});

it('a helper starts at the cost of their buyer, and another buyer does not notice', async () => {
  const t = await p.team(2, 1);
  const buyer = await p.member(t, 'buyer');
  const helper = await p.member(t, 'helper', t.owner);
  const video = await p.store(t, t.owner, 4);
  const room = (await p.room(t, t.owner))!;
  await start(t, helper, video, restitched(3));
  expect((await refusal(start(t, t.owner, video, restitched(1)))).free).toBe(room - 24);
  await start(t, buyer, video, restitched(3));
});

it('leaves no room that the space itself does not have', async () => {
  const t = await p.team(2);
  await p.member(t, 'buyer');
  const video = await p.store(t, t.owner, 4);
  // Bytes on their way that are nobody's: there is less to divide.
  await db.root(
    `insert into public.space_storage_reservations (team_id, operation_id, bytes, purpose, expires_at)
     values ($1, gen_random_uuid(), $2, 'catalog_video', now() + interval '1 day')`,
    [t.id, 50 * GB]
  );
  const room = (await p.room(t, t.owner))!;
  expect(room).toBeLessThanOrEqual(6);
  expect((await refusal(start(t, t.owner, video, restitched(1)))).free).toBe(room);
});

it('asks nobody where no share holds: a plan of one person, and paying closed', async () => {
  const alone = await p.solo();
  const clip = await p.store(alone, alone.owner, 4);
  await start(alone, alone.owner, clip, restitched(100));
  await batch(alone, alone.owner, await uuid(), [[clip, restitched(100)]]);

  const t = await p.team(2);
  await p.member(t, 'buyer');
  const video = await p.store(t, t.owner, 4);
  await db.root('update private.billing_settings set enabled = false');
  await start(t, t.owner, video, restitched(100));
});

it('shows the pool to the CLI by ids and numbers, and to nobody else', async () => {
  const t = await p.team(2);
  const buyer = await p.member(t, 'buyer');
  const video = await p.store(t, t.owner, 4);
  await start(t, t.owner, video, restitched(3));
  const read = async () =>
    (
      await db.root<{ pool: Record<string, unknown> }>(
        'select pool from public.analytics_team_pools where team_id = $1',
        [t.id]
      )
    )[0]!.pool;
  const seen = await read();
  expect(seen).toMatchObject({ paying_open: true, pool: true, asks: [], manager_named: false });
  const shares = seen.shares as Record<string, unknown>[];
  expect(shares.map(share => share.buyer_id).sort()).toEqual([t.owner, buyer].sort());
  expect(shares.find(share => share.buyer_id === t.owner)).toMatchObject({
    share_gb: 30,
    used_bytes: String(4 * GB),
    room_bytes: String(26 * GB),
    promised_bytes: String(24 * GB)
  });
  expect(JSON.stringify(seen)).not.toMatch(/@|\.mp4/u);
  for (const role of ['anon', 'authenticated', 'service_role'])
    expect(
      await p.one("select has_table_privilege($1, 'public.analytics_team_pools', 'select') as r", [
        role
      ]),
      role
    ).toBe(false);

  await db.root('update private.billing_settings set enabled = false');
  expect(await read()).toMatchObject({ paying_open: false, pool: false, shares: [] });
});
