import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * 20270312110000: what still names a task's file is found without reading the whole database.
 * The body it replaced runs beside it here: a wrong «nothing names it» trashes a file in use.
 */
const OWNER = 'c9600000-0000-4000-8000-000000000001';
const DRIVE = '1refDriveFile_0123456789-abcdefXYZ';
let db: TeamTestDb, material: string;

/** The body of 20261226180000, under another name. */
const formerBody = () => {
  const sql = readFileSync(
    'supabase/migrations/20261226180000_space_storage_attachments.sql',
    'utf8'
  );
  const start = sql.indexOf('create or replace function private.task_cleanup_has_reference(');
  const end = sql.indexOf('end $$;', start) + 'end $$;'.length;
  return sql
    .slice(start, end)
    .replace('private.task_cleanup_has_reference(', 'private.former_has_reference(');
};

/**
 * Puts one row naming the file into a table, asks both bodies, and takes everything back. Only the
 * keys to team_materials stay: the inventory of tables counts them. `p_column` null picks one.
 */
const PROBE = `
create function private.probe_reference(p_schema text, p_table text, p_column text, p_material uuid, p_drive text, p_nth integer)
returns table(column_name text, former boolean, current boolean, failure text) language plpgsql as $probe$
declare c record; k record; v_rel regclass := format('%I.%I', p_schema, p_table)::regclass; v_value text; v_extra text := ''; v_extra_value text := '';
begin
  select a.attname::text name, format_type(a.atttypid, a.atttypmod) kind into c
    from (select a.*, row_number() over (order by a.attnum) - 1 n, count(*) over () total from pg_attribute a
      where a.attrelid = v_rel and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
        and a.attname not in ('team_id', 'actor_id') and (p_table, a.attname) not in (('team_materials', 'id'), ('space_uploads', 'result_material_id'))
        and (p_column is null or a.attname = p_column)
        and a.atttypid in ('uuid'::regtype, 'text'::regtype, 'json'::regtype, 'jsonb'::regtype, 'uuid[]'::regtype, 'text[]'::regtype)) a
    where a.n = p_nth % a.total;
  if not found then return; end if;
  column_name := c.name;
  begin
    for k in select conname from pg_constraint where conrelid = v_rel and contype not in ('n', 't')
      and not (contype = 'f' and confrelid = 'public.team_materials'::regclass) loop
      execute format('alter table %s drop constraint if exists %I cascade', v_rel, k.conname);
    end loop;
    for k in select tgname from pg_trigger where tgrelid = v_rel and not tgisinternal and tgname <> 'task_cleanup_reference_fence' loop
      execute format('drop trigger if exists %I on %s cascade', k.tgname, v_rel);
    end loop;
    for k in select attname from pg_attribute where attrelid = v_rel and attnum > 0 and not attisdropped and attnotnull and attidentity = '' loop
      execute format('alter table %s alter column %I drop not null', v_rel, k.attname);
    end loop;
    v_value := case c.kind
      when 'uuid' then quote_literal(p_material) || '::uuid'
      when 'uuid[]' then format('array[%L]::uuid[]', p_material)
      when 'text[]' then format('array[%L]', 'a/' || coalesce(p_drive, p_material::text))
      when 'text' then quote_literal('some:link:' || coalesce(p_drive, p_material::text)) -- an index reads the third part of a key
      else format('%L::%s', jsonb_build_object('a', jsonb_build_array(jsonb_build_object('link', 'https://x.test/"' || coalesce(p_drive, p_material::text) || '"/y')))::text, c.kind) end;
    -- Both bodies skip a row of these two whose own operation or result is empty.
    if p_table = 'team_operation_intents' and c.name <> 'operation_id' then v_extra := ', operation_id'; v_extra_value := ', gen_random_uuid()'; end if;
    if p_table = 'space_uploads' and c.name <> 'result_material_id' then v_extra := ', result_material_id'; v_extra_value := ', gen_random_uuid()'; end if;
    if p_table = 'space_uploads' then execute format('alter table %s drop constraint if exists space_uploads_result_material_id_fkey', v_rel); end if;
    execute format('insert into %s (%I%s) values (%s%s)', v_rel, c.name, v_extra, v_value, v_extra_value);
    former := private.former_has_reference(p_material, p_drive);
    current := private.task_cleanup_has_reference(p_material, p_drive);
    raise exception 'taken back' using errcode = 'ZZ001';
  exception when sqlstate 'ZZ001' then failure := null;
    when others then failure := sqlerrm;
  end;
  return next;
end $probe$`;

