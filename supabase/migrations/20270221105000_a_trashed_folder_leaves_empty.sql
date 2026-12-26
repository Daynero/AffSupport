-- A folder in the trash of an R2 space is erased only when nothing is left in it.
--
-- `private.space_trash_delete_until` (20270221100000) took everything a trashed folder hid as equally
-- deep and ordered it by a random id. An inner folder could go before its files; a file that then
-- stayed (a live catalog stands on it, or the portion's time ran out) kept a parent that is not
-- there: after «Відновити» it was active, took space and was shown nowhere. Reproduced 2026-12-23.
--
-- Files go before folders, folders from the deepest, and a folder something stays in stays too.
-- Additive; one body replaced. Reverse steps in ROLLBACK.md.

set lock_timeout = '1950ms';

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
  ), picked as (
    select chosen.id, max(chosen.depth) as depth from chosen group by chosen.id
  ), folders as (
    -- How deep a chosen folder really lies: everything trashing a folder hid names that folder as
    -- its root, however deep it was.
    select folder.id, 0 as level from picked join public.team_materials folder on folder.id = picked.id
    where folder.kind = 'folder'
      and not exists (select 1 from picked above where above.id::text = folder.parent_folder_id)
    union all
    select inner_folder.id, folders.level + 1 from folders
    join public.team_materials inner_folder on inner_folder.team_id = p_team and inner_folder.connection_id is null
      and inner_folder.parent_folder_id = folders.id::text and inner_folder.kind = 'folder'
    join picked on picked.id = inner_folder.id
    where folders.level < 1000
  ), levels as (
    select folders.id, max(folders.level) as level from folders group by folders.id
  )
  -- Companions first (nothing stands on them, their video does not leave while they do), then files,
  -- then folders, the deepest first.
  select coalesce(array_agg(picked.id order by (material.companion_kind is null), (material.kind = 'folder'),
      levels.level desc nulls last, picked.depth desc, picked.id), '{}')
    into v_chosen
    from picked join public.team_materials material on material.id = picked.id
    left join levels on levels.id = picked.id;

  perform pg_catalog.set_config('soty.space_purge_reason', p_reason, true);
  foreach v_id in array v_chosen loop
    exit when p_deadline is not null and v_tried > 0 and pg_catalog.clock_timestamp() >= p_deadline;
    v_tried := v_tried + 1;
    -- A folder leaves empty: what stays in it (a video a catalog stands on) would come back with the
    -- folder into a place nobody can open. What was trashed by itself does not hold it: restoring
    -- that finds its folder gone and puts it in the root.
    if exists (
      select 1 from public.team_materials child
      where child.team_id = p_team and child.connection_id is null and child.parent_folder_id = v_id::text
        and (child.lifecycle = 'active' or child.folder_trash_root is not null))
    then
      held := held || v_id;
      continue;
    end if;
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

reset lock_timeout;
