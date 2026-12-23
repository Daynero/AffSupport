import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';

const TEAM = '54000000-0000-4000-8000-000000000001';
const ACTOR = '54000000-0000-4000-8000-000000000002';
const CATALOG = '54000000-0000-4000-8000-000000000003';
const ATTEMPT = '54000000-0000-4000-8000-000000000004';
const INSTALL = '54000000-0000-4000-8000-000000000005';
let db: PGlite;

beforeAll(async () => {
  db = await PGlite.create();
  // Isolated projection fixture; the complete migration chain is also applied by team-db suites.
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema private;
    create table public.team_catalog_update_attempts(attempt_id uuid, team_id uuid, catalog_material_id uuid,
      result text, actual_changes jsonb, ended_at timestamptz, started_at timestamptz, trigger_kind text);
    create table private.catalog_variant_round_snapshots(attempt_id uuid, actor_id uuid);
    create table private.catalog_updater_variant_requests(attempt_id uuid, executor_id uuid);
    create table private.team_recovery_delegations(team_id uuid, actor_id uuid, installation_id uuid,
      revoked_at timestamptz, expires_at timestamptz, last_claim_at timestamptz,
      agent_block_at timestamptz, agent_block_code text);
    create function private.space_is_r2(uuid) returns boolean language sql as $$ select false $$;
    create function private.catalog_r2_round_actor(uuid) returns uuid language sql as $$ select null::uuid $$;
    create function private.catalog_executor_last_seen(uuid, uuid, uuid) returns timestamptz language sql as $$
      select now()-interval '2 hours' $$;
  `);
  await db.exec(
    readFileSync('supabase/migrations/20270212200000_catalog_kept_background_block.sql', 'utf8')
  );
  await db.query(
    `insert into public.team_catalog_update_attempts values($1,$2,$3,'partial',
    '{"_videoKeptReason":"COMPUTER_SILENT"}',now()-interval '1 hour',now()-interval '2 hours','manual')`,
    [ATTEMPT, TEAM, CATALOG]
  );
  await db.query('insert into private.catalog_variant_round_snapshots values($1,$2)', [
    ATTEMPT,
    ACTOR
  ]);
  await db.query(
    `insert into private.team_recovery_delegations values($1,$2,$3,null,now()+interval '1 day',
    now()-interval '2 hours',now()-interval '2 hours','RATE_LIMITED')`,
    [TEAM, ACTOR, INSTALL]
  );
});
afterAll(async () => {
  await db?.close();
});
const note = async () =>
  (
    await db.query<{ note: Record<string, unknown> }>(
      'select private.catalog_video_kept_note($1,$2) note',
      [TEAM, CATALOG]
    )
  ).rows[0]!.note;

it('projects a block only for an unambiguous active executor, and drops it once the claim is newer or the report clears', async () => {
  expect(await note()).toEqual({ reason: 'COMPUTER_SILENT', blockCode: 'RATE_LIMITED' });
  // Two installations of the same actor: a block from one cannot explain the round without attribution.
  await db.query(
    `insert into private.team_recovery_delegations values($1,$2,gen_random_uuid(),null,
    now()+interval '1 day',now()-interval '2 hours',null,null)`,
    [TEAM, ACTOR]
  );
  expect(await note()).toEqual({ reason: 'COMPUTER_SILENT' });
  await db.query('insert into private.catalog_updater_variant_requests values($1,$2)', [
    ATTEMPT,
    INSTALL
  ]);
  expect(await note()).toEqual({ reason: 'COMPUTER_SILENT', blockCode: 'RATE_LIMITED' });
  await db.query(
    `update private.team_recovery_delegations set last_claim_at=now() where installation_id=$1`,
    [INSTALL]
  );
  expect(await note()).toEqual({ reason: 'COMPUTER_SILENT' });
  await db.query(
    `update private.team_recovery_delegations set agent_block_at=now(),agent_block_code='RATE_LIMITED' where installation_id=$1`,
    [INSTALL]
  );
  expect(await note()).toEqual({ reason: 'COMPUTER_SILENT', blockCode: 'RATE_LIMITED' });
  await db.query(
    'update private.team_recovery_delegations set agent_block_at=null,agent_block_code=null where installation_id=$1',
    [INSTALL]
  );
  expect(await note()).toEqual({ reason: 'COMPUTER_SILENT' });
});
