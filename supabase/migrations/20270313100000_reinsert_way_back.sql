-- 088: a way out of every state of «Replace inserts», and a way back from a replacement.
--
-- 1. A version «being made» for good. A page that closed and an app that stopped left a run open
--    with nobody behind it: the video read «being made» with no end and could not be made again.
--    A run nobody has touched for six hours now reads as failed, and the settle closes it.
-- 2. «Decline» and «Make again» of a version still being made stop its run. The file such a run
--    had sent already, or sends a moment later, goes to the trash.
-- 3. A new run registered while an open candidate's run was stopped or failed takes its place. It
--    was refused (WRONG_STATE), so «Cancel», then «Make» could never succeed.
-- 4. The same run registered by two pages at once is one candidate for both.
-- 5. «Back as it was» (`service_undo_catalog_reinsert`): while the old version is in the trash and
--    the video still has the content it was given, the two trade places again. It is an ordinary
--    accept of a candidate that names the one it undoes (`undo_of`), so the catalogs take the
--    old content by the same rounds, publications and settle.
-- 6. A swap of a catalog's video that no round has written yet can be cancelled
--    (`service_cancel_catalog_video_swap`): the catalog is on its video again, and where its table
--    was not touched no round is opened for it.
-- 7. Both ways back first take off what the change itself started and nobody has begun: its
--    publication that waits, its round that is due and that no worker holds. What has begun is let
--    finish, and meanwhile the read offers no way back it would refuse.
-- 8. «Back as it was» works in a space over its limit: the two versions trade places, and the
--    trash counts, so the space does not grow. The old version's public copy, erased hours after the
--    replacement, is made anew over the limit too; the other version's leaves after the round.
--
-- Additive: one column, one constraint made a partial index, new functions, four function bodies
-- of 088, the blockers of a catalog with a second way to ask, and two exceptions for point 8. A
-- server or a page from before it goes on as it was. Reverse steps in ROLLBACK.md.

begin;
set local lock_timeout = '600ms';

alter table private.catalog_reinsert_candidates
  add column if not exists undo_of uuid references private.catalog_reinsert_candidates(id) on delete cascade;
-- An undo names the run of the candidate it undoes: the file that run made holds the old version.
alter table private.catalog_reinsert_candidates drop constraint if exists catalog_reinsert_candidates_operation_id_key;
create unique index if not exists catalog_reinsert_candidates_run
  on private.catalog_reinsert_candidates (operation_id) where undo_of is null;
create index if not exists catalog_reinsert_candidates_operation on private.catalog_reinsert_candidates (operation_id);
create unique index if not exists catalog_reinsert_candidates_undo
  on private.catalog_reinsert_candidates (undo_of) where undo_of is not null;
create index if not exists catalog_reinsert_candidates_open
  on private.catalog_reinsert_candidates (created_at) where state = 'open';
create index if not exists catalog_reinsert_candidates_closed
  on private.catalog_reinsert_candidates (closed_at) where state in ('declined', 'superseded') and result_material_id is null;

-- The file of a version that is closed is written on it when the file is sent to the trash, so the
-- sweep below sends each file once: one that a person took out of the trash stays out. The versions
-- closed before this migration had theirs sent then.
update private.catalog_reinsert_candidates candidate
   set result_material_id = run.result_material_id
  from public.team_operations run
 where run.id = candidate.operation_id and candidate.state in ('declined', 'superseded')
   and candidate.result_material_id is null and run.result_material_id is not null;

-- As 20261226380000, and one file may come back over the limit: the one «Back as it was» names for
-- the length of its exchange, which sends another file to the trash in its place.
create or replace function private.space_restore_within_capacity() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if pg_trigger_depth() > 1 then return new; end if;
  if current_setting('soty.reinsert_exchange', true) = new.id::text then return new; end if;
  if not exists (select 1 from public.teams where id = new.team_id and storage_backend = 'r2') then
    return new;
  end if;
  if private.space_used_bytes(new.team_id) + private.space_reserved_bytes(new.team_id)
     > private.space_capacity_bytes(new.team_id) then
    raise exception 'STORAGE_QUOTA_EXCEEDED' using errcode = '55000';
  end if;
  return new;
end;
$$;

-- And the public copy of the version that comes back is planned over the limit, for the length of the
-- same exchange. The live body has patches of four migrations, so it is patched here as well.
do $exchange$
declare
  d text := pg_get_functiondef('public.service_catalog_video_r2_resolve(uuid,uuid,text,bigint,text,text,uuid,uuid,boolean)'::regprocedure);
  c_limit constant text := 'when private.space_is_r2(pref.team_id) and p_size_bytes>private.space_free_bytes(pref.team_id) then';
