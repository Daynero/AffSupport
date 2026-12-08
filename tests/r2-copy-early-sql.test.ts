import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * perf/r2-copy-early (20261230391000): in an R2 space a re-stitched variation's public copy is
 * planned, and the copy worker kicked, the moment the variation is registered, so the first
 * copies run while the agent makes the next variations. Publication is unchanged: the creation
 * links the outputs it reads once every variation is there, and only those.
 *
 * Driven through the real space functions (as supabase/tests/database/catalog-space-variants):
 * an R2 space, its source upload, a creation's set admitted, each variation's run opened, bound
 * and finalized with its own output. The copy worker's kick is counted instead of dispatched.
 */
const OWNER = '57391000-0000-4000-8000-000000000001';
let db: TeamTestDb, team: string, root: string, source: string;
let serial = 0;
// Each creation of the one source is its own variant (catalog_generation_reserved_variant).
let variant = 0;

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: OWNER, email: 'copy-early@example.test' });
  await db.root('insert into public.storage_r2_pilots(user_id,max_space_bytes) values($1,100000)', [
    OWNER
  ]);
  const space = (
    await db.root<{ space: { teamId: string; rootMaterialId: string } }>(
      "select public.service_create_r2_space($1,'Early copies','early-copies-key-1') space",
      [OWNER]
    )
  )[0]!.space;
  team = space.teamId;
  root = space.rootMaterialId;
  await db.root(
    "update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now()"
  );
  await db.root('create table public.test_kicks(route text not null)');
  await db.root(
    "create or replace function public.service_catalog_video_r2_kick(p_route text default 'claim') returns void language sql security definer set search_path='' as $$ insert into public.test_kicks values (p_route) $$"
  );
  // As `/catalog-variants/run` opens and binds a variation's run, and the agent's output lands.
  await db.root(`
    create function public.test_upload(p_key text, p_content text, p_name text, p_ingress text)
    returns jsonb language plpgsql as $$
    declare v_session jsonb; v_upload uuid; v_team uuid := '${team}'; v_owner uuid := '${OWNER}';
    begin
      v_session := public.service_admit_space_upload(v_owner, jsonb_build_object(
        'teamId', v_team, 'parentMaterialId', '${root}'::uuid, 'name', p_name,
        'contentType', 'video/mp4', 'bytes', '150', 'contentId', p_content, 'sha256', null,
        'ingress', p_ingress, 'idempotencyKey', p_key,
        'category', 'video', 'classificationSource', 'mime', 'fileExtension', 'mp4'));
      v_upload := (v_session->>'uploadId')::uuid;
      perform public.service_attach_space_upload(v_upload, v_owner, 'r2-upload-' || v_upload::text);
      perform public.service_mark_space_upload_completing(v_upload, v_team, v_owner, p_content, repeat('e',32)||'-1');
      return public.service_complete_space_upload(v_upload, v_team, v_owner,
        jsonb_build_object('category','video','classificationSource','mime','fileExtension','mp4'))
        || jsonb_build_object('uploadId', v_upload);
    end $$`);
  await db.root(`
    create function public.test_open_run(p_set uuid, p_index integer) returns uuid language plpgsql as $$
    declare v_claim jsonb; v_op uuid; v_team uuid := '${team}'; v_owner uuid := '${OWNER}';
    begin
      v_claim := public.service_space_catalog_variant_run(v_team, v_owner, p_set, p_index);
      select operation_id into v_op from public.service_start_team_operation(v_team, v_owner, 'process',
        'space-variant:'||(v_claim->>'requestId')||':'||(v_claim->>'attempt'),
        'request:space-variant:'||(v_claim->>'requestId')||':'||(v_claim->>'attempt'),
        (v_claim->>'sourceMaterialId')::uuid, '${root}'::uuid, 'clip '||p_index||' '||(v_claim->>'attempt')||'.mp4',
        now()+interval '30 minutes', 400);
      perform public.service_set_team_operation_intent(v_op, v_owner, 'Clip restitched.mp4', 'video/mp4', null, null, null, 'restitch', 2);
      perform public.service_transition_team_operation(v_op, 'running', 'awaiting_agent', 0, null, null, false);
      perform public.service_bind_space_catalog_variant_run(v_team, v_owner, p_set, p_index, (v_claim->>'attempt')::integer, v_op);
      return v_op;
    end $$`);
  source = (
    await db.root<{ id: string }>(
      "select (public.test_upload('early-copy-source-01', repeat('a',64), 'Clip.mp4', 'explorer'))->>'id' id"
    )
  )[0]!.id;
}, 240_000);
afterAll(async () => {
  await db?.close();
});

