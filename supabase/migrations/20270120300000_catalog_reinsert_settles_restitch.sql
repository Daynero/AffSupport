-- 088 «Replace inserts», wave 3, after review: catalogs that re-stitch, and the settle.
--
-- What was wrong (20270120200000):
-- * S5. A catalog re-stitched on schedule always has a spare made ahead or a job for one, and
--   either was a `restitch` blocker: the accept of such a catalog was refused for ever.
-- * S3. The settle wanted the catalog to use the copy of the video's new content. A round that
--   takes a spare (or a set's swap) links the re-stitch instead and drops the use of the video:
--   the candidate stayed `accepted` for ever, held the video's one live candidate and the head of
--   the settle's `limit`.
-- * S2. The accept cancelled the sets of variations a catalog shows. For a set a round made
--   (`round_catalog_id`) the trigger `space_catalog_variant_sets_left_trash` drops the catalog's
--   uses of its outputs at once (20261231993000): their copies began to retire while the feed still
--   linked them, and the candidate was `applied` as soon as the copy was ready, before any round.
-- * S1. The settle confirmed a publication catalog's use of the new copy every minute while another
--   catalog kept the candidate open. `service_catalog_video_r2_confirm_use` replaces the whole set,
--   so a later re-stitch round of that catalog lost its uses: copies retiring under a live feed.
-- * S6. Any process run of the video became a candidate (a compression too); register locked the
--   video before the candidate and accept the other way round (two tabs could deadlock); the source
--   content was read at register even when the run had bound the one it read at start.
--
-- What there is now:
-- * The accept sets the catalog's spare aside exactly as `private.queue_restitch_jobs` sets aside an
--   unusable one (role `retired`, due for clean-up now); a queued job stays — it reads the source
--   when it is leased, the new content by then. `restitch` refuses only work in progress now: a set
--   being made, a live job lease, a re-stitch run pending or running.
-- * A catalog is done when every use it has (spares made ahead aside) was confirmed after the
--   accept, the use of the video itself at the new content. That covers the video, a spare and a
--   set alike: it is what a round writes.
-- * The accept takes a set off its round as well (`round_catalog_id`, `round_segment` cleared), so
--   the trigger keeps the uses; the round that rewrites the feed drops them, then the settle trashes
--   the set's files.
-- * A publication target is confirmed once and marked `confirmedAt` in `targets`.
-- * An accepted candidate older than a day lapses (`lapsed`: closed, not read as the video's
--   candidate, no longer in the way of a new one); the settle takes the candidates it looked at
--   longest ago first, so the stuck cannot hold its limit.
-- * Only a run of the `inserts` tool is a candidate; the content bound at the run's start is kept
--   when there is one (`team_operation_intents.expected_source_version`, set only for a run over its
--   own source today), else the video's content at register, as before. Register, accept and
--   decline lock the files first (by id), then the candidate.
--
-- * S4. A round opened before the copy is ready keeps its cells and ends without it, and the page
--   that would open the next one may be closed by then: a catalog with no schedule kept its old
--   video in silence. Now the settle opens that round itself once the copy is ready and no round
--   is open — through `public.run_team_catalog_update_now`, «Update now» itself, acting for the
--   person who accepted (`accepted_by`, new): their rights, their agent, their preflight. A refusal
--   is retried the next minute; the target is marked `roundAskedAt` once a round really opened.
--
-- Only this feature's own functions are replaced; no neighbour is. Reverse steps in ROLLBACK.md.

-- 1. A lapsed candidate ----------------------------------------------------------------------------
set local lock_timeout = '950ms';

alter table private.catalog_reinsert_candidates drop constraint catalog_reinsert_candidates_state_check;
alter table private.catalog_reinsert_candidates add constraint catalog_reinsert_candidates_state_check
  check (state in ('open', 'accepted', 'applied', 'declined', 'superseded', 'lapsed'));
alter table private.catalog_reinsert_candidates drop constraint catalog_reinsert_candidates_check;
alter table private.catalog_reinsert_candidates add constraint catalog_reinsert_candidates_check
  check ((state in ('accepted', 'applied', 'lapsed')) = (accepted_content_id is not null and accepted_at is not null));
-- Who accepted: the settle opens a round for them (S4). Null for a candidate accepted before.
alter table private.catalog_reinsert_candidates add column if not exists accepted_by uuid;
-- The settle's order: the accepted candidate looked at longest ago first.
create index catalog_reinsert_candidates_settle_order
  on private.catalog_reinsert_candidates (updated_at) where state = 'accepted';

-- 2. Where a video is shown, and what stops a change ---------------------------------------------

-- As 20270120200000, except `restitch`: only re-stitch work in progress refuses now — a set of
-- variations being made, a live job lease, a re-stitch run pending or running. A spare made ahead,
-- a queued job and a variation request are of the old content and the accept sets them aside or
-- leaves them to read the new one.
create or replace function private.catalog_reinsert_targets(p_team uuid, p_video uuid)
returns table(catalog_material_id uuid, lane text, blocker text)
language plpgsql stable security definer set search_path = '' as $$
declare r record; p private.catalog_video_publication_policies%rowtype; t private.catalog_publication_targets%rowtype;
begin
  if exists (select 1 from private.catalog_generation_intents intent
             where intent.team_id = p_team and intent.video_material_id = p_video
               and intent.state not in ('registered', 'canceled', 'cleanup_pending')) then
    catalog_material_id := null; lane := null; blocker := 'creating'; return next;
  end if;
  if exists (select 1 from private.space_catalog_variant_sets variant_set
             where variant_set.team_id = p_team and variant_set.source_material_id = p_video
               and variant_set.state = 'preparing') then
    catalog_material_id := null; lane := null; blocker := 'restitch'; return next;
  end if;
  for r in
    select distinct shown.id from (
      select catalog.material_id as id from public.team_product_catalogs catalog
       where catalog.team_id = p_team and catalog.video_material_id = p_video
      union
      select use.catalog_material_id from private.catalog_video_r2_uses use
       where use.team_id = p_team and use.source_material_id = p_video
      union
      select policy.catalog_material_id from private.catalog_video_publication_policies policy
        join private.catalog_publication_targets target on target.id = policy.target_id
       where policy.team_id = p_team and target.source_material_id = p_video
      union
      select policy.catalog_material_id from private.catalog_video_publication_policies policy
        join private.catalog_publication_target_segments segment on segment.target_id = policy.target_id
       where policy.team_id = p_team and segment.source_material_id = p_video
      union
      select catalog.material_id from public.team_product_catalogs catalog
       where catalog.team_id = p_team and jsonb_typeof(catalog.settings_snapshot -> '_catalogCreatives') = 'array'
         and catalog.settings_snapshot -> '_catalogCreatives' @> jsonb_build_array(jsonb_build_object('materialId', p_video::text))
    ) shown
    join public.team_materials record on record.id = shown.id and record.team_id = p_team
    where record.lifecycle = 'active' and record.connection_id is null
    order by shown.id
  loop
    catalog_material_id := r.id;
    select * into p from private.catalog_video_publication_policies policy where policy.catalog_material_id = r.id;
    select * into t from private.catalog_publication_targets target where target.id = p.target_id;
    lane := case when p.catalog_material_id is null then 'round' else 'publication' end;
    blocker := case
      when exists (select 1 from private.catalog_rename_requests rename
                   where rename.team_id = p_team and rename.material_id = r.id and rename.state = 'pending')
        then 'renaming'
      when private.catalog_multi_creative_kind(r.id) is not null
        then 'several_creatives'
      when exists (select 1 from public.team_catalog_updater_items item where item.catalog_material_id = r.id
                   and (item.round_due_at is not null or item.reconciliation_required or item.lease_expires_at > clock_timestamp()))
        or exists (select 1 from private.catalog_update_reconciliations reconciliation where reconciliation.catalog_material_id = r.id)
        or exists (select 1 from public.team_operations operation where operation.team_id = p_team
                   and operation.source_material_id = r.id and operation.state in ('pending', 'running'))
        or exists (select 1 from private.catalog_r2_slot_swaps swap where swap.catalog_material_id = r.id and swap.state <> 'confirmed')
        or exists (select 1 from private.catalog_video_replacements replacement
                   where replacement.team_id = p_team and replacement.catalog_material_id = r.id and replacement.state <> 'confirmed')
        then 'updating'
      -- A lease that lapsed records its output as retired (`service_record_restitch_output`), never as a spare.
      when exists (select 1 from private.catalog_restitch_jobs job where job.catalog_material_id = r.id
                   and job.state = 'leased' and job.lease_expires_at > clock_timestamp())
        or exists (select 1 from private.catalog_restitch_operations held join public.team_operations operation on operation.id = held.operation_id
                   where held.catalog_material_id = r.id and operation.state in ('pending', 'running'))
        or exists (select 1 from private.space_catalog_variant_sets variant_set
                   where variant_set.round_catalog_id = r.id and variant_set.state = 'preparing')
        then 'restitch'
      when p.catalog_material_id is not null and (
             p.mode = 'held' or t.kind is distinct from 'source' or t.source_material_id is distinct from p_video
             or exists (select 1 from private.catalog_video_publication_jobs job
                        where job.catalog_material_id = r.id and job.state not in ('published', 'superseded')))
        then 'publication'
      else null end;
    return next;
  end loop;
end;
$$;

-- 3. Register ------------------------------------------------------------------------------------

-- As 20270120200000, and: the run is the inserts tool's; the content it bound at start is the
-- candidate's source when there is one; the files (the video and the file of the candidate it
-- replaces) are locked before the candidate, in id order, as accept and decline lock them.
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
  v_previous_made uuid;
  v_id uuid;
