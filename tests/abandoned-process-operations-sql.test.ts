import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * A tool run (kind process) that nobody finishes stayed `running` for ever; 20270128200000 closes
 * it as canceled when nothing can still be working on it. These cases pin the edges: the ages (12 h
 * before the agent took it, 3 days during the upload), the live grant, the open upload session,
 * the catalog variant's own settling, and every other kind of operation.
 */
const MIGRATION = '20270128200000_abandoned_process_operations_are_closed.sql';
const OWNER = 'c8600000-0000-4000-8000-000000000001';
let db: TeamTestDb,
  team: string,
  n = 0;

beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: MIGRATION });
  await createUser(db, { id: OWNER, email: 'abandoned-process@example.invalid' });
  await db.root('insert into public.admin_users(user_id)values($1)', [OWNER]);
  team = (
    await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('Abandoned')")
  )[0]!.id;
}, 240_000);
afterAll(async () => {
  await db?.close();
});

/** An operation whose last change was `hours` ago, holding the name `name-n` until released. */
async function operation(input: {
  kind?: string;
  state?: string;
  stage?: string | null;
  hours: number;
  key?: string;
}): Promise<string> {
  n += 1;
  const state = input.state ?? 'running';
  // A keyed run is written the way its own flow writes it, whose guards are not what is tested here.
  if (input.key) await db.root('set session_replication_role = replica');
  const rows = await db.root<{ id: string }>(
    `insert into public.team_operations(team_id, actor_id, kind, state, stage, idempotency_key,
        request_nonce, reserved_name_key, reservation_expires_at, finished_at, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $8::text || $6::text, 'nonce-key-' || $6::text, 'name-' || $6::text,
        now() + interval '1 hour', case when $4 in ('succeeded','failed','canceled') then now() end,
        now() - $7::int * interval '1 hour', now() - $7::int * interval '1 hour')
     returning id`,
    [
      team,
      OWNER,
      input.kind ?? 'process',
      state,
      input.stage ?? null,
      n,
      input.hours,
      input.key ?? 'idem-key-'
    ]
  );
  if (input.key) await db.root('set session_replication_role = origin');
  return rows[0]!.id;
}

async function row(id: string) {
  return (
    await db.root<{
      state: string;
      stage: string | null;
      error_code: string | null;
      retryable: boolean;
      released: boolean;
      finished: boolean;
    }>(
      `select state, stage, error_code, retryable, reservation_released_at is not null as released,
              finished_at is not null as finished
         from public.team_operations where id = $1`,
      [id]
    )
  )[0]!;
}

const sweep = async () =>
  (
    await db.root<{ n: number }>('select private.settle_abandoned_process_operations()::int as n')
  )[0]!.n;

it('closes a run the computer never took after 12 hours, and a run lost during the upload after 3 days', async () => {
  const waiting = await operation({ stage: 'awaiting_agent', hours: 13 });
  const pending = await operation({ state: 'pending', hours: 13 });
  const uploading = await operation({ stage: 'uploading', hours: 24 * 4 });
  await sweep();
  expect(await row(waiting)).toMatchObject({
    state: 'canceled',
    stage: 'canceled',
    error_code: 'ABANDONED_BEFORE_AGENT',
    released: true,
    finished: true
  });
  expect(await row(pending)).toMatchObject({
    state: 'canceled',
    error_code: 'ABANDONED_BEFORE_AGENT'
  });
  expect(await row(uploading)).toMatchObject({
    state: 'canceled',
    error_code: 'ABANDONED_DURING_UPLOAD',
    released: true
  });
  const audit = await db.root<{ n: number }>(
    `select count(*)::int as n from public.team_audit_events
      where action = 'operation.canceled' and result = 'canceled' and error_code like 'ABANDONED_%'`
  );
  expect(audit[0]!.n).toBeGreaterThanOrEqual(3);
});

it('leaves a run that is younger than its limit', async () => {
  const waiting = await operation({ stage: 'awaiting_agent', hours: 11 });
  const uploading = await operation({ stage: 'uploading', hours: 24 * 2 });
  await sweep();
  expect(await row(waiting)).toMatchObject({ state: 'running', released: false });
  expect(await row(uploading)).toMatchObject({ state: 'running', released: false });
});

