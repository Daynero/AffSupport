import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';
import { setQueryExecutor } from '../scripts/analytics/db';
import { getCatalogUpdateDiagnosis } from '../scripts/analytics/catalog-updates';
import { getInvestigation } from '../scripts/analytics/investigate';

/**
 * Feature 023: re-stitched copies behind the catalogs, in the database — the member whose open tab
 * prepares them, one spare per catalog, jobs that appear and disappear with the updater, the swap at a
 * round, and the queue that deletes used copies for good.
 */

const OWNER = '23100000-0000-4000-8000-000000000001';
const VIEWER = '23100000-0000-4000-8000-000000000002';
const EDITOR = '23100000-0000-4000-8000-000000000003';
const SHEET_MIME = 'application/vnd.google-apps.spreadsheet';

let harness: TeamTestDb;
let teamId: string;
let connectionId: string;
let seq = 0;

const sha = (value: string | Buffer) => createHash('sha256').update(value).digest();
const token = () => sha(randomBytes(16));

/** A member's tab: the leases are theirs. */
interface Device {
  actor: string;
}

interface State {
  state: string;
  restitch: boolean;
  spareReadyCount: number | null;
}

interface Job {
  jobId: string;
  teamId: string;
  actorId: string;
  videoMaterialId: string;
  videoName: string;
  destinationFolderId: string | null;
  updateCount: number;
  defaults: Record<string, unknown> | null;
  prepared: Record<string, unknown> | null;
}

async function material(name: string, category: string | null, mime: string, parent = 'folder-r') {
  seq += 1;
  const rows = await harness.root<{ id: string }>(
    `insert into public.team_materials
       (team_id, connection_id, drive_file_id, parent_folder_id, name, kind, category, mime_type,
        drive_version)
     values ($1, $2, $3, $4, $5, 'file', $6, $7, '7')
     returning id`,
    [teamId, connectionId, `drive-r-${seq}`, parent, name, category, mime]
  );
  return rows[0]!.id;
}

async function catalog(name: string) {
  const video = await material(`${name}.mp4`, 'video', 'video/mp4');
  const sheet = await material(`${name} catalog`, 'other', SHEET_MIME);
  const record = {
    sourceLink: 'https://offer.example.test/?sub=1',
    productCount: 3,
    sheetUrl: `https://docs.google.com/spreadsheets/d/${sheet}/edit`,
    videoLink: 'https://drive.google.com/file/d/video/view?usp=sharing',
    settingsSnapshot: {
      title: 'T',
      description: 'D',
      price: 10,
      imageLink: 'https://i.test/a.png'
    },
    createdBy: OWNER
  };
  await harness.root('select public.service_link_product_catalog_companion($1, $2, $3, null, $4)', [
    teamId,
    video,
    sheet,
    JSON.stringify(record)
  ]);
  return { video, sheet };
}

const state = async () =>
  (
    await harness.asUser<{ result: State }>(
      OWNER,
      'select public.get_team_catalog_updater($1) as result',
      [teamId]
    )
  )[0]!.result;

const enroll = (actor = OWNER): Device => ({ actor });

// Catalog profiles own restitch choice since 039; the space default only
// seeds catalogs created later and cannot toggle an existing catalog.
const setRestitch = (catalogs: string[], restitch: boolean) =>
  harness.asUser(
    OWNER,
    `select public.patch_team_catalog_update_profile(
    $1, profile.catalog_material_id, profile.version, jsonb_build_object('restitch', $3::boolean))
    from public.team_catalog_update_profiles profile
    where profile.team_id=$1 and profile.catalog_material_id=any($2::uuid[])`,
    [teamId, catalogs, restitch]
  );
const save = async (catalogs: string[], restitch: boolean) => {
  await harness.asUser(OWNER, 'select public.save_team_catalog_updater($1, $2, $3, $4)', [
    teamId,
    catalogs,
    '1h',
    restitch
  ]);
  await setRestitch(catalogs, restitch);
  return state();
};

const stop = () => harness.asUser(OWNER, 'select public.stop_team_catalog_updater($1)', [teamId]);

async function claimJob(device: Device, lease: Buffer) {
  const rows = await harness.root<{ job: Job | null }>(
    'select public.service_claim_restitch_job($1, $2, $3, 120) as job',
    [teamId, device.actor, lease]
  );
  return rows[0]!.job;
}

const jobs = (catalogId?: string) =>
  harness.root<{
    catalog_material_id: string;
    state: string;
    attempts: number;
    last_error_code: string | null;
    next_attempt_at: string;
  }>(
    `select * from private.catalog_restitch_jobs where team_id = $1
       and ($2::uuid is null or catalog_material_id = $2)`,
    [teamId, catalogId ?? null]
  );

const copies = (catalogId: string) =>
  harness.root<{
    material_id: string;
    role: string;
    shared_link: string | null;
    next_delete_at: string | null;
  }>(
    `select * from public.team_catalog_restitch_copies where catalog_material_id = $1
     order by created_at`,
    [catalogId]
  );

async function operation(catalogId: string) {
  const operationId = (await harness.root<{ id: string }>('select gen_random_uuid() as id'))[0]!.id;
  return { operationId, catalogId };
}

const bind = async (job: string, lease: Buffer, operationId: string) =>
  (
    await harness.root<{ ok: boolean }>(
      'select public.service_bind_restitch_job_operation($1, $2, $3) as ok',
      [job, lease, operationId]
    )
  )[0]!.ok;

async function output(
  operationId: string,
  link: string | null = 'https://drive.google.com/file/d/copy/view'
) {
  const copy = await material('copy.mp4', 'video', 'video/mp4');
  const rows = await harness.root<{ result: string }>(
    'select public.service_record_restitch_output($1, $2, $3, $4) as result',
    [operationId, copy, `drive-of-${copy}`, link]
  );
  return { copy, result: rows[0]!.result };
}

/** Claims the catalog's job, binds an operation and commits its output as the spare. */
async function prepareSpare(device: Device, catalogId: string, link: string) {
  const lease = token();
  const job = await claimJob(device, lease);
  expect(job?.jobId).toBe(catalogId);
  const { operationId } = await operation(catalogId);
  expect(await bind(catalogId, lease, operationId)).toBe(true);
  const made = await output(operationId, link);
  expect(made.result).toBe('spare');
  return made.copy;
}

async function round(catalogId: string) {
  await harness.root(
    `update public.team_catalog_updater_items set next_run_at = now() - interval '1 minute'
     where team_id = $1 and update_interval is not null`,
    [teamId]
  );
  await harness.root('select public.service_open_catalog_updater_rounds()');
  const claimed = await harness.root<{
    catalog_material_id: string;
    update_count: number;
    current_video_link: string | null;
    spare_material_id: string | null;
    spare_link: string | null;
  }>('select * from public.service_claim_catalog_updater_items($1, 10, 60)', ['worker-r']);
  const item = claimed.find(row => row.catalog_material_id === catalogId)!;
  expect(item).toBeTruthy();
  return item;
}

