-- The trash of an R2 space: nothing a live catalog stands on is erased, and one file that cannot
-- leave no longer stops the rest.
--
-- Found 2026-12-23 (catalog-delete-safety), each reproduced in a transaction on the beta database:
--
-- 1. A file a live catalog only uses (its second creative, a re-stitched video) left the trash for
--    good after seven days, or at once with «Видалити назавжди», and took the public copy Facebook
--    reads with it: `catalog_video_r2_copies.source_material_id` cascades. The catalog stayed, its
--    address answered 404.
-- 2. A video whose catalog or transcript was not deleted before it could not leave at all:
--    `companion_of` is set to null, `companion_kind` is not, and the check on the pair refuses
--    (23514). `private.space_trash_delete` caught only 23503, so the error ended the whole call:
--    «Очистити кошик» answered «Сховище Soty зараз не відповідає», and
--    `service_expire_space_trash` — one call for every space — rolled back each minute.
--    Whether a video and its transcript left together depended on the order of two random ids.
--
-- What changes:
--
-- * `private.space_catalog_holds` names the live catalogs that stand on any of the given files.
-- * Two guards refuse (23503, `IN_USE`) to erase a file, or a public copy, of a catalog that is
--    still there, whoever asks: every path that erases already leaves such a file where it is.
-- * Erasing takes companions first, brings a trashed transcript and a trashed catalog along with
--    their video when a person empties the trash, and lets a transcript that stays stand alone.
-- * A file that cannot leave stays, the rest go. Work is cut into portions by time, so a call ends
--    before the API's 8 seconds and keeps what it did; a busy or broken space does not hold others.
-- * What was already overdue on the day this is applied gets seven more days from the first pass
--    that meets it: it may have waited for months behind the error, and nobody was told.
--
-- Drive spaces see no change. Additive; reverse steps in ROLLBACK.md.

set lock_timeout = '600ms';

create index if not exists catalog_video_r2_uses_source_material_id_ix
  on private.catalog_video_r2_uses (source_material_id);

-- 1. Who stands on these files -------------------------------------------------------------------

create or replace function private.space_catalog_holds(p_team uuid, p_ids uuid[])
returns table (material_id uuid, catalog_id uuid, catalog_name text, relation text)
language sql stable security definer set search_path = '' as $$
  with held as (
    -- The catalog's own video.
    select catalog.video_material_id as material_id, catalog.material_id as catalog_id, 1 as rank
      from public.team_product_catalogs catalog
     where catalog.team_id = p_team and catalog.video_material_id = any(p_ids)
    union all
    select companion.companion_of, companion.id, 1
      from public.team_materials companion
     where companion.team_id = p_team and companion.companion_of = any(p_ids)
       and companion.companion_kind = 'product_catalog'
    -- A file its published address is made from: named by the use, or by the copy itself (one copy
    -- serves every file with the same content).
    union all
    select link.source_material_id, link.catalog_material_id, 2
      from private.catalog_video_r2_uses link
     where link.team_id = p_team and link.source_material_id = any(p_ids)
    union all
    select copy.source_material_id, link.catalog_material_id, 2
      from private.catalog_video_r2_copies copy
      join private.catalog_video_r2_uses link on link.copy_id = copy.id
     where copy.team_id = p_team and copy.source_material_id = any(p_ids)
  )
  select held.material_id, record.id, record.name,
         case min(held.rank) when 1 then 'video' else 'published' end
    from held
    join public.team_materials record on record.id = held.catalog_id and record.team_id = p_team
   where record.lifecycle = 'active'
   group by held.material_id, record.id, record.name;
$$;
revoke all on function private.space_catalog_holds(uuid, uuid[]) from public, anon, authenticated, service_role;

-- 2. The guards ----------------------------------------------------------------------------------

create or replace function private.space_catalog_file_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- A space that is being erased takes everything with it.
  if not exists (select 1 from public.teams team where team.id = old.team_id) then return old; end if;
  -- A catalog in the trash counts too: it is erased first, and then lets its files go.
  if exists (
      select 1 from public.team_materials companion
       where companion.companion_of = old.id and companion.companion_kind = 'product_catalog')
    or exists (
      select 1 from public.team_product_catalogs catalog where catalog.video_material_id = old.id)
    or exists (
      select 1 from private.catalog_video_r2_uses link
      join public.team_materials record on record.id = link.catalog_material_id
       where link.source_material_id = old.id and record.lifecycle in ('active', 'trashed'))
  then
    raise exception 'IN_USE' using errcode = '23503',
      detail = 'A catalog stands on this file.';
  end if;
  return old;
end;
$$;
revoke all on function private.space_catalog_file_guard() from public, anon, authenticated, service_role;

-- `create or replace` takes the lighter lock: reading goes on, and nothing is dropped.
create or replace trigger space_catalog_file_guard before delete on public.team_materials
  for each row when (old.connection_id is null and old.kind = 'file'
    and old.companion_kind is distinct from 'product_catalog')
  execute function private.space_catalog_file_guard();