begin
  if p_team is null or p_actor is null or p_video is null or p_catalog is null or p_operation is null
     or p_replaces is not distinct from p_operation then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.require_space_actor(p_team, p_actor, 'process');
  select * into prior from private.catalog_reinsert_candidates where operation_id = p_operation;
  if prior.id is not null then
    if prior.team_id <> p_team or prior.video_material_id <> p_video then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
    return jsonb_build_object('candidateId', prior.id);
  end if;
  if p_replaces is not null then
    select operation.result_material_id into v_previous_made
      from private.catalog_reinsert_candidates candidate
      join public.team_operations operation on operation.id = candidate.operation_id
     where candidate.id = p_replaces and candidate.team_id = p_team;
  end if;
  perform 1 from public.team_materials
   where id in (p_video, v_previous_made) and team_id = p_team order by id for update;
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
  if p_replaces is not null then
    select * into previous from private.catalog_reinsert_candidates
     where id = p_replaces and team_id = p_team and video_material_id = p_video
     for update;
    if previous.id is null or previous.state <> 'open' then raise exception 'WRONG_STATE' using errcode = '55000'; end if;
    update private.catalog_reinsert_candidates
       set state = 'superseded', closed_at = clock_timestamp(), updated_at = clock_timestamp()
     where id = previous.id;
  end if;
  if exists (select 1 from private.catalog_reinsert_candidates live
             where live.team_id = p_team and live.video_material_id = p_video and live.state in ('open', 'accepted')) then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;
  insert into private.catalog_reinsert_candidates (team_id, actor_id, video_material_id, origin_catalog_id, operation_id, source_content_id)
  values (p_team, p_actor, p_video, p_catalog, p_operation, v_content)
  returning id into v_id;
  if previous.id is not null then
    perform private.catalog_reinsert_trash_file(p_team,
      (select result_material_id from public.team_operations where id = previous.operation_id));
  end if;
  return jsonb_build_object('candidateId', v_id);
