import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * 20270406100000 on the real migration chain: a paid translation of a transcript whose run died is
 * refunded without anybody opening the video, also when the video, the space or the account was
 * deleted meanwhile; what was delivered, is still running or belongs to another feature is left alone.
 */

const BUYER = '06400000-0000-4000-8000-00000000d001';
const LEAVER = '06400000-0000-4000-8000-00000000d002';
const PRICE = 7;

let db: TeamTestDb;
let team: string;
let made = 0;

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: BUYER, email: 'buyer-refund@example.test' });
  await createUser(db, { id: LEAVER, email: 'leaver-refund@example.test' });
  await db.root('insert into public.admin_users(user_id) values ($1)', [BUYER]);
  team = await space('Refund');
  await db.root(
    `update private.ai_settings
     set base_daily_grant = 100, no_plan_daily_grant = 100, price_version = 'v1'`
  );
  await db.root(
    `insert into private.ai_budget_months (month, limit_usd)
     values (private.ai_month_of(private.kyiv_today()), 100)
     on conflict (month) do update set limit_usd = 100`
  );
}, 240_000);
afterAll(async () => db?.close());
beforeEach(async () => {
  await db.root(`delete from private.ai_credit_ledger`);
  await db.root(`delete from private.ai_month_holds`);
  await db.root(`delete from private.transcript_translations`);
});

async function space(name: string): Promise<string> {
  const rows = await db.asUser<{ id: string }>(BUYER, 'select id from public.create_team($1)', [
    name
  ]);
  return rows[0]!.id;
}

async function video(owner = team): Promise<string> {
  made += 1;
  await db.root('set session_replication_role = replica');
  try {
    const rows = await db.root<{ id: string }>(
      `insert into public.team_materials(team_id, connection_id, drive_file_id, name, kind, mime_type)
       values ($1, gen_random_uuid(), $2, $2, 'file', 'video/mp4') returning id`,
      [owner, `refund-${made}`]
    );
    return rows[0]!.id;
  } finally {
    await db.root('set session_replication_role = origin');
  }
}

/** Charges for a translation and leaves it running, as an edge function that died would. */
async function begin(of: { video: string; team?: string } | { owner: string }): Promise<string> {
  made += 1;
  const mine = 'owner' in of;
  const rows = await db.root<{ value: { id: string } }>(
    `select public.service_transcript_translation_begin_credits(
       $1, $2::uuid, $3::uuid, $4::uuid, $5, $6, 'tr', 'uk', 2, 1000, $7::uuid, ${PRICE}, 'v1', 0.02) as value`,
    [
      mine ? 'personal' : 'team_video',
      mine ? null : (of.team ?? team),
      mine ? null : of.video,
      mine ? of.owner : null,
      mine ? `doc-${made}` : null,
      `v1:${made.toString(16).padStart(64, '0')}`,
      mine ? of.owner : BUYER
    ]
  );
  return rows[0]!.value.id;
}

const finish = (id: string) =>
  db.root(
    `select public.service_transcript_translation_complete($1, array['один','два'], 'claude-haiku-5-5')`,
    [id]
  );

/** Moves everything charged so far this many minutes into the past. */
async function pass(minutes: number): Promise<void> {
  for (const table of ['transcript_translations', 'ai_month_holds'])
    await db.root(
      `update private.${table} set created_at = created_at - make_interval(mins => $1)`,
      [minutes]
    );
}

async function sweep(): Promise<number> {
  const rows = await db.root<{ n: number }>(
    'select private.refund_stale_transcript_translations() as n'
  );
  return rows[0]!.n;
}

async function spent(user = BUYER): Promise<number> {
  const rows = await db.root<{ n: number }>(
    'select private.ai_credits_spent($1, private.kyiv_today())::int as n',
    [user]
  );
  return rows[0]!.n;
}

async function openHolds(): Promise<number> {
  const rows = await db.root<{ n: number }>(
    `select count(*)::int as n from private.ai_month_holds where state = 'held'`
  );
  return rows[0]!.n;
}

it('gives back what a run that died took, though nobody opened the video again', async () => {
  const id = await begin({ video: await video() });
  expect(await spent()).toBe(PRICE);
  await pass(6);
  expect(await sweep()).toBe(1);
  expect(await spent()).toBe(0);
  expect(await openHolds()).toBe(0);
  expect(
    await db.root(
      'select status, failure_code from private.transcript_translations where id = $1',
      [id]
    )
  ).toEqual([{ status: 'failed', failure_code: 'TRANSLATION_TIMEOUT' }]);
  expect(await sweep()).toBe(0);
  expect(await spent()).toBe(0);
});