create or replace function private.space_catalog_copy_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not private.space_is_r2(old.team_id) then return old; end if;
  if exists (
    select 1 from private.catalog_video_r2_uses link
    join public.team_materials record on record.id = link.catalog_material_id
     where link.copy_id = old.id and record.lifecycle in ('active', 'trashed'))
  then
    raise exception 'IN_USE' using errcode = '23503',
      detail = 'A catalog links this public video.';
  end if;
  return old;
end;
$$;
revoke all on function private.space_catalog_copy_guard() from public, anon, authenticated, service_role;

-- Named to run before `catalog_video_r2_before_copy_delete` and the ledger.
create or replace trigger a_space_catalog_copy_guard before delete on private.catalog_video_r2_copies
  for each row when (old.state <> 'deleted')
  execute function private.space_catalog_copy_guard();

-- 3. Erasing, file by file -----------------------------------------------------------------------

-- What `private.space_trash_delete` did, until a deadline. Answers how many files left, which were
-- tried and stay, and how many were not reached.
create or replace function private.space_trash_delete_until(
  p_team uuid, p_ids uuid[], p_reason text, p_deadline timestamptz
) returns table (deleted integer, held uuid[], remaining integer)
language plpgsql security definer set search_path = '' as $$
declare
  v_chosen uuid[];
  v_id uuid;
  v_other uuid;
  v_others uuid[];
  v_tried integer := 0;
  v_previous text := coalesce(pg_catalog.current_setting('soty.space_purge_reason', true), '');
begin
  if p_reason not in ('trash_emptied', 'trash_expired') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  deleted := 0;
  held := '{}';
  -- The chosen trashed materials and everything their trashing hid. A person who empties the trash
  -- also lets go of what belongs to a chosen video and is in the trash by itself; the clock does
  -- not decide that: a transcript or a catalog has seven days of its own.
  with recursive chosen as (
    select material.id, 0 as depth from public.team_materials material
    where material.team_id = p_team and material.connection_id is null and material.lifecycle = 'trashed'
      and (p_ids is null or material.id = any(p_ids))
    union
    select child.id, chosen.depth + 1 from public.team_materials child
    join chosen on child.folder_trash_root = chosen.id
      or (p_reason = 'trash_emptied' and child.companion_of = chosen.id)
    where child.team_id = p_team and child.connection_id is null and child.lifecycle = 'trashed' and chosen.depth < 1000
  ), ordered as (
    select chosen.id, max(chosen.depth) as depth from chosen group by chosen.id
  )
  -- Companions first (nothing stands on them, their video does not leave while they do), then the
  -- deepest.
  select coalesce(array_agg(ordered.id order by (material.companion_kind is null), ordered.depth desc, ordered.id), '{}')
    into v_chosen
    from ordered join public.team_materials material on material.id = ordered.id;

  perform pg_catalog.set_config('soty.space_purge_reason', p_reason, true);
  foreach v_id in array v_chosen loop
    exit when p_deadline is not null and v_tried > 0 and pg_catalog.clock_timestamp() >= p_deadline;
    v_tried := v_tried + 1;
    begin
      -- T109: its provenance leaves with it, whichever side of the run it was on.
      with gone as (
        delete from public.team_material_links link
         where link.team_id = p_team and link.relation = 'processed_from'
           and (link.derivative_material_id = v_id or link.source_material_id = v_id)
        returning case when link.derivative_material_id = v_id
          then link.source_material_id else link.derivative_material_id end as other)
      select coalesce(array_agg(distinct other), '{}') into v_others from gone;
      -- A transcript that stays becomes a file of its own: the pair of columns goes together.
      update public.team_materials set companion_of = null, companion_kind = null
       where companion_of = v_id and team_id = p_team and companion_kind = 'transcript';
      delete from public.team_materials where id = v_id and team_id = p_team and lifecycle = 'trashed';
      if found then
        deleted := deleted + 1;
        foreach v_other in array v_others loop
          perform private.space_material_ref_sync(v_other);
        end loop;
      end if;
    exception
      when integrity_constraint_violation then
        -- Still referenced (a task, a catalog, another kind of link, a child that stays): it stays
        -- in the trash, and so do its links (the subtransaction rolls them back).
        held := held || v_id;
      when others then
        -- Anything else is this file's trouble, not the trash's: it stays, and is written down.
        held := held || v_id;
        perform private.note_settle_row_failure('space_trash_delete', v_id, sqlstate, sqlerrm);
    end;
  end loop;
  perform pg_catalog.set_config('soty.space_purge_reason', v_previous, true);
  remaining := cardinality(v_chosen) - v_tried;
  return next;
end;
$$;
revoke all on function private.space_trash_delete_until(uuid, uuid[], text, timestamptz) from public, anon, authenticated, service_role;

create or replace function private.space_trash_delete(p_team uuid, p_ids uuid[], p_reason text) returns integer
language sql security definer set search_path = '' as $$
  select outcome.deleted from private.space_trash_delete_until(p_team, p_ids, p_reason, null) outcome;
