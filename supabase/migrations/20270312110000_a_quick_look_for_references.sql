-- Looking for what still names a task's file no longer reads the whole database.
--
-- Before a file a task let go goes to the trash, private.task_cleanup_has_reference looks for its
-- id in every table that may name a material (about 250). It turned every row into jsonb two or
-- three times, the 10 MB rows of a catalog among them: over 40 s a file on the beta database, with
-- the material locked, and on production all of public.analytics_events as well.
--
-- The search is not narrowed to the file's space: another space can name the file
-- (private.space_copy_map.old_id does). One answer changes, towards keeping: the intents of
-- operations were overlooked for an R2 file (`operation_id = null`) and now count, as for a Drive
-- file. Otherwise only the way changes:
--
-- * a row is turned into text once, without its team_id and actor_id, as before;
-- * the four jsonb columns that hold whole catalogs are found by an index of the ids inside them
--   (`private.uuids_in`). A Drive id is no uuid: for a Drive file those columns are still read;
-- * a row of the two logs is written once and stamped by the database, so one older than the file
--   cannot name an id that did not exist yet: only the file's lifetime is read, by an index;
-- * two large tables of the picture pool are looked up by key or left out while their columns are
--   exactly the ones known here, none of which can hold a material's id.
--
-- The indexes are built under a lock that stops writes to their tables. On a large database make the
-- function and then the indexes beforehand, `concurrently` and under the same names: they are skipped here.

set local lock_timeout = '350ms';

create or replace function private.uuids_in(p_value jsonb) returns uuid[]
language sql immutable strict parallel safe cost 10000 set search_path = '' as $$
  select coalesce(array_agg(distinct m[1]::uuid), '{}'::uuid[])
  from pg_catalog.regexp_matches(p_value::text, '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})', 'g') as m
$$;
revoke all on function private.uuids_in(jsonb) from public, anon, authenticated;
-- Whoever writes these tables computes the index.
grant execute on function private.uuids_in(jsonb) to service_role;

create index if not exists catalog_generation_intent_parts_uuids_idx on private.catalog_generation_intent_parts using gin (private.uuids_in(value));
create index if not exists catalog_generation_intents_uuids_idx on private.catalog_generation_intents using gin (private.uuids_in(checkpoint));
create index if not exists catalog_image_selections_uuids_idx on private.catalog_image_selections using gin (private.uuids_in(images));
create index if not exists team_product_catalogs_uuids_idx on public.team_product_catalogs using gin (private.uuids_in(settings_snapshot));
-- Without this every ANALYZE would read the ids of every catalog again.
alter index private.catalog_generation_intent_parts_uuids_idx alter column 1 set statistics 0;
alter index private.catalog_generation_intents_uuids_idx alter column 1 set statistics 0;
alter index private.catalog_image_selections_uuids_idx alter column 1 set statistics 0;
alter index public.team_product_catalogs_uuids_idx alter column 1 set statistics 0;
create index if not exists agent_journal_records_received_brin on public.agent_journal_records using brin (received_at);

create or replace function private.task_cleanup_has_reference(p_material uuid, p_drive text) returns boolean
language plpgsql set search_path = '' as $$
declare
  t record; used boolean; own text; born timestamptz; skipped text;
