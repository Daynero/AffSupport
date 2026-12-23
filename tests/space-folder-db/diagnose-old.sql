create or replace function private.space_folder_number(p_team uuid, p_from bigint) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  r record;
  v_parent uuid;
  v_key text;
  v_place integer;
  v_alias text;
  v_count bigint;
begin
  -- The plain name goes to the oldest row that asks for it, when nobody holds it. A changed row shown as
  -- `name 2` asks too: see `skip locked` below.
  with asking as (
    select e.material_id,
           row_number() over (partition by e.parent_id, e.name_key order by e.born_at, e.material_id) as place
      from private.space_folder_entries e
     where e.team_id = p_team and e.seq is null and e.state = 'active'
       and e.alias_key is distinct from e.name_key
  )
  update private.space_folder_entries e
     set alias = private.space_folder_suffixed(e.name, ''), alias_key = e.name_key,
         meta_v = e.meta_v + case when e.alias_key is null then 0 else 1 end,
         freed_parent_id = coalesce(e.freed_parent_id, case when e.alias_key is not null then e.parent_id end),
         freed_key = coalesce(e.freed_key, e.alias_key)
    from asking
   where e.team_id = p_team and e.material_id = asking.material_id and asking.place = 1
     and not exists (
       select 1 from private.space_folder_entries taken
        where taken.team_id = p_team and taken.parent_id = e.parent_id
          and taken.alias_key = e.name_key and taken.state = 'active');

  -- The rest are `name 2`, `name 3` ... A row that already had such an alias asks for it first.
  for r in
    select e.material_id, e.parent_id, e.name, e.name_key, e.alias from private.space_folder_entries e
     where e.team_id = p_team and e.seq is null and e.state = 'active' and e.alias_key is null
     order by e.parent_id, e.name_key, e.born_at, e.material_id
  loop
    if (r.parent_id, r.name_key) is distinct from (v_parent, v_key) then
      v_parent := r.parent_id;
      v_key := r.name_key;
      v_place := 2;
    end if;
    v_alias := r.alias;
    while v_alias is null or exists (
      select 1 from private.space_folder_entries taken
       where taken.team_id = p_team and taken.parent_id = r.parent_id
         and taken.alias_key = private.space_folder_key(v_alias) and taken.state = 'active')
    loop
      v_alias := private.space_folder_suffixed(r.name, ' ' || v_place);
      v_place := v_place + 1;
    end loop;
    update private.space_folder_entries e set alias = v_alias, alias_key = private.space_folder_key(v_alias)
     where e.team_id = p_team and e.material_id = r.material_id;
  end loop;

  -- A name that was let go goes to the oldest neighbour with the same true name, or the only `a.txt`
  -- of a folder would stay `a 2.txt` for ever. `skip locked`: a neighbour that another transaction has
  -- already changed waits for this very stream row, and waiting for it here would close a ring. It
  -- asks for its plain name itself, in its own stamp (above). If that transaction rolls back, the
  -- neighbour stays `name 2` until the next change of either.
  loop
    with freed as materialized (
      select distinct e.freed_parent_id as parent_id, e.freed_key as key from private.space_folder_entries e
       where e.team_id = p_team and e.seq is null and e.freed_key is not null
    ), heir as (
      select neighbour.material_id from freed cross join lateral (
        select n.material_id from private.space_folder_entries n
         where n.team_id = p_team and n.parent_id = freed.parent_id and n.name_key = freed.key
           and n.state = 'active' and n.alias_key is distinct from n.name_key and n.alias_key is not null
         order by n.born_at, n.material_id limit 1
         for update skip locked) neighbour
      where not exists (
        select 1 from private.space_folder_entries taken
         where taken.team_id = p_team and taken.parent_id = freed.parent_id
           and taken.alias_key = freed.key and taken.state = 'active')
    )
    update private.space_folder_entries e
       set alias = private.space_folder_suffixed(e.name, ''), alias_key = e.name_key,
           freed_parent_id = e.parent_id, freed_key = e.alias_key,
           seq = null, meta_v = e.meta_v + 1
      from heir where e.team_id = p_team and e.material_id = heir.material_id;
    exit when not found;
  end loop;

  -- Folders first, so that a page rarely names a parent the reader has not seen.
  with numbered as (
    select e.material_id,
           row_number() over (order by e.kind <> 'folder', e.born_at, e.material_id) as place
      from private.space_folder_entries e where e.team_id = p_team and e.seq is null
  )
  update private.space_folder_entries e
     set seq = p_from + numbered.place, changed_at = now(), freed_parent_id = null, freed_key = null
    from numbered where e.team_id = p_team and e.material_id = numbered.material_id;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
