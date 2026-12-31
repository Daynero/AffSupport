import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';
import { launchConfig } from './fixtures/launches';
import { assignLaunchFixture } from './support/launch-assignment';
import { launchPreview, parseLaunchSources } from '../packages/shared/src/team/launches';

/**
 * Production 2026-12-10 (generation b4981f2f): a catalog Launch stopped for good on
 * GLOBAL_IMAGE_READINESS_UNKNOWN after seven minutes of video. 20261231949100: it waits for the
 * picture pool instead — interrupted with the pool's code, due again after a growing pause, taken
 * up by the recovery pass — and stops with GLOBAL_IMAGE_POOL_UNAVAILABLE after 20 waits.
 */
const ACTOR = '72000000-0000-4000-8000-000000000949';
let db: TeamTestDb, team: string, material: string, agent: string, buyer: string, offer: string;
let seq = 0;

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: ACTOR, email: 'launch-pool-wait@example.test' });
  await db.root('insert into public.admin_users(user_id) values ($1)', [ACTOR]);
  team = (
    await db.asUser<{ id: string }>(ACTOR, "select id from public.create_team('Pool wait')")
  )[0]!.id;
  const account = (
    await db.root<{ id: string }>(
      "insert into public.team_accounts(team_id,created_by,name) values($1,$2,'g1') returning id",
      [team, ACTOR]
    )
  )[0]!.id;
  agent = (
    await db.root<{ id: string }>(
      "insert into public.team_account_agents(team_id,account_id,created_by,agent_id) values($1,$2,$3,'1234567892') returning id",
      [team, account, ACTOR]
    )
  )[0]!.id;
  const credential = (
    await db.root<{ id: string }>(
      "insert into private.google_drive_credentials(google_permission_id,google_account_email,scope,vault_secret_id,connected_by) values('perm-pool-wait','pool-wait@example.test','https://www.googleapis.com/auth/drive.file',gen_random_uuid(),$1) returning id",
      [ACTOR]
    )
  )[0]!.id;
  const connection = (
    await db.root<{ id: string }>(
      "insert into public.team_drive_connections(team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state,connected_at) values($1,$2,'root','Root','my_drive','connected',now()) returning id",
      [team, credential]
    )
  )[0]!.id;
  material = (
    await db.root<{ id: string }>(
      "insert into public.team_materials(team_id,connection_id,drive_file_id,name,kind,category,mime_type,drive_version) values($1,$2,'pool-wait-video','v5.mp4','file','video','video/mp4','1') returning id",
      [team, connection]
    )
  )[0]!.id;
  buyer = (
    await db.asUser<{ v: { id: string } }>(
      ACTOR,
      "select public.create_launch_dictionary($1,'buyers','patrik','pool-wait-buyer') v",
      [team]
    )
  )[0]!.v.id;
  offer = (
    await db.asUser<{ v: { id: string } }>(
      ACTOR,
      "select public.create_launch_dictionary($1,'offers','ProCaps TR','pool-wait-offer') v",
      [team]
    )
  )[0]!.v.id;
}, 120_000);
afterAll(async () => {
  await db?.close();
});

async function acceptedCatalogLaunch(): Promise<string> {
  const config = launchConfig({
    agentRowId: agent,
    materialId: material,
    buyerId: buyer,
    offerId: offer,
    method: 'catalog'
  });
  const key = `pool-wait-draft-${++seq}`;
  const saved = (
    await db.asUser<{ v: { id: string; version: string } }>(
      ACTOR,
      'select public.save_launch_draft($1,null,null,$2,$3,null) v',
      [team, key, JSON.stringify(config)]
    )
  )[0]!.v;
  const assigned = await assignLaunchFixture(db, ACTOR, team, saved.id, config.agentRowId);
  const source = (
    await db.asUser<{ v: unknown }>(ACTOR, 'select public.get_launch_sources($1,$2) v', [
      team,
      saved.id
    ])
  )[0]!.v;
  const parsed = parseLaunchSources(source);
  if (!parsed) throw new Error('fixture');
  const withSource = (
    await db.asUser<{ v: { version: string } }>(
      ACTOR,
      'select public.save_launch_draft($1,$2,$3,$4,$5,$6) v',
      [team, saved.id, assigned, `${key}-source`, JSON.stringify(config), JSON.stringify(source)]
    )
  )[0]!.v;
  const preview = launchPreview(config, parsed);
  if (!preview.ok) throw new Error('fixture');
  return (
    await db.root<{ v: { id: string } }>(
      'select public.service_accept_launch_generation($1,$2,$3,$4,$5,$6,$7,$8,$9) v',
      [
        team,
        saved.id,
        ACTOR,
        withSource.version,
        `pool-wait-generate-${seq}`,
        `digest-pool-wait-${seq}`,
        JSON.stringify(config),
        JSON.stringify(source),
        JSON.stringify(preview.value)
      ]
    )
  )[0]!.v.id;
}

