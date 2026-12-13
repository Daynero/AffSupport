-- Material tags, the data: what a space already marked on its files becomes tags.
--
-- * Colour dots (team_materials.tag_color): each colour a space used becomes one tag named after
--   the colour, linked to every file that had it.
-- * The old free-text field (team_materials.tags): each distinct value, compared without case
--   and cut to the 24 characters a tag name holds, becomes one tag linked to every file that
--   had it.
--
-- Colour tags come first, then free-text tags by how many files use them, up to the sixty a set
-- holds. Nothing in team_materials changes: both columns stay, old browser tabs keep writing
-- the dot, and the free text stays searchable. What did not fit is counted in the result
-- (`textTagsLeft`) and stays only in the column. Running it again adds nothing.
begin;

create function private.migrate_material_marks()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_labels integer;
  v_links integer;
  v_left integer;
  v_left_marks integer;
begin
  create temporary table material_marks on commit drop as
  -- One row per (space, file, tag name) the old marks ask for.
  select material.team_id, material.id as material_id, colour.name, pg_catalog.lower(colour.name) as key,
         colour.color, 0 as priority, colour.rank
  from public.team_materials as material
  join (values
    ('red', 'Червоний', 'red', 1), ('orange', 'Помаранчевий', 'orange', 2),
    ('yellow', 'Жовтий', 'honey', 3), ('green', 'Зелений', 'green', 4),
    ('blue', 'Синій', 'blue', 5), ('purple', 'Фіолетовий', 'purple', 6),
    ('grey', 'Сірий', 'slate', 7)
  ) as colour(mark, name, color, rank) on colour.mark = material.tag_color
  union all
  select material.team_id, material.id, cut.name, pg_catalog.lower(cut.name), null, 1, 0
  from public.team_materials as material
  cross join lateral pg_catalog.unnest(material.tags) as free(value)
  cross join lateral (
    select pg_catalog.btrim(pg_catalog.left(pg_catalog.btrim(pg_catalog.regexp_replace(
      normalize(free.value, NFC), '\s+', ' ', 'g')), 24)) as name
  ) as cut
  where cut.name <> '';

  with wanted as (
    -- A name asked for by a colour and by free text is one tag; the colour wins.
    select mark.team_id, mark.key,
           coalesce(
             min(mark.name) filter (where mark.priority = 0),
             pg_catalog.mode() within group (order by mark.name)
           ) as name,
           min(mark.color) as color,
           min(mark.priority) as priority,
           coalesce(min(mark.rank) filter (where mark.priority = 0), 0) as rank,
           count(distinct mark.material_id) as uses
    from pg_temp.material_marks as mark
    group by mark.team_id, mark.key
  ), held as (
    select label.team_id, count(*) as n
    from public.team_labels as label
    where label.scope = 'material'
    group by label.team_id
  ), fresh as (
    select wanted.*, coalesce(held.n, 0) as held,
           row_number() over (
             partition by wanted.team_id
             order by wanted.priority, wanted.rank, wanted.uses desc, wanted.key
           ) as position
    from wanted
    left join held on held.team_id = wanted.team_id
    where not exists (
      select 1 from public.team_labels as label
      where label.team_id = wanted.team_id and label.scope = 'material'
        and pg_catalog.lower(label.name) = wanted.key
    )
  )
  insert into public.team_labels (team_id, created_by, name, color, scope)
  select fresh.team_id, team.owner_id, fresh.name,
         coalesce(fresh.color, (array[
           'purple', 'blue', 'teal', 'green', 'honey', 'orange', 'red', 'pink', 'slate'
         ])[((fresh.held + fresh.position - 1) % 9) + 1]),
         'material'
  from fresh
  join public.teams as team on team.id = fresh.team_id
  where fresh.held + fresh.position <= 60;
  get diagnostics v_labels = row_count;

  insert into public.team_material_label_links (team_id, material_id, label_id, attached_by)
  select distinct mark.team_id, mark.material_id, label.id, team.owner_id
  from pg_temp.material_marks as mark
  join public.team_labels as label
    on label.team_id = mark.team_id and label.scope = 'material'
   and pg_catalog.lower(label.name) = mark.key
  join public.teams as team on team.id = mark.team_id
  -- A file already claimed by task cleanup refuses new references; it is on its way out.
  where not exists (
    select 1 from private.task_attachment_cleanup as cleanup
    where cleanup.material_id = mark.material_id and cleanup.state = 'claimed'
  )
  on conflict (material_id, label_id) do nothing;
  get diagnostics v_links = row_count;

  select count(distinct (mark.team_id, mark.key)), count(*)
    into v_left, v_left_marks
  from pg_temp.material_marks as mark
  where not exists (
    select 1 from public.team_labels as label
    where label.team_id = mark.team_id and label.scope = 'material'
      and pg_catalog.lower(label.name) = mark.key
  );

  return jsonb_build_object(
    'labelsCreated', v_labels,
    'linksCreated', v_links,
    'textTagsLeft', v_left,
    'marksLeft', v_left_marks
  );
end;
$$;

revoke all on function private.migrate_material_marks()
from public, anon, authenticated, service_role;

do $$
begin
  raise notice 'material marks to tags: %', private.migrate_material_marks();
end;
$$;

commit;