begin
  -- Any missing fence is a coverage gap; retain rather than guess after a schema change.
  if not private.task_cleanup_coverage_verified() then return true; end if;
  select u.upload_operation_id::text into own from private.task_owned_uploads u where u.material_id = p_material;
  -- A week to spare: the Drive id is older than the row that names it.
  select m.created_at - interval '7 days' into born from public.team_materials m where m.id = p_material;

  for t in
    select r.schema_name, r.table_name, c.cells, c.known
    from private.task_cleanup_reference_tables() r
    cross join lateral (
      select string_agg(format('x.%I', a.attname), ',' order by a.attnum) filter (
          where a.attname not in ('team_id', 'actor_id')
          and (r.schema_name, r.table_name, a.attname) not in (('private', 'catalog_generation_intent_parts', 'value'), ('private', 'catalog_generation_intents', 'checkpoint'),
            ('private', 'catalog_image_selections', 'images'), ('public', 'team_product_catalogs', 'settings_snapshot'))) as cells,
        string_agg(a.attname || ':' || format_type(a.atttypid, null), ',' order by a.attname::text collate "C") as known
      from pg_catalog.pg_attribute a
      where a.attrelid = format('%I.%I', r.schema_name, r.table_name)::regclass and a.attnum > 0 and not a.attisdropped
    ) c
    where r.table_name not in ('team_operations', 'team_transfer_grants')
  loop
    -- Ids of jobs, pictures and publications, and codes of the server.
    if t.schema_name = 'private' and t.table_name = 'catalog_image_journal' and t.known = 'actor_id:uuid,code:text,entry_id:uuid,job_id:uuid,occurred_at:timestamp with time zone,'
      || 'publication_id:uuid,received_at:timestamp with time zone,seq:bigint,stage:text,team_id:uuid' then continue; end if;
    -- publication_id has a foreign key; row_identity is «create|growth|refresh:<number>».
    if t.schema_name = 'private' and t.table_name = 'catalog_image_uses' and t.known = 'catalog_attempt_id:uuid,created_at:timestamp with time zone,publication_id:uuid,'
      || 'row_identity:text,state:text,team_id:uuid' then
      if exists (select 1 from private.catalog_image_uses x where x.catalog_attempt_id = p_material) then return true; end if;
      continue;
    end if;
    skipped := case t.table_name
      when 'team_materials' then 'x.id <> $1'
      -- The upload that brought the file. An R2 file has no such operation: every intent counts.
      when 'team_operation_intents' then 'x.operation_id::text is distinct from $3'
      when 'space_uploads' then 'not (x.result_material_id = $1 and x.parent_material_id is distinct from $1)'
      when 'analytics_events' then '($4 is null or x.created_at >= $4)'
      when 'agent_journal_records' then '($4 is null or x.received_at >= $4)'
      else 'true' end;
    execute format('select exists (select 1 from (select row(%s)::text as cells from %I.%I x where %s offset 0) x '
      'where position($1::text in x.cells) > 0 or position($2 in x.cells) > 0)', t.cells, t.schema_name, t.table_name, skipped)
      into used using p_material, p_drive, own, born;
    if used then return true; end if;
  end loop;

  if exists (select 1 from private.catalog_generation_intent_parts x where private.uuids_in(x.value) @> array[p_material])
    or exists (select 1 from private.catalog_generation_intents x where private.uuids_in(x.checkpoint) @> array[p_material])
    or exists (select 1 from private.catalog_image_selections x where private.uuids_in(x.images) @> array[p_material])
    or exists (select 1 from public.team_product_catalogs x where private.uuids_in(x.settings_snapshot) @> array[p_material])
  then return true; end if;
  if p_drive is not null and (
    exists (select 1 from public.team_product_catalogs x where position(p_drive in x.settings_snapshot::text) > 0)
    or exists (select 1 from private.catalog_image_selections x where position(p_drive in x.images::text) > 0)
    or exists (select 1 from private.catalog_generation_intents x where position(p_drive in x.checkpoint::text) > 0)
    or exists (select 1 from private.catalog_generation_intent_parts x where position(p_drive in x.value::text) > 0)
  ) then return true; end if;

  return exists (select 1 from private.team_transfer_grants g where g.material_id = p_material and g.revoked_at is null and g.expires_at > clock_timestamp()
      and not exists (select 1 from private.task_owned_uploads u where u.material_id = p_material and u.upload_operation_id = g.operation_id and g.purpose = 'finalize'))
    or exists (select 1 from public.team_operations o where o.state in ('pending', 'running')
      and not exists (select 1 from private.task_attachment_cleanup c where c.operation_id = o.id and c.state = 'claimed')
      and (o.source_material_id = p_material or o.destination_folder_id = p_material or o.result_material_id = p_material));
end $$;
