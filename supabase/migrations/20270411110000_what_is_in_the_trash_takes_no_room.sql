-- What a person puts in the trash of an R2 space gives its room back at once, and takes it again when
-- it is restored. The files themselves stay for as long as the trash promises.
--
-- A file: its reference stops counting (public.space_object_refs.counted).
-- A catalog: its feed, public videos and pictures stop counting, and the copies Soty re-stitched for
-- it go into the trash under it and come back with it. What an active catalog, a launch or a task
-- needs stays where it is, and counts.
--
-- What lies in the trash today follows by itself: the sweeper takes it up in portions, a few seconds
-- a minute (private.space_trash_settle_waiting). Nothing is moved here.
begin;
set local lock_timeout = '1900ms';

create function pg_temp.patch_body(p_function regprocedure, p_from text, p_to text) returns void
language plpgsql as $$
declare v_body text := pg_catalog.pg_get_functiondef(p_function);
begin
  if position(p_to in v_body) > 0 then return; end if;
  if (length(v_body) - length(replace(v_body, p_from, ''))) <> length(p_from) then
    raise exception 'TRASH_ROOM_BODY_MOVED' using errcode = '55000', detail = p_function::text || ': ' || left(p_from, 80);
  end if;
  execute replace(v_body, p_from, p_to);
end;
$$;

-- 1. How long the trash keeps ----------------------------------------------------------------------
create or replace function private.space_trash_until(p_trashed_at timestamptz) returns timestamptz
language sql stable as $$ select p_trashed_at + interval '7 days' $$;
revoke all on function private.space_trash_until(timestamptz) from public, anon, authenticated, service_role;

-- 2. Files -----------------------------------------------------------------------------------------
select pg_temp.patch_body('private.space_material_ref_sync(uuid)'::regprocedure,
$a$  values (m.space_object_id, 'material', p_material, m.team_id, v_category, true)
  on conflict (object_id, owner_kind, owner_id) do update set category = excluded.category
  where public.space_object_refs.category is distinct from excluded.category;$a$,
$b$  -- 20270411110000: a file in the trash takes no room.
  values (m.space_object_id, 'material', p_material, m.team_id, v_category, v_category <> 'trash')
  on conflict (object_id, owner_kind, owner_id) do update set category = excluded.category, counted = excluded.counted
  where public.space_object_refs.category is distinct from excluded.category
     or public.space_object_refs.counted is distinct from excluded.counted;$b$);

-- Two people stored the same bytes: whose file goes to the trash no longer pays for the other's.
select pg_temp.patch_body('private.space_payer_changed()'::regprocedure,
$a$  if tg_op = 'DELETE' then
    perform private.space_object_recharge(old.object_id, true);$a$,
$b$  if tg_table_name = 'space_object_refs' then
    perform private.space_object_recharge(old.object_id, true);$b$);
drop trigger if exists space_object_refs_payer_counted on public.space_object_refs;
create trigger space_object_refs_payer_counted after update of counted on public.space_object_refs
  for each row when (old.owner_kind = 'material' and old.counted is distinct from new.counted)
  execute function private.space_payer_changed();

-- 3. Public videos and pictures of catalogs --------------------------------------------------------
-- Nobody has taken it yet, or somebody outside the trash has.
create or replace function private.space_public_copy_wanted(p_copy uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from private.catalog_video_r2_uses link where link.copy_id = p_copy)
    or exists (select 1 from private.catalog_video_r2_uses link
                 join public.team_materials record on record.id = link.catalog_material_id
                where link.copy_id = p_copy and record.lifecycle <> 'trashed');
$$;
create or replace function private.space_launch_image_wanted(p_image uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from private.launch_creative_image_uses link where link.image_id = p_image)
    or exists (select 1 from private.launch_creative_image_uses link
                 join public.team_materials record on record.id = link.catalog_material_id
                where link.image_id = p_image and record.lifecycle <> 'trashed');
$$;

select pg_temp.patch_body('private.space_catalog_copy_ledger()'::regprocedure,
$a$  elsif new.state in ('ready', 'retiring') and not new.space_counted then
    update public.space_storage_reservations set state = 'committed', settled_at = clock_timestamp()
     where operation_id = new.id and state in ('reserved', 'uncertain');
    perform private.space_usage_add(new.team_id, 'catalogs', new.size_bytes, 1, 0);
    new.space_counted := true;$a$,
$b$  elsif new.state = 'retiring' and new.space_counted then
    -- 20270411110000: nobody uses it any more; it only waits to be erased.
    perform private.space_catalog_copy_uncount(new.team_id, new.size_bytes);
    new.space_counted := false;
  elsif new.state in ('ready', 'retiring') and not new.space_counted then
    update public.space_storage_reservations set state = 'committed', settled_at = clock_timestamp()
     where operation_id = new.id and state in ('reserved', 'uncertain');
    if new.state = 'ready' and private.space_public_copy_wanted(new.id) then
      perform private.space_usage_add(new.team_id, 'catalogs', new.size_bytes, 1, 0);
      new.space_counted := true;
    end if;$b$);