$$;
revoke all on function private.space_trash_delete(uuid, uuid[], text) from public, anon, authenticated, service_role;

-- «Очистити кошик»: a portion of about four seconds. `remaining` is new; a caller that knows it
-- asks again until it is zero.
create or replace function public.service_empty_space_trash(p_actor uuid, p_team uuid, p_ids uuid[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_outcome record;
  v_queued integer;
  v_revision bigint;
begin
  if p_ids is not null and cardinality(p_ids) > 1000 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform 1 from public.teams where id = p_team for no key update;
  perform private.require_space_actor(p_team, p_actor, 'delete');
  select count(*) into v_queued from public.space_object_purges where team_id = p_team and state = 'due';
  select * into v_outcome from private.space_trash_delete_until(p_team, p_ids, 'trash_emptied',
    pg_catalog.clock_timestamp() + interval '4 seconds');
  v_queued := (select count(*) from public.space_object_purges where team_id = p_team and state = 'due') - v_queued;
  if v_outcome.deleted > 0 then
    v_revision := private.space_content_changed(p_team, null, true);
  else
    select content_revision into v_revision from public.teams where id = p_team;
  end if;
  return jsonb_build_object('deleted', v_outcome.deleted, 'purgesQueued', greatest(v_queued, 0),
    'contentRevision', v_revision::text, 'remaining', v_outcome.remaining,
    'held', cardinality(v_outcome.held));
end;
$$;
revoke all on function public.service_empty_space_trash(uuid, uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.service_empty_space_trash(uuid, uuid, uuid[]) to service_role;

-- 4. The clock -----------------------------------------------------------------------------------

-- The day the trash began to empty itself again. Set once; applying this file twice keeps it.
do $install$
begin
  if to_regprocedure('private.space_trash_repaired_at()') is null then
    execute format(
      'create function private.space_trash_repaired_at() returns timestamptz
         language sql immutable set search_path = '''' as %L',
      format('select %L::timestamptz', clock_timestamp()));
  end if;
end;
$install$;
revoke all on function private.space_trash_repaired_at() from public, anon, authenticated, service_role;

-- A row somebody holds is waited for one second, not the API's eight.
create or replace function public.service_expire_space_trash(p_limit integer default 200) returns integer
language plpgsql security definer set search_path = '' set lock_timeout = '1s' as $$
declare
  t record;
  v_outcome record;
  v_deleted integer := 0;
  v_deadline timestamptz := pg_catalog.clock_timestamp() + interval '4 seconds';
begin
  if p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  for t in
    select material.team_id,
      array_agg(material.id order by material.trashed_at)
        filter (where material.trashed_at >= private.space_trash_repaired_at() - interval '7 days') as due,
      array_agg(material.id)
        filter (where material.trashed_at < private.space_trash_repaired_at() - interval '7 days') as waited
    from (
      select material.team_id, material.id, material.trashed_at
      from public.teams team
      join public.team_materials material on material.team_id = team.id
      where team.storage_backend = 'r2' and material.connection_id is null and material.lifecycle = 'trashed'
        and material.folder_trash_root is null and material.trashed_at < now() - interval '7 days'
        -- A space whose turn failed waits longer each time, so it never fills the portion.
        and not private.settle_row_deferred('space_trash_expire', team.id)
      order by material.trashed_at
      limit p_limit) material
    group by material.team_id
    order by min(material.trashed_at)
  loop
    exit when pg_catalog.clock_timestamp() >= v_deadline;
    begin
      -- A space somebody is working in is met again next minute.
      perform 1 from public.teams where id = t.team_id for no key update skip locked;
      if not found then continue; end if;
      -- Overdue before the repair: seven days from today, as the trash screen will say.
      if t.waited is not null then
        update public.team_materials set trashed_at = now()
         where team_id = t.team_id and id = any(t.waited) and lifecycle = 'trashed';
      end if;
      if t.due is null then continue; end if;
      select * into v_outcome from private.space_trash_delete_until(t.team_id, t.due, 'trash_expired', v_deadline);
      if v_outcome.deleted > 0 then
        perform private.space_content_changed(t.team_id, null, true);
      end if;
      -- What stays (still referenced) is not tried again every minute: its clock restarts. What
      -- the deadline left untried keeps its place.
      update public.team_materials set trashed_at = now()
       where team_id = t.team_id and id = any(t.due) and id = any(v_outcome.held) and lifecycle = 'trashed';
      v_deleted := v_deleted + v_outcome.deleted;
      perform private.clear_settle_row_failure('space_trash_expire', t.team_id);
    exception when others then
      -- One space's trouble: the others still get their turn.
      perform private.note_settle_row_failure('space_trash_expire', t.team_id, sqlstate, sqlerrm);
    end;
  end loop;
  return v_deleted;
end;
$$;
revoke all on function public.service_expire_space_trash(integer) from public, anon, authenticated;
grant execute on function public.service_expire_space_trash(integer) to service_role;

reset lock_timeout;
