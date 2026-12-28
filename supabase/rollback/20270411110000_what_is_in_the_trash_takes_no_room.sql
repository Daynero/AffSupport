-- Takes 20270411110000 back: what lies in the trash takes room again. Run it as one file with
-- `psql -v ON_ERROR_STOP=1`, after the rollback of 20270420100000 (if it is in place).
--
-- Two things stay on purpose: private.space_trash_delete_until (without it a catalog whose copies lie
-- under it could never be erased) and private.restitch_copy_kept_by_person / restitch_copy_taken
-- (20270411210000 reads them). Nothing moves out of the trash: the copies come back with their catalog.
begin;
set local lock_timeout = '1900ms';

create function pg_temp.put_back(p_function regprocedure, p_from text, p_to text) returns void
language plpgsql as $$
declare v_body text := pg_catalog.pg_get_functiondef(p_function);
begin
  if (length(v_body) - length(replace(v_body, p_from, ''))) <> length(p_from) then
    raise exception 'TRASH_ROOM_BODY_MOVED' using errcode = '55000', detail = p_function::text || ': ' || left(p_from, 80);
  end if;
  execute replace(v_body, p_from, p_to);
end;
$$;

drop trigger if exists space_object_refs_payer_counted on public.space_object_refs;
drop trigger if exists space_public_use_changed on private.catalog_video_r2_uses;
drop trigger if exists space_public_use_changed on private.launch_creative_image_uses;

select pg_temp.put_back('public.list_space_storage_items(uuid,text,text,text,text,integer)'::regprocedure,
$b$    where p_category = 'catalogs' and catalog.team_id = p_team and material.lifecycle <> 'trashed'$b$,
$a$    where p_category = 'catalogs' and catalog.team_id = p_team$a$);
select pg_temp.put_back('private.space_storage_sweeper_has_work()'::regprocedure,
$b$        and material.folder_trash_root is null and private.space_trash_until(material.trashed_at) < now())
    or exists (select 1 from public.teams team
      where team.storage_backend = 'r2' and team.status = 'active'
        and not private.settle_row_deferred('space_trash_settle', team.id) and private.space_trash_waits(team.id))$b$,
$a$        and material.folder_trash_root is null and material.trashed_at < now() - interval '7 days')$a$);
select pg_temp.put_back('public.service_expire_space_trash(integer)'::regprocedure,
$b$and private.space_trash_until(material.trashed_at) < now()$b$,
$a$and material.trashed_at < now() - interval '7 days'$a$);
select pg_temp.put_back('public.service_expire_space_trash(integer)'::regprocedure,
$b$(where private.space_trash_until(material.trashed_at) < private.space_trash_repaired_at())$b$,
$a$(where material.trashed_at < private.space_trash_repaired_at() - interval '7 days')$a$);
select pg_temp.put_back('public.service_expire_space_trash(integer)'::regprocedure,
$b$(where private.space_trash_until(material.trashed_at) >= private.space_trash_repaired_at())$b$,
$a$(where material.trashed_at >= private.space_trash_repaired_at() - interval '7 days')$a$);
select pg_temp.put_back('public.service_expire_space_trash(integer)'::regprocedure,
$b$  -- 20270411110000: first the room that what lies in the trash still takes.
  perform private.space_trash_settle_waiting(least(v_deadline, pg_catalog.clock_timestamp() + interval '1 second'));
  for t in
    select material.team_id,$b$,
$a$  for t in
    select material.team_id,$a$);
select pg_temp.put_back('public.service_admit_space_upload(uuid,jsonb)'::regprocedure,
$b$  if found and v_object.byte_size = v_bytes and v_object.usage_category is null then$b$,
$a$  if found and v_object.byte_size = v_bytes and v_object.usage_category is null
     and private.pool_room(v_team, v_payer) is not null then$a$);
select pg_temp.put_back((select p.oid::regprocedure from pg_catalog.pg_proc p
    where p.proname = 'service_space_folder_restore' and p.pronamespace = 'public'::regnamespace),
$b$    -- 20270411110000: `need` is what would count again; `free` is below zero in a space over its limit.
    return private.space_folder_refused('QUOTA') || jsonb_build_object('free', 0,
      'need', greatest(0, private.space_used_bytes(m.team_id) + private.space_reserved_bytes(m.team_id)
        + (select coalesce(sum(back.bytes), 0) from private.space_restore_weighs(m.team_id, v_back) back) - private.space_capacity_bytes(m.team_id)));$b$,
$a$    -- The space is over its limit as it is: `need` is how much has to be freed.
    return private.space_folder_refused('QUOTA') || jsonb_build_object('free', 0,
      'need', greatest(0, private.space_used_bytes(m.team_id) + private.space_reserved_bytes(m.team_id)
        - private.space_capacity_bytes(m.team_id)));$a$);