const completeRound = async (catalogId: string, count: number, copy: string | null) =>
  (
    await harness.root<{ ok: boolean }>(
      'select public.service_complete_catalog_update($1, $2, $3, $4) as ok',
      [catalogId, 'worker-r', count, copy]
    )
  )[0]!.ok;

beforeAll(async () => {
  harness = await createTeamTestDb({ supabaseServiceDefaultPrivileges: true });
  await createUser(harness, { id: OWNER, email: 'owner@restitch.test', displayName: 'Owner' });
  await createUser(harness, { id: VIEWER, email: 'viewer@restitch.test', displayName: 'Viewer' });
  await createUser(harness, { id: EDITOR, email: 'editor@restitch.test', displayName: 'Editor' });
  await harness.root(`insert into public.admin_users (user_id) values ($1)`, [OWNER]);
  teamId = (
    await harness.asUser<{ id: string }>(OWNER, 'select id from public.create_team($1)', [
      'Restitch'
    ])
  )[0]!.id;
  await harness.root(
    `insert into public.team_members (team_id, user_id, base_role) values ($1, $2, 'viewer'), ($1, $3, 'admin')`,
    [teamId, VIEWER, EDITOR]
  );
  const credential = await harness.root<{ id: string }>(
    `insert into private.google_drive_credentials
       (google_permission_id, google_account_email, scope, vault_secret_id, connected_by)
     values ('perm-restitch', 'owner@example.test', 'https://www.googleapis.com/auth/drive.file',
             gen_random_uuid(), $1)
     returning id`,
    [OWNER]
  );
  connectionId = (
    await harness.root<{ id: string }>(
      `insert into public.team_drive_connections
         (team_id, credential_id, root_folder_id, root_folder_name, drive_kind, state, connected_at)
       values ($1, $2, 'root', 'Root', 'my_drive', 'connected', now())
       returning id`,
      [teamId, credential[0]!.id]
    )
  )[0]!.id;
  seq += 1;
  await harness.root(
    `insert into public.team_materials
       (team_id, connection_id, drive_file_id, parent_folder_id, name, kind, category, mime_type)
     values ($1, $2, 'folder-r', 'root', 'Offers', 'folder', null, 'application/vnd.google-apps.folder')`,
    [teamId, connectionId]
  );
  await harness.root(
    `insert into public.team_restitch_defaults
       (team_id, operation, start_image_ids, configured)
     values ($1, 'restitch', array[gen_random_uuid()], true)`,
    [teamId]
  );
}, 60_000);

afterAll(async () => {
  await harness?.close();
});

