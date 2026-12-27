import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * 20270312100000: a file dropped on a task goes to the trash when the task lets it go, unless a
 * person has moved or renamed it since. R2 spaces only; Drive has its own check of the folder.
 */
const OWNER = 'c9500000-0000-4000-8000-000000000001';
let db: TeamTestDb, team: string, root: string, drops: string, offer: string;

const folder = async (name: string, parent: string | null) =>
  (
    await db.root<{ id: string }>(
      "insert into public.team_materials(team_id,parent_folder_id,name,kind,placement_state)values($1,$2,$3,'folder','ready')returning id",
      [team, parent, name]
    )
  )[0]!.id;

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: OWNER, email: 'kept-upload@example.invalid' });
  await db.root('insert into public.admin_users(user_id)values($1)', [OWNER]);
  team = (
    await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('Kept uploads')")
  )[0]!.id;
  await db.root('set session_replication_role = replica');
  await db.root("update public.teams set storage_backend='r2',storage_pilot=false where id=$1", [
    team
  ]);
  root = await folder('Root', null);
  await db.root('update public.teams set storage_root_material_id=$2 where id=$1', [team, root]);
  await db.root('set session_replication_role = origin');
  drops = await folder('Task attachments', root);
  offer = await folder('Offer', root);
}, 240_000);
afterAll(async () => {
  await db?.close();
});

/** A file uploaded for a task, attached to it, as the upload's commit leaves it. */
async function dropped() {
  const task = (
    await db.asUser<{ id: string }>(OWNER, "select id from public.create_team_task($1,'Task')", [
      team
    ])
  )[0]!.id;
  const content = (crypto.randomUUID() + crypto.randomUUID()).replaceAll('-', '');
  const object = (
    await db.root<{ id: string }>(
      "insert into public.space_objects(team_id,content_id,byte_size,content_type,r2_key)values($1::uuid,$2::text,7,'video/mp4','t/'||$1::uuid||'/o/'||$2::text)returning id",
      [team, content]
    )
  )[0]!.id;
  const material = (
    await db.root<{ id: string }>(
      "insert into public.team_materials(team_id,parent_folder_id,name,kind,mime_type,size_bytes,space_object_id,placement_state)values($1,$2,'clip.mp4','file','video/mp4',7,$3,'ready')returning id",
      [team, drops, object]
    )
  )[0]!.id;
  await db.root(
    'insert into private.task_owned_uploads(material_id,team_id,task_id,actor_id,upload_operation_id,parent_folder_id)values($1,$2,$3,$4,$5,$6)',
    [material, team, task, OWNER, await operation(), drops]
  );
  await db.root('select private.space_material_ref_sync($1)', [material]);
  await db.asUser(OWNER, 'select public.attach_team_task_materials($1,$2,$3::uuid[])', [
    team,
    task,
    [material]
  ]);
  return { task, material };
}
const operation = async () => {
  const key = crypto.randomUUID();
  return (
    await db.root<{ id: string }>(
      "insert into public.team_operations(team_id,actor_id,kind,idempotency_key,request_nonce)values($1,$2,'upload',$3,$3)returning id",
      [team, OWNER, key]
    )
  )[0]!.id;
};
const mutate = (input: Record<string, unknown>) =>
  db.root('select public.service_mutate_space_materials($1,$2,$3::jsonb)', [
    OWNER,
    team,
    JSON.stringify(input)
  ]);

/** The task lets the file go, its thirty seconds pass, and the clean-up runs. */
async function letGo({ task, material }: { task: string; material: string }) {
  await db.asUser(OWNER, 'select public.detach_task_material_safely($1,$2,$3)', [
    team,
    task,
    material
  ]);
  await db.root(
    "update private.task_attachment_cleanup set not_before=clock_timestamp()-interval '1 minute' where material_id=$1",
    [material]
  );
  await db.root('select public.service_claim_task_cleanup()');
  return (
    await db.root(
      `select m.lifecycle, m.parent_folder_id::text parent, c.state, c.reason
         from public.team_materials m
         join private.task_attachment_cleanup c on c.material_id = m.id where m.id = $1`,
      [material]
    )
  )[0];
}
const category = async (material: string) =>
  (
    await db.root<{ category: string }>(
      "select category from public.space_object_refs where owner_kind='material' and owner_id=$1",
      [material]
    )
  )[0]!.category;