select pg_temp.put_back('private.space_restore_companions(uuid,uuid[])'::regprocedure,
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
end;$b$,
$a$                      where folder.id = material.parent_folder_id::uuid and folder.lifecycle = 'active');
end;$a$);
select pg_temp.put_back('private.space_restore_companions(uuid,uuid[])'::regprocedure,
$b$    returning material.id
  ), told as (
    insert into public.team_catalog_events (team_id, material_id, event_kind)
    select p_team, came.id, 'upserted' from came
    returning material_id
  )
  select coalesce(array_agg(told.material_id), '{}') into v_came from told;
  -- What lay in a folder$b$,
$a$    returning material.id
  )
  insert into public.team_catalog_events (team_id, material_id, event_kind)
  select p_team, came.id, 'upserted' from came;
  -- What lay in a folder$a$);
select pg_temp.put_back('private.space_restore_companions(uuid,uuid[])'::regprocedure,
$b$  v_videos uuid[];
  v_came uuid[];
  v_catalog uuid;
begin$b$,
$a$  v_videos uuid[];
begin$a$);
select pg_temp.put_back('private.space_restore_within_capacity()'::regprocedure,
$b$  -- 20270411110000: in the trash it takes no room, so its own bytes are new ones.
  if private.space_used_bytes(new.team_id) + private.space_reserved_bytes(new.team_id)
     + coalesce((select object.byte_size from public.space_objects object
                  where object.id = new.space_object_id and object.usage_category is null), 0)
     > private.space_capacity_bytes(new.team_id) then$b$,
$a$  if private.space_used_bytes(new.team_id) + private.space_reserved_bytes(new.team_id)
     > private.space_capacity_bytes(new.team_id) then$a$);
select pg_temp.put_back((select p.oid::regprocedure from pg_catalog.pg_proc p
    where p.proname = 'space_folder_mutate' and p.pronamespace = 'private'::regnamespace),
$b$    perform private.space_restore_fits(m.team_id, p_ids);
    perform private.space_restore_transcripts_apart(m.team_id, p_ids);$b$,
$a$    perform private.space_restore_transcripts_apart(m.team_id, p_ids);$a$);
select pg_temp.put_back('public.service_mutate_space_materials(uuid,uuid,jsonb)'::regprocedure,
$b$    perform private.space_restore_fits(p_team, v_ids);
    perform private.space_restore_transcripts_apart(p_team, v_ids);$b$,
$a$    perform private.space_restore_transcripts_apart(p_team, v_ids);$a$);
select pg_temp.put_back('private.space_trash_companions(uuid,uuid[])'::regprocedure,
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
end;$b$,
$a$     and video.lifecycle = 'trashed' and video.folder_trash_root is null;
end;$a$);
select pg_temp.put_back('private.catalog_feed_released()'::regprocedure,
$b$  delete from private.space_catalog_uncounted where catalog_id = old.material_id;
  if found then return old; end if;
  update public.space_storage_usage set$b$,
$a$  update public.space_storage_usage set$a$);
select pg_temp.put_back('private.catalog_feed_author_ledger()'::regprocedure,
$b$  if exists (select 1 from private.space_catalog_uncounted gone where gone.catalog_id = old.material_id) then
    if tg_op = 'DELETE' and (old.feed_id is null or old.feed_revision <= 0) then
      delete from private.space_catalog_uncounted where catalog_id = old.material_id;
    end if;
    return null;
  end if;
  if old.feed_bytes > 0 and old.created_by is not null then$b$,
$a$  if old.feed_bytes > 0 and old.created_by is not null then$a$);
select pg_temp.put_back('public.service_record_catalog_feed(uuid,text,bigint,bigint)'::regprocedure,
$b$  -- 20270411110000: the feed of a catalog in the trash takes no room.
  if not exists (select 1 from private.space_catalog_uncounted gone where gone.catalog_id = p_catalog) then
    perform private.space_usage_add(c.team_id, 'catalogs', p_bytes - c.feed_bytes,
      case when c.feed_revision = 0 then 1 else 0 end, 0);
  end if;$b$,
$a$  perform private.space_usage_add(c.team_id, 'catalogs', p_bytes - c.feed_bytes,
    case when c.feed_revision = 0 then 1 else 0 end, 0);$a$);