describe('who prepares', () => {
  it('preserves a pending catalog retry and error when a bulk request starts another catalog', async () => {
    const pending = await catalog('pending-retry');
    const fresh = await catalog('fresh-retry');
    await save([pending.sheet, fresh.sheet], true);
    await harness.asUser(OWNER, 'select public.run_team_catalog_update_now($1,$2)', [
      teamId,
      [pending.sheet]
    ]);
    await harness.root(
      `update private.catalog_restitch_jobs set next_attempt_at=clock_timestamp()+interval '1 hour',attempts=4,last_error_code='RESTITCH_POOL_EMPTY' where catalog_material_id=$1`,
      [pending.sheet]
    );
    const before = await jobs(pending.sheet);
    const result = await harness.asUser<{ opened: number }>(
      OWNER,
      'select public.run_team_catalog_update_now($1,$2) opened',
      [teamId, [pending.sheet, fresh.sheet]]
    );
    expect(result[0]?.opened).toBe(1);
    expect(await jobs(pending.sheet)).toEqual(before);
    const repeat = await harness.asUser<{ opened: number }>(
      OWNER,
      'select public.run_team_catalog_update_now($1,$2) opened',
      [teamId, [pending.sheet, fresh.sheet]]
    );
    expect(repeat[0]?.opened).toBe(0);
    expect(await jobs(pending.sheet)).toEqual(before);
    await stop();
  });

  it('updates without replacement video, then queues replacement when enabled for a new attempt', async () => {
    const { sheet } = await catalog('toggle-workaround');
    await save([sheet], false);
    await harness.asUser(OWNER, 'select public.run_team_catalog_update_now($1,$2)', [
      teamId,
      [sheet]
    ]);
    const rows = await harness.root<{
      catalog_material_id: string;
      update_count: number;
      spare_material_id: string | null;
    }>("select * from public.service_claim_catalog_updater_items('worker-r',10,60)");
    const current = rows.find(row => row.catalog_material_id === sheet)!;
    expect(current).toBeTruthy();
    expect(current.spare_material_id).toBeNull();
    expect(await completeRound(sheet, current.update_count + 1, null)).toBe(true);
    await setRestitch([sheet], true);
    await harness.asUser(OWNER, 'select public.run_team_catalog_update_now($1,$2)', [
      teamId,
      [sheet]
    ]);
    expect((await claimJob(enroll(), token()))?.jobId).toBe(sheet);
    await stop();
  });

  it('does not remove an already accepted video requirement merely by toggling the profile off', async () => {
    const { sheet } = await catalog('toggle-frozen-attempt');
    await save([sheet], true);
    await harness.asUser(OWNER, 'select public.run_team_catalog_update_now($1,$2)', [
      teamId,
      [sheet]
    ]);
    // 072 П5: a running catalog's settings are not changed mid-round at all.
    await expect(setRestitch([sheet], false)).rejects.toThrow(/WRONG_STATE/);
    const rows = await harness.root<{ wanted: boolean }>(
      'select private.catalog_wants_restitch($1) wanted',
      [sheet]
    );
    expect(rows[0]?.wanted).toBe(true);
    const claims = await harness.root<{ catalog_material_id: string }>(
      "select * from public.service_claim_catalog_updater_items('worker-r',10,60)"
    );
    expect(claims.some(row => row.catalog_material_id === sheet)).toBe(false);
    await stop();
  });

  it('allows the analytics role to read eligibility but denies client reads and writes', async () => {
    const { sheet } = await catalog('analytics-eligibility-acl');
    await save([sheet], true);
    await harness.db.exec('set role wishly_analytics_ro');
    try {
      const result = await harness.root(
        'select catalog_id,blockers from public.analytics_catalog_claim_eligibility where catalog_id=$1',
        [sheet]
      );
      expect(result).toHaveLength(1);
      await expect(
        harness.root('delete from public.analytics_catalog_claim_eligibility where catalog_id=$1', [
          sheet
        ])
      ).rejects.toThrow();
    } finally {
      await harness.db.exec('reset role');
    }
    for (const role of ['anon', 'authenticated', 'service_role']) {
      expect(
        (
          await harness.root<{ allowed: boolean }>(
            `select has_table_privilege($1,'public.analytics_catalog_claim_eligibility','select') allowed`,
            [role]
          )
        )[0]?.allowed
      ).toBe(false);
    }
    await stop();
  });

  it('can prepare again after a proven retired output has been deleted', async () => {
    const { sheet } = await catalog('deleted-receipt-regression');
    await save([sheet], true);
    const lease = token();
    expect((await claimJob(enroll(), lease))?.jobId).toBe(sheet);
    const op = (
      await harness.root<{ id: string }>(
        `insert into public.team_operations(team_id,actor_id,kind,state,stage,idempotency_key,request_nonce)
       values($1,$2,'process','running','awaiting_agent',gen_random_uuid()::text,gen_random_uuid()::text) returning id`,
        [teamId, OWNER]
      )
    )[0]!.id;
    expect(await bind(sheet, lease, op)).toBe(true);
    const made = await output(op);
    await harness.root(
      `update public.team_operations set state='succeeded',stage='completed',finished_at=clock_timestamp(),result_material_id=$2 where id=$1`,
      [op, made.copy]
    );
    await harness.root(
      `update public.team_catalog_restitch_copies set role='retired',retired_at=clock_timestamp(),next_delete_at=clock_timestamp() where material_id=$1`,
      [made.copy]
    );
    await harness.root('select public.service_forget_restitch_copy($1,true)', [made.copy]);
    await harness.root('select private.queue_restitch_jobs($1)', [teamId]);
    // Missing legacy evidence must not be mistaken for a known cleaned result.
    await harness.root(
      'update private.catalog_restitch_operations set output_recorded_at=null where operation_id=$1',
      [op]
    );
    expect(await claimJob(enroll(), token())).toBeNull();
    const profile = await harness.asUser(
      OWNER,
      'select restitch_status,restitch_blocked_code from public.list_team_catalog_update_profiles($1) where catalog_material_id=$2',
      [teamId, sheet]
    );
    expect(profile[0]).toEqual({
      restitch_status: 'blocked',
      restitch_blocked_code: 'PROCESS_RESULT_UNCERTAIN'
    });
    await harness.root(
      'update private.catalog_restitch_operations set output_recorded_at=clock_timestamp() where operation_id=$1',
      [op]
    );
    expect((await claimJob(enroll(), token()))?.jobId).toBe(sheet);
    await stop();
  }, 60_000);

  it.each([
    'same_actor',
    'other_actor',
    'execution_reserved',
    'provider_result',
    'upload_owned',
    'advanced_stage',
    'legacy_unknown',
    'renewed_lease'
  ])(
    'handles a discarded handoff safely: %s',
    async scenario => {
      const { sheet } = await catalog('stop-discarded-handoff');
      await save([sheet], true);
      const lease = token();
      expect((await claimJob(enroll(), lease))?.jobId).toBe(sheet);
      const op = (
        await harness.root<{ id: string }>(
          `insert into public.team_operations(team_id,actor_id,kind,state,stage,idempotency_key,request_nonce)
       values($1,$2,'process','running','awaiting_agent',gen_random_uuid()::text,gen_random_uuid()::text) returning id`,
          [teamId, OWNER]
        )
      )[0]!.id;
      expect(await bind(sheet, lease, op)).toBe(true);
      await stop();
      await save([sheet], true);
      setQueryExecutor((sql, params) => harness.root(sql, params));
      try {
        expect((await getCatalogUpdateDiagnosis(sheet)).claim_eligibility).toMatchObject({
          status: 'observed',
          temporal_scope: 'current_snapshot_only',
          evidence: {
            blockers: expect.arrayContaining(['previous_operation_open']),
            open_operations: 1,
            prior_operations: {
              records: [
                expect.objectContaining({
                  operation_id: op,
                  state: 'running',
                  execution_reserved: false,
                  upload_owned: false,
                  provider_result_recorded: false
                })
              ],
              truncated: false
            }
          }
        });
        if (scenario === 'same_actor') {
          const investigation = await getInvestigation('owner@restitch.test', {
            token: 'all',
            start: null,
            end: new Date(Date.now() + 1000).toISOString(),
            label: 'all'
          });
          expect(investigation.findings).toContainEqual(
            expect.objectContaining({
              rule: 'catalog_claim_currently_blocked',
              kind: 'fact',
              fingerprint: 'catalog:claim:previous_operation_open'
            })
          );
          expect(investigation.catalog_claims?.records[0]?.observed_at).toMatch(/Z$/u);
        }
      } finally {
        setQueryExecutor(null);
      }
      // Cancellation must not bypass the old handoff's execution authority.
      expect(await claimJob(enroll(), token())).toBeNull();
      // Model the passage of the original lease deadline, independently of the new job.
      await harness.root(
        `update private.catalog_restitch_operations set created_at=clock_timestamp()-interval '1 day' where operation_id=$1`,
        [op]
      );
      await harness.root(
        `update private.catalog_restitch_operations set handoff_expires_at=clock_timestamp()-interval '1 minute' where operation_id=$1`,
        [op]
      );
      if (scenario === 'execution_reserved')
        await harness.root(
          `insert into private.team_recovery_execution_fences(operation_id,team_id,actor_id,job_id) values($1,$2,$3,$4)`,
          [op, teamId, OWNER, sheet]
        );
      if (scenario === 'provider_result')
        await harness.root(
          `insert into private.team_operation_intents(operation_id,team_id,provider_result_id) values($1,$2,'known-result')`,
          [op, teamId]
        );
      if (scenario === 'advanced_stage')
        await harness.root("update public.team_operations set stage='processing' where id=$1", [
          op
        ]);
      if (scenario === 'upload_owned')
        await harness.root(
          `insert into private.process_upload_ownership(operation_id,team_id,actor_id,connection_id,credential_id,
          root_id,parent_id,file_id,source_file_id,expected_name,mime_type,size_bytes,checksum,handoff_expires_at)
         select $1,$2,$3,id,credential_id,'root','parent',gen_random_uuid()::text,'source','copy.mp4','video/mp4',10,repeat('a',32),clock_timestamp()+interval '1 hour'
         from public.team_drive_connections where id=$4`,
          [op, teamId, OWNER, connectionId]
        );
      if (scenario === 'legacy_unknown')
        await harness.root(
          `update private.catalog_restitch_operations set handoff_expires_at=null where operation_id=$1`,
          [op]
        );
      if (scenario === 'renewed_lease') {
        await harness.root(
          `update private.catalog_restitch_jobs set state='leased',operation_id=$1,lease_owner=$2,lease_token_hash=$4,lease_expires_at=clock_timestamp()+interval '1 hour' where catalog_material_id=$3`,
          [op, OWNER, sheet, lease]
        );
        await stop();
        await save([sheet], true);
      }
      const retry = await claimJob(enroll(scenario === 'other_actor' ? EDITOR : OWNER), token());
      const protectedWork = [
        'execution_reserved',
        'provider_result',
        'upload_owned',
        'advanced_stage',
        'legacy_unknown',
        'renewed_lease'
      ].includes(scenario);
      if (
        [
          'legacy_unknown',
          'execution_reserved',
          'provider_result',
          'upload_owned',
          'advanced_stage'
        ].includes(scenario)
      ) {
        const profile = await harness.asUser(
          OWNER,
          'select restitch_status,restitch_blocked_code from public.list_team_catalog_update_profiles($1) where catalog_material_id=$2',
          [teamId, sheet]
        );
        expect(profile[0]).toEqual({
          restitch_status: 'blocked',
          restitch_blocked_code: 'PROCESS_RESULT_UNCERTAIN'
        });
      }
      if (protectedWork) expect(retry).toBeNull();
      else expect(retry?.jobId).toBe(sheet);
      expect(
        (
          await harness.root<{ state: string }>(
            'select state from public.team_operations where id=$1',
            [op]
          )
        )[0]?.state
      ).toBe(protectedWork ? 'running' : 'failed');
      await stop();
    },
    60_000
  );

  it('does not let a second authorized native installation deadlock both claimants', async () => {
    const { sheet } = await catalog('two-native-installations');
    const other = await catalog('another-queued-catalog');
    await save([sheet, other.sheet], true);
    const delegations = await harness.root<{ id: string }>(
      `insert into private.team_recovery_delegations(team_id,actor_id,installation_id,refresh_hash)
       values($1,$2,gen_random_uuid(),$3),($1,$2,gen_random_uuid(),$4) returning id`,
      [teamId, OWNER, token(), token()]
    );
    try {
      // A browser must still defer to the native registrations.
      expect(await claimJob(enroll(), token())).toBeNull();
      const invalid = await harness.root<{ job: Job | null }>(
        `select public.service_claim_restitch_job($1,$2,$3,120) job
         from (select set_config('soty.background_recovery',gen_random_uuid()::text,true)) context`,
        [teamId, OWNER, token()]
      );
      expect(invalid[0]?.job).toBeNull();
      const claimed = await harness.root<{ job: Job | null }>(
        `select public.service_claim_restitch_job($1,$2,$3,120) job
         from (select set_config('soty.background_recovery',$4,true)) context`,
        [teamId, OWNER, token(), delegations[0]!.id]
      );
      expect([sheet, other.sheet]).toContain(claimed[0]?.job?.jobId);
      const second = await harness.root<{ job: Job | null }>(
        `select public.service_claim_restitch_job($1,$2,$3,120) job
         from (select set_config('soty.background_recovery',$4,true)) context`,
        [teamId, OWNER, token(), delegations[1]!.id]
      );
      expect(second[0]?.job).toBeNull();
    } finally {
      await harness.root('delete from private.team_recovery_delegations where id=any($1::uuid[])', [
        delegations.map(row => row.id)
      ]);
      await stop();
    }
  }, 60_000);

  it('refuses a member who cannot process, and one who no longer can', async () => {
    await expect(claimJob(enroll(VIEWER), token())).rejects.toThrow(/PERMISSION_DENIED/);
    const editor = enroll(EDITOR);
    expect(await claimJob(editor, token())).toBeNull();
    await harness.root(
      `update public.team_members set base_role = 'viewer' where team_id = $1 and user_id = $2`,
      [teamId, EDITOR]
    );
    await expect(claimJob(editor, token())).rejects.toThrow(/PERMISSION_DENIED/);
    await harness.root(
      `update public.team_members set base_role = 'admin' where team_id = $1 and user_id = $2`,
      [teamId, EDITOR]
    );
  }, 60_000);
});