select pg_temp.patch_body('private.space_creative_image_ledger()'::regprocedure,
$a$  if new.state in ('ready', 'retiring') and not new.space_counted and new.size_bytes is not null then$a$,
$b$  -- 20270411110000: a picture nobody uses, or only the trash, takes no room.
  if new.state = 'retiring' and new.space_counted then
    perform private.space_catalog_copy_uncount(new.team_id, old.size_bytes);
    new.space_counted := false;
  elsif new.state = 'ready' and not new.space_counted and new.size_bytes is not null
     and private.space_launch_image_wanted(new.id) then$b$);

create or replace function private.space_public_copy_recount(p_copy uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  c private.catalog_video_r2_copies%rowtype;
  v_wanted boolean;
begin
  select * into c from private.catalog_video_r2_copies where id = p_copy for update;
  if not found or c.state not in ('ready', 'retiring') or not private.space_is_r2(c.team_id) then return; end if;
  v_wanted := c.state = 'ready' and private.space_public_copy_wanted(c.id);
  if v_wanted = c.space_counted then return; end if;
  if v_wanted then
    perform private.space_usage_add(c.team_id, 'catalogs', c.size_bytes, 1, 0);
  else
    perform private.space_catalog_copy_uncount(c.team_id, c.size_bytes);
  end if;
  update private.catalog_video_r2_copies set space_counted = v_wanted where id = c.id;
end;
$$;
create or replace function private.space_launch_image_recount(p_image uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  i private.launch_creative_images%rowtype;
  v_wanted boolean;
begin
  select * into i from private.launch_creative_images where id = p_image for update;
  if not found or i.state not in ('ready', 'retiring') or i.size_bytes is null
     or not private.space_is_r2(i.team_id) then return; end if;
  v_wanted := i.state = 'ready' and private.space_launch_image_wanted(i.id);
  if v_wanted = i.space_counted then return; end if;
  if v_wanted then
    perform private.space_usage_add(i.team_id, 'catalogs', i.size_bytes, 1, 0);
  else
    perform private.space_catalog_copy_uncount(i.team_id, i.size_bytes);
  end if;
  update private.launch_creative_images set space_counted = v_wanted where id = i.id;
end;
$$;

-- A copy only the trash held, taken by an active catalog, counts again; and the other way round.
create or replace function private.space_public_use_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'catalog_video_r2_uses' then
    -- A copy nobody uses any more is set aside by its own trigger (private.catalog_video_r2_use_removed).
    if tg_op <> 'INSERT' and exists (select 1 from private.catalog_video_r2_uses link where link.copy_id = old.copy_id) then
      perform private.space_public_copy_recount(old.copy_id);
    end if;
    if tg_op <> 'DELETE' and (tg_op = 'INSERT' or new.copy_id <> old.copy_id) then
      perform private.space_public_copy_recount(new.copy_id);
    end if;
  elsif tg_op = 'DELETE' then
    perform private.space_launch_image_recount(old.image_id);
  else
    perform private.space_launch_image_recount(new.image_id);
  end if;
  return null;
end;
$$;
drop trigger if exists space_public_use_changed on private.catalog_video_r2_uses;
create trigger space_public_use_changed after insert or delete or update of copy_id
  on private.catalog_video_r2_uses for each row execute function private.space_public_use_changed();
drop trigger if exists space_public_use_changed on private.launch_creative_image_uses;
create trigger space_public_use_changed after insert or delete
  on private.launch_creative_image_uses for each row execute function private.space_public_use_changed();

-- 4. The feed, and what says that a catalog has left ------------------------------------------------
-- A row here: the catalog is in the trash and takes no room. A trashed catalog without a row, or an
-- active one with it, is still to be settled.
create table if not exists private.space_catalog_uncounted (
  catalog_id uuid primary key,
  team_id uuid not null references public.teams (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists space_catalog_uncounted_team on private.space_catalog_uncounted (team_id);
alter table private.space_catalog_uncounted enable row level security;
revoke all on private.space_catalog_uncounted from public, anon, authenticated, service_role;
-- It keeps no file in use, so the search for files of finished tasks may pass it by. Without this line
-- that search stops for the whole database (private.task_cleanup_coverage_verified).
select pg_temp.patch_body('private.task_cleanup_exempt_tables()'::regprocedure,
$a$    ('private', 'space_author_usage', 'team_id,user_id,category', 'stored bytes, not the file that shows them'),
$a$,
$b$    ('private', 'space_author_usage', 'team_id,user_id,category', 'stored bytes, not the file that shows them'),
    ('private', 'space_catalog_uncounted', 'catalog_id,team_id', 'stored bytes, not the file that shows them'),
$b$);

select pg_temp.patch_body('public.service_record_catalog_feed(uuid,text,bigint,bigint)'::regprocedure,
$a$  perform private.space_usage_add(c.team_id, 'catalogs', p_bytes - c.feed_bytes,
    case when c.feed_revision = 0 then 1 else 0 end, 0);$a$,
$b$  -- 20270411110000: the feed of a catalog in the trash takes no room.
  if not exists (select 1 from private.space_catalog_uncounted gone where gone.catalog_id = p_catalog) then
    perform private.space_usage_add(c.team_id, 'catalogs', p_bytes - c.feed_bytes,
      case when c.feed_revision = 0 then 1 else 0 end, 0);
  end if;$b$);
-- On a delete this one runs first (by its name), private.catalog_feed_released after it.
select pg_temp.patch_body('private.catalog_feed_author_ledger()'::regprocedure,
$a$  if old.feed_bytes > 0 and old.created_by is not null then$a$,
$b$  if exists (select 1 from private.space_catalog_uncounted gone where gone.catalog_id = old.material_id) then
    if tg_op = 'DELETE' and (old.feed_id is null or old.feed_revision <= 0) then
      delete from private.space_catalog_uncounted where catalog_id = old.material_id;
    end if;
    return null;
  end if;
  if old.feed_bytes > 0 and old.created_by is not null then$b$);
select pg_temp.patch_body('private.catalog_feed_released()'::regprocedure,
$a$  update public.space_storage_usage set$a$,
$b$  delete from private.space_catalog_uncounted where catalog_id = old.material_id;
  if found then return old; end if;
  update public.space_storage_usage set$b$);

-- 5. A catalog and its copies ----------------------------------------------------------------------
-- Does anyone but its own catalog need this copy? Another catalog, a launch, a task, a shared link, or
-- a person who made it theirs: gave it a name, a place, a note, a label of its own. The name and the place Soty
-- gave are read from the run that made the copy; without that run only the rest is asked.
create or replace function private.restitch_copy_kept_by_person(p_team uuid, p_material uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.launch_output_retained(p_team, p_material)
    or exists (select 1 from public.team_task_attachments attached where attached.material_id = p_material)
    or exists (select 1 from public.space_share_links link
                where link.material_id = p_material and link.revoked_at is null)
    -- A copy is born with the labels of its original: those are not a person's word about the copy.
    or exists (
      select 1 from public.team_material_label_links label
       where label.material_id = p_material and not exists (
         select 1 from public.team_material_links born
          where born.team_id = p_team and born.derivative_material_id = p_material and born.relation = 'processed_from'
            and (label.attached_at <= born.created_at or exists (
              select 1 from public.team_material_label_links original
               where original.material_id = born.source_material_id and original.label_id = label.label_id)))
         -- The original may be gone, and that link with it; the run that made the copy is still known.
         and not exists (
         select 1 from public.team_operations made
          join private.team_operation_intents intent on intent.operation_id = made.id
          where made.team_id = p_team and made.result_material_id = p_material and made.kind = 'process'
            and made.state = 'succeeded' and intent.tool_id = 'restitch' and label.attached_at <= made.finished_at))
    -- A file made out of it by hand; what the batch window made for it is the queue's.
    or exists (
      select 1 from public.team_material_links link
       where link.team_id = p_team and link.source_material_id = p_material
         and link.tool_id is distinct from 'transcription'
         and not exists (select 1 from public.team_library_results result
                          where result.source_material_id = p_material and result.material_id = link.derivative_material_id)
         and not exists (select 1 from public.team_materials text
                          where text.id = link.derivative_material_id and text.companion_of = p_material
                            and text.companion_kind = 'transcript'))
    or exists (
      select 1 from public.team_materials file
       where file.id = p_material and file.team_id = p_team
         and (coalesce(file.note, '') <> '' or file.tag_color is not null or cardinality(file.tags) > 0
           or coalesce(file.offer, '') <> '' or file.geo is not null
           or exists (
             select 1 from (
               select made.id, made.destination_folder_id as folder, intent.expected_name as name
                 from public.team_operations made
                 join private.team_operation_intents intent on intent.operation_id = made.id
                where made.team_id = p_team and made.result_material_id = p_material
                  and made.kind = 'process' and made.state = 'succeeded' and intent.tool_id = 'restitch'
                order by made.finished_at desc nulls last limit 1) run
              where not (file.name = run.name or exists (
                      select 1 from public.space_uploads upload
                       where upload.team_id = p_team and upload.result_material_id = p_material and upload.name = file.name))
                 or not (run.folder is null or file.parent_folder_id = run.folder::text or exists (
                      select 1 from public.space_uploads upload
                       where upload.team_id = p_team and upload.result_material_id = p_material
                         and upload.parent_material_id::text = file.parent_folder_id)))));
$$;

create or replace function private.restitch_copy_taken(p_team uuid, p_material uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.space_material_in_live_catalog(p_team, p_material)
    or private.restitch_copy_kept_by_person(p_team, p_material);
$$;
revoke all on function private.restitch_copy_taken(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.restitch_copy_kept_by_person(uuid, uuid) from public, anon, authenticated, service_role;

-- The files Soty made for this catalog.
create or replace function private.space_catalog_own_copies(p_team uuid, p_catalog uuid) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select variant.output_material_id
    from private.space_catalog_variant_sets made
    join private.space_catalog_variants variant on variant.set_id = made.id
   where made.team_id = p_team and made.state <> 'canceled' and variant.output_material_id is not null
     and (made.catalog_material_id = p_catalog or made.round_catalog_id = p_catalog)
  union
  select copy.material_id from public.team_catalog_restitch_copies copy
   where copy.team_id = p_team and copy.catalog_material_id = p_catalog;
$$;

-- Brings a catalog's files and room in line with where the catalog is. Asked twice, it does nothing
-- the second time. Answers how many files it moved.
create or replace function private.space_catalog_settle(p_team uuid, p_catalog uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  own record;
  v_copies uuid[];
  v_moved uuid[] := '{}';
  v_root text;
  v_id uuid;
  v_flip boolean;
  v_busy boolean;
begin
  select material.lifecycle, material.trashed_at, record.feed_id, record.feed_bytes, record.feed_revision, record.created_by
    into own
    from public.team_product_catalogs record
    join public.team_materials material on material.id = record.material_id
   where record.material_id = p_catalog and record.team_id = p_team and material.connection_id is null
     for no key update of record;
  if not found or not private.space_is_r2(p_team) then return 0; end if;
  select coalesce(array_agg(made.id), '{}') into v_copies from private.space_catalog_own_copies(p_team, p_catalog) made(id);
  -- Whoever finishes or erases a public copy holds its row and then asks for the space's numbers. Here
  -- the numbers may be held already, so a copy is never waited for: with one busy, the files move now
  -- and the room is settled by the sweeper.
  with mine as (
    select distinct link.copy_id from private.catalog_video_r2_uses link where link.catalog_material_id = p_catalog
  ), held as (
    select copy.id from private.catalog_video_r2_copies copy
     where copy.id in (select mine.copy_id from mine) order by copy.id for update skip locked
  )
  select (select count(*) from mine) <> (select count(*) from held) into v_busy;
  if not v_busy then
    with mine as (
      select distinct link.image_id from private.launch_creative_image_uses link where link.catalog_material_id = p_catalog
    ), held as (
      select image.id from private.launch_creative_images image
       where image.id in (select mine.image_id from mine) order by image.id for update skip locked
    )
    select (select count(*) from mine) <> (select count(*) from held) into v_busy;
  end if;

  if own.lifecycle = 'trashed' then
    with went as (
      update public.team_materials copy
         set lifecycle = 'trashed', trashed_at = own.trashed_at, folder_trash_root = p_catalog, placement_state = 'ready'
       where copy.id = any(v_copies) and copy.team_id = p_team and copy.connection_id is null and copy.kind = 'file'
         and copy.lifecycle = 'active' and not private.restitch_copy_taken(p_team, copy.id)
      returning copy.id
    ), along as (
      -- A copy's transcript lies with it.
      update public.team_materials companion
         set lifecycle = 'trashed', trashed_at = own.trashed_at, folder_trash_root = p_catalog, placement_state = 'ready'
        from went
       where companion.team_id = p_team and companion.companion_of = went.id and companion.companion_kind = 'transcript'
         and companion.connection_id is null and companion.lifecycle = 'active'
      returning companion.id
    ), told as (
      insert into public.team_catalog_events (team_id, material_id, event_kind)
      select p_team, gone.id, 'tombstoned' from (select id from went union all select id from along) gone
      returning material_id
    )
    select coalesce(array_agg(told.material_id), '{}') into v_moved from told;
    if v_busy then return cardinality(v_moved); end if;
    insert into private.space_catalog_uncounted (catalog_id, team_id) values (p_catalog, p_team)
    on conflict (catalog_id) do nothing;
    v_flip := found;
    if v_flip and own.feed_id is not null and own.feed_revision > 0 then
      perform private.space_catalog_copy_uncount(p_team, own.feed_bytes);
    end if;
    if v_flip and own.feed_bytes > 0 and own.created_by is not null then
      perform private.space_author_add(p_team, own.created_by, 'catalogs', -own.feed_bytes, -1);
    end if;
  else
    -- Its copies may lie under another trashed catalog that shared them, or by themselves.
    v_copies := array(
      select copy.id from public.team_materials copy
       where copy.id = any(v_copies) and copy.team_id = p_team and copy.lifecycle = 'trashed'
         and (copy.folder_trash_root is null or exists (
           select 1 from public.team_materials root
            where root.id = copy.folder_trash_root and root.companion_kind = 'product_catalog')));
    update public.team_materials companion set folder_trash_root = p_catalog
     where companion.team_id = p_team and companion.companion_of = any(v_copies) and companion.lifecycle = 'trashed'
       and companion.companion_kind = 'transcript' and companion.folder_trash_root is not null;
    perform private.space_restore_transcripts_apart(p_team, array[p_catalog]);
    with came as (
      update public.team_materials material
         set lifecycle = 'active', trashed_at = null, folder_trash_root = null, missing_at = null, placement_state = 'ready'
       where material.team_id = p_team and material.connection_id is null and material.lifecycle = 'trashed'
         and (material.id = any(v_copies) or material.folder_trash_root = p_catalog)
      returning material.id
    ), told as (
      insert into public.team_catalog_events (team_id, material_id, event_kind)
      select p_team, came.id, 'upserted' from came
      returning material_id
    )
    select coalesce(array_agg(told.material_id), '{}') into v_moved from told;
    -- What lay in a folder that is gone or still in the trash comes back in the root.
    select storage_root_material_id::text into v_root from public.teams where id = p_team;
    update public.team_materials material set parent_folder_id = v_root
     where material.id = any(v_moved) and material.parent_folder_id is not null and material.parent_folder_id <> v_root
       and not exists (select 1 from public.team_materials folder
                        where folder.id = material.parent_folder_id::uuid and folder.lifecycle = 'active');
    if v_busy then return cardinality(v_moved); end if;
    delete from private.space_catalog_uncounted where catalog_id = p_catalog;
    v_flip := found;
    if v_flip and own.feed_id is not null and own.feed_revision > 0 then
      perform private.space_usage_add(p_team, 'catalogs', own.feed_bytes, 1, 0);
    end if;
    if v_flip and own.feed_bytes > 0 and own.created_by is not null then
      perform private.space_author_add(p_team, own.created_by, 'catalogs', own.feed_bytes, 1);
    end if;
  end if;

  for v_id in select distinct link.copy_id from private.catalog_video_r2_uses link
               where link.catalog_material_id = p_catalog order by link.copy_id loop
    perform private.space_public_copy_recount(v_id);
  end loop;
  for v_id in select distinct link.image_id from private.launch_creative_image_uses link
               where link.catalog_material_id = p_catalog order by link.image_id loop
    perform private.space_launch_image_recount(v_id);
  end loop;
  return cardinality(v_moved);
end;
$$;

-- One catalog's trouble is written down and tried again later; what the person asked for still happens.
create or replace function private.space_catalog_settle_quietly(p_team uuid, p_catalog uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_moved integer;
begin
  v_moved := private.space_catalog_settle(p_team, p_catalog);
  perform private.clear_settle_row_failure('space_catalog_settle', p_catalog);
  return v_moved;
exception
when lock_not_available or deadlock_detected then
  return 0; -- Somebody works on it this moment: the sweeper comes back in a minute.
when others then
  perform private.note_settle_row_failure('space_catalog_settle', p_catalog, sqlstate, sqlerrm);
  return 0;
end;
$$;

-- After a move to the trash. What two seconds do not suffice for, the sweeper finishes.
select pg_temp.patch_body('private.space_trash_companions(uuid,uuid[])'::regprocedure,
$a$     and video.lifecycle = 'trashed' and video.folder_trash_root is null;
end;$a$,
$b$     and video.lifecycle = 'trashed' and video.folder_trash_root is null;
  -- 20270411110000: every catalog among them leaves with the copies Soty made for it.
  declare
    v_catalog uuid;
    v_until constant timestamptz := pg_catalog.clock_timestamp() + interval '2 seconds';
  begin
    for v_catalog in
      select record.id from public.team_materials record
       where record.team_id = p_team and record.connection_id is null and record.lifecycle = 'trashed'
         and record.companion_kind = 'product_catalog'
         and (record.id = any(p_ids) or record.folder_trash_root = any(p_ids || array(
           select chosen.folder_trash_root from public.team_materials chosen
            where chosen.id = any(p_ids) and chosen.folder_trash_root is not null)))
         and not exists (select 1 from private.space_catalog_uncounted gone where gone.catalog_id = record.id)
       order by record.id
    loop
      exit when pg_catalog.clock_timestamp() >= v_until;
      perform private.space_catalog_settle_quietly(p_team, v_catalog);
    end loop;
  end;
end;$b$);

-- 6. Coming back ------------------------------------------------------------------------------------
-- What would take room again if these came back with everything that comes with them, and whose it is.
create or replace function private.space_restore_weighs(p_team uuid, p_ids uuid[])
returns table (payer uuid, bytes bigint)
language sql stable security definer set search_path = '' as $$
  with recursive back as (
    select material.id, material.companion_kind, material.companion_of, material.space_object_id
      from public.team_materials material
     where material.team_id = p_team and material.connection_id is null and material.lifecycle = 'trashed'
       and material.id = any(p_ids)
    union
    select other.id, other.companion_kind, other.companion_of, other.space_object_id
      from back join public.team_materials other
        on other.folder_trash_root = back.id or (back.companion_kind = 'product_catalog' and other.id = back.companion_of)
     where other.team_id = p_team and other.connection_id is null and other.lifecycle = 'trashed'
  ), catalogs as (
    select record.material_id, record.feed_bytes, record.created_by from back
      join public.team_product_catalogs record on record.material_id = back.id
      join private.space_catalog_uncounted gone on gone.catalog_id = record.material_id
  )
  select object.charged_to, object.byte_size from public.space_objects object
   where object.usage_category is null and object.id in (select back.space_object_id from back)
  union all
  select catalogs.created_by, catalogs.feed_bytes from catalogs
  union all
  select copy.charged_to, copy.size_bytes from private.catalog_video_r2_copies copy
   where copy.state = 'ready' and not copy.space_counted and copy.id in (
     select link.copy_id from private.catalog_video_r2_uses link join catalogs on catalogs.material_id = link.catalog_material_id)
  union all
  select image.charged_to, image.size_bytes from private.launch_creative_images image
   where image.state = 'ready' and not image.space_counted and image.id in (
     select link.image_id from private.launch_creative_image_uses link join catalogs on catalogs.material_id = link.catalog_material_id);
$$;

-- Asked before anything moves, for all of it together: the space's room, and the share of whoever pays.
create or replace function private.space_restore_fits(p_team uuid, p_ids uuid[]) returns void
language plpgsql stable security definer set search_path = '' as $$
declare v_bytes bigint;
begin
  if not private.space_is_r2(p_team) then return; end if;
  select coalesce(sum(back.bytes), 0) into v_bytes from private.space_restore_weighs(p_team, p_ids) back;
  if v_bytes = 0 then return; end if;
  if private.space_used_bytes(p_team) + private.space_reserved_bytes(p_team) + v_bytes > private.space_capacity_bytes(p_team)
     or exists (
       select 1 from (
         select private.pool_head(p_team, back.payer) as head, sum(back.bytes) as bytes
           from private.space_restore_weighs(p_team, p_ids) back where back.payer is not null group by 1) whose
        where whose.head is not null and private.pool_room(p_team, whose.head) < whose.bytes) then
    raise exception 'STORAGE_QUOTA_EXCEEDED' using errcode = '55000';
  end if;
end;
$$;
select pg_temp.patch_body('public.service_mutate_space_materials(uuid,uuid,jsonb)'::regprocedure,
$a$    perform private.space_restore_transcripts_apart(p_team, v_ids);$a$,
$b$    perform private.space_restore_fits(p_team, v_ids);
    perform private.space_restore_transcripts_apart(p_team, v_ids);$b$);
select pg_temp.patch_body((select p.oid::regprocedure from pg_catalog.pg_proc p
    where p.proname = 'space_folder_mutate' and p.pronamespace = 'private'::regnamespace),
$a$    perform private.space_restore_transcripts_apart(m.team_id, p_ids);$a$,
$b$    perform private.space_restore_fits(m.team_id, p_ids);
    perform private.space_restore_transcripts_apart(m.team_id, p_ids);$b$);

select pg_temp.patch_body('private.space_restore_within_capacity()'::regprocedure,
$a$  if private.space_used_bytes(new.team_id) + private.space_reserved_bytes(new.team_id)
     > private.space_capacity_bytes(new.team_id) then$a$,
$b$  -- 20270411110000: in the trash it takes no room, so its own bytes are new ones.
  if private.space_used_bytes(new.team_id) + private.space_reserved_bytes(new.team_id)
     + coalesce((select object.byte_size from public.space_objects object
                  where object.id = new.space_object_id and object.usage_category is null), 0)
     > private.space_capacity_bytes(new.team_id) then$b$);

select pg_temp.patch_body('private.space_restore_companions(uuid,uuid[])'::regprocedure,
$a$  v_videos uuid[];
begin$a$,
$b$  v_videos uuid[];
  v_came uuid[];
  v_catalog uuid;
begin$b$);
select pg_temp.patch_body('private.space_restore_companions(uuid,uuid[])'::regprocedure,
$a$    returning material.id
  )
  insert into public.team_catalog_events (team_id, material_id, event_kind)
  select p_team, came.id, 'upserted' from came;
  -- What lay in a folder$a$,
$b$    returning material.id
  ), told as (
    insert into public.team_catalog_events (team_id, material_id, event_kind)
    select p_team, came.id, 'upserted' from came
    returning material_id
  )
  select coalesce(array_agg(told.material_id), '{}') into v_came from told;
  -- What lay in a folder$b$);
select pg_temp.patch_body('private.space_restore_companions(uuid,uuid[])'::regprocedure,
$a$                      where folder.id = material.parent_folder_id::uuid and folder.lifecycle = 'active');
end;$a$,
$b$                      where folder.id = material.parent_folder_id::uuid and folder.lifecycle = 'active');
  -- 20270411110000: every catalog that came back brings its copies and takes its room again.
  v_came := v_came || p_ids || v_videos;
  for v_catalog in
    select record.id from public.team_materials record
     where record.id = any(v_came) and record.team_id = p_team and record.connection_id is null
       and record.companion_kind = 'product_catalog' and record.lifecycle = 'active'
     order by record.id
  loop
    perform private.space_catalog_settle(p_team, v_catalog);
  end loop;
end;$b$);

select pg_temp.patch_body((select p.oid::regprocedure from pg_catalog.pg_proc p
    where p.proname = 'service_space_folder_restore' and p.pronamespace = 'public'::regnamespace),
$a$    -- The space is over its limit as it is: `need` is how much has to be freed.
    return private.space_folder_refused('QUOTA') || jsonb_build_object('free', 0,
      'need', greatest(0, private.space_used_bytes(m.team_id) + private.space_reserved_bytes(m.team_id)
        - private.space_capacity_bytes(m.team_id)));$a$,
$b$    -- 20270411110000: `need` is what would count again; `free` is below zero in a space over its limit.
    return private.space_folder_refused('QUOTA') || jsonb_build_object('free', 0,
      'need', greatest(0, private.space_used_bytes(m.team_id) + private.space_reserved_bytes(m.team_id)
        + (select coalesce(sum(back.bytes), 0) from private.space_restore_weighs(m.team_id, v_back) back) - private.space_capacity_bytes(m.team_id)));$b$);

-- 7. The same bytes uploaded again -------------------------------------------------------------------
-- Content that lies only in the trash counts for nobody: it needs its room like new bytes.
select pg_temp.patch_body('public.service_admit_space_upload(uuid,jsonb)'::regprocedure,
$a$  if found and v_object.byte_size = v_bytes and v_object.usage_category is null
     and private.pool_room(v_team, v_payer) is not null then$a$,
$b$  if found and v_object.byte_size = v_bytes and v_object.usage_category is null then$b$);

-- 8. Erasing ------------------------------------------------------------------------------------------
select pg_temp.patch_body('private.space_trash_delete_until(uuid,uuid[],text,timestamptz)'::regprocedure,
$a$      delete from public.team_materials where id = v_id and team_id = p_team and lifecycle = 'trashed';$a$,
$b$      -- The copies that lie under a catalog leave with it, or after it as rows of their own.
      update public.team_materials copy set folder_trash_root = null
       where copy.team_id = p_team and copy.folder_trash_root = v_id and copy.lifecycle = 'trashed'
         and exists (select 1 from public.team_materials own where own.id = v_id and own.companion_kind = 'product_catalog');
      delete from public.team_materials where id = v_id and team_id = p_team and lifecycle = 'trashed';$b$);
-- A row somebody works on this moment is not held: it is still to be done, and is said to be.
select pg_temp.patch_body('private.space_trash_delete_until(uuid,uuid[],text,timestamptz)'::regprocedure,
$a$  v_tried integer := 0;
$a$, $b$  v_tried integer := 0;
  v_busy integer := 0;
$b$);
select pg_temp.patch_body('private.space_trash_delete_until(uuid,uuid[],text,timestamptz)'::regprocedure,
$a$      when others then
        -- Anything else is this file's trouble$a$,
$b$      when lock_not_available or deadlock_detected then
        v_busy := v_busy + 1;
      when others then
        -- Anything else is this file's trouble$b$);
select pg_temp.patch_body('private.space_trash_delete_until(uuid,uuid[],text,timestamptz)'::regprocedure,
$a$  remaining := cardinality(v_chosen) - v_tried;$a$,
$b$  remaining := cardinality(v_chosen) - v_tried + v_busy;$b$);

-- 9. What was in the trash before, and what a request had no time for ----------------------------------
create or replace function private.space_catalogs_waiting(p_team uuid) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select material.id from public.team_materials material
    join public.team_product_catalogs record on record.material_id = material.id and record.team_id = p_team
   where material.team_id = p_team and material.lifecycle = 'trashed' and material.connection_id is null
     and not exists (select 1 from private.space_catalog_uncounted gone where gone.catalog_id = material.id)
     and not private.settle_row_deferred('space_catalog_settle', material.id)
  union all
  select material.id from private.space_catalog_uncounted gone
    join public.team_materials material on material.id = gone.catalog_id
   where gone.team_id = p_team and material.lifecycle <> 'trashed'
     and not private.settle_row_deferred('space_catalog_settle', material.id);
$$;
create or replace function private.space_trash_waits(p_team uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.space_object_refs ref
      where ref.team_id = p_team and ref.category = 'trash' and ref.counted and ref.owner_kind = 'material')
    or exists (select 1 from private.catalog_video_r2_copies copy
      where copy.team_id = p_team and copy.state = 'retiring' and copy.space_counted)
    or exists (select 1 from private.space_catalogs_waiting(p_team));
$$;

create or replace function private.space_trash_settle_waiting(p_deadline timestamptz) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_team uuid;
  v_id uuid;
  v_done integer := 0;
  v_here integer;
  v_lock_timeout constant text := pg_catalog.current_setting('lock_timeout');
begin
  -- It gives way: no wait here is long enough to become somebody's deadlock (deadlock_timeout is 1 s).
  perform pg_catalog.set_config('lock_timeout', '200ms', true);
  for v_team in
    select team.id from public.teams team
     where team.storage_backend = 'r2' and team.status = 'active'
       and not private.settle_row_deferred('space_trash_settle', team.id)
       and private.space_trash_waits(team.id)
     order by team.id
  loop
    exit when pg_catalog.clock_timestamp() >= p_deadline;
    v_here := 0;
    begin
      -- A space somebody is working in is met again next minute.
      perform 1 from public.teams where id = v_team for no key update skip locked;
      if not found then continue; end if;
      for v_id in select ref.owner_id from public.space_object_refs ref
         where ref.team_id = v_team and ref.category = 'trash' and ref.counted and ref.owner_kind = 'material'
         order by ref.owner_id limit 500 for update skip locked
      loop
        exit when pg_catalog.clock_timestamp() >= p_deadline;
        begin
          perform private.space_material_ref_sync(v_id);
          v_here := v_here + 1;
        exception when lock_not_available or deadlock_detected then null;
        end;
      end loop;
      for v_id in select waiting.id from private.space_catalogs_waiting(v_team) waiting(id) order by 1 limit 25 loop
        exit when pg_catalog.clock_timestamp() >= p_deadline;
        perform private.space_catalog_settle_quietly(v_team, v_id);
        v_here := v_here + 1;
      end loop;
      for v_id in select copy.id from private.catalog_video_r2_copies copy
         where copy.team_id = v_team and copy.state = 'retiring' and copy.space_counted order by copy.id limit 200 for update skip locked
      loop
        exit when pg_catalog.clock_timestamp() >= p_deadline;
        perform private.space_public_copy_recount(v_id);
        v_here := v_here + 1;
      end loop;
      if v_here > 0 then perform private.space_content_changed(v_team, null, true); end if;
      perform private.clear_settle_row_failure('space_trash_settle', v_team);
      v_done := v_done + v_here;
    exception
    when lock_not_available or deadlock_detected then null;
    when others then
      perform private.note_settle_row_failure('space_trash_settle', v_team, sqlstate, sqlerrm);
    end;
  end loop;
  perform pg_catalog.set_config('lock_timeout', v_lock_timeout, true);
  return v_done;
end;
$$;

select pg_temp.patch_body('public.service_expire_space_trash(integer)'::regprocedure,
$a$  for t in
    select material.team_id,$a$,
$b$  -- 20270411110000: first the room that what lies in the trash still takes.
  perform private.space_trash_settle_waiting(least(v_deadline, pg_catalog.clock_timestamp() + interval '1 second'));
  for t in
    select material.team_id,$b$);
select pg_temp.patch_body('public.service_expire_space_trash(integer)'::regprocedure,
$a$(where material.trashed_at >= private.space_trash_repaired_at() - interval '7 days')$a$,
$b$(where private.space_trash_until(material.trashed_at) >= private.space_trash_repaired_at())$b$);
select pg_temp.patch_body('public.service_expire_space_trash(integer)'::regprocedure,
$a$(where material.trashed_at < private.space_trash_repaired_at() - interval '7 days')$a$,
$b$(where private.space_trash_until(material.trashed_at) < private.space_trash_repaired_at())$b$);
select pg_temp.patch_body('public.service_expire_space_trash(integer)'::regprocedure,
$a$and material.trashed_at < now() - interval '7 days'$a$,
$b$and private.space_trash_until(material.trashed_at) < now()$b$);
select pg_temp.patch_body('private.space_storage_sweeper_has_work()'::regprocedure,
$a$        and material.folder_trash_root is null and material.trashed_at < now() - interval '7 days')$a$,
$b$        and material.folder_trash_root is null and private.space_trash_until(material.trashed_at) < now())
    or exists (select 1 from public.teams team
      where team.storage_backend = 'r2' and team.status = 'active'
        and not private.settle_row_deferred('space_trash_settle', team.id) and private.space_trash_waits(team.id))$b$);

-- 10. The storage screen lists what takes room: a catalog in the trash is on the trash screen.
select pg_temp.patch_body('public.list_space_storage_items(uuid,text,text,text,text,integer)'::regprocedure,
$a$    where p_category = 'catalogs' and catalog.team_id = p_team$a$,
$b$    where p_category = 'catalogs' and catalog.team_id = p_team and material.lifecycle <> 'trashed'$b$);

revoke all on function private.space_public_copy_wanted(uuid), private.space_launch_image_wanted(uuid),
  private.space_public_copy_recount(uuid), private.space_launch_image_recount(uuid), private.space_public_use_changed(),
  private.space_catalog_own_copies(uuid, uuid), private.space_catalog_settle(uuid, uuid),
  private.space_catalog_settle_quietly(uuid, uuid), private.space_restore_weighs(uuid, uuid[]),
  private.space_restore_fits(uuid, uuid[]),
  private.space_trash_waits(uuid), private.space_catalogs_waiting(uuid), private.space_trash_settle_waiting(timestamptz)
  from public, anon, authenticated, service_role;

commit;