end;
$$;

-- 4. Read ----------------------------------------------------------------------------------------

-- As 20270120200000, and: a video whose latest candidate lapsed has none to show.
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
        when op.state in ('pending', 'running') then 'making'
        when op.state = 'succeeded' and exists (select 1 from public.team_materials made
               where made.id = op.result_material_id and made.lifecycle = 'active') then 'ready'
        else 'failed' end;
    end if;
    result := result || jsonb_build_array(jsonb_build_object(
      'videoMaterialId', v,
      'blocker', (select target.blocker from private.catalog_reinsert_targets(p_team, v) target
                   where target.catalog_material_id is null limit 1),
      'catalogs', coalesce((select jsonb_agg(jsonb_build_object(
          'catalogId', target.catalog_material_id, 'lane', target.lane, 'blocker', target.blocker)
          order by target.catalog_material_id)
        from private.catalog_reinsert_targets(p_team, v) target where target.catalog_material_id is not null), '[]'::jsonb),
      'candidate', case when c.id is null then null else jsonb_build_object(
        'id', c.id,
        'state', v_state,
        'resultMaterialId', v_result,
        'operationId', c.operation_id,
        'originCatalogId', c.origin_catalog_id,
        'createdAt', c.created_at,
        'copyReady', c.accepted_content_id is not null and exists (
          select 1 from private.catalog_video_r2_copies copy
           where copy.team_id = p_team and copy.source_version = c.accepted_content_id and copy.state = 'ready'))
      end));
  end loop;
  return jsonb_build_object('videos', result);
