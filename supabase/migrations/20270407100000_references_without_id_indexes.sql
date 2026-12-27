-- The search for what still names a task's file does without its four indexes of ids.
--
-- 20270312110000 first built them, and a database that took it then has them still. They made every
-- change of a catalog creation dearer and did nothing for a Drive file. That migration no longer
-- builds them; this one brings such a database to the same state. Where they never were, it changes
-- nothing: the body below is the one of 20270312110000, word for word (a test holds them equal).
--
-- `private.uuids_in` and the index of the journal stay. No row changes. Reverse step in ROLLBACK.md.

set local lock_timeout = '1950ms';

drop index if exists private.catalog_generation_intent_parts_uuids_idx;
drop index if exists private.catalog_generation_intents_uuids_idx;
drop index if exists private.catalog_image_selections_uuids_idx;
drop index if exists public.team_product_catalogs_uuids_idx;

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

  -- Whole catalogs, the smallest table first. `offset 0`: a value is unpacked and written out once.
  if exists (select 1 from (select x.images::text as cells from private.catalog_image_selections x offset 0) x
      where position(p_material::text in x.cells) > 0 or position(p_drive in x.cells) > 0)
    or exists (select 1 from (select x.settings_snapshot::text as cells from public.team_product_catalogs x offset 0) x
      where position(p_material::text in x.cells) > 0 or position(p_drive in x.cells) > 0)
    or exists (select 1 from (select x.checkpoint::text as cells from private.catalog_generation_intents x offset 0) x
      where position(p_material::text in x.cells) > 0 or position(p_drive in x.cells) > 0)
    or exists (select 1 from (select x.value::text as cells from private.catalog_generation_intent_parts x offset 0) x
      where position(p_material::text in x.cells) > 0 or position(p_drive in x.cells) > 0)
  then return true; end if;

  return exists (select 1 from private.team_transfer_grants g where g.material_id = p_material and g.revoked_at is null and g.expires_at > clock_timestamp()
      and not exists (select 1 from private.task_owned_uploads u where u.material_id = p_material and u.upload_operation_id = g.operation_id and g.purpose = 'finalize'))
    or exists (select 1 from public.team_operations o where o.state in ('pending', 'running')
      and not exists (select 1 from private.task_attachment_cleanup c where c.operation_id = o.id and c.state = 'claimed')
      and (o.source_material_id = p_material or o.destination_folder_id = p_material or o.result_material_id = p_material));
end $$;