it('leaves every other kind of operation, and every other stage', async () => {
  const upload = await operation({ kind: 'upload', stage: 'uploading', hours: 24 * 9 });
  const trash = await operation({ kind: 'trash', stage: 'trashing', hours: 24 * 9 });
  const other = await operation({ stage: 'quiescing', hours: 24 * 9 });
  await sweep();
  for (const id of [upload, trash, other])
    expect(await row(id)).toMatchObject({ state: 'running' });
});

it('leaves a run while a live grant could still let the agent take it, and closes it once the grant lapsed', async () => {
  const id = await operation({ stage: 'awaiting_agent', hours: 13 });
  await db.root(
    `insert into private.team_transfer_grants(token_hash, operation_id, team_id, actor_id, purpose,
        max_range_bytes, expires_at)
     values (decode(md5(random()::text) || md5(random()::text), 'hex'), $1, $2, $3, 'process_input', 1,
        now() + interval '1 hour')`,
    [id, team, OWNER]
  );
  await sweep();
  expect(await row(id)).toMatchObject({ state: 'running' });
  await db.root(
    `update private.team_transfer_grants set created_at = now() - interval '2 hours', expires_at = now() - interval '1 minute' where operation_id = $1`,
    [id]
  );
  await sweep();
  expect(await row(id)).toMatchObject({ state: 'canceled', error_code: 'ABANDONED_BEFORE_AGENT' });
});

it('leaves an upload that still has an open session, and closes the run once the session is over', async () => {
  const id = await operation({ stage: 'uploading', hours: 24 * 4 });
  await db.root('set session_replication_role = replica');
  try {
    await db.root(
      `insert into public.space_uploads(id, team_id, reservation_id, declared_content_id, declared_bytes,
          part_bytes, part_count, name, content_type, staging_key, ingress, idempotency_key, state, expires_at)
       select u, $1::uuid, gen_random_uuid(), repeat('a', 64), 1, 16777216, 1, 'out.mp4', 'video/mp4',
              't/' || $1::text || '/u/' || u::text, 'agent_output', 'process_output_' || $2::text, 'open',
              now() + interval '1 day'
         from (select gen_random_uuid() as u) s`,
      [team, id]
    );
  } finally {
    await db.root('set session_replication_role = origin');
  }
  await sweep();
  expect(await row(id)).toMatchObject({ state: 'running' });
  await db.root(`update public.space_uploads set state = 'aborted' where idempotency_key = $1`, [
    `process_output_${id}`
  ]);
  await sweep();
  expect(await row(id)).toMatchObject({ state: 'canceled', error_code: 'ABANDONED_DURING_UPLOAD' });
});

it("leaves a catalog variant's run to its own settling", async () => {
  const id = await operation({ stage: 'awaiting_agent', hours: 13 });
  await db.root('set session_replication_role = replica');
  try {
    await db.root(
      `insert into private.process_upload_ownership(operation_id, team_id, actor_id, connection_id,
          credential_id, root_id, parent_id, file_id, source_file_id, expected_name, mime_type, size_bytes,
          checksum, handoff_expires_at)
       values ($1, $2, $3, gen_random_uuid(), gen_random_uuid(), 'r', 'p', 'f1', 's1', 'n.mp4', 'video/mp4', 1,
          repeat('a', 32), now() + interval '1 day')`,
      [id, team, OWNER]
    );
  } finally {
    await db.root('set session_replication_role = origin');
  }
  await sweep();
  expect(await row(id)).toMatchObject({ state: 'running' });
});

it('does nothing a second time and frees the name for the next run', async () => {
  const id = await operation({ stage: 'awaiting_agent', hours: 13 });
  const before = await sweep();
  expect(before).toBeGreaterThanOrEqual(1);
  expect(await sweep()).toBe(0);
  const free = await db.root<{ n: number }>(
    `select count(*)::int as n from public.team_operations
      where reserved_name_key = 'name-' || $1::text and reservation_released_at is null`,
    [String(n)]
  );
  expect(free[0]!.n).toBe(0);
  expect((await row(id)).released).toBe(true);
});

it("leaves a catalog variant's run under its own rules, by key and by link", async () => {
  const keyed = await operation({ stage: 'awaiting_agent', hours: 13, key: 'catalog-variant:' });
  const spaceKeyed = await operation({ stage: 'awaiting_agent', hours: 13, key: 'space-variant:' });
  await sweep();
  expect(await row(keyed)).toMatchObject({ state: 'running' });
  expect(await row(spaceKeyed)).toMatchObject({ state: 'running' });
});