describe('spares', () => {
  it.each(['media_failure', 'uploading', 'provider_result', 'unknown'] as const)(
    'settles only a proven pre-upload browser failure (%s)',
    async scenario => {
      const uploading = scenario === 'uploading';
      const error = scenario === 'unknown' ? 'PROCESS_FAILED' : 'BODY_HEAD_FAILED';
      const { sheet } = await catalog('failed-browser-process');
      await save([sheet], true);
      await harness.asUser(OWNER, 'select public.run_team_catalog_update_now($1, $2)', [
        teamId,
        [sheet]
      ]);
      const lease = token();
      expect((await claimJob(enroll(), lease))?.jobId).toBe(sheet);
      const op = (
        await harness.root<{ id: string }>(
          `insert into public.team_operations(team_id,actor_id,kind,state,stage,idempotency_key,request_nonce)
         values($1,$2,'process','running','awaiting_agent',gen_random_uuid()::text,gen_random_uuid()::text) returning id`,
          [teamId, OWNER]
        )
      )[0]!.id;
      expect(await bind(sheet, lease, op)).toBe(true);
      if (scenario === 'provider_result')
        await harness.root(
          `insert into private.team_operation_intents(operation_id,team_id,provider_result_id) values($1,$2,'captured-result')`,
          [op, teamId]
        );
      expect(
        (
          await harness.root<{ ok: boolean }>(
            `select public.service_complete_restitch_job($1,$2,$3,'failed','BODY_HEAD_FAILED') as ok`,
            [OWNER, sheet, token()]
          )
        )[0]?.ok
      ).toBe(false);
      if (uploading)
        await harness.root(
          `insert into private.process_upload_ownership(
        operation_id,team_id,actor_id,connection_id,credential_id,root_id,parent_id,file_id,source_file_id,
        expected_name,mime_type,size_bytes,checksum,handoff_expires_at)
       select $1,$2,$3,id,credential_id,'root','parent',gen_random_uuid()::text,'source',
         'copy.mp4','video/mp4',10,repeat('a',32),clock_timestamp()+interval '1 hour'
       from public.team_drive_connections where id=$4`,
          [op, teamId, OWNER, connectionId]
        );
      await harness.root(`select public.service_complete_restitch_job($1,$2,$3,'failed',$4)`, [
        OWNER,
        sheet,
        lease,
        error
      ]);
      expect(
        (
          await harness.root<{ state: string }>(
            'select state from public.team_operations where id=$1',
            [op]
          )
        )[0]?.state
      ).toBe(scenario === 'media_failure' ? 'failed' : 'running');
      setQueryExecutor((sql, params) => harness.root(sql, params));
      try {
        expect((await getCatalogUpdateDiagnosis(sheet)).video_preparation).toMatchObject({
          failure_code: error,
          retry_blocked_by_open_operation: scenario !== 'media_failure'
        });
      } finally {
        setQueryExecutor(null);
      }
      await harness.root(
        `update private.catalog_restitch_jobs set next_attempt_at=now()-interval '1 minute' where catalog_material_id=$1`,
        [sheet]
      );
      const retry = await claimJob(enroll(EDITOR), token());
      if (scenario !== 'media_failure') expect(retry).toBeNull();
      else expect(retry?.jobId).toBe(sheet);
      await stop();
    },
    60_000
  );

  it.each(['expired', 'returned'] as const)(
    'reclaims a %s browser handoff without replaying a reserved native execution',
    async mode => {
      const { sheet } = await catalog('expired-browser-handoff');
      await save([sheet], true);
      const lease = token();
      expect((await claimJob(enroll(), lease))?.jobId).toBe(sheet);
      const op = (
        await harness.root<{ id: string }>(
          `insert into public.team_operations(team_id,actor_id,kind,state,stage,idempotency_key,request_nonce)
       values($1,$2,'process','running','awaiting_agent',gen_random_uuid()::text,gen_random_uuid()::text) returning id`,
          [teamId, OWNER]
        )
      )[0]!.id;
      expect(await bind(sheet, lease, op)).toBe(true);
      expect(await claimJob(enroll(), token())).toBeNull();
      await harness.root(
        `update private.catalog_restitch_jobs set lease_expires_at=now()-interval '1 minute' where catalog_material_id=$1`,
        [sheet]
      );
      await harness.root(
        `insert into private.team_recovery_execution_fences(operation_id,team_id,actor_id,job_id) values($1,$2,$3,$4)`,
        [op, teamId, OWNER, sheet]
      );
      if (mode === 'returned') {
        await harness.root(
          `select public.service_complete_restitch_job($1,$2,$3,'failed','PROCESS_CANCELED')`,
          [OWNER, sheet, lease]
        );
        await harness.root(
          `update private.catalog_restitch_jobs set next_attempt_at=now()-interval '1 minute' where catalog_material_id=$1`,
          [sheet]
        );
      }
      expect(await claimJob(enroll(), token())).toBeNull();
      await harness.root(
        'delete from private.team_recovery_execution_fences where operation_id=$1',
        [op]
      );
      await harness.root(
        `insert into private.process_upload_ownership(
      operation_id,team_id,actor_id,connection_id,credential_id,root_id,parent_id,file_id,source_file_id,
      expected_name,mime_type,size_bytes,checksum,handoff_expires_at)
      select $1,$2,$3,id,credential_id,'root','parent','reserved-stale-upload','source',
      'copy.mp4','video/mp4',10,repeat('a',32),clock_timestamp()+interval '1 hour'
      from public.team_drive_connections where id=$4`,
        [op, teamId, OWNER, connectionId]
      );
      expect(await claimJob(enroll(), token())).toBeNull();
      await harness.root('delete from private.process_upload_ownership where operation_id=$1', [
        op
      ]);
      expect((await claimJob(enroll(), token()))?.jobId).toBe(sheet);
      expect(
        (
          await harness.root<{ state: string; error_code: string }>(
            'select state,error_code from public.team_operations where id=$1',
            [op]
          )
        )[0]
      ).toMatchObject({ state: 'failed', error_code: 'LEASE_EXPIRED' });
      await stop();
    },
    60_000
  );

  it('refuses binding when the source changes after claim but before native handoff', async () => {
    const { sheet, video } = await catalog('preflight-source-change');
    await save([sheet], true);
    const lease = token();
    expect((await claimJob(enroll(), lease))?.jobId).toBe(sheet);
    await harness.root("update public.team_materials set drive_version='8' where id=$1", [video]);
    const { operationId } = await operation(sheet);
    expect(await bind(sheet, lease, operationId)).toBe(false);
    expect(
      await harness.root(
        'select * from private.catalog_restitch_operations where operation_id=$1',
        [operationId]
      )
    ).toHaveLength(0);
    await stop();
  }, 60_000);

  it.each(['expired lease', 'revoked member', 'changed source', 'changed configuration'] as const)(
    'records a late upload for cleanup instead of promoting it after %s',
    async reason => {
      const { sheet } = await catalog(`late-${reason}`);
      await save([sheet], true);
      const lease = token();
      expect((await claimJob(enroll(EDITOR), lease))?.jobId).toBe(sheet);
      const { operationId } = await operation(sheet);
      expect(await bind(sheet, lease, operationId)).toBe(true);
      if (reason === 'expired lease') {
        await harness.root(
          `update private.catalog_restitch_jobs set lease_expires_at=now()-interval '1 second'
           where catalog_material_id=$1`,
          [sheet]
        );
      } else if (reason === 'changed source') {
        await harness.root(
          `update public.team_materials set drive_version='8' where id=(select companion_of from public.team_materials where id=$1)`,
          [sheet]
        );
      } else if (reason === 'changed configuration') {
        await harness.root(
          `update public.team_catalog_updater_items set config_generation=config_generation+1 where catalog_material_id=$1`,
          [sheet]
        );
      } else {
        await harness.root(
          `update public.team_members set base_role='viewer' where team_id=$1 and user_id=$2`,
          [teamId, EDITOR]
        );
      }
      try {
        const made = await output(operationId);
        expect(made.result).toBe('retired');
        expect(await copies(sheet)).toMatchObject([{ material_id: made.copy, role: 'retired' }]);
      } finally {
        await harness.root(
          `update public.team_members set base_role='admin' where team_id=$1 and user_id=$2`,
          [teamId, EDITOR]
        );
        await stop();
      }
    },
    60_000
  );

  it('prepares a video before a one-off update, then stops when that update finishes', async () => {
    const { sheet } = await catalog('one-off');
    await setRestitch([sheet], true);
    expect((await state()).state).toBe('stopped');
    const opened = await harness.asUser<{ count: number }>(
      OWNER,
      'select public.run_team_catalog_update_now($1, $2) as count',
      [teamId, [sheet]]
    );
    expect(opened[0]!.count).toBe(1);
    expect((await state()).state).toBe('running');
    expect(await jobs(sheet)).toHaveLength(1);
    expect(
      await harness.root('select * from public.service_claim_catalog_updater_items($1, 10, 60)', [
        'worker-r'
      ])
    ).toHaveLength(0);

    const link = 'https://drive.google.com/file/d/one-off-copy/view';
    const copy = await prepareSpare(enroll(), sheet, link);
    const claimed = await harness.root<{
      catalog_material_id: string;
      spare_material_id: string | null;
      spare_link: string | null;
    }>('select * from public.service_claim_catalog_updater_items($1, 10, 60)', ['worker-r']);
    expect(claimed.find(row => row.catalog_material_id === sheet)).toMatchObject({
      spare_material_id: copy,
      spare_link: link
    });
    expect(await completeRound(sheet, 1, copy)).toBe(true);
    expect((await state()).state).toBe('stopped');
    const records = await harness.root<{ current_video_link: string }>(
      'select current_video_link from public.team_product_catalogs where material_id = $1',
      [sheet]
    );
    expect(records[0]!.current_video_link).toBe(link);
    expect(await copies(sheet)).toMatchObject([{ material_id: copy, role: 'in_use' }]);
  }, 60_000);

  it('uses the existing video after the one-off wait expires, unless a copy is still running', async () => {
    const { sheet } = await catalog('one-off-timeout');
    await setRestitch([sheet], true);
    await harness.asUser(OWNER, 'select public.run_team_catalog_update_now($1, $2)', [
      teamId,
      [sheet]
    ]);
    const lease = token();
    expect(await claimJob(enroll(), lease)).toBeTruthy();
    await harness.root(
      `update public.team_catalog_updater_items
          set round_due_at = now() - interval '31 minutes'
        where catalog_material_id = $1`,
      [sheet]
    );
    const workerClaim = () =>
      harness.root<{ catalog_material_id: string; spare_material_id: string | null }>(
        'select * from public.service_claim_catalog_updater_items($1, 10, 60)',
        ['worker-r']
      );
    expect(await workerClaim()).toHaveLength(0);
    await harness.root(
      `update private.catalog_restitch_jobs
          set lease_expires_at = now() - interval '1 minute'
        where catalog_material_id = $1`,
      [sheet]
    );
    expect(await workerClaim()).toMatchObject([
      { catalog_material_id: sheet, spare_material_id: null }
    ]);
    expect(await completeRound(sheet, 1, null)).toBe(true);
    expect((await state()).state).toBe('stopped');
  }, 60_000);

  it('queues one job per catalog when re-stitching is on, and none when it is off', async () => {
    const a = await catalog('turn-on-a');
    const b = await catalog('turn-on-b');
    expect(await save([a.sheet, b.sheet], false)).toMatchObject({
      restitch: false,
      spareReadyCount: null
    });
    expect(await jobs()).toHaveLength(0);
    const saved = await save([a.sheet, b.sheet], true);
    expect(saved).toMatchObject({ restitch: true, spareReadyCount: 0 });
    expect((await jobs()).map(job => job.catalog_material_id).sort()).toEqual(
      [a.sheet, b.sheet].sort()
    );
    await save([a.sheet, b.sheet], false);
    expect(await jobs()).toHaveLength(0);
    await stop();
  }, 60_000);

  it('hands the job out once, with the video, its folder and the space defaults', async () => {
    const { sheet, video } = await catalog('claim');
    const device = enroll();
    await save([sheet], true);
    const lease = token();
    const job = await claimJob(device, lease);
    expect(job).toMatchObject({
      jobId: sheet,
      teamId,
      actorId: OWNER,
      videoMaterialId: video,
      videoName: 'claim.mp4',
      updateCount: 0
    });
    expect(job!.destinationFolderId).toMatch(/^[0-9a-f-]{36}$/u);
    expect(job!.defaults).toMatchObject({ operation: 'restitch', configured: true });
    expect(await claimJob(device, token())).toBeNull(); // one at a time per member
    expect(await bind(sheet, token(), (await operation(sheet)).operationId)).toBe(false);
    await stop();
  }, 60_000);

  it('records the output as the spare, and only one spare per catalog', async () => {
    const { sheet } = await catalog('spare');
    const device = enroll();
    await save([sheet], true);
    const copy = await prepareSpare(device, sheet, 'https://drive.google.com/file/d/s1/view');
    expect(await copies(sheet)).toMatchObject([{ material_id: copy, role: 'spare' }]);
    expect(await jobs(sheet)).toHaveLength(0);
    expect((await state()).spareReadyCount).toBe(1);
    expect(await claimJob(device, token())).toBeNull();

    const stranger = await output((await operation(sheet)).operationId);
    expect(stranger.result).toBe('none');
    await stop();
  }, 60_000);

  it('renews the lease while wanted and says stop once the updater stops', async () => {
    const { sheet } = await catalog('heartbeat');
    const device = enroll();
    await save([sheet], true);
    const lease = token();
    await claimJob(device, lease);
    const beat = async () =>
      (
        await harness.root<{ cancel: boolean }>(
          'select public.service_heartbeat_restitch_job($1, $2, $3, 120) as cancel',
          [device.actor, sheet, lease]
        )
      )[0]!.cancel;
    expect(await beat()).toBe(false);
    const { operationId } = await operation(sheet);
    await bind(sheet, lease, operationId);
    await stop();
    expect(await beat()).toBe(true);
    // The run finished anyway: its copy is not a spare but queued for deletion.
    const late = await output(operationId);
    expect(late.result).toBe('retired');
    expect(await copies(sheet)).toMatchObject([{ material_id: late.copy, role: 'retired' }]);
  }, 60_000);

  it('shows the measured video progress on a pending catalog without moving backwards', async () => {
    const { sheet } = await catalog('visible-progress');
    await setRestitch([sheet], true);
    await harness.asUser(OWNER, 'select public.run_team_catalog_update_now($1, $2)', [
      teamId,
      [sheet]
    ]);
    const lease = token();
    expect((await claimJob(enroll(), lease))?.jobId).toBe(sheet);
    const read = async () =>
      (
        await harness.asUser<{
          catalog_id: string;
          update_stage: string;
          restitch_progress: number;
          restitch_stage: string | null;
        }>(OWNER, 'select * from public.list_team_product_catalogs($1)', [teamId])
      ).find(row => row.catalog_id === sheet)!;
    expect(await read()).toMatchObject({ update_stage: 'restitching', restitch_progress: 0 });
    const report = (key: Buffer, progress: number, stage: string) =>
      harness.root<{ cancel: boolean }>(
        'select public.service_report_restitch_job_progress($1, $2, $3, $4, $5) as cancel',
        [OWNER, sheet, key, progress, stage]
      );
    expect((await report(lease, 47, 'processing'))[0]!.cancel).toBe(false);
    expect(await read()).toMatchObject({
      update_stage: 'restitching',
      restitch_progress: 47,
      restitch_stage: 'processing'
    });
    await report(lease, 22, 'downloading');
    expect(await read()).toMatchObject({ restitch_progress: 47, restitch_stage: 'processing' });
    expect((await report(token(), 75, 'uploading'))[0]!.cancel).toBe(true);
    expect(await read()).toMatchObject({ restitch_progress: 47 });
    await stop();
  }, 60_000);

  it('backs a failed job off', async () => {
    const { sheet } = await catalog('failure');
    const device = enroll();
    await save([sheet], true);
    const lease = token();
    await claimJob(device, lease);
    const complete = (as: string) =>
      harness.root<{ ok: boolean }>(
        'select public.service_complete_restitch_job($1, $2, $3, $4, $5) as ok',
        [as, sheet, lease, 'failed', 'UNSUPPORTED_MEDIA']
      );
    expect((await complete(EDITOR))[0]!.ok).toBe(false); // not their lease
    expect((await complete(OWNER))[0]!.ok).toBe(true);
    const [job] = await jobs(sheet);
    expect(job).toMatchObject({
      state: 'queued',
      attempts: 1,
      last_error_code: 'UNSUPPORTED_MEDIA'
    });
    expect(Date.parse(job!.next_attempt_at) - Date.now()).toBeGreaterThan(50_000);
    await stop();
  }, 60_000);

  it('defers a job whose pool is empty without spending an attempt (030)', async () => {
    const { sheet } = await catalog('deferred');
    const device = enroll();
    await save([sheet], true);
    const lease = token();
    await claimJob(device, lease);
    const [leased] = await jobs(sheet);
    expect(leased).toMatchObject({ state: 'leased', attempts: 1 });
    const defer = (hash: Buffer) =>
      harness.root<{ ok: boolean }>(
        "select public.service_defer_restitch_job($1, $2, 'RESTITCH_POOL_EMPTY', interval '1 hour') as ok",
        [sheet, hash]
      );
    expect((await defer(token()))[0]!.ok).toBe(false); // not this lease
    expect((await defer(lease))[0]!.ok).toBe(true);
    const [job] = await jobs(sheet);
    expect(job).toMatchObject({
      state: 'queued',
      attempts: 0,
      last_error_code: 'RESTITCH_POOL_EMPTY'
    });
    expect(Date.parse(job!.next_attempt_at) - Date.now()).toBeGreaterThan(55 * 60_000);
    // Not claimable until the hour is up; the updater's state says why.
    expect(await claimJob(device, token())).toBeNull();
    const state = await harness.asUser<{ state: { restitchBlockedCode: string | null } }>(
      OWNER,
      'select public.get_team_catalog_updater($1) as state',
      [teamId]
    );
    expect(state[0]!.state.restitchBlockedCode).toBe('RESTITCH_POOL_EMPTY');
    await stop();
  }, 60_000);
});