type Probe = {
  place: string;
  former: boolean | null;
  current: boolean | null;
  failure: string | null;
};
/** One table after another inside the database; `column` null takes a different one in each. */
const probe = (where: string, column: string | null, drive: string | null) =>
  db.root<Probe>(
    `select t.table_name || '.' || p.column_name as place, p.former, p.current, p.failure
       from (select r.*, row_number() over (order by r.schema_name, r.table_name)::integer n
               from private.task_cleanup_reference_tables() r) t
      cross join lateral private.probe_reference(t.schema_name, t.table_name, $1, $2, $3, t.n) p
      where ${where} order by 1`,
    [column, material, drive]
  );

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: OWNER, email: 'references@example.invalid' });
  await db.root('insert into public.admin_users(user_id)values($1)', [OWNER]);
  const team = (
    await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('References')")
  )[0]!.id;
  await db.root('set session_replication_role = replica');
  material = (
    await db.root<{ id: string }>(
      "insert into public.team_materials(team_id,name,kind,mime_type,size_bytes,space_object_id,placement_state)values($1,'clip.mp4','file','video/mp4',7,gen_random_uuid(),'ready')returning id",
      [team]
    )
  )[0]!.id;
  // Its own upload: neither body takes that for a reference.
  await db.root(
    'insert into private.task_owned_uploads(material_id,team_id,task_id,actor_id,upload_operation_id,parent_folder_id)values($1,$2,gen_random_uuid(),$3,gen_random_uuid(),$4)',
    [material, team, OWNER, 'folder']
  );
  await db.root('set session_replication_role = origin');
  await db.root(formerBody());
  await db.root(PROBE);
}, 240_000);
afterAll(async () => {
  await db?.close();
});

const has = async (id: string, drive: string | null = null) =>
  (
    await db.root<{ former: boolean; current: boolean }>(
      'select private.former_has_reference($1,$2) former, private.task_cleanup_has_reference($1,$2) current',
      [id, drive]
    )
  )[0];

it('a file nothing names has no reference, by its id and by its Drive id', async () => {
  expect(await has(material)).toEqual({ former: false, current: false });
  expect(await has(material, DRIVE)).toEqual({ former: false, current: false });
});

// Ids of jobs, pictures and publications, and codes the server writes: no material ever stands there.
const POOL = ['catalog_image_journal', 'catalog_image_uses'];
const pool = POOL.map(name => `'${name}'`).join(',');

it('finds the file named in any table of the inventory, as the former body did', async () => {
  // A call for each table: all of them in one held the thread for 52-55 s on a hosted runner.
  const tables = await db.root<{ schema_name: string; table_name: string }>(
    `select schema_name, table_name from private.task_cleanup_reference_tables()
      where table_name not in ('team_operations','team_transfer_grants',${pool})`
  );
  const found: Probe[] = [];
  for (const table of tables)
    found.push(
      ...(await probe(
        `t.schema_name = '${table.schema_name}' and t.table_name = '${table.table_name}'`,
        null,
        null
      ))
    );
  expect(found.length).toBeGreaterThan(200);
  expect(found.filter(row => row.failure)).toEqual([]);
  expect(found.filter(row => !row.former || !row.current)).toEqual([]);
}, 240_000);

it.each([
  ['catalog_generation_intent_parts', 'value'],
  ['catalog_generation_intents', 'checkpoint'],
  ['catalog_generation_intents', 'request_payload'],
  ['catalog_image_selections', 'images'],
  ['team_product_catalogs', 'settings_snapshot'],
  ['analytics_events', 'properties'],
  ['agent_journal_records', 'props'],
  ['space_copy_map', 'old_id'],
  ['space_uploads', 'parent_material_id'],
  ['team_operation_intents', 'replace_material_id']
])('finds the file in %s.%s', async (table, column) => {
  const at = { place: `${table}.${column}`, former: true, current: true, failure: null };
  expect(await probe(`t.table_name = '${table}'`, column, null)).toEqual([at]);
  if (!column.endsWith('_id'))
    expect(await probe(`t.table_name = '${table}'`, column, DRIVE)).toEqual([at]);
});

it('an operation still running on the file is a reference, a finished one is not', async () => {
  for (const [state, expected] of [
    ['running', true],
    ['succeeded', false]
  ] as const) {
    await db.root('set session_replication_role = replica');
    await db.root(
      "insert into public.team_operations(team_id,actor_id,kind,state,source_material_id,idempotency_key,request_nonce,finished_at)select team_id,$2,'process',$3::text,id,'reference-'||$3::text,'reference-'||$3::text,case when $3::text='succeeded' then now() end from public.team_materials where id=$1",
      [material, OWNER, state]
    );
    await db.root('set session_replication_role = origin');
    expect(await has(material)).toEqual({ former: expected, current: expected });
    await db.root('delete from public.team_operations where source_material_id=$1', [material]);
  }
});

it("the file's own upload is no reference", async () => {
  await db.root('set session_replication_role = replica');
  const own = 'update private.task_owned_uploads set upload_operation_id=$2 where material_id=$1';
  await db.root(own, [material, material]);
  try {
    expect(
      await probe("t.table_name = 'team_operation_intents'", 'operation_id', null)
    ).toMatchObject([{ former: false, current: false, failure: null }]);
  } finally {
    await db.root(own, [material, 'c9600000-0000-4000-8000-0000000000aa']);
    await db.root('set session_replication_role = origin');
  }
});

