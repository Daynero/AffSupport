-- 088 «Replace inserts», wave 3: a catalog of an R2 space takes a new version of its video.
--
-- What was missing: a person makes a new version of a catalog's video in the Studio (an ordinary
-- tool run, a new file beside the old one) and has no way to put it in the catalog. Overwriting
-- the bytes of a live catalog's video is refused on purpose (20261231400000), the Drive way
-- (`service_accept_catalog_video_replacement`) wants a Google sheet, and a round's own swap
-- (`service_catalog_r2_slot_swap`) only takes re-stitches the round asked for.
--
-- What there is now: a «candidate» — the run's result, registered against the video it was made
-- from — that a person accepts or declines.
--
-- * Accept is one transaction, all or nothing. The video X takes the candidate Y's content and Y
--   takes X's old content and goes to the trash (`private.space_exchange_material_objects`). X keeps
--   its id, so every catalog, task and link that names X is intact, and the old version can be
--   restored from the trash. The public copy of the new content is planned for every catalog of X;
--   a catalog with a publication policy has its policy saved again at the new content (lane
--   `publication`), any other catalog takes it in its next round (lane `round`). A catalog of X in
--   a state where the change could be lost or half-applied refuses the whole accept, and nothing
--   changes (`private.catalog_reinsert_targets`, the blockers).
-- * Decline closes the candidate; its file goes to the trash when nothing else uses it.
-- * `public.service_settle_catalog_reinserts` (cron each minute) finishes the publication lane — the
--   R2 publication writer does not confirm the copies it writes (`catalog-updater/publication-io.ts`
--   confirms only for Drive) — and marks the candidate `applied` once every catalog uses the copy of
--   the new content. Sets of variations the accept took off a catalog go to the trash then.
--
-- No existing function is changed. Additive; applying it twice fails on `create table` (as the
-- neighbours' tables do). Reverse steps in ROLLBACK.md.

-- 1. Candidates ---------------------------------------------------------------------------------
set local lock_timeout = '400ms';

create table private.catalog_reinsert_candidates (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  -- Who registered it; no FK, the row outlives a deleted profile as the journal does.
  actor_id uuid not null,
  -- X: the catalog's video, whose content the candidate replaces.
  video_material_id uuid not null references public.team_materials(id) on delete cascade,
  -- The catalog the person started from (the window's queue groups by it).
  origin_catalog_id uuid references public.team_materials(id) on delete set null,
  -- The run that makes Y. «Making / ready / failed» are read from it, never stored.
  operation_id uuid not null unique references public.team_operations(id) on delete cascade,
  -- X's content when the run started: accept refuses if X changed since (SOURCE_CHANGED).
  source_content_id text not null check (char_length(source_content_id) between 1 and 256),
  state text not null default 'open'
    check (state in ('open', 'accepted', 'applied', 'declined', 'superseded')),
  -- Y, once accepted (it holds X's old content then, in the trash).
  result_material_id uuid references public.team_materials(id) on delete set null,
  accepted_content_id text check (accepted_content_id is null or char_length(accepted_content_id) between 1 and 256),
  previous_content_id text check (previous_content_id is null or char_length(previous_content_id) between 1 and 256),
  -- [{catalogId, lane, requestId, sourceVersion, copyId, sets[]}] as accepted.
  targets jsonb not null default '[]'::jsonb check (jsonb_typeof(targets) = 'array'),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  accepted_at timestamptz,
  applied_at timestamptz,
  closed_at timestamptz,
  check ((state in ('accepted', 'applied')) = (accepted_content_id is not null and accepted_at is not null))
);
-- One live candidate per video: the copy of a content is one per space (catalog_video_r2_live_copy),
-- so a change of the video is a change of every catalog that shows it.
create unique index catalog_reinsert_candidates_live
  on private.catalog_reinsert_candidates (team_id, video_material_id) where state in ('open', 'accepted');
create index catalog_reinsert_candidates_accepted
  on private.catalog_reinsert_candidates (accepted_at) where state = 'accepted';
create index catalog_reinsert_candidates_video
  on private.catalog_reinsert_candidates (video_material_id, created_at desc);
alter table private.catalog_reinsert_candidates enable row level security;
alter table private.catalog_reinsert_candidates force row level security;
revoke all on private.catalog_reinsert_candidates from public, anon, authenticated, service_role;
-- jsonb and an FK to team_materials: part of the shared cleanup admission fence.
create trigger task_cleanup_reference_fence before insert or update on private.catalog_reinsert_candidates
for each row execute function private.guard_task_cleanup_reference();

-- 2. Exchange of contents -----------------------------------------------------------------------

-- Two files of a space trade their stored objects: p_keep takes p_other's object, p_other takes
-- p_keep's and the name p_other_name (empty keeps its own). Both stay where they are, with their
-- ids. The crossed `material` references are written before the swap, so neither object is for a
-- moment without one (a reference released to none sends the object to the purge queue at once,
-- `private.space_object_refs_released`). Task attachments follow their material's bytes, as
-- `private.space_replace_material_object` (20261231100000) does for one side.
create function private.space_exchange_material_objects(
  p_team uuid, p_keep uuid, p_other uuid, p_other_name text
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  a public.team_materials%rowtype;
  b public.team_materials%rowtype;
  oa public.space_objects%rowtype;
  ob public.space_objects%rowtype;
  v_name text := btrim(coalesce(p_other_name, ''));
begin
  if p_team is null or p_keep is null or p_other is null or p_keep = p_other
     or char_length(v_name) > 1024 or v_name ~ '[[:cntrl:]/]' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform 1 from public.team_materials
   where id in (p_keep, p_other) and team_id = p_team order by id for update;
  select * into a from public.team_materials
   where id = p_keep and team_id = p_team and connection_id is null and kind = 'file';
  select * into b from public.team_materials
   where id = p_other and team_id = p_team and connection_id is null and kind = 'file';
  select * into oa from public.space_objects
   where id = a.space_object_id and team_id = p_team and kind = 'original' and state = 'committed';
  select * into ob from public.space_objects
   where id = b.space_object_id and team_id = p_team and kind = 'original' and state = 'committed';
  if a.id is null or b.id is null or oa.id is null or ob.id is null or oa.id = ob.id then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;

  insert into public.space_object_refs (object_id, owner_kind, owner_id, team_id, category, counted)
  values (ob.id, 'material', a.id, p_team, private.space_material_category(a.id), true),
         (oa.id, 'material', b.id, p_team, private.space_material_category(b.id), true)
  on conflict (object_id, owner_kind, owner_id) do nothing;
  insert into public.space_object_refs (object_id, owner_kind, owner_id, team_id, category, counted)
  select case when attachment.material_id = a.id then ob.id else oa.id end,
         'task_attachment', attachment.id, attachment.team_id, 'attachments', true
    from public.team_task_attachments attachment
   where attachment.material_id in (a.id, b.id) and attachment.team_id = p_team
  on conflict (object_id, owner_kind, owner_id) do nothing;

  -- One statement: the row triggers re-sync each side's own references after the crossed ones exist.
  update public.team_materials material set
    space_object_id = case when material.id = a.id then ob.id else oa.id end,
    size_bytes = case when material.id = a.id then ob.byte_size else oa.byte_size end,
    mime_type = case when material.id = a.id then ob.content_type else oa.content_type end,
    file_extension = case when material.id = a.id then b.file_extension else a.file_extension end,
    name = case when material.id = b.id and v_name <> '' then v_name else material.name end,
    modified_at = now()
  where material.id in (a.id, b.id);

  delete from public.space_object_refs ref
   using public.team_task_attachments attachment
   where ref.owner_kind = 'task_attachment' and ref.owner_id = attachment.id and attachment.team_id = p_team
     and ((attachment.material_id = a.id and ref.object_id = oa.id)
       or (attachment.material_id = b.id and ref.object_id = ob.id));

  -- Previews belong to the objects, so they follow the bytes; each material's state is re-read.
  perform private.space_object_preview_sync(oa.id, 'client_skipped');
  perform private.space_object_preview_sync(ob.id, 'client_skipped');
  perform private.space_content_changed(p_team,
    case when a.parent_folder_id is null then null else a.parent_folder_id::uuid end, true);
  if b.parent_folder_id is distinct from a.parent_folder_id then
    perform private.space_content_changed(p_team,
      case when b.parent_folder_id is null then null else b.parent_folder_id::uuid end, false);
  end if;
end;
$$;

-- A candidate's file goes to the trash — the change an ordinary deletion makes (as
-- 20261231993000) — unless anything still uses it. True when it went.
create function private.catalog_reinsert_trash_file(p_team uuid, p_material uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare m public.team_materials%rowtype;
begin
  select * into m from public.team_materials
   where id = p_material and team_id = p_team and connection_id is null and kind = 'file'
     and lifecycle = 'active'
   for update;
  if m.id is null
     or private.space_material_in_live_catalog(p_team, m.id)
     or private.space_catalog_variant_output(m.id)
     or private.launch_output_retained(p_team, m.id)
     or exists (select 1 from private.catalog_reinsert_candidates other
                where other.team_id = p_team and other.video_material_id = m.id and other.state in ('open', 'accepted')) then
    return false;
  end if;
  update public.team_materials set lifecycle = 'trashed', trashed_at = now(), placement_state = 'ready'
   where id = m.id;
  perform private.space_content_changed(p_team,
    case when m.parent_folder_id is null then null else m.parent_folder_id::uuid end, true);
  return true;
end;
$$;

-- 3. Where a video is shown, and what stops a change ---------------------------------------------

-- The live catalogs of a space that show p_video, each with its lane and the first reason it
-- cannot take a new content now (null: it can). A row with no catalog is a reason of the video
-- itself. Reasons, in the order they are looked for:
--   creating          — a catalog is being created from the video;
--   restitch          — re-stitched variations of the video are being made, or a catalog has a
--                       spare, a re-stitch job or a variation request (they are of the old content);
--   renaming          — the catalog is being renamed;
--   several_creatives — the catalog has several creatives (a round has no way to write one of them);
--   updating          — a round is due or running, a reconciliation, an operation or a swap is open;
--   publication       — a publication is under way or held, or its policy targets something else.
create function private.catalog_reinsert_targets(p_team uuid, p_video uuid)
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
      when exists (select 1 from private.catalog_restitch_jobs job where job.catalog_material_id = r.id and job.state in ('queued', 'leased'))
        or exists (select 1 from public.team_catalog_restitch_copies copy where copy.catalog_material_id = r.id and copy.role = 'spare')
        or exists (select 1 from private.catalog_updater_variant_requests request where request.catalog_material_id = r.id and request.canceled_at is null)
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

-- 4. Register ------------------------------------------------------------------------------------

-- The page registers the run that makes a new version of p_video for p_catalog. p_replaces is an
-- open candidate of the same video this one replaces («make again»): it is superseded and its file
-- goes to the trash in this transaction. The same run registered again answers the same candidate.
create function public.service_register_catalog_reinsert(
  p_team uuid, p_actor uuid, p_video uuid, p_catalog uuid, p_operation uuid, p_replaces uuid default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  x public.team_materials%rowtype;
  v_content text;
  op public.team_operations%rowtype;
  prior private.catalog_reinsert_candidates%rowtype;
  previous private.catalog_reinsert_candidates%rowtype;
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
  select * into x from public.team_materials
   where id = p_video and team_id = p_team and connection_id is null and kind = 'file'
     and lifecycle = 'active' and category = 'video'
   for update;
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
  if op.id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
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

-- 5. Read ----------------------------------------------------------------------------------------

-- For each video of the space asked about: the catalogs that show it with their lane and blocker,
-- the video's own blocker, and its latest candidate that is not declined or superseded.
create function public.service_read_catalog_reinserts(p_team uuid, p_actor uuid, p_videos uuid[]) returns jsonb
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
       and candidate.state in ('open', 'accepted', 'applied')
     order by (candidate.state in ('open', 'accepted')) desc, candidate.created_at desc limit 1;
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

-- 6. Accept --------------------------------------------------------------------------------------

-- All or nothing, in the caller's transaction:
--   1. rights (process and edit); the candidate is open, its run succeeded, its file Y is an active
--      mp4 no catalog uses; X still has the content the run started from (else SOURCE_CHANGED);
--   2. any blocker of the video or of any of its catalogs refuses the whole accept, with the list,
--      before anything is written;
--   3. X takes Y's content, Y takes X's old one under p_previous_name and goes to the trash;
--   4. a live public copy of the new content recorded on Y is X's from now on (a copy is confirmed
--      by its source material, `service_catalog_video_r2_confirm_use`);
--   5. per catalog: the sets of variations it shows leave it (their files go to the trash once it
--      no longer links them, at settle); the copy of the new content is planned (a refusal — no
--      room, wrong format — raises and undoes everything); the catalog holds a use of X so the new
--      copy is never taken for an orphan; lane `round`: its current video is the new copy's
--      address, so a round resolves X even when a re-stitch was in use; lane `publication`: its
--      policy is saved again, immediate, at the new content;
--   6. the copy worker is woken; the candidate is `accepted`.
create function public.service_accept_catalog_reinsert(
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
begin
  if p_team is null or p_actor is null or p_candidate is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.require_space_actor(p_team, p_actor, 'process');
  perform private.require_space_actor(p_team, p_actor, 'edit');
  select * into c from private.catalog_reinsert_candidates
   where id = p_candidate and team_id = p_team for update;
  if c.id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  -- Accepted already (a retried request): the same answer.
  if c.state in ('accepted', 'applied') then
    return jsonb_build_object('state', 'accepted', 'lanes', coalesce((select jsonb_agg(jsonb_build_object(
      'catalogId', t.value ->> 'catalogId', 'lane', t.value ->> 'lane')) from jsonb_array_elements(c.targets) t), '[]'::jsonb));
  end if;
  if c.state <> 'open' then raise exception 'WRONG_STATE' using errcode = '55000'; end if;
  select * into op from public.team_operations where id = c.operation_id;
  if op.state is distinct from 'succeeded' or op.result_material_id is null
     or op.result_material_id = c.video_material_id then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;
  perform 1 from public.team_materials
   where id in (c.video_material_id, op.result_material_id) and team_id = p_team order by id for update;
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
      update private.space_catalog_variant_sets
         set catalog_material_id = null, state = 'canceled', updated_at = clock_timestamp()
       where id = any(v_sets);
      perform private.space_material_ref_sync(variant.output_material_id)
         from private.space_catalog_variants variant
        where variant.set_id = any(v_sets) and variant.output_material_id is not null;
    end if;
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
     set state = 'accepted', result_material_id = y.id, accepted_content_id = v_new, previous_content_id = v_old,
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

-- 7. Decline -------------------------------------------------------------------------------------

-- The candidate is closed; its file goes to the trash unless anything uses it.
create function public.service_decline_catalog_reinsert(p_team uuid, p_actor uuid, p_candidate uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c private.catalog_reinsert_candidates%rowtype;
begin
  if p_team is null or p_actor is null or p_candidate is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.require_space_actor(p_team, p_actor, 'process');
  select * into c from private.catalog_reinsert_candidates where id = p_candidate and team_id = p_team for update;
  if c.id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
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

-- 8. Settle --------------------------------------------------------------------------------------

-- One accepted candidate: a published job of the publication lane confirms the new copy (the R2
-- writer does not); a catalog uses the ready copy of the new content → that catalog is done. All
-- done: the sets taken off its catalogs go to the trash, the candidate is `applied`. A catalog
-- that went, or whose publication a person replaced meanwhile, has nothing left to wait for.
create function private.catalog_reinsert_settle(p_candidate uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  c private.catalog_reinsert_candidates%rowtype;
  t jsonb;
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
      continue;
    end if;
    if t ->> 'lane' = 'publication' then
      -- The latest job that publishes the video at the new content: the accept's, or a later
      -- save of the same target by a person (held, then published again). None: the person
      -- pointed the catalog elsewhere, and this candidate has nothing left to finish there.
      v_job := null;
      select job.* into v_job from private.catalog_video_publication_jobs job
        join private.catalog_publication_targets target on target.id = job.target_id
       where job.catalog_material_id = v_catalog and job.state <> 'superseded'
         and target.kind = 'source' and target.source_material_id = c.video_material_id
         and target.source_version = t ->> 'sourceVersion'
       order by job.revision desc limit 1;
      if v_job.id is null then continue; end if;
      if v_job.state <> 'published' or v_copy.id is null then v_done := false; continue; end if;
      if not exists (select 1 from private.catalog_video_r2_uses use where use.catalog_material_id = v_catalog
                     and use.source_material_id = c.video_material_id and use.copy_id = v_copy.id) then
        perform public.service_catalog_video_r2_confirm_use(v_catalog, 'r2',
          jsonb_build_array(jsonb_build_object('sourceMaterialId', c.video_material_id, 'copyId', v_copy.id)), null);
      end if;
    end if;
    if v_copy.id is null or not exists (
         select 1 from private.catalog_video_r2_uses use where use.catalog_material_id = v_catalog
            and use.source_material_id = c.video_material_id and use.copy_id = v_copy.id)
       -- A round that has not written the new copy yet still links the ones it replaces.
       or exists (select 1 from private.catalog_video_r2_uses use where use.catalog_material_id = v_catalog
                    and use.source_material_id <> c.video_material_id
                    and not private.catalog_spare_source(v_catalog, use.source_material_id)) then
      v_done := false;
    end if;
  end loop;
  if not v_done then return false; end if;
  for t in select value from jsonb_array_elements(c.targets) loop
    for v_set in select jsonb_array_elements_text(coalesce(t -> 'sets', '[]'::jsonb)) loop
      perform private.try_trash_catalog_variant_set_outputs(v_set::uuid);
    end loop;
  end loop;
  update private.catalog_reinsert_candidates
     set state = 'applied', applied_at = clock_timestamp(), updated_at = clock_timestamp()
   where id = c.id;
  return true;
end;
$$;

-- The cron's entry: each candidate in its own subtransaction, a failing one deferred (as the
-- reconcile lane does), never failing the others. Returns how many became applied.
create function public.service_settle_catalog_reinserts(p_limit integer default 50) returns integer
language plpgsql security definer set search_path = '' as $$
declare v uuid; n integer := 0;
begin
  if p_limit is null or p_limit not between 1 and 200 then raise exception 'INVALID_INPUT' using errcode = '22023'; end if;
  for v in
    select candidate.id from private.catalog_reinsert_candidates candidate
     where candidate.state = 'accepted' and not private.settle_row_deferred('catalog_reinsert', candidate.id)
     order by candidate.accepted_at limit p_limit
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

-- 9. Rights and schedule -------------------------------------------------------------------------
revoke all on function private.space_exchange_material_objects(uuid, uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function private.catalog_reinsert_trash_file(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.catalog_reinsert_targets(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.catalog_reinsert_settle(uuid) from public, anon, authenticated, service_role;
revoke all on function public.service_register_catalog_reinsert(uuid, uuid, uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.service_read_catalog_reinserts(uuid, uuid, uuid[]) from public, anon, authenticated, service_role;
revoke all on function public.service_accept_catalog_reinsert(uuid, uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.service_decline_catalog_reinsert(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.service_settle_catalog_reinserts(integer) from public, anon, authenticated, service_role;
grant execute on function public.service_register_catalog_reinsert(uuid, uuid, uuid, uuid, uuid, uuid) to service_role;
grant execute on function public.service_read_catalog_reinserts(uuid, uuid, uuid[]) to service_role;
grant execute on function public.service_accept_catalog_reinsert(uuid, uuid, uuid, text) to service_role;
grant execute on function public.service_decline_catalog_reinsert(uuid, uuid, uuid) to service_role;
grant execute on function public.service_settle_catalog_reinserts(integer) to service_role;

select cron.schedule('soty-catalog-reinsert-settle', '* * * * *',
  $cron$select public.service_settle_catalog_reinserts(50)$cron$);