it('an upload nobody touched still goes to the trash with its task', async () => {
  const file = await dropped();
  expect(await category(file.material)).toBe('attachments');
  expect(await letGo(file)).toEqual({
    lifecycle: 'trashed',
    parent: drops,
    state: 'trashed',
    reason: null
  });
});

it('a file moved into a folder of its own stays there', async () => {
  const file = await dropped();
  await mutate({ action: 'move', materialIds: [file.material], targetFolderId: offer });
  expect(await category(file.material)).toBe('materials');
  expect(await letGo(file)).toMatchObject({
    lifecycle: 'active',
    parent: offer,
    state: 'retained'
  });
});

it('a renamed file stays, and so does one moved away and back', async () => {
  const renamed = await dropped();
  await mutate({ action: 'rename', materialIds: [renamed.material], name: 'Hook 3.mp4' });
  expect(await letGo(renamed)).toMatchObject({ lifecycle: 'active', state: 'retained' });
  const back = await dropped();
  await mutate({ action: 'move', materialIds: [back.material], targetFolderId: offer });
  await mutate({ action: 'move', materialIds: [back.material], targetFolderId: drops });
  expect(await letGo(back)).toMatchObject({ lifecycle: 'active', state: 'retained' });
});

it('a file moved while its thirty seconds run is kept', async () => {
  const file = await dropped();
  await db.asUser(OWNER, 'select public.detach_task_material_safely($1,$2,$3)', [
    team,
    file.task,
    file.material
  ]);
  await mutate({ action: 'move', materialIds: [file.material], targetFolderId: offer });
  await db.root(
    "update private.task_attachment_cleanup set not_before=clock_timestamp()-interval '1 minute' where material_id=$1",
    [file.material]
  );
  await db.root('select public.service_claim_task_cleanup()');
  expect(
    await db.root('select lifecycle from public.team_materials where id=$1', [file.material])
  ).toEqual([{ lifecycle: 'active' }]);
});

it('a file moved before the migration, still marked as the task’s, is kept', async () => {
  const file = await dropped();
  await db.root('alter table public.team_materials disable trigger space_task_upload_kept');
  try {
    await mutate({ action: 'move', materialIds: [file.material], targetFolderId: offer });
  } finally {
    await db.root('alter table public.team_materials enable trigger space_task_upload_kept');
  }
  expect(await letGo(file)).toEqual({
    lifecycle: 'active',
    parent: offer,
    state: 'retained',
    reason: 'cleanup_referenced'
  });
});

/** 20270407110000: what a call canceled by its time limit leaves behind. */
it('a search that ran out of time keeps the files and rests with the whole queue', async () => {
  const search = 'private.task_cleanup_has_reference(uuid,text)';
  const body = (
    await db.root<{ body: string }>(`select pg_get_functiondef('${search}'::regprocedure) body`)
  )[0]!.body;
  const files = [await dropped(), await dropped()];
  for (const { task, material } of files)
    await db.asUser(OWNER, 'select public.detach_task_material_safely($1,$2,$3)', [
      team,
      task,
      material
    ]);
  const ids = files.map(file => file.material);
  await db.root(
    "update private.task_attachment_cleanup set not_before=clock_timestamp()-interval '1 minute' where material_id=any($1::uuid[])",
    [ids]
  );
  const claim = async () =>
    (await db.root<{ plans: unknown }>('select public.service_claim_task_cleanup() plans'))[0]!
      .plans;
  const queue = () =>
    db.root(
      `select c.state, c.reason, c.attempts, m.lifecycle,
              c.lease_until between clock_timestamp() + interval '5 hours' and clock_timestamp() + interval '6 hours' rests
         from private.task_attachment_cleanup c join public.team_materials m on m.id = c.material_id
        where c.material_id = any($1::uuid[])`,
      [ids]
    );
  const resting = {
    state: 'waiting',
    reason: null,
    attempts: 1,
    lifecycle: 'active',
    rests: true
  };
  await db.root(`create or replace function private.task_cleanup_has_reference(p_material uuid, p_drive text)
    returns boolean language plpgsql set search_path = '' as
    $$ begin raise exception 'canceling statement due to statement timeout' using errcode = 'query_canceled'; end $$`);
  try {
    expect(await claim()).toEqual([]);
    expect(await queue()).toEqual([resting, resting]);
    // The next minute asks nothing: the count of tries stands.
    expect(await claim()).toEqual([]);
    expect(await queue()).toEqual([resting, resting]);
    // Any other failure is still the caller's to see, and leaves the queue as it was.
    await db.root(`create or replace function private.task_cleanup_has_reference(p_material uuid, p_drive text)
      returns boolean language plpgsql set search_path = '' as $$ begin raise exception 'BROKEN'; end $$`);
    await db.root(
      'update private.task_attachment_cleanup set lease_until=clock_timestamp() where material_id=any($1::uuid[])',
      [ids]
    );
    await expect(claim()).rejects.toThrow('BROKEN');
  } finally {
    await db.root(body);
  }
  // The rest is over and the search fits: they leave as they always did.
  await claim();
  expect(await queue()).toMatchObject([
    { state: 'trashed', lifecycle: 'trashed' },
    { state: 'trashed', lifecycle: 'trashed' }
  ]);
});