describe('rounds', () => {
  it('swaps the sheet to the spare, retires the copy used before, and asks for the next spare', async () => {
    const { sheet } = await catalog('swap');
    const device = enroll();
    await save([sheet], true);
    // Preparation must not wait for the scheduled sheet round to become due.
    await harness.root(
      "update public.team_catalog_updater_items set next_run_at=clock_timestamp()+interval '12 hours',round_due_at=null where catalog_material_id=$1",
      [sheet]
    );
    const first = await prepareSpare(device, sheet, 'https://drive.google.com/file/d/first/view');
    const beforeRound = (
      await harness.root<{ due: boolean; unopened: boolean }>(
        'select next_run_at<=clock_timestamp() as due,round_due_at is null as unopened from public.team_catalog_updater_items where catalog_material_id=$1',
        [sheet]
      )
    )[0];
    expect(beforeRound).toEqual({ due: false, unopened: true });
    expect((await copies(sheet))[0]).toMatchObject({
      role: 'spare',
      shared_link: 'https://drive.google.com/file/d/first/view'
    });

    const item = await round(sheet);
    expect(item).toMatchObject({
      spare_material_id: first,
      spare_link: 'https://drive.google.com/file/d/first/view',
      current_video_link: null
    });
    expect(await completeRound(sheet, item.update_count + 1, first)).toBe(true);
    expect(await copies(sheet)).toMatchObject([{ material_id: first, role: 'in_use' }]);
    const record = await harness.root<{ current_video_link: string }>(
      'select current_video_link from public.team_product_catalogs where material_id = $1',
      [sheet]
    );
    expect(record[0]!.current_video_link).toBe('https://drive.google.com/file/d/first/view');
    expect(await jobs(sheet)).toHaveLength(1);

    await harness.root(
      "update public.team_catalog_updater_items set next_run_at=clock_timestamp()+interval '12 hours',round_due_at=null where catalog_material_id=$1",
      [sheet]
    );
    const second = await prepareSpare(device, sheet, 'https://drive.google.com/file/d/second/view');
    const next = await round(sheet);
    expect(next.current_video_link).toBe('https://drive.google.com/file/d/first/view');
    await completeRound(sheet, next.update_count + 1, second);
    const roles = Object.fromEntries(
      (await copies(sheet)).map(copy => [copy.material_id, copy.role])
    );
    expect(roles).toEqual({ [first]: 'retired', [second]: 'in_use' });

    // The retired copy is due at once and leaves the record, and the space, when deleted.
    const due = await harness.root<{ material_id: string }>(
      'select * from public.service_claim_retired_restitch_copies(10)'
    );
    expect(due.map(row => row.material_id)).toContain(first);
    await harness.root('select public.service_forget_restitch_copy($1, true)', [first]);
    const gone = await harness.root<{ lifecycle: string }>(
      'select lifecycle from public.team_materials where id = $1',
      [first]
    );
    expect(gone[0]!.lifecycle).toBe('missing');
    expect((await copies(sheet)).map(copy => copy.material_id)).toEqual([second]);
    await stop();
  }, 60_000);

  it('stops: jobs go, and spares wait before deletion', async () => {
    const { sheet } = await catalog('stop');
    const device = enroll();
    await save([sheet], true);
    const spare = await prepareSpare(device, sheet, 'https://drive.google.com/file/d/stop/view');
    const item = await round(sheet);
    expect(item.spare_material_id).toBe(spare);

    await stop();
    const [retired] = await copies(sheet);
    expect(retired).toMatchObject({ role: 'retired' });
    expect(Date.parse(retired!.next_delete_at!) - Date.now()).toBeGreaterThan(60_000);
    expect(await jobs(sheet)).toHaveLength(0);
  }, 60_000);

  it('keeps the frozen spare through completion when the next round disables restitch', async () => {
    const { sheet } = await catalog('revive');
    const device = enroll();
    await save([sheet], true);
    const spare = await prepareSpare(device, sheet, 'https://drive.google.com/file/d/revive/view');
    const item = await round(sheet);
    // The accepted round keeps its frozen spare; turning re-stitching off waits for it to end
    // (072 П5: the catalog's own setting is refused mid-round).
    await expect(save([sheet], false)).rejects.toThrow(/WRONG_STATE/);
    expect((await copies(sheet))[0]!.role).toBe('spare');
    expect(await completeRound(sheet, item.update_count + 1, spare)).toBe(true);
    expect(await copies(sheet)).toMatchObject([{ material_id: spare, role: 'in_use' }]);
    // Once the round is over the setting can change, and nothing is prepared for the next one.
    await save([sheet], false);
    expect(await jobs(sheet)).toHaveLength(0);
    await stop();
  }, 60_000);
});