end;
$$;

-- 5. Accept --------------------------------------------------------------------------------------

-- As 20270120200000, and:
--   * the files are locked before the candidate (as register and decline lock them);
--   * a set of variations taken off a catalog is taken off its round too, so its uses stay until a
--     round rewrites the feed (the trigger drops a round's uses at once);
--   * the catalog's spare made ahead is set aside as `private.queue_restitch_jobs` sets aside an
--     unusable one; a queued job is left to lease and read the new content.
create or replace function public.service_accept_catalog_reinsert(
  p_team uuid, p_actor uuid, p_candidate uuid, p_previous_name text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  c private.catalog_reinsert_candidates%rowtype;
  op public.team_operations%rowtype;
  x public.team_materials%rowtype;
  y public.team_materials%rowtype;
  v_old text;
  v_new text;
  v_bytes bigint;
  v_blockers jsonb;
  r record;
  p private.catalog_video_publication_policies%rowtype;
  cfg private.catalog_video_r2_config%rowtype;
  decision jsonb;
  v_copy private.catalog_video_r2_copies%rowtype;
  v_sets uuid[];
  v_request uuid;
  v_targets jsonb := '[]'::jsonb;
  v_job text;
  v_version text;
  v_locked_made uuid;
begin
  if p_team is null or p_actor is null or p_candidate is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.require_space_actor(p_team, p_actor, 'process');
  perform private.require_space_actor(p_team, p_actor, 'edit');
  select * into c from private.catalog_reinsert_candidates where id = p_candidate and team_id = p_team;
  if c.id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  select operation.result_material_id into v_locked_made from public.team_operations operation where operation.id = c.operation_id;
  perform 1 from public.team_materials
   where id in (c.video_material_id, v_locked_made) and team_id = p_team order by id for update;
  select * into c from private.catalog_reinsert_candidates where id = p_candidate and team_id = p_team for update;
  -- Accepted already (a retried request): the same answer.
  if c.state in ('accepted', 'applied', 'lapsed') then
    return jsonb_build_object('state', 'accepted', 'lanes', coalesce((select jsonb_agg(jsonb_build_object(
      'catalogId', t.value ->> 'catalogId', 'lane', t.value ->> 'lane')) from jsonb_array_elements(c.targets) t), '[]'::jsonb));
  end if;
  if c.state <> 'open' then raise exception 'WRONG_STATE' using errcode = '55000'; end if;
  select * into op from public.team_operations where id = c.operation_id;
  if op.state is distinct from 'succeeded' or op.result_material_id is null
     or op.result_material_id = c.video_material_id then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;
  -- Its file is the one locked above (a run's result is set once; this is only the proof).
  if op.result_material_id is distinct from v_locked_made then raise exception 'WRONG_STATE' using errcode = '55000'; end if;
  select * into x from public.team_materials
   where id = c.video_material_id and team_id = p_team and connection_id is null and kind = 'file'
     and lifecycle = 'active' and category = 'video';
  select object.content_id into v_old from public.space_objects object
   where object.id = x.space_object_id and object.team_id = p_team and object.kind = 'original' and object.state = 'committed';
  if x.id is null or v_old is distinct from c.source_content_id then
    raise exception 'SOURCE_CHANGED' using errcode = '55000';
  end if;
  select * into y from public.team_materials
   where id = op.result_material_id and team_id = p_team and connection_id is null and kind = 'file'
     and lifecycle = 'active' and mime_type = 'video/mp4';
  select object.content_id, object.byte_size into v_new, v_bytes from public.space_objects object
   where object.id = y.space_object_id and object.team_id = p_team and object.kind = 'original'
     and object.state = 'committed' and object.content_type = 'video/mp4';
  if y.id is null or v_new is null or v_new = v_old or private.space_material_in_live_catalog(p_team, y.id) then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;
  -- The space's one public copy of the new content belongs to a third file (the same bytes
  -- uploaded again): the rounds confirm a copy by its source, so X could never take it.
  if exists (select 1 from private.catalog_video_r2_copies copy
             where copy.team_id = p_team and copy.source_version = v_new and copy.state not in ('deleted', 'failed')
               and copy.source_material_id not in (x.id, y.id)) then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('catalogId', target.catalog_material_id, 'blocker', target.blocker)
           order by target.catalog_material_id nulls first), '[]'::jsonb)
    into v_blockers
    from private.catalog_reinsert_targets(p_team, x.id) target where target.blocker is not null;
  if jsonb_array_length(v_blockers) > 0 then
    return jsonb_build_object('state', 'blocked', 'blockers', v_blockers);
  end if;
  if not exists (select 1 from private.catalog_reinsert_targets(p_team, x.id) target where target.catalog_material_id is not null) then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;

  perform private.space_exchange_material_objects(p_team, x.id, y.id, p_previous_name);
  update public.team_materials set lifecycle = 'trashed', trashed_at = now(), placement_state = 'ready'
   where id = y.id;
  perform private.space_content_changed(p_team,
    case when y.parent_folder_id is null then null else y.parent_folder_id::uuid end, true);
  update private.catalog_video_r2_copies set source_material_id = x.id
   where team_id = p_team and source_version = v_new and source_material_id = y.id
     and state not in ('deleted', 'failed');

  select * into cfg from private.catalog_video_r2_config where singleton;
  for r in select target.catalog_material_id as catalog, target.lane
             from private.catalog_reinsert_targets(p_team, x.id) target
            where target.catalog_material_id is not null order by target.catalog_material_id
  loop
    select coalesce(array_agg(variant_set.id order by variant_set.id), '{}') into v_sets
      from private.space_catalog_variant_sets variant_set
     where variant_set.catalog_material_id = r.catalog and variant_set.team_id = p_team and variant_set.state <> 'canceled';
    if cardinality(v_sets) > 0 then
      -- Off its round too: the feed still links the outputs, and the round that rewrites it drops their uses.
      update private.space_catalog_variant_sets
         set catalog_material_id = null, round_catalog_id = null, round_segment = null,
             state = 'canceled', updated_at = clock_timestamp()
       where id = any(v_sets);
      perform private.space_material_ref_sync(variant.output_material_id)
         from private.space_catalog_variants variant
        where variant.set_id = any(v_sets) and variant.output_material_id is not null;
    end if;
    -- A spare made ahead is a re-stitch of the old content: set aside as queue_restitch_jobs sets
    -- aside one that cannot serve (20261204140000), for the usual clean-up.
    update public.team_catalog_restitch_copies as copy
       set role = 'retired', retired_at = clock_timestamp(), next_delete_at = clock_timestamp()
     where copy.catalog_material_id = r.catalog and copy.team_id = p_team and copy.role = 'spare';
    decision := public.service_catalog_video_r2_resolve(r.catalog, x.id, v_new, v_bytes, 'video/mp4', null);
    if decision ->> 'copyId' is null then
      raise exception using
        message = case when coalesce((decision ->> 'enabled')::boolean, false) is false then 'VIDEO_R2_DISABLED'
                       else coalesce(nullif(decision ->> 'reason', ''), 'VIDEO_R2_SOURCE_UNAVAILABLE') end,
        errcode = '55000';
    end if;
    select * into v_copy from private.catalog_video_r2_copies where id = (decision ->> 'copyId')::uuid;
    insert into private.catalog_video_r2_uses (catalog_material_id, source_material_id, copy_id, team_id)
    values (r.catalog, x.id, v_copy.id, p_team)
    on conflict (catalog_material_id, source_material_id) do nothing;
    v_request := null;
    v_version := null;
    if r.lane = 'round' then
      update public.team_product_catalogs set current_video_link = cfg.public_origin || '/' || v_copy.object_key
       where material_id = r.catalog;
    else
      select * into p from private.catalog_video_publication_policies where catalog_material_id = r.catalog;
      v_request := gen_random_uuid();
      v_version := private.space_catalog_publication_source_version(x.id, p_team);
      perform public.service_save_catalog_publication(p_team, p_actor, v_request, r.catalog, p.revision,
        'immediate', null, null, jsonb_build_object('kind', 'source', 'materialId', x.id, 'sourceVersion', v_version));
      select job.state into v_job from private.catalog_video_publication_jobs job
       where job.catalog_material_id = r.catalog and job.command_id = v_request;
      if v_job is distinct from 'waiting' then raise exception 'WRONG_STATE' using errcode = '55000'; end if;
    end if;
    v_targets := v_targets || jsonb_build_array(jsonb_build_object(
      'catalogId', r.catalog, 'lane', r.lane, 'requestId', v_request, 'sourceVersion', v_version,
      'copyId', v_copy.id, 'sets', to_jsonb(v_sets)));
  end loop;

  update private.catalog_reinsert_candidates
     set state = 'accepted', accepted_by = p_actor, result_material_id = y.id, accepted_content_id = v_new, previous_content_id = v_old,
         targets = v_targets, accepted_at = clock_timestamp(), updated_at = clock_timestamp()
   where id = c.id;
  -- Best effort: the copy cron takes the copy within 30 s anyway.
  begin
    perform public.service_catalog_video_r2_kick('claim');
  exception when others then null;
  end;
  return jsonb_build_object('state', 'accepted', 'lanes', coalesce((select jsonb_agg(jsonb_build_object(
    'catalogId', t.value ->> 'catalogId', 'lane', t.value ->> 'lane')) from jsonb_array_elements(v_targets) t), '[]'::jsonb));