async function claim(generation: string, owner: string) {
  return (
    await db.root<{ v: { fence: string } }>(
      'select public.service_claim_launch_generation($1,$2,$3,$4) v',
      [team, generation, ACTOR, owner]
    )
  )[0]!.v.fence;
}
const wait = async (generation: string, owner: string, fence: string, code: string) =>
  (
    await db.root<{ v: string }>(
      'select public.service_wait_launch_generation_for_images($1,$2,$3,$4,$5,$6) v',
      [team, generation, ACTOR, owner, fence, code]
    )
  )[0]!.v;
const row = async (generation: string) =>
  (
    await db.root<{ state: string; code: string | null; waits: number; due_in: number }>(
      `select state,safe_error_code code,pool_waits waits,
        round(extract(epoch from next_attempt_at-clock_timestamp()))::integer due_in
       from public.team_launch_generations where id=$1`,
      [generation]
    )
  )[0]!;
const listed = async (generation: string) =>
  (
    await db.root<{ v: { generationId: string }[] }>(
      'select public.service_list_launch_catalog_recovery(10) v'
    )
  )[0]!.v.some(item => item.generationId === generation);
const makeDue = (generation: string) =>
  db.root(
    "update public.team_launch_generations set next_attempt_at=clock_timestamp()-interval '1 second' where id=$1",
    [generation]
  );

it('waits for the picture pool and is taken up again by the recovery pass, with a growing pause', async () => {
  const generation = await acceptedCatalogLaunch();
  const owner = crypto.randomUUID();
  const fence = await claim(generation, owner);
  expect(await wait(generation, owner, fence, 'GLOBAL_IMAGE_READINESS_UNKNOWN')).toBe('waiting');
  const first = await row(generation);
  expect(first).toMatchObject({
    state: 'interrupted',
    code: 'GLOBAL_IMAGE_READINESS_UNKNOWN',
    waits: 1
  });
  expect(first.due_in).toBeGreaterThanOrEqual(28);
  expect(first.due_in).toBeLessThanOrEqual(30);
  // Not before its pause is over; then the recovery pass lists it.
  expect(await listed(generation)).toBe(false);
  await makeDue(generation);
  expect(await listed(generation)).toBe(true);

  // The next pass meets the pool still not ready: the pause grows, up to 180 s.
  const owner2 = crypto.randomUUID();
  const fence2 = await claim(generation, owner2);
  expect(await wait(generation, owner2, fence2, 'GLOBAL_IMAGE_ALLOCATION_UNKNOWN')).toBe('waiting');
  expect(await row(generation)).toMatchObject({
    code: 'GLOBAL_IMAGE_ALLOCATION_UNKNOWN',
    waits: 2
  });
  expect((await row(generation)).due_in).toBeGreaterThanOrEqual(58);
  await db.root('update public.team_launch_generations set pool_waits=9 where id=$1', [generation]);
  await makeDue(generation);
  const owner3 = crypto.randomUUID();
  const fence3 = await claim(generation, owner3);
  // A running pass with the pool's code is still the recovery pass's (a lost worker).
  await db.root(
    "update public.team_launch_generations set lease_expires_at=clock_timestamp()-interval '1 second',next_attempt_at=clock_timestamp()-interval '1 second' where id=$1",
    [generation]
  );
  expect(await listed(generation)).toBe(true);
  await db.root(
    "update public.team_launch_generations set lease_expires_at=clock_timestamp()+interval '180 seconds' where id=$1",
    [generation]
  );
  expect(await wait(generation, owner3, fence3, 'GLOBAL_IMAGE_READINESS_UNKNOWN')).toBe('waiting');
  const capped = await row(generation);
  expect(capped.waits).toBe(10);
  expect(capped.due_in).toBeGreaterThanOrEqual(178);
  expect(capped.due_in).toBeLessThanOrEqual(180);
});

