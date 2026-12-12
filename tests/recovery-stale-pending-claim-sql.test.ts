import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * 1.4.3: a recovery claim interrupted between its 'pending' receipt and the
 * registration left the receipt pending forever, so every later claim for the
 * delegation answered {pending:true} and background work stopped for good.
 * An abandoned pending receipt (older than any claim can live) no longer blocks.
 *
 * 20261226840000: «older than any claim can live» is the claim credential's own five minutes,
 * not fifteen — a registration made with an expired credential is refused by the database, so
 * a receipt past that age can never be confirmed. A claim cut half-way held its space for
 * seventeen minutes; the hold and the credential's life are one number, and are kept one here.
 */
const OWNER = '47000000-0000-4000-8000-0000000000a1';
const ADMIN = '47000000-0000-4000-8000-0000000000a2';
let db: TeamTestDb;
let team: string;
beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: OWNER, email: 'owner@stale-claim.test' });
  await createUser(db, { id: ADMIN, email: 'admin@stale-claim.test' });
  await db.root('insert into public.admin_users(user_id) values($1)', [ADMIN]);
  await db.asUser(
    ADMIN,
    "select public.admin_grant_space_tariff_once(gen_random_uuid(),jsonb_build_object('email',('owner@stale-claim.test')::text,'plan',('lead')::text,'endsOn',(private.kyiv_today()+30)::date,'extraSeats',(0)::integer))"
  );
  team = (
    await db.asUser<{ id: string }>(
      OWNER,
      "select id from public.create_team('Synthetic stale claim')"
    )
  )[0]!.id;
}, 120_000);
afterAll(async () => {
  await db?.close();
});

async function delegationWithCredential(hashByte: string) {
  const delegation = randomUUID();
  await db.root(
    `insert into private.team_recovery_delegations(id,team_id,actor_id,installation_id,refresh_hash)
     values($1,$2,$3,gen_random_uuid(),decode(repeat($4,32),'hex'))`,
    [delegation, team, OWNER, hashByte]
  );
  await db.root(
    `insert into private.team_recovery_credentials(hash,delegation_id,version,audience,expires_at)
     values(decode(repeat($2,32),'hex'),$1,(select version from private.team_recovery_delegations where id=$1),'claim',clock_timestamp()+interval '5 minutes')`,
    [delegation, hashByte]
  );
  return delegation;
}
const claim = (hashByte: string) =>
  db.root<{ r: Record<string, unknown> }>(
    `select private.service_team_recovery_core('claim',decode(repeat($1,32),'hex'),jsonb_build_object('requestId',gen_random_uuid())) r`,
    [hashByte]
  );

it('still holds a recent pending claim', async () => {
  const delegation = await delegationWithCredential('a1');
  await db.root(
    `insert into private.team_recovery_claim_receipts(delegation_id,request_id,created_at)
     values($1,gen_random_uuid(),clock_timestamp()-interval '2 minutes')`,
    [delegation]
  );
  expect((await claim('a1'))[0]!.r).toEqual({ pending: true });
});

it('lets a new claim through once the pending receipt is abandoned', async () => {
  const delegation = await delegationWithCredential('b2');
  await db.root(
    `insert into private.team_recovery_claim_receipts(delegation_id,request_id,created_at)
     values($1,gen_random_uuid(),clock_timestamp()-interval '20 minutes')`,
    [delegation]
  );
  const answer = (await claim('b2'))[0]!.r;
  expect(answer).not.toEqual({ pending: true });
  const left = await db.root<{ n: number }>(
    `select count(*)::int n from private.team_recovery_claim_receipts
     where delegation_id=$1 and created_at<clock_timestamp()-interval '5 minutes'`,
    [delegation]
  );
  expect(left[0]!.n).toBe(0);
});

const pendingReceipt = async (delegation: string, age: string) => {
  const request = randomUUID();
  await db.root(
    `insert into private.team_recovery_claim_receipts(delegation_id,request_id,created_at)
     values($1,$2,clock_timestamp()-$3::interval)`,
    [delegation, request, age]
  );
  return request;
};
const register = (hashByte: string, request: string) =>
  db.root(
    `select private.service_team_recovery_core('register_claim',decode(repeat($1,32),'hex'),
       jsonb_build_object('requestId',$2::uuid,'response','{"job":null,"operationCredential":null}'::jsonb,'operationHash',null))`,
    [hashByte, request]
  );

it('holds a pending claim for as long as its credential could still confirm it', async () => {
  const delegation = await delegationWithCredential('c3');
  await pendingReceipt(delegation, '4 minutes 30 seconds');
  expect((await claim('c3'))[0]!.r).toEqual({ pending: true });
});

it('lets a new claim through five minutes after a claim was cut, not fifteen', async () => {
  const delegation = await delegationWithCredential('d4');
  const lost = await pendingReceipt(delegation, '5 minutes 30 seconds');
  expect((await claim('d4'))[0]!.r).not.toEqual({ pending: true });
  const left = await db.root<{ n: number }>(
    'select count(*)::int n from private.team_recovery_claim_receipts where delegation_id=$1 and request_id=$2',
    [delegation, lost]
  );
  expect(left[0]!.n).toBe(0);
});

it('a registration for the dropped claim finds nothing to confirm', async () => {
  const delegation = await delegationWithCredential('e5');
  const lost = await pendingReceipt(delegation, '6 minutes');
  await claim('e5');
  await expect(register('e5', lost)).rejects.toThrow(/NOT_FOUND/u);
});

it('why five is safe: a registration with an expired claim credential is refused, the receipt untouched', async () => {
  const delegation = await delegationWithCredential('f6');
  const request = await pendingReceipt(delegation, '4 minutes');
  // The credential that made this claim was issued before it and lives five minutes: by the
  // time the receipt is five minutes old that credential has expired.
  await db.root(
    `update private.team_recovery_credentials set expires_at=clock_timestamp()-interval '1 second'
     where delegation_id=$1 and audience='claim'`,
    [delegation]
  );
  await expect(register('f6', request)).rejects.toThrow(/AUTH_REQUIRED/u);
  const state = await db.root<{ state: string }>(
    'select state from private.team_recovery_claim_receipts where delegation_id=$1 and request_id=$2',
    [delegation, request]
  );
  expect(state[0]!.state).toBe('pending');
});

it('a registration within the credential’s life still confirms, and the same request replays it', async () => {
  const delegation = await delegationWithCredential('a7');
  const request = await pendingReceipt(delegation, '4 minutes');
  await register('a7', request);
  const replayed = await db.root<{ r: Record<string, unknown> }>(
    `select private.service_team_recovery_core('claim',decode(repeat($1,32),'hex'),jsonb_build_object('requestId',$2::uuid)) r`,
    ['a7', request]
  );
  expect(replayed[0]!.r).toEqual({ replay: { job: null, operationCredential: null } });
});

it('the hold is the claim credential’s life: the two numbers in the function are one', async () => {
  const body = (
    await db.root<{ d: string }>(
      "select pg_get_functiondef('private.service_team_recovery_core(text,bytea,jsonb)'::regprocedure) d"
    )
  )[0]!.d;
  const life = /'claim',clock_timestamp\(\)\+interval '([^']+)'/u.exec(body)?.[1];
  const hold = /state='pending' and created_at<clock_timestamp\(\)-interval '([^']+)'/u.exec(
    body
  )?.[1];
  expect(life).toBe('5 minutes');
  expect(hold).toBe(life);
  expect(body).toContain('pending_claim_credential_life');
});