describe('copies nothing uses leave Drive', () => {
  const sweep = () => harness.root('select private.retire_unused_restitch_copies() as retired');
  const row = async (materialId: string) =>
    (
      await harness.root<{ role: string; catalog_material_id: string | null }>(
        'select role, catalog_material_id from public.team_catalog_restitch_copies where material_id = $1',
        [materialId]
      )
    )[0] ?? null;
  const age = (materialId: string) =>
    harness.root(
      `update public.team_materials set created_at = now() - interval '2 hours' where id = $1`,
      [materialId]
    );

  it('retires a copy in the folder that no catalog links, once the dialog had its hour', async () => {
    await harness.root('select public.service_note_restitched_folder($1, $2)', [
      teamId,
      'restitched-r'
    ]);
    const abandoned = await material('A restitched (2).mp4', 'video', 'video/mp4', 'restitched-r');
    const fresh = await material('A restitched (3).mp4', 'video', 'video/mp4', 'restitched-r');
    const linked = await material('B restitched.mp4', 'video', 'video/mp4', 'restitched-r');
    const ownWork = await material('C restitched.mp4', 'video', 'video/mp4', 'folder-r');
    for (const id of [abandoned, linked, ownWork]) await age(id);
    const { sheet } = await catalog('linked-by-sheet');
    const drive = (
      await harness.root<{ drive_file_id: string }>(
        'select drive_file_id from public.team_materials where id = $1',
        [linked]
      )
    )[0]!.drive_file_id;
    await harness.root(
      'update public.team_product_catalogs set current_video_link = $2 where material_id = $1',
      [sheet, `https://drive.google.com/file/d/${drive}/view`]
    );

    await sweep();

    expect(await row(abandoned)).toEqual({ role: 'retired', catalog_material_id: null });
    expect(await row(fresh)).toBeNull();
    expect(await row(linked)).toBeNull();
    expect(await row(ownWork)).toBeNull();
    const due = await harness.root<{ material_id: string }>(
      'select material_id from public.service_claim_retired_restitch_copies(50)'
    );
    expect(due.map(item => item.material_id)).toContain(abandoned);
    await harness.root('select public.service_forget_restitch_copy($1, true)', [abandoned]);
    expect(await row(abandoned)).toBeNull();
  }, 60_000);

  it('keeps a copy something is still being made from, or that has its own companion', async () => {
    const busy = await material('D restitched.mp4', 'video', 'video/mp4', 'restitched-r');
    const parent = await material('E restitched.mp4', 'video', 'video/mp4', 'restitched-r');
    for (const id of [busy, parent]) await age(id);
    await harness.root(
      `insert into public.team_operations
         (team_id, actor_id, kind, state, source_material_id, idempotency_key, request_nonce)
       values ($1, $2, 'process', 'running', $3, gen_random_uuid()::text, gen_random_uuid()::text)`,
      [teamId, OWNER, busy]
    );
    const transcript = await material('E.txt', 'transcript', 'text/plain', 'restitched-r');
    await harness.root(
      `update public.team_materials set companion_of = $2, companion_kind = 'transcript'
       where id = $1`,
      [transcript, parent]
    );
    await sweep();
    expect(await row(busy)).toBeNull();
    expect(await row(parent)).toBeNull();
  }, 60_000);

  it('keeps catalog video variants: an N-video catalog must not lose its outputs after an hour', async () => {
    // Beta 2026-11-08: 10/10 and 5/5 variant outputs were retired by this sweep and then deleted
    // for good by the updater, before and after their links were written to the catalog.
    const variant = await material(
      'catalog_variant_set_0.mp4',
      'video',
      'video/mp4',
      'restitched-r'
    );
    await age(variant);
    // Only the output reference matters here; the set and its operation are out of scope.
    await harness.root(`set session_replication_role = replica`);
    try {
      await harness.root(
        `insert into private.catalog_video_variants
           (video_set_id, team_id, video_variant_index, request_id, state, output_material_id)
         values (gen_random_uuid(), $1, 0, gen_random_uuid(), 'registered', $2)`,
        [teamId, variant]
      );
    } finally {
      await harness.root(`set session_replication_role = origin`);
    }

    await sweep();

    expect(await row(variant)).toBeNull();
    const retained = await harness.root<{ retained: boolean }>(
      'select private.launch_output_retained($1, $2) as retained',
      [teamId, variant]
    );
    expect(retained[0]!.retained).toBe(true);
  }, 60_000);

  it('keeps a copy a catalog names by id or by its stored link, and one attached to a task', async () => {
    // Backend audit 2026-11-20 (20261220110000): the link scan now runs last, only for files
    // nothing else claims. Each way a catalog or a task can still hold a file must keep it.
    const byId = await material('F restitched.mp4', 'video', 'video/mp4', 'restitched-r');
    const byStoredLink = await material('G restitched.mp4', 'video', 'video/mp4', 'restitched-r');
    const attached = await material('H restitched.mp4', 'video', 'video/mp4', 'restitched-r');
    const orphan = await material('I restitched.mp4', 'video', 'video/mp4', 'restitched-r');
    for (const id of [byId, byStoredLink, attached, orphan]) await age(id);
    const first = await catalog('names-by-id');
    await harness.root(
      'update public.team_product_catalogs set video_material_id = $2 where material_id = $1',
      [first.sheet, byId]
    );
    const second = await catalog('names-by-stored-link');
    const drive = (
      await harness.root<{ drive_file_id: string }>(
        'select drive_file_id from public.team_materials where id = $1',
        [byStoredLink]
      )
    )[0]!.drive_file_id;
    await harness.root(
      'update public.team_product_catalogs set video_link = $2 where material_id = $1',
      [second.sheet, `https://drive.google.com/file/d/${drive}/view`]
    );
    const task = (
      await harness.root<{ id: string }>(
        "insert into public.team_tasks(id,team_id,created_by,title) values(gen_random_uuid(),$1,$2,'Synthetic task') returning id",
        [teamId, OWNER]
      )
    )[0]!.id;
    await harness.root(
      `insert into public.team_task_attachments (team_id, task_id, material_id, position, attached_by)
       values ($1, $2, $3, 0, $4)`,
      [teamId, task, attached, OWNER]
    );

    await sweep();

    expect(await row(byId)).toBeNull();
    expect(await row(byStoredLink)).toBeNull();
    expect(await row(attached)).toBeNull();
    expect(await row(orphan)).toEqual({ role: 'retired', catalog_material_id: null });
  }, 60_000);

  it('retires oldest first and no more than the limit in one sweep', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i++)
      ids.push(await material(`J restitched ${i}.mp4`, 'video', 'video/mp4', 'restitched-r'));
    for (const [i, id] of ids.entries())
      await harness.root(
        `update public.team_materials set created_at = now() - make_interval(hours => $2) where id = $1`,
        [id, 10 - i]
      );
    await harness.root(`select private.retire_unused_restitch_copies(interval '1 hour', 2)`);
    expect(await row(ids[0]!)).not.toBeNull();
    expect(await row(ids[1]!)).not.toBeNull();
    expect(await row(ids[2]!)).toBeNull();
  }, 60_000);

  it('can find a variant by its output without walking every set', async () => {
    const indexes = await harness.root<{ indexdef: string }>(
      `select indexdef from pg_indexes
       where schemaname = 'private' and tablename = 'catalog_video_variants'
         and indexname = 'catalog_video_variants_output_material_idx'`
    );
    expect(indexes).toHaveLength(1);
    expect(indexes[0]!.indexdef).toContain('(output_material_id)');
  }, 60_000);

  it('runs in a job of its own, so a space without an updater is swept too', async () => {
    // 20270220110000: out of the per-minute invoker.
    const source = (
      await harness.root<{ source: string }>(
        `select pg_get_functiondef('private.invoke_catalog_updater_worker()'::regprocedure) as source`
      )
    )[0]!.source;
    expect(source).not.toContain('private.retire_unused_restitch_copies');
    expect(source).toContain('soty-restitch-copies-retirement');
  }, 60_000);

  it('retires the copies of a catalog re-created over it', async () => {
    const { video, sheet } = await catalog('replaced');
    const inUse = await material('replaced restitched.mp4', 'video', 'video/mp4');
    const spare = await material('replaced restitched 1.mp4', 'video', 'video/mp4');
    await harness.root(
      `insert into public.team_catalog_restitch_copies
         (material_id, catalog_material_id, team_id, role, drive_file_id, shared_link)
       values ($1, $3, $4, 'in_use', 'drive-in-use', 'https://l.test/a'),
              ($2, $3, $4, 'spare', 'drive-spare', 'https://l.test/b')`,
      [inUse, spare, sheet, teamId]
    );
    await sweep();
    expect((await row(inUse))?.role).toBe('in_use');

    const next = await material('replaced catalog v2', 'other', SHEET_MIME);
    await harness.root('select public.service_link_product_catalog_companion($1, $2, $3, $4, $5)', [
      teamId,
      video,
      next,
      sheet,
      JSON.stringify({
        sourceLink: 'https://offer.example.test/?sub=2',
        productCount: 3,
        sheetUrl: `https://docs.google.com/spreadsheets/d/${next}/edit`,
        videoLink: 'https://drive.google.com/file/d/video/view?usp=sharing',
        settingsSnapshot: {
          title: 'T',
          description: 'D',
          price: 10,
          imageLink: 'https://i.test/a.png'
        },
        createdBy: OWNER
      })
    ]);
    await sweep();
    expect((await row(inUse))?.role).toBe('retired');
    expect((await row(spare))?.role).toBe('retired');
  }, 60_000);
});