it('stops with GLOBAL_IMAGE_POOL_UNAVAILABLE after 20 waits, and a Retry starts the count again', async () => {
  const generation = await acceptedCatalogLaunch();
  await db.root('update public.team_launch_generations set pool_waits=20 where id=$1', [
    generation
  ]);
  const owner = crypto.randomUUID();
  const fence = await claim(generation, owner);
  expect(await wait(generation, owner, fence, 'GLOBAL_IMAGE_READINESS_UNKNOWN')).toBe('stopped');
  expect(await row(generation)).toMatchObject({
    state: 'interrupted',
    code: 'GLOBAL_IMAGE_POOL_UNAVAILABLE',
    waits: 20
  });
  await makeDue(generation);
  expect(await listed(generation)).toBe(false);
  // Retry is a new attempt: the wait count starts again.
  await db.root('update public.team_launch_generations set attempt_no=attempt_no+1 where id=$1', [
    generation
  ]);
  expect((await row(generation)).waits).toBe(0);
});

it('leaves a Launch stopped on a pool code without the wait (before 20261231949100) stopped', async () => {
  const generation = await acceptedCatalogLaunch();
  const owner = crypto.randomUUID();
  const fence = await claim(generation, owner);
  await db.root(
    "select public.service_interrupt_launch_generation($1,$2,$3,$4,$5,'GLOBAL_IMAGE_READINESS_UNKNOWN')",
    [team, generation, ACTOR, owner, fence]
  );
  await makeDue(generation);
  expect(await listed(generation)).toBe(false);
});

it('stops a Launch of a space without product pictures at once, and Retry starts it again', async () => {
  await db.root(
    "insert into private.catalog_image_config(team_id,mode) values($1,'v2') on conflict(team_id) do update set mode='v2'",
    [team]
  );
  const generation = await acceptedCatalogLaunch();
  const owner = crypto.randomUUID();
  const fence = await claim(generation, owner);
  await expect(
    db.root('select private.freeze_launch_catalog_resources($1,$2,$3)', [team, generation, ACTOR])
  ).rejects.toMatchObject({ detail: 'catalog_images_empty' });
  await db.root(
    "select public.service_interrupt_launch_generation($1,$2,$3,$4,$5,'CATALOG_IMAGE_POOL_EMPTY')",
    [team, generation, ACTOR, owner, fence]
  );
  await makeDue(generation);
  expect(await listed(generation)).toBe(false);
  expect(await row(generation)).toMatchObject({
    state: 'interrupted',
    code: 'CATALOG_IMAGE_POOL_EMPTY',
    waits: 0
  });
  await db.asUser(ACTOR, 'select public.retry_launch_generation($1,$2,$3)', [
    team,
    generation,
    `empty-pool-retry-${seq}`
  ]);
  expect(await row(generation)).toMatchObject({ state: 'accepted', code: null });
  await db.root("update private.catalog_image_config set mode='legacy' where team_id=$1", [team]);
});

it('refuses another code, a stale fence and a caller without the right', async () => {
  const generation = await acceptedCatalogLaunch();
  const owner = crypto.randomUUID();
  const fence = await claim(generation, owner);
  await expect(wait(generation, owner, fence, 'GLOBAL_IMAGE_POOL_UNAVAILABLE')).rejects.toThrow(
    'INVALID_INPUT'
  );
  await expect(
    wait(generation, owner, String(Number(fence) + 1), 'GLOBAL_IMAGE_READINESS_UNKNOWN')
  ).rejects.toThrow('LEASE_MISMATCH');
  const [acl] = await db.root<{ anon: boolean; authenticated: boolean; service: boolean }>(
    `select has_function_privilege('anon',f,'execute') anon,
      has_function_privilege('authenticated',f,'execute') authenticated,
      has_function_privilege('service_role',f,'execute') service
     from (select 'public.service_wait_launch_generation_for_images(uuid,uuid,uuid,text,text,text)'::regprocedure f) x`
  );
  expect(acl).toEqual({ anon: false, authenticated: false, service: true });
  expect((await row(generation)).state).toBe('running');
});