it('leaves alone what may still arrive and what has arrived', async () => {
  const kept = await video();
  const done = await begin({ video: kept });
  await finish(done);
  await pass(6);
  await begin({ video: kept });
  expect(await sweep()).toBe(0);
  expect(await spent()).toBe(2 * PRICE);
});

it('gives back what was paid for a video deleted while it was translated, once', async () => {
  const gone = await video();
  const id = await begin({ video: gone });
  await db.root('delete from public.team_materials where id = $1', [gone]);
  expect(
    await db.root('select 1 from private.transcript_translations where id = $1', [id])
  ).toEqual([]);
  // The function may still be at work: it is given its five minutes, and finds no row to finish.
  expect(await sweep()).toBe(0);
  await finish(id);
  await pass(6);
  expect(await sweep()).toBe(1);
  expect(await spent()).toBe(0);
  expect(await openHolds()).toBe(0);
  expect(await sweep()).toBe(0);
});

it('gives back what was paid in a space that was deleted meanwhile', async () => {
  const other = await space('Refund, deleted');
  await begin({ video: await video(other), team: other });
  await db.root('delete from public.teams where id = $1', [other]);
  expect(await db.root('select 1 from private.transcript_translations')).toEqual([]);
  await pass(6);
  expect(await sweep()).toBe(1);
  expect(await spent()).toBe(0);
  expect(await openHolds()).toBe(0);
});

it('does not pay back a translation that arrived before its video was deleted', async () => {
  const gone = await video();
  await finish(await begin({ video: gone }));
  await db.root('delete from public.team_materials where id = $1', [gone]);
  await pass(6);
  expect(await sweep()).toBe(0);
  expect(await spent()).toBe(PRICE);
});

it('closes the hold of an account that is gone, and refunds the others', async () => {
  await begin({ owner: LEAVER });
  await begin({ owner: BUYER });
  await db.root('delete from auth.users where id = $1', [LEAVER]);
  await pass(6);
  expect(await sweep()).toBe(1);
  expect(await spent()).toBe(0);
  expect(await openHolds()).toBe(0);
});

it('does not touch a subtitle translation of the Studio, which is a job of its own', async () => {
  const key = 'transcript_translation:studio-00000001';
  await db.root(
    `select public.service_ai_job_claim($1::uuid, 'transcript_translation', $2, ${PRICE})`,
    [BUYER, key]
  );
  await db.root(
    `select public.service_ai_credit_debit($1::uuid, $2, 'transcript_translation', ${PRICE}, 'v1', null, 0.02)`,
    [BUYER, key]
  );
  await pass(6);
  expect(await sweep()).toBe(0);
  expect(await spent()).toBe(PRICE);
  expect(await openHolds()).toBe(1);
});

it('goes on past one that cannot be refunded', async () => {
  const stuck = await begin({ video: await video() });
  await pass(1);
  await begin({ video: await video() });
  await pass(6);
  await db.root(
    `create function private.refuse_for_test() returns trigger language plpgsql as
     $$ begin raise exception 'NO'; end $$`
  );
  await db.root(
    `create trigger refuse_for_test before update on private.transcript_translations
     for each row when (old.id = '${stuck}') execute function private.refuse_for_test()`
  );
  try {
    expect(await sweep()).toBe(1);
    expect(await spent()).toBe(PRICE);
  } finally {
    await db.root('drop trigger refuse_for_test on private.transcript_translations');
    await db.root('drop function private.refuse_for_test()');
  }
  expect(await sweep()).toBe(1);
  expect(await spent()).toBe(0);
});

it('is closed to everybody but the scheduler, and keeps the cleanup fence whole', async () => {
  const name = 'private.refund_stale_transcript_translations(integer)';
  expect(
    await db.root(
      `select has_function_privilege('anon', $1, 'execute') anon,
              has_function_privilege('authenticated', $1, 'execute') authenticated`,
      [name]
    )
  ).toEqual([{ anon: false, authenticated: false }]);
  await expect(db.root('select private.refund_stale_transcript_translations(0)')).rejects.toThrow(
    /INVALID_INPUT/u
  );
  expect(await db.root('select private.task_cleanup_coverage_verified() ok')).toEqual([
    { ok: true }
  ]);
});