begin
  if strpos(d, 'soty.reinsert_exchange') = 0 then
    if strpos(d, c_limit) = 0 then raise exception 'REINSERT_EXCHANGE_PATCH_MISSING'; end if;
    execute replace(d, c_limit, replace(c_limit, ' then',
      $and$ and coalesce(current_setting('soty.reinsert_exchange', true), '') = '' then$and$));
  end if;
end $exchange$;

-- As the function of 20270125100000, and asked for a way back it leaves out what the change under
-- way (`p_ours`, its target as the accept wrote it; `p_swap`, when it is a swap) can take off again:
-- the swap itself, its publication that is not being written, its round that no worker holds.
create function private.catalog_reinsert_catalog_blocker(
  p_team uuid, p_catalog uuid, p_video uuid, p_ours jsonb, p_swap uuid
) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  p private.catalog_video_publication_policies%rowtype;
  t private.catalog_publication_targets%rowtype;
begin
  select * into p from private.catalog_video_publication_policies policy where policy.catalog_material_id = p_catalog;
  select * into t from private.catalog_publication_targets target where target.id = p.target_id;
  return case
    when exists (select 1 from private.catalog_rename_requests rename
                 where rename.team_id = p_team and rename.material_id = p_catalog and rename.state = 'pending')
      then 'renaming'
    when private.catalog_multi_creative_kind(p_catalog) is not null
      then 'several_creatives'
    when exists (select 1 from public.team_catalog_updater_items item where item.catalog_material_id = p_catalog
                 and (item.reconciliation_required or item.lease_expires_at > clock_timestamp()
                      or item.round_due_at is not null and not (coalesce(p_ours ? 'roundAskedAt', false)
                           and (item.lease_owner is null or item.lease_expires_at <= clock_timestamp()))))
      or exists (select 1 from private.catalog_update_reconciliations reconciliation where reconciliation.catalog_material_id = p_catalog)
      or exists (select 1 from public.team_operations operation where operation.team_id = p_team
                 and operation.source_material_id = p_catalog and operation.state in ('pending', 'running'))
      or exists (select 1 from private.catalog_r2_slot_swaps swap where swap.catalog_material_id = p_catalog and swap.state <> 'confirmed')
      or exists (select 1 from private.catalog_video_replacements replacement
                 where replacement.team_id = p_team and replacement.catalog_material_id = p_catalog and replacement.state <> 'confirmed')
      or exists (select 1 from private.catalog_video_swaps swap where swap.catalog_material_id = p_catalog and swap.state = 'accepted'
                 and swap.id is distinct from p_swap)
      then 'updating'
    -- A lease that lapsed records its output as retired (`service_record_restitch_output`), never as a spare.
    when exists (select 1 from private.catalog_restitch_jobs job where job.catalog_material_id = p_catalog
                 and job.state = 'leased' and job.lease_expires_at > clock_timestamp())
      or exists (select 1 from private.catalog_restitch_operations held join public.team_operations operation on operation.id = held.operation_id
                 where held.catalog_material_id = p_catalog and operation.state in ('pending', 'running'))
      or exists (select 1 from private.space_catalog_variant_sets variant_set
                 where variant_set.round_catalog_id = p_catalog and variant_set.state = 'preparing')
      then 'restitch'
    when p.catalog_material_id is not null and (
           p.mode = 'held' or t.kind is distinct from 'source' or t.source_material_id is distinct from p_video
           or exists (select 1 from private.catalog_video_publication_jobs job
                      where job.catalog_material_id = p_catalog and job.state not in ('published', 'superseded')
                        and (job.command_id::text is distinct from p_ours ->> 'requestId'
                             or job.state in ('applying', 'verifying', 'unknown', 'cancel_requested'))))
      then 'publication'
    else null end;
end;
$$;
create or replace function private.catalog_reinsert_catalog_blocker(p_team uuid, p_catalog uuid, p_video uuid) returns text
language sql stable security definer set search_path = '' as $$
  select private.catalog_reinsert_catalog_blocker(p_team, p_catalog, p_video, null, null);
$$;