end;
$$;

-- 6. Decline -------------------------------------------------------------------------------------

-- As 20270120200000; the files are locked before the candidate, as register and accept lock them.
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
  perform private.catalog_reinsert_trash_file(p_team,
    (select operation.result_material_id from public.team_operations operation where operation.id = c.operation_id));
  return jsonb_build_object('state', 'declined');
end;
$$;

-- 7. Settle --------------------------------------------------------------------------------------

-- «Update now» of one catalog, as p_actor pressed it: `public.run_team_catalog_update_now` itself
-- (not a copy) under p_actor's identity, set for this call only and put back after, so nothing
-- else in the settle's pass acts for them. The function makes every check the page's command
-- makes for one catalog (`private.catalog_run_preflight` with the catalog — the command's own call
-- without one is the space check alone, repeated inside — then rights, live catalog). Its command
-- wrapper only adds a receipt keyed by a page's command id, which the settle has none of. Any
-- refusal is the answer false: nothing written, asked again on the next pass. True: a round of the
-- catalog was opened now.
create or replace function private.catalog_reinsert_open_round(p_team uuid, p_actor uuid, p_catalog uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  -- `auth.uid()` reads the first, then the second (as the pgTAP tests here set a user).
  v_previous_sub text := coalesce(current_setting('request.jwt.claim.sub', true), '');
  v_previous_claims text := coalesce(current_setting('request.jwt.claims', true), '');
  v_opened integer := 0;
begin
  if p_actor is null then return false; end if;
  begin
    perform set_config('request.jwt.claim.sub', p_actor::text, true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_actor::text, 'role', 'authenticated')::text, true);
    v_opened := public.run_team_catalog_update_now(p_team, array[p_catalog]);
    perform set_config('request.jwt.claim.sub', v_previous_sub, true);
    perform set_config('request.jwt.claims', v_previous_claims, true);
  exception when others then
    -- The block's rollback puts the identity back as well.
    perform private.note_settle_row_failure('catalog_reinsert_round', p_catalog, sqlstate, sqlerrm);
    return false;
  end;
  return v_opened > 0;