it('closes a run whose grant was revoked even though its time has not come, and one with a committed session', async () => {
  const revoked = await operation({ stage: 'awaiting_agent', hours: 13 });
  await db.root(
    `insert into private.team_transfer_grants(token_hash, operation_id, team_id, actor_id, purpose,
        max_range_bytes, expires_at, revoked_at)
     values (decode(md5(random()::text) || md5(random()::text), 'hex'), $1, $2, $3, 'process_input', 1,
        now() + interval '1 hour', now())`,
    [revoked, team, OWNER]
  );
  const committed = await operation({ stage: 'uploading', hours: 24 * 4 });
  await db.root('set session_replication_role = replica');
  try {
    await db.root(
      `insert into public.space_uploads(id, team_id, reservation_id, declared_content_id, declared_bytes,
          part_bytes, part_count, name, content_type, staging_key, ingress, idempotency_key, state, expires_at)
       select u, $1::uuid, gen_random_uuid(), repeat('a', 64), 1, 16777216, 1, 'out.mp4', 'video/mp4',
              't/' || $1::text || '/u/' || u::text, 'agent_output', 'process_output_' || $2::text, 'committed',
              now() + interval '1 day'
         from (select gen_random_uuid() as u) s`,
      [team, committed]
    );
  } finally {
    await db.root('set session_replication_role = origin');
  }
  await sweep();
  expect(await row(revoked)).toMatchObject({
    state: 'canceled',
    error_code: 'ABANDONED_BEFORE_AGENT'
  });
  expect(await row(committed)).toMatchObject({
    state: 'canceled',
    error_code: 'ABANDONED_DURING_UPLOAD'
  });
});

it('writes the audit record of the person who started the run, with the code', async () => {
  const id = await operation({ stage: 'awaiting_agent', hours: 13 });
  await sweep();
  const audit = await db.root<{
    actor_id: string;
    result: string;
    error_code: string;
    note: string;
  }>(
    `select actor_id, result, error_code, target->>'note' as note from public.team_audit_events
      where target->>'operation_id' = $1`,
    [id]
  );
  expect(audit).toEqual([
    {
      actor_id: OWNER,
      result: 'canceled',
      error_code: 'ABANDONED_BEFORE_AGENT',
      note: 'ABANDONED_BEFORE_AGENT'
    }
  ]);
});

it('closes a catalog re-stitch run as failed and retryable, gives its lease back, and no longer blocks the video', async () => {
  const id = await operation({ stage: 'awaiting_agent', hours: 13, key: 'updater-' });
  const catalog = (await db.root<{ id: string }>('select gen_random_uuid() as id'))[0]!.id;
  await db.root('set session_replication_role = replica');
  try {
    await db.root(
      `insert into private.catalog_restitch_operations(operation_id, catalog_material_id, team_id)
       values ($1, $2, $3)`,
      [id, catalog, team]
    );
    await db.root(
      `insert into private.catalog_restitch_jobs(catalog_material_id, team_id, state, lease_owner,
          operation_id, lease_token_hash, lease_expires_at)
       values ($1, $2, 'leased', $3, $4, decode(md5('a') || md5('b'), 'hex'), now() - interval '1 hour')`,
      [catalog, team, OWNER, id]
    );
  } finally {
    await db.root('set session_replication_role = origin');
  }
  const before = await db.root<{ reason: string | null }>(
    'select private.catalog_video_replacement_blocker($1, $2) as reason',
    [team, catalog]
  );
  expect(before[0]!.reason).toBe('restitch');
  await sweep();
  expect(await row(id)).toMatchObject({
    state: 'failed',
    error_code: 'LEASE_EXPIRED',
    retryable: true,
    released: true
  });
  const job = await db.root<{ state: string; operation_id: string | null }>(
    'select state, operation_id from private.catalog_restitch_jobs where catalog_material_id = $1',
    [catalog]
  );
  expect(job[0]).toEqual({ state: 'queued', operation_id: null });
  const after = await db.root<{ reason: string | null }>(
    'select private.catalog_video_replacement_blocker($1, $2) as reason',
    [team, catalog]
  );
  expect(after[0]!.reason).not.toBe('restitch');
});