const hex = () => (++serial).toString(16).padStart(64, '0');

/** A creation in this space and its set of `count` variations, admitted as `prepare` does. */
async function creation(count: number) {
  const intent = crypto.randomUUID();
  await db.root(
    "insert into private.catalog_generation_intents(id,team_id,video_material_id,actor_id,request_key,request_digest,request_payload,variant) values($1,$2,$3,$4,$5,'d','{\"catalogVideoProtocolVersion\":1,\"restitchEnabled\":true}',$6)",
    [intent, team, source, OWNER, `product-catalog:${intent}`, ++variant]
  );
  const set = crypto.randomUUID();
  const requests = Array.from({ length: count }, () => crypto.randomUUID());
  await db.root(
    "select public.service_admit_space_catalog_variants($1,$2,$3,$4,$5,$6::uuid[],public.service_space_catalog_variant_defaults($1,$2),repeat('d',64))",
    [team, OWNER, intent, set, source, `{${requests.join(',')}}`]
  );
  return { intent, set, key: `product-catalog:${intent}` };
}

/** The agent makes variation `index` of `set`: its run opened, its output finalized. */
async function make(set: string, index: number) {
  const op = (
    await db.root<{ op: string }>('select public.test_open_run($1,$2) op', [set, index])
  )[0]!.op;
  const output = (
    await db.root<{ output: { id: string; uploadId: string } }>(
      "select public.test_upload('process_output_'||$1, $2, 'Clip restitched.mp4', 'agent_output') output",
      [op, hex()]
    )
  )[0]!.output;
  await db.root('select public.service_finalize_space_process_output($1,$2,$3)', [
    op,
    OWNER,
    output.uploadId
  ]);
  return { op, output: output.id, upload: output.uploadId };
}

type Copy = { id: string; state: string; requested_by_catalog: string | null; last_error: string };
const copiesOf = (material: string) =>
  db.root<Copy>(
    'select id,state,requested_by_catalog,last_error from private.catalog_video_r2_copies where source_material_id=$1 order by created_at',
    [material]
  );
const kicks = async () =>
  Number((await db.root<{ n: string }>('select count(*) n from public.test_kicks'))[0]!.n);
const teamCopies = async () =>
  Number(
    (
      await db.root<{ n: string }>(
        "select count(*) n from private.catalog_video_r2_copies where team_id=$1 and state not in ('deleted','failed')",
        [team]
      )
    )[0]!.n
  );
const progress = async (set: string) =>
  (
    await db.root<{ p: { state: string; registeredCount: number } }>(
      'select private.space_catalog_variant_progress($1) p',
      [set]
    )
  )[0]!.p;

it("plans a variation's copy when it is registered, before the others are, and kicks the worker", async () => {
  const { set } = await creation(3);
  const before = await kicks();
  const first = await make(set, 0);

  expect(await progress(set)).toMatchObject({ state: 'preparing', registeredCount: 1 });
  const planned = await copiesOf(first.output);
  expect(planned).toHaveLength(1);
  expect(planned[0]).toMatchObject({ state: 'planned', requested_by_catalog: null });
  expect(await kicks()).toBe(before + 1);

  // What `prepare` asks once every variation is there is the copy planned here.
  const link = (
    await db.root<{ link: { copyId: string; state: string } }>(
      'select public.service_space_catalog_video_link($1,$2,$3) link',
      [team, OWNER, first.output]
    )
  )[0]!.link;
  expect(link.copyId).toBe(planned[0]!.id);
  expect(await copiesOf(first.output)).toHaveLength(1);
});