end;
$$;
revoke all on function private.catalog_reinsert_open_round(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- One accepted candidate. A catalog is done when a round (or the settle, for the publication lane)
-- wrote it after the accept: every use it has, spares made ahead aside, was confirmed after
-- `accepted_at`, and its use of the video itself names the new content. A publication target
-- whose job published the new content is confirmed here, once (`confirmedAt`); one a person
-- pointed elsewhere before that has nothing left to finish. A round-lane catalog not done, whose
-- copy is ready and that has no round, lease or reconciliation open, has a round opened for the
-- person who accepted (once it really opened: `roundAskedAt`). All done: the sets taken off its
-- catalogs go to the trash, the candidate is `applied`. Not done: the candidate is stamped as
-- looked at, so the settle's order moves past it.
create or replace function private.catalog_reinsert_settle(p_candidate uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  c private.catalog_reinsert_candidates%rowtype;
  t jsonb;
  v_targets jsonb := '[]'::jsonb;
  v_catalog uuid;
  v_job private.catalog_video_publication_jobs%rowtype;
  v_copy private.catalog_video_r2_copies%rowtype;
  v_done boolean := true;
  v_set text;
begin
  select * into c from private.catalog_reinsert_candidates where id = p_candidate and state = 'accepted' for update;
  if c.id is null then return false; end if;
  select * into v_copy from private.catalog_video_r2_copies copy
   where copy.team_id = c.team_id and copy.source_version = c.accepted_content_id and copy.state = 'ready'
   limit 1;
  for t in select value from jsonb_array_elements(c.targets) loop
    v_catalog := (t ->> 'catalogId')::uuid;
    if not exists (select 1 from public.team_materials m where m.id = v_catalog and m.lifecycle = 'active') then
      v_targets := v_targets || jsonb_build_array(t);
      continue;
    end if;
    if t ->> 'lane' = 'publication' and not (t ? 'confirmedAt') then
      -- The latest job that publishes the video at the new content: the accept's, or a later
      -- save of the same target by a person (held, then published again).
      v_job := null;
      select job.* into v_job from private.catalog_video_publication_jobs job
        join private.catalog_publication_targets target on target.id = job.target_id
       where job.catalog_material_id = v_catalog and job.state <> 'superseded'
         and target.kind = 'source' and target.source_material_id = c.video_material_id
         and target.source_version = t ->> 'sourceVersion'
       order by job.revision desc limit 1;
      if v_job.id is null then
        v_targets := v_targets || jsonb_build_array(t);
        continue;
      end if;
      if v_job.state <> 'published' or v_copy.id is null then
        v_done := false;
        v_targets := v_targets || jsonb_build_array(t);
        continue;
      end if;
      perform public.service_catalog_video_r2_confirm_use(v_catalog, 'r2',
        jsonb_build_array(jsonb_build_object('sourceMaterialId', c.video_material_id, 'copyId', v_copy.id)), null);
      t := t || jsonb_build_object('confirmedAt', clock_timestamp());
    end if;
    if exists (select 1 from private.catalog_video_r2_uses use where use.catalog_material_id = v_catalog
                 and use.confirmed_at <= c.accepted_at
                 and not private.catalog_spare_source(v_catalog, use.source_material_id))
       or exists (select 1 from private.catalog_video_r2_uses use
                    join private.catalog_video_r2_copies copy on copy.id = use.copy_id
                   where use.catalog_material_id = v_catalog and use.source_material_id = c.video_material_id
                     and copy.source_version is distinct from c.accepted_content_id) then
      v_done := false;
      -- The same «a round is open» as the blocker `updating`: one open now takes the copy itself.
      if t ->> 'lane' = 'round' and v_copy.id is not null and not (t ? 'roundAskedAt')
         and not exists (select 1 from public.team_catalog_updater_items item where item.catalog_material_id = v_catalog
                         and (item.round_due_at is not null or item.reconciliation_required
                              or item.lease_expires_at > clock_timestamp()))
         and not exists (select 1 from private.catalog_update_reconciliations reconciliation
                         where reconciliation.catalog_material_id = v_catalog)
         and private.catalog_reinsert_open_round(c.team_id, c.accepted_by, v_catalog) then
        t := t || jsonb_build_object('roundAskedAt', clock_timestamp());
      end if;
    end if;
    v_targets := v_targets || jsonb_build_array(t);
  end loop;
  if not v_done then
    update private.catalog_reinsert_candidates
       set targets = v_targets, updated_at = clock_timestamp()
     where id = c.id;
    return false;
  end if;
  for t in select value from jsonb_array_elements(v_targets) loop
    for v_set in select jsonb_array_elements_text(coalesce(t -> 'sets', '[]'::jsonb)) loop
      perform private.try_trash_catalog_variant_set_outputs(v_set::uuid);
    end loop;
  end loop;
  update private.catalog_reinsert_candidates
     set state = 'applied', targets = v_targets, applied_at = clock_timestamp(), updated_at = clock_timestamp()
   where id = c.id;
  return true;
end;
$$;

-- The cron's entry. First an accepted candidate older than a day lapses (the sets it took off go
-- to the trash when nothing links them any more); then each candidate, the one looked at longest
-- ago first, in its own subtransaction, a failing one deferred (as the reconcile lane does), never
-- failing the others. Returns how many became applied.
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
  return n;
end;
$$;