-- Takes off a catalog what the function above leaves out. The catalog's file is locked by the
-- caller; the updater's row is not waited for, as the swap does not wait for it.
create function private.catalog_reinsert_take_off(p_catalog uuid, p_ours jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update private.catalog_video_publication_jobs
     set state = 'superseded', worker_id = null, lease_until = null
   where catalog_material_id = p_catalog and command_id::text = p_ours ->> 'requestId'
     and state not in ('published', 'superseded', 'applying', 'verifying', 'unknown', 'cancel_requested');
  if p_ours ? 'roundAskedAt' then
    perform 1 from public.team_catalog_updater_items item where item.catalog_material_id = p_catalog for update skip locked;
    if found then
      update public.team_catalog_updater_items item
         set round_due_at = null, attempts = 0, lease_owner = null, lease_expires_at = null, next_attempt_at = clock_timestamp()
       where item.catalog_material_id = p_catalog and item.round_due_at is not null and not item.reconciliation_required
         and (item.lease_owner is null or item.lease_expires_at <= clock_timestamp());
    end if;
  end if;
end;
$$;

-- A run somebody may still finish. Six hours is far past the longest render of a finished video.
create function private.catalog_reinsert_run_open(p_state text, p_touched timestamptz) returns boolean
language sql stable set search_path = '' as $$
  select p_state in ('pending', 'running') and p_touched > clock_timestamp() - interval '6 hours';
$$;

-- Ends a run of a candidate that is closed: the app's output is refused from here on.
create function private.catalog_reinsert_stop_run(p_operation uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare op public.team_operations%rowtype;
begin
  select * into op from public.team_operations where id = p_operation for update;
  if op.state in ('pending', 'running') then
    perform public.service_transition_team_operation(op.id, 'canceled', 'canceled', op.progress, null, null, false);
  end if;
end;
$$;

-- The file of a candidate closed now goes to the trash and is written on it; one that has none yet
-- is left for the sweep.
create function private.catalog_reinsert_put_away(p_candidate uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  select candidate.team_id, run.result_material_id as file into r
    from private.catalog_reinsert_candidates candidate join public.team_operations run on run.id = candidate.operation_id
   where candidate.id = p_candidate;
  if r.file is null then return; end if;
  update private.catalog_reinsert_candidates set result_material_id = r.file where id = p_candidate;
  perform private.catalog_reinsert_trash_file(r.team_id, r.file);
end;
$$;

-- What «Back as it was» would undo: the video's latest replacement, unless it was undone already,
-- while the old version waits in the trash and the video has the content it was given. The old
-- version is an mp4, as the accept asks of what it puts in. A replacement still on its way, or one
-- whose catalogs were not written in a day, is named only while every catalog of the video can
-- leave it.
create function private.catalog_reinsert_undo_of(p_team uuid, p_video uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('candidateId', last.id, 'acceptedAt', last.accepted_at)
    from (select candidate.* from private.catalog_reinsert_candidates candidate
           where candidate.team_id = p_team and candidate.video_material_id = p_video
             and candidate.state in ('accepted', 'applied', 'lapsed')
           order by candidate.accepted_at desc limit 1) last
    join public.team_materials x on x.id = last.video_material_id and x.lifecycle = 'active'
    join public.space_objects now_in on now_in.id = x.space_object_id and now_in.content_id = last.accepted_content_id
    join public.team_materials y on y.id = last.result_material_id and y.lifecycle = 'trashed' and y.folder_trash_root is null
     and y.mime_type = 'video/mp4'
    join public.space_objects old_in on old_in.id = y.space_object_id and old_in.state = 'committed' and old_in.content_type = 'video/mp4'
     and old_in.content_id = last.previous_content_id
   where last.undo_of is null
     and (last.state = 'applied' or not exists (
           select 1 from private.catalog_reinsert_targets(p_team, p_video) shown
            where shown.catalog_material_id is null
               or private.catalog_reinsert_catalog_blocker(p_team, shown.catalog_material_id, p_video,
                    coalesce((select target.value from jsonb_array_elements(last.targets) target
                               where target.value ->> 'catalogId' = shown.catalog_material_id::text limit 1), '{}'::jsonb), null) is not null))
     and not exists (select 1 from private.catalog_reinsert_candidates open
                      where open.team_id = p_team and open.video_material_id = p_video and open.state = 'open');
$$;

-- As 20270120300000, with points 3 and 4 above.
create or replace function public.service_register_catalog_reinsert(
  p_team uuid, p_actor uuid, p_video uuid, p_catalog uuid, p_operation uuid, p_replaces uuid default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  x public.team_materials%rowtype;
  v_content text;
  op public.team_operations%rowtype;
  intent private.team_operation_intents%rowtype;
  prior private.catalog_reinsert_candidates%rowtype;
  previous private.catalog_reinsert_candidates%rowtype;
  v_previous_run public.team_operations%rowtype;
  v_previous_made uuid;
  v_id uuid;
begin
  if p_team is null or p_actor is null or p_video is null or p_catalog is null or p_operation is null
     or p_replaces is not distinct from p_operation then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.require_space_actor(p_team, p_actor, 'process');
  select * into prior from private.catalog_reinsert_candidates where operation_id = p_operation and undo_of is null;
  if prior.id is not null then
    if prior.team_id <> p_team or prior.video_material_id <> p_video then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
    return jsonb_build_object('candidateId', prior.id);
  end if;
  -- The open candidate it takes the place of: the one named, or, with none named, the one whose
  -- run was stopped or failed. Its run is locked before the files, as the end of a run locks them.
  select candidate.* into previous from private.catalog_reinsert_candidates candidate
   where candidate.team_id = p_team and candidate.video_material_id = p_video and candidate.state = 'open'
     and (candidate.id = p_replaces or p_replaces is null);
  if previous.id is not null then
    select * into v_previous_run from public.team_operations where id = previous.operation_id for update;
    v_previous_made := v_previous_run.result_material_id;
    if p_replaces is null and (v_previous_run.state = 'succeeded'
         or private.catalog_reinsert_run_open(v_previous_run.state, v_previous_run.updated_at)) then
      previous := null;
    end if;
  end if;
  perform 1 from public.team_materials
   where id in (p_video, v_previous_made) and team_id = p_team order by id for update;
  -- The same run registered by another page while this one waited for the files: the same answer.
  select * into prior from private.catalog_reinsert_candidates where operation_id = p_operation and undo_of is null;
  if prior.id is not null then
    if prior.team_id <> p_team or prior.video_material_id <> p_video then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
    return jsonb_build_object('candidateId', prior.id);
  end if;
  select * into x from public.team_materials
   where id = p_video and team_id = p_team and connection_id is null and kind = 'file'
     and lifecycle = 'active' and category = 'video';
  if x.id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  select object.content_id into v_content from public.space_objects object
   where object.id = x.space_object_id and object.team_id = p_team and object.kind = 'original' and object.state = 'committed';
  if v_content is null then raise exception 'SOURCE_CHANGED' using errcode = '55000'; end if;
  if not exists (select 1 from private.catalog_reinsert_targets(p_team, p_video) target
                 where target.catalog_material_id = p_catalog) then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  select * into op from public.team_operations
   where id = p_operation and team_id = p_team and kind = 'process' and source_material_id = p_video;
  select * into intent from private.team_operation_intents where operation_id = op.id and team_id = p_team;
  if op.id is null or intent.tool_id is distinct from 'inserts' then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  v_content := coalesce(intent.expected_source_version, v_content);
  if p_replaces is not null or previous.id is not null then
    select * into previous from private.catalog_reinsert_candidates
     where id = coalesce(p_replaces, previous.id) and team_id = p_team and video_material_id = p_video
     for update;
    if previous.id is null then raise exception 'WRONG_STATE' using errcode = '55000'; end if;
    if previous.state in ('declined', 'superseded')
       and (select operation.result_material_id from public.team_operations operation where operation.id = previous.operation_id) is null then
      -- Closed while the new one was being made, and it never had a file: there is none to replace.
      previous := null;
    elsif previous.state <> 'open' then
      raise exception 'WRONG_STATE' using errcode = '55000';
    else
      update private.catalog_reinsert_candidates
         set state = 'superseded', closed_at = clock_timestamp(), updated_at = clock_timestamp()
       where id = previous.id;
      perform private.catalog_reinsert_stop_run(previous.operation_id);
    end if;
  end if;
  if exists (select 1 from private.catalog_reinsert_candidates live
             where live.team_id = p_team and live.video_material_id = p_video and live.state in ('open', 'accepted')) then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;
  insert into private.catalog_reinsert_candidates (team_id, actor_id, video_material_id, origin_catalog_id, operation_id, source_content_id)
  values (p_team, p_actor, p_video, p_catalog, p_operation, v_content)
  returning id into v_id;
  if previous.id is not null then
    perform private.catalog_reinsert_put_away(previous.id);
  end if;
  return jsonb_build_object('candidateId', v_id);
end;
$$;

-- As 20270120300000, and the run of what is declined is stopped.
create or replace function public.service_decline_catalog_reinsert(p_team uuid, p_actor uuid, p_candidate uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c private.catalog_reinsert_candidates%rowtype;
begin
  if p_team is null or p_actor is null or p_candidate is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.require_space_actor(p_team, p_actor, 'process');
  select * into c from private.catalog_reinsert_candidates where id = p_candidate and team_id = p_team;
  if c.id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform 1 from public.team_operations where id = c.operation_id for update;
  perform 1 from public.team_materials
   where id in (c.video_material_id, (select operation.result_material_id from public.team_operations operation
                                       where operation.id = c.operation_id))
     and team_id = p_team order by id for update;
  select * into c from private.catalog_reinsert_candidates where id = p_candidate and team_id = p_team for update;
  if c.state = 'declined' then return jsonb_build_object('state', 'declined'); end if;
  if c.state <> 'open' then raise exception 'WRONG_STATE' using errcode = '55000'; end if;
  update private.catalog_reinsert_candidates
     set state = 'declined', closed_at = clock_timestamp(), updated_at = clock_timestamp()
   where id = c.id;
  perform private.catalog_reinsert_stop_run(c.operation_id);
  perform private.catalog_reinsert_put_away(c.id);
  return jsonb_build_object('state', 'declined');
end;
$$;

-- «Back as it was». Answers as the accept does: `{state: 'accepted', lanes}`, or `{state: 'blocked',
-- blockers}` with nothing changed. The same request again is the same answer. A replacement whose
-- catalogs are not all written yet can be undone as well: it is closed here, and the variations it
-- took off its catalogs are left for the undo's own settle, for the tables still link them.
create function public.service_undo_catalog_reinsert(
  p_team uuid, p_actor uuid, p_candidate uuid, p_previous_name text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  c private.catalog_reinsert_candidates%rowtype;
  u private.catalog_reinsert_candidates%rowtype;
  y public.team_materials%rowtype;
  v_content text;
  v_id uuid;
  v_answer jsonb;
  v_detail text;
  r record;
begin
  if p_team is null or p_actor is null or p_candidate is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.require_space_actor(p_team, p_actor, 'process');
  perform private.require_space_actor(p_team, p_actor, 'edit');
  select * into c from private.catalog_reinsert_candidates where id = p_candidate and team_id = p_team;
  if c.id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform 1 from public.team_materials
   where id in (c.video_material_id, c.result_material_id) and team_id = p_team order by id for update;
  select * into c from private.catalog_reinsert_candidates where id = p_candidate for update;
  select * into u from private.catalog_reinsert_candidates where undo_of = c.id;
  if u.id is not null then
    return jsonb_build_object('state', 'accepted', 'lanes', coalesce((select jsonb_agg(jsonb_build_object(
      'catalogId', t.value ->> 'catalogId', 'lane', t.value ->> 'lane')) from jsonb_array_elements(u.targets) t), '[]'::jsonb));
  end if;
  if c.undo_of is not null or c.state not in ('accepted', 'applied', 'lapsed') then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;
  -- A newer version of the video is being made, waits for a decision or is on its way.
  if exists (select 1 from private.catalog_reinsert_candidates live
              where live.team_id = p_team and live.video_material_id = c.video_material_id and live.id <> c.id
                and live.state in ('open', 'accepted')) then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;
  select * into y from public.team_materials
   where id = c.result_material_id and team_id = p_team and lifecycle = 'trashed' and folder_trash_root is null;
  select object.content_id into v_content from public.space_objects object
   where object.id = y.space_object_id and object.team_id = p_team and object.state = 'committed';
  -- The old version left the trash: for good, or somebody took it out.
  if y.id is null or v_content is distinct from c.previous_content_id then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  -- The old content's public copy is being deleted this minute, or its object is gone and only the
  -- CDN was not told yet: a fresh one is made after it.
  if exists (select 1 from private.catalog_video_r2_copies copy
              where copy.team_id = p_team and copy.source_version = c.previous_content_id and copy.state = 'retiring'
                and (copy.lease_until > clock_timestamp() or copy.last_error is not null)) then
    return jsonb_build_object('state', 'blocked', 'blockers',
      jsonb_build_array(jsonb_build_object('catalogId', null, 'blocker', 'updating')));
  end if;
  begin
    if c.state = 'accepted' then
      update private.catalog_reinsert_candidates
         set state = 'lapsed', closed_at = clock_timestamp(), updated_at = clock_timestamp()
       where id = c.id;
    end if;
    -- One that lapsed too: its publication may wait to this day, and nobody else takes it off.
    if c.state <> 'applied' then
      for r in select target.value as ours, (target.value ->> 'catalogId')::uuid as catalog
                 from jsonb_array_elements(c.targets) target order by 2
      loop
        perform 1 from public.team_materials where id = r.catalog and team_id = p_team for update;
        if found then perform private.catalog_reinsert_take_off(r.catalog, r.ours); end if;
      end loop;
    end if;
    perform set_config('soty.reinsert_exchange', y.id::text, true);
    update public.team_materials set lifecycle = 'active', trashed_at = null where id = y.id;
    insert into private.catalog_reinsert_candidates
      (team_id, actor_id, video_material_id, origin_catalog_id, operation_id, source_content_id, undo_of)
    values (p_team, p_actor, c.video_material_id, c.origin_catalog_id, c.operation_id, c.accepted_content_id, c.id)
    returning id into v_id;
    v_answer := public.service_accept_catalog_reinsert(p_team, p_actor, v_id, p_previous_name);
    perform set_config('soty.reinsert_exchange', '', true);
    if v_answer ->> 'state' is distinct from 'accepted' then
      raise exception 'REINSERT_UNDO_BLOCKED' using errcode = 'RU001', detail = v_answer::text;
    end if;
    if c.state = 'accepted' then
      update private.catalog_reinsert_candidates undo
         set targets = (select jsonb_agg(target.value || jsonb_build_object('sets',
                coalesce(target.value -> 'sets', '[]'::jsonb) || coalesce((
                  select old.value -> 'sets' from jsonb_array_elements(c.targets) old
                   where old.value ->> 'catalogId' = target.value ->> 'catalogId' limit 1), '[]'::jsonb)) order by target.ordinality)
              from jsonb_array_elements(undo.targets) with ordinality target)
       where undo.id = v_id and jsonb_array_length(undo.targets) > 0;
    end if;
  exception when sqlstate 'RU001' then
    get stacked diagnostics v_detail = pg_exception_detail;
    return v_detail::jsonb;
  end;
  return v_answer;
end;
$$;

-- «Cancel» of a swap under way. The catalog goes back to the video it left by the swap itself, asked
-- the other way (`service_swap_catalog_video`), with its checks and locks. If no round has run
-- since and the catalog's table links nothing but that video's copy, the table is right already:
-- the way back is not kept as a swap of its own, and no round is opened. Answers as the swap.
create function public.service_cancel_catalog_video_swap(
  p_team uuid, p_actor uuid, p_catalog uuid, p_swap uuid
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s private.catalog_video_swaps%rowtype;
  back private.catalog_video_swaps%rowtype;
  v_answer jsonb;
  v_detail text;
begin
  if p_team is null or p_actor is null or p_catalog is null or p_swap is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.require_space_actor(p_team, p_actor, 'process');
  perform private.require_space_actor(p_team, p_actor, 'edit');
  select * into s from private.catalog_video_swaps
   where id = p_swap and team_id = p_team and catalog_material_id = p_catalog;
  if s.id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform 1 from public.team_materials
   where id in (s.from_material_id, s.to_material_id) and team_id = p_team order by id for update;
  perform 1 from public.team_materials where id = p_catalog and team_id = p_team for update;
  select * into s from private.catalog_video_swaps where id = p_swap for update;
  if s.state = 'lapsed' and exists (select 1 from public.team_product_catalogs catalog
       where catalog.material_id = p_catalog and catalog.video_material_id = s.from_material_id) then
    return jsonb_build_object('state', 'accepted', 'lane', s.target ->> 'lane');
  end if;
  if s.state <> 'accepted' or s.from_material_id is null then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;
  begin
    update private.catalog_video_swaps
       set state = 'lapsed', closed_at = clock_timestamp(), updated_at = clock_timestamp()
     where id = s.id;
    perform private.catalog_reinsert_take_off(p_catalog, s.target);
    v_answer := public.service_swap_catalog_video(p_team, p_actor, p_catalog, s.from_material_id, s.to_material_id);
    if v_answer ->> 'state' is distinct from 'accepted' then
      raise exception 'SWAP_CANCEL_BLOCKED' using errcode = 'RU002', detail = v_answer::text;
    end if;
  exception when sqlstate 'RU002' then
    get stacked diagnostics v_detail = pg_exception_detail;
    return v_detail::jsonb;
  end;
  select * into back from private.catalog_video_swaps
   where catalog_material_id = p_catalog and state = 'accepted' for update;
  if s.target ->> 'lane' = 'round' and back.target ->> 'lane' = 'round'
     and jsonb_array_length(coalesce(s.target -> 'sets', '[]'::jsonb)) = 0
     and jsonb_array_length(coalesce(back.target -> 'sets', '[]'::jsonb)) = 0
     and not (s.target ? 'roundAskedAt')
     and not exists (select 1 from public.team_catalog_update_attempts attempt
                      where attempt.catalog_material_id = p_catalog and attempt.started_at >= s.accepted_at)
     and exists (select 1 from private.catalog_video_r2_uses use
                  where use.catalog_material_id = p_catalog and use.source_material_id = s.from_material_id
                    and use.confirmed_at < s.accepted_at)
     and not exists (select 1 from private.catalog_video_r2_uses use
                      where use.catalog_material_id = p_catalog
                        and use.source_material_id not in (s.from_material_id, s.to_material_id)) then
    delete from private.catalog_video_swaps where id = back.id;
    perform pg_advisory_xact_lock(hashtextextended('catalog-video-r2:' || p_team::text, 0));
    delete from private.catalog_video_r2_uses use
     where use.catalog_material_id = p_catalog and use.source_material_id = s.to_material_id;
  else
    -- The table may still link what the first swap took off: the way back's own settle ends it.
    update private.catalog_video_swaps swap
       set target = swap.target || jsonb_build_object('sets',
             coalesce(swap.target -> 'sets', '[]'::jsonb) || coalesce(s.target -> 'sets', '[]'::jsonb))
     where swap.id = back.id;
  end if;
  return v_answer;
end;
$$;

-- What nobody will come back for, one candidate at a time, never failing the others: a run left
-- open for six hours ends as failed; an open candidate whose run ended without a file a day ago is
-- closed; the file of a closed candidate that arrived after it was closed goes to the trash, once.
create function private.catalog_reinsert_sweep(p_limit integer) returns void
language plpgsql security definer set search_path = '' as $$
declare
  r record;
  op public.team_operations%rowtype;
  v_file uuid;
begin
  for r in
    select candidate.id, candidate.operation_id, candidate.state from private.catalog_reinsert_candidates candidate
      join public.team_operations run on run.id = candidate.operation_id
     where candidate.state = 'open' and not private.settle_row_deferred('catalog_reinsert_sweep', candidate.id)
       and (run.state in ('pending', 'running') and not private.catalog_reinsert_run_open(run.state, run.updated_at)
            or run.state in ('failed', 'canceled') and run.updated_at < clock_timestamp() - interval '24 hours')
     order by candidate.created_at limit p_limit
  loop
    begin
      select * into op from public.team_operations where id = r.operation_id for update skip locked;
      if op.id is null then continue; end if;
      if op.state in ('pending', 'running') then
        if not private.catalog_reinsert_run_open(op.state, op.updated_at) then
          perform public.service_transition_team_operation(op.id, 'failed', 'failed', op.progress, null, 'AGENT_STALLED', true);
        end if;
      elsif op.state in ('failed', 'canceled') then
        update private.catalog_reinsert_candidates
           set state = 'declined', closed_at = clock_timestamp(), updated_at = clock_timestamp()
         where id = r.id and state = 'open';
      end if;
      perform private.clear_settle_row_failure('catalog_reinsert_sweep', r.id);
    exception when others then
      perform private.note_settle_row_failure('catalog_reinsert_sweep', r.id, sqlstate, sqlerrm);
    end;
  end loop;
  for r in
    select candidate.id, candidate.team_id, made.id as file
      from private.catalog_reinsert_candidates candidate
      join public.team_operations run on run.id = candidate.operation_id
      join public.space_uploads upload on upload.team_id = candidate.team_id and upload.actor_id = run.actor_id
       and upload.idempotency_key = 'process_output_' || run.id::text and upload.state = 'committed'
      join public.team_materials made on made.id = upload.result_material_id and made.lifecycle = 'active'
     where candidate.state in ('declined', 'superseded') and candidate.result_material_id is null
       and candidate.closed_at > clock_timestamp() - interval '3 days'
       and made.id <> candidate.video_material_id
       and not private.settle_row_deferred('catalog_reinsert_sweep', candidate.id)
     order by candidate.closed_at limit p_limit
  loop
    begin
      -- Marked whether it went or is used by now: a file somebody took out of the trash stays out.
      -- The file before its version, as «Decline» and «Back as it was» lock them.
      v_file := null;
      perform 1 from public.team_materials where id = r.file for update;
      update private.catalog_reinsert_candidates set result_material_id = r.file, updated_at = clock_timestamp()
       where id = r.id and result_material_id is null returning result_material_id into v_file;
      if v_file is not null then perform private.catalog_reinsert_trash_file(r.team_id, v_file); end if;
    exception when others then
      perform private.note_settle_row_failure('catalog_reinsert_sweep', r.id, sqlstate, sqlerrm);
    end;
  end loop;
end;
$$;

-- As 20270120300000, and the sweep above at the end of each pass.
create or replace function public.service_settle_catalog_reinserts(p_limit integer default 50) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  -- Long enough for a daily schedule's round and a publication's retries; short enough that a
  -- person who closed the page sees the video free again the next day.
  c_lapse_after constant interval := interval '24 hours';
  v uuid;
  n integer := 0;
  lapsed record;
  v_set text;
begin
  if p_limit is null or p_limit not between 1 and 200 then raise exception 'INVALID_INPUT' using errcode = '22023'; end if;
  for lapsed in
    update private.catalog_reinsert_candidates
       set state = 'lapsed', closed_at = clock_timestamp(), updated_at = clock_timestamp()
     where state = 'accepted' and accepted_at < clock_timestamp() - c_lapse_after
    returning targets
  loop
    for v_set in
      select jsonb_array_elements_text(coalesce(target.value -> 'sets', '[]'::jsonb))
        from jsonb_array_elements(lapsed.targets) target
    loop
      perform private.try_trash_catalog_variant_set_outputs(v_set::uuid);
    end loop;
  end loop;
  for v in
    select candidate.id from private.catalog_reinsert_candidates candidate
     where candidate.state = 'accepted' and not private.settle_row_deferred('catalog_reinsert', candidate.id)
     order by candidate.updated_at, candidate.id limit p_limit
  loop
    begin
      if private.catalog_reinsert_settle(v) then n := n + 1; end if;
      perform private.clear_settle_row_failure('catalog_reinsert', v);
    exception when others then
      perform private.note_settle_row_failure('catalog_reinsert', v, sqlstate, sqlerrm);
    end;
  end loop;
  begin
    perform private.catalog_reinsert_sweep(p_limit);
  exception when others then
    -- What the pass has settled stays; the sweep comes back with the next one.
    raise warning 'catalog_reinsert_sweep: % %', sqlstate, sqlerrm;
  end;
  return n;
end;
$$;

-- As 20270125100000, and: a run nobody has touched for six hours is `failed`; `undone` marks a
-- candidate that took a replacement back; a swap says whether it can be cancelled; `undo` names
-- the replacement that can be taken back now.
create or replace function public.service_read_catalog_reinserts(p_team uuid, p_actor uuid, p_videos uuid[]) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v uuid;
  c private.catalog_reinsert_candidates%rowtype;
  op public.team_operations%rowtype;
  result jsonb := '[]'::jsonb;
  v_state text;
  v_result uuid;
begin
  if p_team is null or p_actor is null or p_videos is null or cardinality(p_videos) not between 1 and 100
     or array_position(p_videos, null) is not null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.require_space_actor(p_team, p_actor, 'process');
  for v in
    select distinct material.id from public.team_materials material
     where material.id = any(p_videos) and material.team_id = p_team and material.connection_id is null
       and material.kind = 'file' and material.lifecycle = 'active'
     order by material.id
  loop
    c := null; op := null; v_state := null; v_result := null;
    select * into c from private.catalog_reinsert_candidates candidate
     where candidate.team_id = p_team and candidate.video_material_id = v
       and candidate.state in ('open', 'accepted', 'applied', 'lapsed')
     order by (candidate.state in ('open', 'accepted')) desc, candidate.created_at desc limit 1;
    if c.state = 'lapsed' then c := null; end if;
    if c.id is not null then
      select * into op from public.team_operations where id = c.operation_id;
      v_result := coalesce(c.result_material_id, op.result_material_id);
      v_state := case
        when c.state <> 'open' then c.state
        when private.catalog_reinsert_run_open(op.state, op.updated_at) then 'making'
        when op.state = 'succeeded' and exists (select 1 from public.team_materials made
               where made.id = op.result_material_id and made.lifecycle = 'active') then 'ready'
        else 'failed' end;
    end if;
    result := result || jsonb_build_array(jsonb_build_object(
      'videoMaterialId', v,
      'blocker', (select target.blocker from private.catalog_reinsert_targets(p_team, v) target
                   where target.catalog_material_id is null limit 1),
      'catalogs', coalesce((select jsonb_agg(jsonb_build_object(
          'catalogId', target.catalog_material_id, 'lane', target.lane, 'blocker', target.blocker,
          'swap', (select jsonb_build_object(
                     'id', swap.id, 'state', swap.state,
                     'fromMaterialId', swap.from_material_id,
                     'fromName', (select before.name from public.team_materials before
                                   where before.id = swap.from_material_id and before.team_id = p_team
                                     and before.lifecycle = 'active'),
                     'toMaterialId', swap.to_material_id,
                     'acceptedAt', swap.accepted_at,
                     'cancelable', swap.state = 'accepted'
                       and exists (select 1 from public.team_materials before
                                    where before.id = swap.from_material_id and before.team_id = p_team
                                      and before.lifecycle = 'active' and before.mime_type = 'video/mp4')
                       and private.catalog_reinsert_catalog_blocker(p_team, swap.catalog_material_id, v, swap.target, swap.id) is null)
                     from private.catalog_video_swaps swap
                    where swap.catalog_material_id = target.catalog_material_id and swap.team_id = p_team
                      and swap.to_material_id = v
                      and not exists (select 1 from private.catalog_video_swaps later
                                       where later.catalog_material_id = swap.catalog_material_id
                                         and later.accepted_at > swap.accepted_at)
                    limit 1))
          order by target.catalog_material_id)
        from private.catalog_reinsert_targets(p_team, v) target where target.catalog_material_id is not null), '[]'::jsonb),
      'candidate', case when c.id is null then null else jsonb_build_object(
        'id', c.id,
        'state', v_state,
        'resultMaterialId', v_result,
        'operationId', c.operation_id,
        'originCatalogId', c.origin_catalog_id,
        'createdAt', c.created_at,
        'undone', c.undo_of is not null,
        'copyReady', c.accepted_content_id is not null and exists (
          select 1 from private.catalog_video_r2_copies copy
           where copy.team_id = p_team and copy.source_version = c.accepted_content_id and copy.state = 'ready'))
      end,
      'undo', private.catalog_reinsert_undo_of(p_team, v)));
  end loop;
  return jsonb_build_object('videos', result, 'swap', true);
end;
$$;

revoke all on function private.catalog_reinsert_run_open(text, timestamptz),
  private.catalog_reinsert_catalog_blocker(uuid, uuid, uuid, jsonb, uuid),
  private.catalog_reinsert_take_off(uuid, jsonb), private.catalog_reinsert_put_away(uuid),
  private.catalog_reinsert_stop_run(uuid), private.catalog_reinsert_undo_of(uuid, uuid),
  private.catalog_reinsert_sweep(integer) from public, anon, authenticated, service_role;
revoke all on function public.service_undo_catalog_reinsert(uuid, uuid, uuid, text),
  public.service_cancel_catalog_video_swap(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.service_undo_catalog_reinsert(uuid, uuid, uuid, text),
  public.service_cancel_catalog_video_swap(uuid, uuid, uuid, uuid) to service_role;

commit;