it('a search canceled after a settled file gives no rest, and a running rest is not made longer', async () => {
  const search = 'private.task_cleanup_has_reference(uuid,text)';
  const body = (
    await db.root<{ body: string }>(`select pg_get_functiondef('${search}'::regprocedure) body`)
  )[0]!.body;
  const files = [await dropped(), await dropped(), await dropped()];
  for (const { task, material } of files)
    await db.asUser(OWNER, 'select public.detach_task_material_safely($1,$2,$3)', [
      team,
      task,
      material
    ]);
  const [first, second, resting] = files.map(file => file.material);
  const due = (material: string, minutes: number, lease: string | null) =>
    db.root(
      `update private.task_attachment_cleanup set not_before=clock_timestamp()-make_interval(mins => $2::int),
              lease_until=clock_timestamp()+$3::interval where material_id=$1`,
      [material, minutes, lease]
    );
  const row = async (material: string) =>
    (
      await db.root<{ state: string; attempts: number; hours: number | null; seen: string }>(
        `select state, attempts, round(extract(epoch from lease_until-clock_timestamp())/3600)::int hours, updated_at::text seen
           from private.task_attachment_cleanup where material_id=$1`,
        [material]
      )
    )[0]!;
  await due(first!, 3, null);
  await due(second!, 2, null);
  await due(resting!, 1, '2 hours');
  const seen = (await row(second!)).seen;
  await db.root(`create or replace function private.task_cleanup_has_reference(p_material uuid, p_drive text)
    returns boolean language plpgsql set search_path = '' as
    $$ begin if p_material = '${first}' then return false; end if;
      raise exception 'canceling statement due to statement timeout' using errcode = 'query_canceled'; end $$`);
  try {
    await db.root('select public.service_claim_task_cleanup()');
    expect(await row(first!)).toMatchObject({ state: 'trashed' });
    expect(await row(second!)).toEqual({ state: 'waiting', attempts: 0, hours: null, seen });
    // The next minute starts with the second file, and one search alone does not fit.
    await db.root('select public.service_claim_task_cleanup()');
    expect(await row(second!)).toEqual({ state: 'waiting', attempts: 1, hours: 6, seen });
    expect(await row(resting!)).toMatchObject({ state: 'waiting', attempts: 0, hours: 2 });
  } finally {
    await db.root(body);
  }
});

it('a resting file can still be put back on its task', async () => {
  const { task, material } = await dropped();
  await db.asUser(OWNER, 'select public.detach_task_material_safely($1,$2,$3)', [
    team,
    task,
    material
  ]);
  await db.root(
    "update private.task_attachment_cleanup set not_before=clock_timestamp()-interval '1 minute',lease_until=clock_timestamp()+interval '6 hours',attempts=1 where material_id=$1",
    [material]
  );
  await db.asUser(OWNER, 'select public.attach_team_task_materials($1,$2,$3::uuid[])', [
    team,
    task,
    [material]
  ]);
  await db.root(
    'update private.task_attachment_cleanup set lease_until=null where material_id=$1',
    [material]
  );
  await db.root('select public.service_claim_task_cleanup()');
  expect(
    await db.root(
      'select m.lifecycle, c.state from public.team_materials m join private.task_attachment_cleanup c on c.material_id=m.id where m.id=$1',
      [material]
    )
  ).toEqual([{ lifecycle: 'active', state: 'retained' }]);
});

it('leaves the clean-up’s reference inventory complete', async () => {
  expect(await db.root('select private.task_cleanup_coverage_verified() ok')).toEqual([
    { ok: true }
  ]);
});