it('a variation registered twice has one copy', async () => {
  const { set } = await creation(2);
  const made = await make(set, 0);
  const copies = await teamCopies();

  // The finalize answered again (a lost reply): nothing changes.
  await db.root('select public.service_finalize_space_process_output($1,$2,$3)', [
    made.op,
    OWNER,
    made.upload
  ]);
  // The same output registered again after it was detached.
  await db.root(
    'update private.space_catalog_variants set output_material_id=null where set_id=$1 and ordinal=0',
    [set]
  );
  await db.root(
    'update private.space_catalog_variants set output_material_id=$2 where set_id=$1 and ordinal=0',
    [set, made.output]
  );

  expect(await copiesOf(made.output)).toHaveLength(1);
  expect(await teamCopies()).toBe(copies);
});

it('a variation made again after its copy started: only the new output is linked, the old copy leaves', async () => {
  const { set } = await creation(3);
  const first = await make(set, 0);
  const replaced = await make(set, 1);
  const old = (await copiesOf(replaced.output))[0]!;
  expect(old.state).toBe('planned');

  // The variation is made again: its new run's finalize registers another output.
  const remade = (
    await db.root<{ id: string }>(
      "select (public.test_upload('remade-output-key-01', $1, 'Clip restitched.mp4', 'agent_output'))->>'id' id",
      [hex()]
    )
  )[0]!.id;
  await db.root(
    'update private.space_catalog_variants set output_material_id=$2 where set_id=$1 and ordinal=1',
    [set, remade]
  );
  expect(await copiesOf(remade)).toHaveLength(1);
  const last = await make(set, 2);

  // The creation reads its outputs once every variation is there: the old one is not among them,
  // so its address is never written and nothing uses its copy.
  const outputs = (
    await db.root<{ outputs: { index: number; materialId: string }[] }>(
      'select public.service_space_catalog_variant_outputs($1,$2,$3) outputs',
      [team, OWNER, set]
    )
  )[0]!.outputs;
  expect(outputs.map(output => output.materialId)).toEqual([first.output, remade, last.output]);
  expect(
    (
      await db.root('select 1 from private.catalog_video_r2_uses where copy_id=$1', [old.id])
    ).length
  ).toBe(0);

  // An unused copy leaves as every one does: an hour after it was planned the claim cancels it
  // before any transfer, and its object is queued for purge.
  await db.root(
    "update private.catalog_video_r2_copies set created_at=now()-interval '2 hours', next_attempt_at=now()-interval '2 hours' where id=$1",
    [old.id]
  );
  await db.root("select public.service_catalog_video_r2_claim('copy-early-test')");
  expect((await copiesOf(replaced.output))[0]).toMatchObject({
    state: 'failed',
    last_error: 'VIDEO_R2_CANCELED'
  });
  expect(
    (await db.root('select 1 from private.catalog_video_r2_purges where copy_ref=$1', [old.id]))
      .length
  ).toBe(1);
});

it('a canceled creation plans nothing more, and a copy it made ready retires after the grace window', async () => {
  const { set, key } = await creation(2);
  const made = await make(set, 0);
  const copy = (await copiesOf(made.output))[0]!;
  await db.root(
    "update private.catalog_video_r2_copies set state='ready', ready_at=now(), lease_owner=null, lease_until=null where id=$1",
    [copy.id]
  );
  await db.root('select public.service_cancel_space_catalog_variants($1,$2,$3)', [
    team,
    OWNER,
    key
  ]);
  const kicked = await kicks();

  // An output landing on the canceled set (a run that outlived the cancel) plans nothing.
  const late = (
    await db.root<{ id: string }>(
      "select (public.test_upload('late-output-key-0001', $1, 'Clip restitched.mp4', 'agent_output'))->>'id' id",
      [hex()]
    )
  )[0]!.id;
  await db.root(
    'update private.space_catalog_variants set output_material_id=$2 where set_id=$1 and ordinal=1',
    [set, late]
  );
  expect(await copiesOf(late)).toHaveLength(0);
  expect(await kicks()).toBe(kicked);

  await db.root(
    "update private.catalog_video_r2_copies set ready_at=now()-interval '7 hours' where id=$1",
    [copy.id]
  );
  await db.root('select public.service_catalog_video_r2_retire_orphans()');
  expect((await copiesOf(made.output))[0]!.state).toBe('retiring');
});