// An R2 file has no upload operation, and the former body then overlooked every intent.
it.each(['replace_material_id', 'version_of_material_id'])(
  'an R2 file named by an operation in %s is kept',
  async column => {
    await db.root('set session_replication_role = replica');
    const own =
      'update private.task_owned_uploads set upload_operation_id=$2,space_upload_id=gen_random_uuid() where material_id=$1';
    await db.root(own, [material, null]);
    try {
      expect(await has(material)).toEqual({ former: false, current: false });
      expect(await probe("t.table_name = 'team_operation_intents'", column, null)).toMatchObject([
        { former: false, current: true, failure: null }
      ]);
    } finally {
      await db.root(own, [material, 'c9600000-0000-4000-8000-0000000000aa']);
      await db.root('set session_replication_role = origin');
    }
  }
);

// The one place it says less: what a journal wrote before the file existed cannot be about it.
it.each([
  ['analytics_events', 'created_at', 'properties'],
  ['agent_journal_records', 'received_at', 'props']
])('does not read %s from before the file', async (table, time, column) => {
  await db.root(
    `alter table public.${table} alter column ${time} set default now() - interval '8 days'`
  );
  try {
    expect(await probe(`t.table_name = '${table}'`, column, null)).toMatchObject([
      { former: true, current: false, failure: null }
    ]);
  } finally {
    await db.root(`alter table public.${table} alter column ${time} set default now()`);
  }
});

it('the server role may ask for the ids inside a value, a person may not', async () => {
  const [row] = await db.root<{ server: boolean; person: boolean }>(
    "select has_function_privilege('service_role','private.uuids_in(jsonb)','execute') server, has_function_privilege('authenticated','private.uuids_in(jsonb)','execute') person"
  );
  expect(row).toEqual({ server: true, person: false });
});

it('looks the picture pool up by its key, and reads its journal once a column is added', async () => {
  expect(await probe("t.table_name = 'catalog_image_uses'", 'catalog_attempt_id', null)).toEqual([
    { place: 'catalog_image_uses.catalog_attempt_id', former: true, current: true, failure: null }
  ]);
  await db.root('alter table private.catalog_image_journal add column note text');
  try {
    expect(await probe("t.table_name = 'catalog_image_journal'", 'note', null)).toEqual([
      { place: 'catalog_image_journal.note', former: true, current: true, failure: null }
    ]);
  } finally {
    await db.root('alter table private.catalog_image_journal drop column note');
  }
});

it('a table without its fence keeps every file', async () => {
  await db.root('alter table public.team_tasks disable trigger task_cleanup_reference_fence');
  try {
    expect(await has(material)).toEqual({ former: true, current: true });
  } finally {
    await db.root('alter table public.team_tasks enable trigger task_cleanup_reference_fence');
  }
});

it('the ids inside a value are the ones its text holds, wherever they stand', async () => {
  const a = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
  const b = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
  const [row] = await db.root<{ ids: string[]; none: string[] }>(
    "select private.uuids_in($1::jsonb) ids, private.uuids_in('{}') none",
    [JSON.stringify({ [a]: [`abc${b}def`, `t/${a}/o/${b}`, a.toUpperCase()] })]
  );
  expect(row!.ids).toEqual([a, b]);
  expect(row!.none).toEqual([]);
});

const LOOK = 'supabase/migrations/20270312110000_a_quick_look_for_references.sql';
const WITHOUT = 'supabase/migrations/20270407100000_references_without_id_indexes.sql';
const bodyIn = (file: string) => {
  const sql = readFileSync(file, 'utf8');
  const start = sql.indexOf('create or replace function private.task_cleanup_has_reference(');
  expect(start).toBeGreaterThan(0);
  return sql.slice(start, sql.indexOf('end $$;', start) + 'end $$;'.length);
};
const idIndexes = async () =>
  (
    await db.root<{ name: string }>(
      "select indexname::text as name from pg_indexes where indexname like '%\\_uuids\\_idx' order by 1"
    )
  ).map(row => row.name);
const liveBody = async () =>
  (
    await db.root<{ body: string }>(
      "select pg_get_functiondef('private.task_cleanup_has_reference(uuid,text)'::regprocedure) body"
    )
  )[0]!.body;

it('both migrations leave one body, and no index of the ids', async () => {
  expect(bodyIn(WITHOUT)).toBe(bodyIn(LOOK));
  expect(await idIndexes()).toEqual([]);
});

it('a database that built the indexes comes to the same state', async () => {
  const clean = await liveBody();
  for (const [table, column] of [
    ['private.catalog_generation_intent_parts', 'value'],
    ['private.catalog_generation_intents', 'checkpoint'],
    ['private.catalog_image_selections', 'images'],
    ['public.team_product_catalogs', 'settings_snapshot']
  ])
    await db.root(
      `create index ${table!.split('.')[1]}_uuids_idx on ${table} using gin (private.uuids_in(${column}))`
    );
  expect(await idIndexes()).toHaveLength(4);
  await db.root(
    formerBody().replace('private.former_has_reference(', 'private.task_cleanup_has_reference(')
  );
  expect(await liveBody()).not.toBe(clean);
  const statements = readFileSync(WITHOUT, 'utf8');
  for (const drop of statements.match(/^drop index if exists .*;$/gm)!) await db.root(drop);
  await db.root(bodyIn(WITHOUT));
  expect(await idIndexes()).toEqual([]);
  expect(await liveBody()).toBe(clean);
});