select pg_temp.put_back('private.task_cleanup_exempt_tables()'::regprocedure,
$b$    ('private', 'space_author_usage', 'team_id,user_id,category', 'stored bytes, not the file that shows them'),
    ('private', 'space_catalog_uncounted', 'catalog_id,team_id', 'stored bytes, not the file that shows them'),
$b$,
$a$    ('private', 'space_author_usage', 'team_id,user_id,category', 'stored bytes, not the file that shows them'),
$a$);
select pg_temp.put_back('private.space_creative_image_ledger()'::regprocedure,
$b$  -- 20270411110000: a picture nobody uses, or only the trash, takes no room.
  if new.state = 'retiring' and new.space_counted then
    perform private.space_catalog_copy_uncount(new.team_id, old.size_bytes);
    new.space_counted := false;
  elsif new.state = 'ready' and not new.space_counted and new.size_bytes is not null
     and private.space_launch_image_wanted(new.id) then$b$,
$a$  if new.state in ('ready', 'retiring') and not new.space_counted and new.size_bytes is not null then$a$);
select pg_temp.put_back('private.space_catalog_copy_ledger()'::regprocedure,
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
    end if;$b$,
$a$  elsif new.state in ('ready', 'retiring') and not new.space_counted then
    update public.space_storage_reservations set state = 'committed', settled_at = clock_timestamp()
     where operation_id = new.id and state in ('reserved', 'uncertain');
    perform private.space_usage_add(new.team_id, 'catalogs', new.size_bytes, 1, 0);
    new.space_counted := true;$a$);
select pg_temp.put_back('private.space_payer_changed()'::regprocedure,
$b$  if tg_table_name = 'space_object_refs' then
    perform private.space_object_recharge(old.object_id, true);$b$,
$a$  if tg_op = 'DELETE' then
    perform private.space_object_recharge(old.object_id, true);$a$);
select pg_temp.put_back('private.space_material_ref_sync(uuid)'::regprocedure,
$b$  -- 20270411110000: a file in the trash takes no room.
  values (m.space_object_id, 'material', p_material, m.team_id, v_category, v_category <> 'trash')
  on conflict (object_id, owner_kind, owner_id) do update set category = excluded.category, counted = excluded.counted
  where public.space_object_refs.category is distinct from excluded.category
     or public.space_object_refs.counted is distinct from excluded.counted;$b$,
$a$  values (m.space_object_id, 'material', p_material, m.team_id, v_category, true)
  on conflict (object_id, owner_kind, owner_id) do update set category = excluded.category
  where public.space_object_refs.category is distinct from excluded.category;$a$);

-- The room is taken again: files, public videos, pictures, feeds.
update public.space_object_refs set counted = true
 where category = 'trash' and owner_kind = 'material' and not counted;
do $$
declare r record;
begin
  for r in update private.catalog_video_r2_copies set space_counted = true
            where state in ('ready', 'retiring') and not space_counted and private.space_is_r2(team_id)
            returning team_id, size_bytes loop
    perform private.space_usage_add(r.team_id, 'catalogs', r.size_bytes, 1, 0);
  end loop;
  for r in update private.launch_creative_images set space_counted = true
            where state in ('ready', 'retiring') and not space_counted and size_bytes is not null
              and private.space_is_r2(team_id)
            returning team_id, size_bytes loop
    perform private.space_usage_add(r.team_id, 'catalogs', r.size_bytes, 1, 0);
  end loop;
  for r in select record.team_id, record.feed_id, record.feed_revision, record.feed_bytes, record.created_by
             from private.space_catalog_uncounted gone
             join public.team_product_catalogs record on record.material_id = gone.catalog_id loop
    if r.feed_id is not null and r.feed_revision > 0 then
      perform private.space_usage_add(r.team_id, 'catalogs', r.feed_bytes, 1, 0);
    end if;
    if r.feed_bytes > 0 and r.created_by is not null then
      perform private.space_author_add(r.team_id, r.created_by, 'catalogs', r.feed_bytes, 1);
    end if;
  end loop;
end $$;
drop table private.space_catalog_uncounted;

drop function private.space_trash_settle_waiting(timestamptz), private.space_trash_waits(uuid),
  private.space_catalogs_waiting(uuid), private.space_catalog_settle_quietly(uuid, uuid),
  private.space_catalog_settle(uuid, uuid), private.space_catalog_own_copies(uuid, uuid),
  private.space_restore_fits(uuid, uuid[]), private.space_restore_weighs(uuid, uuid[]),
  private.space_public_use_changed(), private.space_public_copy_recount(uuid),
  private.space_launch_image_recount(uuid), private.space_public_copy_wanted(uuid),
  private.space_launch_image_wanted(uuid), private.space_trash_until(timestamptz);

commit;
