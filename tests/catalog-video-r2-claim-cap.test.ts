import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createByteBudget,
  createCatalogVideoR2Permit
} from '../supabase/functions/_shared/catalog-video-r2';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * perf/catalog-big (20261230210000): at most four copies are in flight, and the part budget of an
 * isolate never holds more than it allows.
 */

const OWNER = '50000000-0000-4000-8000-0000000000a1';
const MIGRATION = '20261230210000_catalog_video_r2_claim_cap.sql';
let db: TeamTestDb;
let team: string;
let connection: string;
let ordinal = 0;

const rpc = async <T = unknown>(name: string, args: unknown[]) =>
  (
    await db.root<{ v: T }>(
      `select public.${name}(${args.map((_, i) => `$${i + 1}`).join(',')}) v`,
      args
    )
  )[0]!.v;

async function material(category: string, mime: string, sizeBytes: number | null = null) {
  ordinal += 1;
  return (
    await db.root<{ id: string }>(
      "insert into public.team_materials(team_id,connection_id,drive_file_id,parent_folder_id,name,kind,category,mime_type,size_bytes,checksum) values($1,$2,$3,'synthetic-root',$3,'file',$4,$5,$6,$7) returning id",
      // A checksum of its own: the source version of a copy is derived from it.
      [
        team,
        connection,
        `resume-${ordinal}`,
        category,
        mime,
        sizeBytes,
        ordinal.toString(16).padStart(32, 'a')
      ]
    )
  )[0]!.id;
}
async function plannedCopy(version: string) {
  const video = await material('video', 'video/mp4', 10_000_000);
  const catalogId = await material('other', 'application/vnd.google-apps.spreadsheet');
  await db.root(
    "insert into public.team_product_catalogs(material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot,created_by,variant) values($1,$2,$3,'https://example.test/source',3,'https://example.test/sheet','https://drive.google.com/file/d/x/view?usp=sharing','{}',$4,1)",
    [catalogId, team, video, OWNER]
  );
  await rpc('service_catalog_video_r2_set_preference', [OWNER, catalogId, true]);
  const planned = (await rpc('service_catalog_video_r2_resolve', [
    catalogId,
    video,
    version,
    10_000_000,
    'video/mp4',
    'b'.repeat(32)
  ])) as { copyId: string; state: string };
  expect(planned.state).toBe('planned');
  return planned.copyId;
}
const claim = async (worker: string) =>
  (await rpc('service_catalog_video_r2_claim', [worker])) as {
    copyId: string;
    fence: number;
  } | null;

beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: MIGRATION });
  await createUser(db, { id: OWNER, email: 'video-r2-resume@example.test' });
  await db.root('insert into public.admin_users(user_id) values($1)', [OWNER]);
  team = (
    await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('R2 resume')")
  )[0]!.id;
  const credential = (
    await db.root<{ id: string }>(
      "insert into private.google_drive_credentials(google_permission_id,google_account_email,scope,vault_secret_id,connected_by) values('video-r2-resume','video-r2@soty.invalid','https://www.googleapis.com/auth/drive.file',gen_random_uuid(),$1) returning id",
      [OWNER]
    )
  )[0]!.id;
  connection = (
    await db.root<{ id: string }>(
      "insert into public.team_drive_connections(team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state) values($1,$2,'synthetic-root','Synthetic','my_drive','connected') returning id",
      [team, credential]
    )
  )[0]!.id;
  await db.root(
    "update private.catalog_video_r2_config set enabled=true,public_origin='https://videos.test',policy_confirmed_at=clock_timestamp()"
  );
}, 300_000);
afterAll(async () => {
  await db?.close();
});

const free = () =>
  db.root(
    "update private.catalog_video_r2_copies set lease_owner=null,lease_until=null where state in ('planned','uploading','verifying')"
  );
/** Every other due copy (a registered catalog plans its own) waits a day. */
const parkAllBut = (ids: string[]) =>
  db.root(
    "update private.catalog_video_r2_copies set next_attempt_at=clock_timestamp()+interval '1 day' where id<>all($1::uuid[]) and state in ('planned','uploading','verifying')",
    [ids]
  );

describe('catalog video R2 claim cap (perf/catalog-big)', () => {
  it('takes the copies waiting before one that has just yielded (round robin)', async () => {
    const first = await plannedCopy('strict-v1:round-1');
    const second = await plannedCopy('strict-v1:round-2');
    await parkAllBut([first, second]);
    const a = await claim('catalog-video-r2:round-worker-a');
    expect(a!.copyId).toBe(first);
    await rpc('service_catalog_video_r2_begin_upload', [
      first,
      'catalog-video-r2:round-worker-a',
      a!.fence,
      'upload-round'
    ]);
    await rpc('service_catalog_video_r2_yield', [
      first,
      'catalog-video-r2:round-worker-a',
      a!.fence
    ]);
    // dbec7b7d took `first` again here, and `second` waited until `first` was done uploading.
    expect((await claim('catalog-video-r2:round-worker-b'))!.copyId).toBe(second);
    expect((await claim('catalog-video-r2:round-worker-c'))!.copyId).toBe(first);
  });

  it('claims no fifth copy while four are in flight', async () => {
    await free();
    const copies: string[] = [];
    for (let i = 1; i <= 5; i += 1) copies.push(await plannedCopy(`strict-v1:cap-${i}`));
    await parkAllBut(copies);
    for (let i = 1; i <= 4; i += 1)
      expect(await claim(`catalog-video-r2:cap-worker-${i}`)).not.toBeNull();
    expect(await claim('catalog-video-r2:cap-worker-5')).toBeNull();
    await db.root(
      "update private.catalog_video_r2_copies set lease_until=clock_timestamp()-interval '1 second' where lease_owner='catalog-video-r2:cap-worker-1'"
    );
    expect(await claim('catalog-video-r2:cap-worker-5')).not.toBeNull();
  });
});

describe('one isolate, two copies, one part budget', () => {
  it('admits two requests at once and turns the third away', () => {
    const permit = createCatalogVideoR2Permit(2);
    const one = permit.acquire();
    const two = permit.acquire();
    expect(one).not.toBeNull();
    expect(two).not.toBeNull();
    expect(permit.acquire()).toBeNull();
    one!();
    one!();
    const three = permit.acquire();
    expect(three).not.toBeNull();
    expect(permit.acquire()).toBeNull();
  });

  it('never holds more part bytes than its budget, and a whole-budget part runs alone', async () => {
    const MiB = 1024 * 1024;
    const budget = createByteBudget(48 * MiB);
    let peak = 0;
    const order: string[] = [];
    const part = (name: string, bytes: number) =>
      budget.run(bytes, async () => {
        peak = Math.max(peak, budget.used);
        order.push(`${name}+`);
        await new Promise(resolve => setTimeout(resolve, 5));
        order.push(`${name}-`);
      });
    await Promise.all([
      part('a', 16 * MiB),
      part('b', 16 * MiB),
      part('c', 16 * MiB),
      part('d', 16 * MiB),
      part('big', 64 * MiB),
      part('e', 16 * MiB)
    ]);
    expect(peak).toBeLessThanOrEqual(48 * MiB);
    expect(order.indexOf('d+')).toBeGreaterThan(order.indexOf('a-'));
    const bigStart = order.indexOf('big+');
    expect(order.indexOf('big-')).toBe(bigStart + 1);
    expect(budget.used).toBe(0);
  });
});