it('a creation already made, or a copy that cannot be planned, never fails the finalize', async () => {
  const done = await creation(1);
  await db.root("update private.catalog_generation_intents set state='registered' where id=$1", [
    done.intent
  ]);
  const late = (
    await db.root<{ id: string }>(
      "select (public.test_upload('after-made-output-01', $1, 'Clip restitched.mp4', 'agent_output'))->>'id' id",
      [hex()]
    )
  )[0]!.id;
  await db.root(
    'update private.space_catalog_variants set output_material_id=$2 where set_id=$1 and ordinal=0',
    [done.set, late]
  );
  expect(await copiesOf(late)).toHaveLength(0);

  const { set } = await creation(1);
  await db.root('update private.catalog_video_r2_config set enabled=false');
  try {
    const made = await make(set, 0);
    expect(await progress(set)).toMatchObject({ state: 'ready', registeredCount: 1 });
    expect(await copiesOf(made.output)).toHaveLength(0);
  } finally {
    await db.root('update private.catalog_video_r2_config set enabled=true');
  }
});

it('a Drive space is not reached', async () => {
  // New spaces are R2 only (create_team refuses Drive): an existing Drive space, as it stands.
  const drive = (
    await db.root<{ id: string }>(
      "with t as (insert into public.teams(name,owner_id) values('Drive space',$1) returning id), m as (insert into public.team_members(team_id,user_id,base_role) select id,$1,'admin' from t) select id from t",
      [OWNER]
    )
  )[0]!.id;
  expect(
    (await db.root<{ r2: boolean }>('select private.space_is_r2($1) r2', [drive]))[0]!.r2
  ).toBe(false);
  const credential = (
    await db.root<{ id: string }>(
      "insert into private.google_drive_credentials(google_permission_id,google_account_email,scope,vault_secret_id,connected_by) values('copy-early','early@soty.invalid','https://www.googleapis.com/auth/drive.file',gen_random_uuid(),$1) returning id",
      [OWNER]
    )
  )[0]!.id;
  const connection = (
    await db.root<{ id: string }>(
      "insert into public.team_drive_connections(team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state) values($1,$2,'root','Root','my_drive','connected') returning id",
      [drive, credential]
    )
  )[0]!.id;
  const video = async (name: string) =>
    (
      await db.root<{ id: string }>(
        "insert into public.team_materials(team_id,connection_id,drive_file_id,parent_folder_id,name,kind,category,mime_type,size_bytes) values($1,$2,$3,'root',$3,'file','video','video/mp4',4000000) returning id",
        [drive, connection, name]
      )
    )[0]!.id;
  const original = await video('drive-source.mp4');
  const intent = (
    await db.root<{ id: string }>(
      "insert into private.catalog_generation_intents(team_id,actor_id,video_material_id,request_key,request_digest,request_payload,variant) values($1,$2,$3,'product-catalog:'||gen_random_uuid(),'d','{}',1) returning id",
      [drive, OWNER, original]
    )
  )[0]!.id;
  const set = (
    await db.root<{ id: string }>(
      "insert into private.space_catalog_variant_sets(id,team_id,actor_id,catalog_intent_id,source_material_id,source_content_id,settings,settings_digest,variant_count) values(gen_random_uuid(),$1,$2,$3,$4,repeat('b',64),'{}',repeat('c',64),1) returning id",
      [drive, OWNER, intent, original]
    )
  )[0]!.id;
  await db.root(
    'insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id) values($1,0,gen_random_uuid(),$2)',
    [set, drive]
  );
  const kicked = await kicks();

  await db.root(
    'update private.space_catalog_variants set output_material_id=$2 where set_id=$1 and ordinal=0',
    [set, await video('drive-variation.mp4')]
  );

  expect(
    Number(
      (
        await db.root<{ n: string }>(
          'select count(*) n from private.catalog_video_r2_copies where team_id=$1',
          [drive]
        )
      )[0]!.n
    )
  ).toBe(0);
  expect(await kicks()).toBe(kicked);
  // Drive sets are their own tables, and the trigger is on the R2 one only.
  expect(
    await db.root<{ table: string }>(
      "select tgrelid::regclass::text \"table\" from pg_trigger where tgname='space_variant_registered_plans_copy'"
    )
  ).toEqual([{ table: 'private.space_catalog_variants' }]);
});
