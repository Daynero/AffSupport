-- The inserts of a team (owner, 2026-12-29): a designer picks folders of the space once, has their clips
-- looked at once, and every buyer of the team takes them in the studio.
--
-- * What the team takes is a version: the clips written down by the last refresh. A new clip is not in it
--   until the next one; a clip that is gone from the folders is out at once.
-- * A montage composed of a clip reads it for a week after the clip, the folder or the space is given no
--   more (`private.crew_reads`, `space_insert_clips.until`).
-- * Looking at the team's clips is within the team tariff, `team_clips_month` new ones a month for the
--   whole team of spaces. A clip is counted once by what is in it. Past that whoever presses pays, as
--   everywhere. The money the model costs is written down either way (`ai_usage_events`).
--
-- No jsonb, no foreign key to team_materials, no team_/launch_/catalog_ name: the attachment-cleanup
-- inventory does not take these tables in. A folder or a file is kept by its id alone.
--
-- Forward-only: existing rows are not changed. Reverse step in ROLLBACK.md.

set local lock_timeout = '250ms';

-- The foreign keys lock public.teams (as 20270331100000), the trigger public.team_materials.
do $locks$
begin
  for attempt in 1..200 loop
    begin
      lock table public.teams, public.team_materials in share row exclusive mode nowait;
      return;
    exception when lock_not_available then
      perform pg_sleep(0.05);
    end;
  end loop;
  raise lock_not_available using message = 'canceling statement due to lock timeout';
end
$locks$;
set local transaction_timeout = '2s';

-- 1. Tables ---------------------------------------------------------------------------------------

create table private.space_insert_roots (
  team_id uuid not null references public.teams (id) on delete cascade,
  folder_id uuid not null,
  name text not null,
  description text not null default '' check (char_length(description) <= 160),
  -- Taken out by the next refresh; until then it can be taken back.
  leaving boolean not null default false,
  place bigint generated always as identity,
  added_by uuid,
  primary key (team_id, folder_id)
);

create table private.space_insert_sets (
  team_id uuid primary key references public.teams (id) on delete cascade,
  version integer not null default 0,
  ready_at timestamptz,
  -- Whoever is having the clips looked at, from which tab, and until when it is taken to be at work.
  run_by uuid,
  run_job text,
  run_until timestamptz,
  run_done integer not null default 0,
  run_total integer not null default 0,
  -- Every clip in the folders as the run began: how many the team will have at its end.
  run_clips integer not null default 0,
  run_sorting boolean not null default false,
  -- It goes on by itself with this person's чарунки of the next day.
  run_later boolean not null default false
);

create table private.space_insert_clips (
  team_id uuid not null references public.teams (id) on delete cascade,
  material_id uuid not null,
  content_id text not null,
  root_id uuid not null,
  folder_id uuid not null,
  name text not null,
  -- Null while the team takes it; then until when what was composed of it reads it.
  until timestamptz,
  -- When it was moved out of the folders: the week begins then, not with the next refresh.
  out_at timestamptz,
  primary key (team_id, material_id)
);

-- The clips counted against the month of a team, each once.
create table private.crew_looks (
  home_id uuid not null references public.teams (id) on delete cascade,
  content_id text not null,
  month date not null,
  -- The job that counted it: a job that failed counts nothing.
  counted_by text not null,
  holder text not null,
  held_at timestamptz not null default now(),
  primary key (home_id, content_id)
);
create index crew_looks_month_idx on private.crew_looks (home_id, month);

do $tables$
declare t text;
begin
  foreach t in array array['space_insert_roots', 'space_insert_sets', 'space_insert_clips', 'crew_looks'] loop
    execute format('alter table private.%I enable row level security', t);
    execute format('alter table private.%I force row level security', t);
    execute format('revoke all on table private.%I from public, anon, authenticated, service_role', t);
  end loop;
end
$tables$;

-- 2. The rules ------------------------------------------------------------------------------------

create function private.inserts_manage(p_team uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  -- Never null: a person with no role here (a closed space or profile) would pass every `if not`.
  select coalesce(private.team_role(p_team, p_user) in ('owner', 'admin')
      or (private.team_role(p_team, p_user) = 'editor' and private.is_content_manager(p_team, p_user)), false);
$$;

create function private.inserts_manager(p_team uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not private.inserts_manage(p_team, auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  -- The files of a Drive space are not read by anybody else.
  if not (private.space_on_team(p_team) and private.space_is_r2(p_team)) then
    raise exception 'WRONG_STATE' using errcode = 'PT409';
  end if;
end;
$$;

-- The spaces whose inserts the studio of this one offers: its own first, then those of its team that
-- give theirs.
create function private.insert_sources(p_team uuid) returns setof uuid
language sql stable security definer rows 10 set search_path = '' as $$
  select s.team_id from (
    select p_team as team_id, 0 as place, '' as name
    union all
    select c.team_id, 1, t.name
      from private.crew_spaces as c join public.teams as t on t.id = c.team_id
     where c.home_id = private.space_home(p_team) and c.team_id <> p_team and c.gives_inserts
       and private.space_on_team(c.team_id)
  ) as s
  where private.space_on_team(p_team) and private.space_is_r2(s.team_id)
  order by s.place, s.name, s.team_id;
$$;

-- Whether this space still reads what it composed of the inserts of that one: now, or within a week of
-- the end of a tariff, of the inserts or of the team.
create function private.crew_reads(p_reader uuid, p_source uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
      from (
        select c.home_id from private.crew_spaces as c
         where c.team_id = p_reader and (private.space_on_team(p_reader)
           or private.space_on_team_at(p_reader, private.tariff_now() - private.crew_keeps()))
        union all
        select p.home_id from private.crew_past as p where p.team_id = p_reader and p.until > now()
      ) as reader
      join (
        select c.home_id from private.crew_spaces as c
         where c.team_id = p_source and (c.gives_inserts or c.gave_until > now())
           and (private.space_on_team(p_source)
             or private.space_on_team_at(p_source, private.tariff_now() - private.crew_keeps()))
        union all
        select p.home_id from private.crew_past as p
         where p.team_id = p_source and p.gave and p.until > now()
      ) as source on source.home_id = reader.home_id);
$$;

-- Through any space the person works in.
create function private.insert_reader(p_user uuid, p_source uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_user is not null and exists (
    select 1 from public.team_members as m
     where m.user_id = p_user and m.status = 'active' and m.team_id <> p_source
       and private.crew_reads(m.team_id, p_source)
       and private.can(m.team_id, 'view', p_user));
$$;

-- 3. The folders and what is in them ---------------------------------------------------------------

-- Every folder under the picked ones, each once: with the folder that was picked first.
create function private.space_insert_tree(p_team uuid)
returns table (root_id uuid, place bigint, leaving boolean, folder_id uuid, path text[])
language sql stable security definer rows 100 set search_path = '' as $$
  with recursive walk as (
    select r.folder_id as root_id, r.place, r.leaving, f.id as folder_id, array[f.name] as path, 1 as depth
      from private.space_insert_roots as r
      join public.team_materials as f on f.id = r.folder_id and f.team_id = r.team_id
     where r.team_id = p_team and f.kind = 'folder' and f.lifecycle = 'active' and f.connection_id is null
    union all
    select walk.root_id, walk.place, walk.leaving, child.id, walk.path || child.name, walk.depth + 1
      from walk
      join public.team_materials as child
        on child.team_id = p_team and child.parent_folder_id = walk.folder_id::text
     where child.kind = 'folder' and child.lifecycle = 'active' and child.connection_id is null
       and walk.depth < 8
  )
  select distinct on (walk.folder_id) walk.root_id, walk.place, walk.leaving, walk.folder_id, walk.path
    from walk order by walk.folder_id, walk.leaving, walk.place;
$$;

-- Every clip in the picked folders as it is now, beside what the team was given of it.
create function private.space_insert_state(p_team uuid, p_version integer)
returns table (root_id uuid, place bigint, leaving boolean, folder_id uuid, path text[], material_id uuid,
               content_id text, name text, seen boolean, waits boolean, sorted boolean, given boolean,
               given_folder uuid, given_name text)
language sql stable security definer rows 1000 set search_path = '' as $$
  select t.root_id, t.place, t.leaving, t.folder_id, t.path, clip.material_id, clip.content_id, m.name,
         look.seen, not look.seen and private.space_clip_sprite(p_team, clip.object_id, clip.content_id) is not null,
         exists (select 1 from private.space_clip_sorted as s
                  where s.team_id = p_team and s.folder_id = t.folder_id and s.content_id = clip.content_id),
         g.material_id is not null, g.folder_id, g.name
    from private.space_insert_tree(p_team) as t
    cross join lateral private.space_folder_clips(p_team, t.folder_id) as clip
    join public.team_materials as m on m.id = clip.material_id
    cross join lateral (select exists (
      select 1 from private.space_clip_looks as l
       where l.team_id = p_team and l.content_id = clip.content_id
         and (not l.refused or l.version >= p_version)) as seen) as look
    left join private.space_insert_clips as g
      on g.team_id = p_team and g.material_id = clip.material_id and g.content_id = clip.content_id and g.until is null;
$$;

-- A clip or a folder of clips that is moved out of the folders, or back. What lies in the trash is read
-- by nobody, so only the place counts.
create function private.space_insert_moved() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from private.space_insert_clips as g
                  where g.team_id = new.team_id and g.until is null
                    and (new.kind = 'folder' or g.material_id = new.id)) then
    return null;
  end if;
  update private.space_insert_clips as g
     set out_at = case when place.within then null else now() end
    from (
      select m.id, m.parent_folder_id in (select t.folder_id::text from private.space_insert_tree(new.team_id) as t)
               as within
        from private.space_insert_clips as c
        join public.team_materials as m on m.id = c.material_id and m.team_id = c.team_id
       where c.team_id = new.team_id and c.until is null and (new.kind = 'folder' or c.material_id = new.id)
    ) as place
   where g.team_id = new.team_id and g.material_id = place.id
     and (g.out_at is null) is distinct from coalesce(place.within, false);
  return null;
end;
$$;
create trigger space_insert_moved after update of parent_folder_id on public.team_materials
  for each row when (old.parent_folder_id is distinct from new.parent_folder_id and new.connection_id is null)
  execute function private.space_insert_moved();

-- What the team takes of a space now: written down by the last refresh, and still in the folders.
create function private.space_insert_given(p_team uuid)
returns table (root_id uuid, place bigint, folder_id uuid, path text[], material_id uuid, content_id text)
language sql stable security definer rows 1000 set search_path = '' as $$
  select t.root_id, t.place, t.folder_id, t.path, m.id, g.content_id
    from private.space_insert_clips as g
    join public.team_materials as m on m.id = g.material_id and m.team_id = p_team and m.lifecycle = 'active'
    join public.space_objects as o on o.id = m.space_object_id and o.content_id = g.content_id and o.state <> 'purged'
    join private.space_insert_tree(p_team) as t on t.folder_id::text = m.parent_folder_id
   where g.team_id = p_team and g.until is null;
$$;

-- How many clips there will be, while they are still being looked at.
create function private.space_insert_total(p_team uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select s.run_clips from private.space_insert_sets as s
   where s.team_id = p_team and (s.run_later or s.run_until > now());
$$;

-- 4. The studio -----------------------------------------------------------------------------------

create function public.space_inserts(p_team uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'team', private.space_on_team(p_team),
    'manage', private.inserts_manage(p_team, auth.uid()),
    'content', private.is_content_manager(p_team, auth.uid()),
    -- The reader's own run that waits for this day's чарунки.
    'resume', exists (select 1 from private.space_insert_sets as s
                       where s.team_id = p_team and s.run_later and s.run_by = auth.uid())
              and private.inserts_manage(p_team, auth.uid()) and private.space_on_team(p_team),
    -- For the folder's own sign and the question before it is deleted.
    'folders', (select coalesce(jsonb_agg(r.folder_id order by r.place), '[]'::jsonb)
                  from private.space_insert_roots as r where r.team_id = p_team and not r.leaving),
    'sources', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'teamId', source.id,
          'space', case when source.id <> p_team then (select t.name from public.teams as t where t.id = source.id) end,
          'version', coalesce((select s.version from private.space_insert_sets as s where s.team_id = source.id), 0),
          -- Of how many the clips are, while they are still being looked at.
          'total', private.space_insert_total(source.id),
          'roots', given.roots) order by source.place), '[]'::jsonb)
      from private.insert_sources(p_team) with ordinality as source(id, place)
      cross join lateral (
        select jsonb_agg(jsonb_build_object('id', root.root_id, 'name', root.name,
                 'description', root.description, 'groups', root.groups) order by root.place) as roots
          from (
            select f.root_id, r.place, r.description, min(f.path[1]) as name,
                   jsonb_agg(jsonb_build_object('id', f.folder_id, 'path', f.path, 'clips', f.clips)
                             order by f.path) as groups
              from (select g.root_id, g.folder_id, g.path, count(*) as clips
                      from private.space_insert_given(source.id) as g
                     group by g.root_id, g.folder_id, g.path) as f
              join private.space_insert_roots as r on r.team_id = source.id and r.folder_id = f.root_id
             group by f.root_id, r.place, r.description
          ) as root
      ) as given
      where given.roots is not null
    ));
end;
$$;

-- The clips of these folders and the themes they are sorted into: all the studio asks of them.
create function public.space_insert_clips(p_team uuid, p_source uuid, p_folders uuid[]) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid())
     or p_source not in (select private.insert_sources(p_team)) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_folders is null or cardinality(p_folders) > 60 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  return (
    with given as materialized (
      select * from private.space_insert_given(p_source) as g where g.folder_id = any (p_folders)
    )
    select jsonb_build_object('folders', coalesce(jsonb_agg(jsonb_build_object(
      'id', asked.id,
      'themes', private.space_clip_theme_list(p_source, asked.id),
      'clips', (
        select coalesce(jsonb_agg(jsonb_build_object(
            'id', m.id, 'contentId', g.content_id, 'name', m.name, 'durationMs', o.duration_ms,
            'width', o.width, 'height', o.height, 'note', m.note, 'spriteSpanMs', o.sprite_span_ms,
            'theme', s.theme_id, 'refused', not exists (
              select 1 from private.space_clip_looks as l
               where l.team_id = p_source and l.content_id = g.content_id and not l.refused)
          ) order by lower(m.name), m.id), '[]'::jsonb)
          from given as g
          join public.team_materials as m on m.id = g.material_id
          join public.space_objects as o on o.id = m.space_object_id
          left join private.space_clip_sorted as s
            on s.team_id = p_source and s.folder_id = g.folder_id and s.content_id = g.content_id
         where g.folder_id = asked.id)
    ) order by asked.place), '[]'::jsonb))
    from unnest(p_folders) with ordinality as asked(id, place));
end;
$$;

create function private.insert_materials(p_source uuid, p_materials uuid[]) returns setof uuid
language sql stable security definer rows 100 set search_path = '' as $$
  select g.material_id from private.space_insert_clips as g
   where g.team_id = p_source and g.material_id = any (p_materials)
     and (g.until is null or g.until > now())
     and (g.out_at is null or g.out_at > now() - private.crew_keeps());
$$;

-- As space_clip_facts, for the clips of a montage that lie in another space of the team.
create function public.space_insert_facts(p_source uuid, p_materials uuid[])
returns table (id uuid, content_id text, name text, duration_ms bigint, width integer, height integer,
               note text, sprite_span_ms bigint)
language plpgsql stable security definer rows 100 set search_path = '' as $$
begin
  if not private.insert_reader(auth.uid(), p_source) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_materials is null or cardinality(p_materials) > 500 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  return query
  select m.id, o.content_id, m.name, o.duration_ms, o.width, o.height, m.note, o.sprite_span_ms
    from private.insert_materials(p_source, p_materials) as mine(id)
    join public.team_materials as m on m.id = mine.id and m.lifecycle = 'active' and m.team_id = p_source
    join public.space_objects as o on o.id = m.space_object_id and o.team_id = p_source and o.state <> 'purged';
end;
$$;

-- One clip of the inserts of that space, by whoever reads them.
create function private.reads_insert(p_user uuid, p_source uuid, p_material uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(p_material in (select private.insert_materials(p_source, array[p_material]))
    and private.insert_reader(p_user, p_source), false);
$$;

-- For the key that opens a space's files: the epoch of the space, or null.
create function public.service_space_insert_reader(p_user uuid, p_source uuid) returns text
language sql stable security definer set search_path = '' as $$
  select t.access_epoch::text from public.teams as t
   where t.id = p_source and t.status = 'active' and private.insert_reader(p_user, p_source);
$$;

-- For the local app that renders a montage: the clip as `service_read_space_materials` says it, or null.
create function public.service_space_insert_file(p_user uuid, p_source uuid, p_material uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select private.space_material_snapshot(m.id) from public.team_materials as m
   where m.id = p_material and m.team_id = p_source and m.lifecycle = 'active'
     and private.reads_insert(p_user, p_source, p_material);
$$;

-- 5. The settings of the space ---------------------------------------------------------------------

-- The month of the team is for the inserts the team is given: the head's own, and those of the spaces that
-- give theirs. A space that keeps its inserts to itself pays for its own, as any space does.
create function private.space_gives_inserts(p_team uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select c.gives_inserts from private.crew_spaces as c
                    where c.team_id = p_team and c.home_id <> p_team), true);
$$;

create function private.space_inserts_left(p_team uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select case when not private.space_gives_inserts(p_team) then 0 else greatest(0, (select r.team_clips_month from private.billing_price_rules as r)
    - (select count(*)::integer from private.crew_looks as l
        where l.home_id = coalesce(private.space_home(p_team), p_team)
          and l.month = private.ai_month_of(private.kyiv_today()))) end;
$$;

create function public.space_inserts_review(p_team uuid, p_version integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  answer jsonb;
begin
  perform private.inserts_manager(p_team);
  if p_version is null then raise exception 'INVALID_INPUT' using errcode = '22023'; end if;
  with state as materialized (
    select * from private.space_insert_state(p_team, p_version)
  ), change as (
    select s.root_id, k.kind, s.name, s.material_id
      from state as s
      cross join lateral (values
        ('added', not s.given and (s.seen or s.waits)),
        ('renamed', s.given and s.given_name <> s.name),
        ('moved', s.given and s.given_folder <> s.folder_id)) as k(kind, happened)
     where k.happened
    union all
    select g.root_id, 'removed', g.name, g.material_id
      from private.space_insert_clips as g
     where g.team_id = p_team and g.until is null
       and not exists (select 1 from state as s where s.material_id = g.material_id and s.given)
  ), told as (
    select c.root_id, c.kind, count(*) as count,
           (array_agg(c.name order by lower(c.name), c.material_id))[1:20] as names
      from change as c group by c.root_id, c.kind
  ), root as (
    select r.*, f.name as live_name,
           case when f.id is null then 'gone' when f.lifecycle = 'active' then 'live' else 'trashed' end as state,
           (select count(distinct s.folder_id) from state as s where s.root_id = r.folder_id) as folders,
           (select count(*) from state as s where s.root_id = r.folder_id) as clips,
           exists (select 1 from private.space_insert_clips as g
                    where g.team_id = p_team and g.root_id = r.folder_id and g.until is null) as given
      from private.space_insert_roots as r
      left join public.team_materials as f on f.id = r.folder_id and f.team_id = p_team and f.kind = 'folder'
     where r.team_id = p_team
  ), ready as (
    select count(*) as clips from private.space_insert_given(p_team)
  )
  select jsonb_build_object(
    'roots', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', root.folder_id, 'name', coalesce(root.live_name, root.name), 'description', root.description,
        'state', root.state, 'leaving', root.leaving, 'given', root.given,
        'folders', root.folders, 'clips', root.clips,
        'changes', (select coalesce(jsonb_object_agg(told.kind,
            jsonb_build_object('count', told.count, 'names', to_jsonb(told.names))), '{}'::jsonb)
          from told where told.root_id = root.folder_id)) order by root.place), '[]'::jsonb) from root),
    'folders', (select count(distinct s.folder_id) from state as s where not s.leaving),
    'clips', (select count(*) from state as s where not s.leaving),
    'waiting', (select count(distinct s.content_id) from state as s where s.waits and not s.leaving),
    'preparing', (select count(distinct s.content_id) from state as s where not s.seen and not s.waits and not s.leaving),
    'left', private.space_inserts_left(p_team),
    'changed', exists (select 1 from told) or exists (select 1 from root where root.leaving)
      or exists (select 1 from state as s where s.seen and not s.sorted and not s.leaving
                   and not exists (select 1 from private.space_clip_looks as l
                                    where l.team_id = p_team and l.content_id = s.content_id and l.refused)),
    'ready', (select jsonb_build_object('clips', ready.clips, 'at', st.ready_at, 'version', st.version)
                from private.space_insert_sets as st, ready
               where st.team_id = p_team and st.ready_at is not null),
    'spaces', (select count(*) from private.crew_spaces as c where c.home_id = private.space_home(p_team)),
    'run', private.space_insert_run(p_team)
  ) into answer;
  return answer;
end;
$$;

create function private.space_insert_run(p_team uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
      'by', case when s.run_by <> auth.uid() then private.person_label(s.run_by) end,
      'job', case when s.run_by = auth.uid() then s.run_job end,
      'done', s.run_done, 'total', s.run_total, 'sorting', s.run_sorting,
      'later', s.run_later, 'live', coalesce(s.run_until > now(), false))
    from private.space_insert_sets as s
   where s.team_id = p_team and s.run_by is not null and (s.run_later or s.run_until > now());
$$;

-- What is left to be looked at and sorted, from the first folder down.
create function public.space_inserts_work(p_team uuid, p_version integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.inserts_manager(p_team);
  if p_version is null then raise exception 'INVALID_INPUT' using errcode = '22023'; end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object('id', f.folder_id, 'contents', f.contents) order by f.place, f.path),
                    '[]'::jsonb)
      from (
        select s.folder_id, s.place, s.path,
               coalesce(to_jsonb(array_agg(distinct s.content_id) filter (where s.waits)), '[]'::jsonb) as contents
          from private.space_insert_state(p_team, p_version) as s
         where not s.leaving
         group by s.folder_id, s.place, s.path
        having bool_or(s.waits) or bool_or(s.seen and not s.sorted)
      ) as f);
end;
$$;

create function public.add_space_insert_roots(p_team uuid, p_folders uuid[]) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.inserts_manager(p_team);
  if p_folders is null or cardinality(p_folders) not between 1 and 60
     or exists (select 1 from unnest(p_folders) as asked(id)
                 where asked.id is null or private.space_live_folder(p_team, asked.id) is null)
     or (select count(*) from (select r.folder_id from private.space_insert_roots as r where r.team_id = p_team
                               union select unnest(p_folders)) as every) > 60 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  insert into private.space_insert_roots as r (team_id, folder_id, name, added_by)
  select p_team, m.id, m.name, auth.uid()
    from unnest(p_folders) with ordinality as asked(id, place)
    join public.team_materials as m on m.id = asked.id and m.team_id = p_team
   -- One that lies in a picked folder is there already.
   where m.id not in (select t.folder_id from private.space_insert_tree(p_team) as t
                       where not t.leaving and t.folder_id <> t.root_id)
   order by asked.place
  on conflict (team_id, folder_id) do update set leaving = false, name = excluded.name;
end;
$$;

-- `p_leaving`: one the team was never given goes at once, the others with the next refresh.
create function public.set_space_insert_root(
  p_team uuid, p_folder uuid, p_leaving boolean default null, p_description text default null
) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.inserts_manager(p_team);
  if char_length(p_description) > 160 then raise exception 'INVALID_INPUT' using errcode = '22023'; end if;
  if p_leaving and not exists (select 1 from private.space_insert_clips as g
       where g.team_id = p_team and g.root_id = p_folder and g.until is null) then
    delete from private.space_insert_roots as r where r.team_id = p_team and r.folder_id = p_folder;
    return;
  end if;
  update private.space_insert_roots as r
     set leaving = coalesce(p_leaving, r.leaving), description = coalesce(btrim(p_description), r.description)
   where r.team_id = p_team and r.folder_id = p_folder;
end;
$$;

-- One tab at a time is at work, and says so every so often. `p_state`: start, then run or sorting, and at
-- the end stop or later (it goes on with tomorrow's чарунки). Answers with whose run it is by now.
create function public.hold_space_inserts(p_team uuid, p_job text, p_state text, p_done integer, p_total integer)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  perform private.inserts_manager(p_team);
  if p_job is null or char_length(p_job) not between 8 and 64 or p_done is null or p_total is null
     or p_done < 0 or p_total not between 0 and 100000 or p_state is null
     or p_state not in ('start', 'run', 'sorting', 'later', 'stop') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  insert into private.space_insert_sets (team_id) values (p_team) on conflict do nothing;
  if p_state in ('start', 'run', 'sorting') then
    update private.space_insert_sets as s
       set run_by = me, run_job = p_job, run_until = now() + interval '90 seconds', run_later = false,
           run_done = p_done, run_total = p_total, run_sorting = p_state = 'sorting',
           run_clips = case when p_state = 'start' then
             (select count(*) from private.space_insert_state(p_team, 1) as c where not c.leaving) else s.run_clips end
     where s.team_id = p_team
       -- A run that was stopped from another tab does not begin again by its next word.
       and ((p_state = 'start' and (s.run_until is null or s.run_until <= now()))
         or (s.run_by = me and s.run_job = p_job));
  else
    -- Stopped from any tab of the person: the one at work is told so by its next word.
    update private.space_insert_sets as s
       set run_until = null, run_sorting = false, run_done = p_done, run_total = p_total, run_later = p_state = 'later',
           run_by = case when p_state = 'later' then me end, run_job = case when p_state = 'later' then p_job end
     where s.team_id = p_team and s.run_by = me;
  end if;
  return private.space_insert_run(p_team);
end;
$$;

-- Writes down what the team takes from now on: every clip of the folders that was looked at.
create function public.refresh_space_inserts(p_team uuid, p_version integer) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  changed integer := 0;
  touched integer;
begin
  perform private.inserts_manager(p_team);
  if p_version is null then raise exception 'INVALID_INPUT' using errcode = '22023'; end if;
  insert into private.space_insert_sets (team_id) values (p_team) on conflict do nothing;
  perform 1 from private.space_insert_sets as s where s.team_id = p_team for update;
  if (select count(distinct s.folder_id) > 60 or count(*) > 3000
        from private.space_insert_state(p_team, p_version) as s where not s.leaving) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  delete from private.space_insert_roots as r where r.team_id = p_team and r.leaving;
  with now_in as materialized (
    select * from private.space_insert_state(p_team, p_version) as s where s.seen
  ), put as (
    insert into private.space_insert_clips as g (team_id, material_id, content_id, root_id, folder_id, name, until)
    select p_team, n.material_id, n.content_id, n.root_id, n.folder_id, n.name, null from now_in as n
    on conflict (team_id, material_id) do update
      set content_id = excluded.content_id, root_id = excluded.root_id, folder_id = excluded.folder_id,
          name = excluded.name, until = null, out_at = null
      where (g.content_id, g.root_id, g.folder_id, g.name) is distinct from
            (excluded.content_id, excluded.root_id, excluded.folder_id, excluded.name)
            or g.until is not null or g.out_at is not null
    returning 1
  ), gone as (
    update private.space_insert_clips as g set until = coalesce(g.out_at, now()) + private.crew_keeps()
     where g.team_id = p_team and g.until is null
       and not exists (select 1 from now_in as n where n.material_id = g.material_id)
    returning 1
  )
  select (select count(*) from put) + (select count(*) from gone) into touched;
  delete from private.space_insert_clips as g where g.team_id = p_team and g.until < now();
  update private.space_insert_sets as s
     set version = s.version + case when touched > 0 or s.ready_at is null then 1 else 0 end, ready_at = now()
   where s.team_id = p_team
  returning s.version into changed;
  return jsonb_build_object('version', changed,
    'clips', (select count(*) from private.space_insert_given(p_team)));
end;
$$;

-- 6. Looking at the clips within the tariff ---------------------------------------------------------

-- The batch of 20270325100000, for a folder of the team's inserts. A press here is not «look at the new
-- ones by yourself»: that would spend the person's own чарунки later.
create function public.service_crew_looks_batch(
  p_user uuid, p_team uuid, p_folder uuid, p_contents text[], p_job text, p_version integer
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  chosen boolean := exists (select 1 from private.space_clip_auto as a
    where a.team_id = p_team and a.folder_id = p_folder and a.user_id = p_user);
  answer jsonb;
begin
  if p_user is null or not private.inserts_manage(p_team, p_user) or not private.space_on_team(p_team)
     or not exists (select 1 from private.space_insert_tree(p_team) as t
                     where t.folder_id = p_folder and not t.leaving) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  answer := public.service_space_clip_looks_batch(p_user, p_team, p_folder, p_contents, p_job, p_version, true);
  if not chosen then
    delete from private.space_clip_auto as a
     where a.team_id = p_team and a.folder_id = p_folder and a.user_id = p_user;
  end if;
  return answer;
end;
$$;

-- Counts the clips of a batch that `service_crew_looks_batch` holds for this job. `included`: within the
-- tariff, and the money it may cost is held; `paid`: the month is spent, the tariff is not there, or the
-- space gives its inserts to nobody;
-- `running`: the same press is at work already.
create function public.service_crew_looks_take(
  p_user uuid, p_team uuid, p_contents text[], p_job text, p_usd_upper numeric
) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  home uuid := coalesce(private.space_home(p_team), p_team);
  mine text := p_user::text || ':' || p_job;
  this_month date := private.ai_month_of(private.kyiv_today());
begin
  if p_user is null or p_job is null or p_contents is null or cardinality(p_contents) not between 1 and 9
     or p_usd_upper is null or p_usd_upper < 0 or p_usd_upper > 10 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if not private.inserts_manage(p_team, p_user) or not private.space_on_team(p_team)
     or not private.space_gives_inserts(p_team) then
    return 'paid';
  end if;
  -- One count at a time for a team, whoever presses and in whichever of its spaces.
  perform pg_advisory_xact_lock(hashtextextended('crew_looks:' || home::text, 0));
  if exists (select 1 from private.ai_month_holds as h
              where h.op_key = 'crew_looks:' || mine and h.created_at > now() - interval '3 minutes') then
    return 'running';
  end if;
  -- Only what this very job holds is looked at for it.
  if exists (select 1 from unnest(p_contents) as asked(id) where not exists (
       select 1 from private.space_clip_looking as h
        where h.team_id = p_team and h.content_id = asked.id and h.holder = mine and h.until > now())) then
    return 'running';
  end if;
  if (select count(*) from unnest(p_contents) as asked(id) where not exists (
        select 1 from private.crew_looks as l where l.home_id = home and l.content_id = asked.id))
     > private.space_inserts_left(p_team) then
    return 'paid';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ai_month:' || this_month::text, 0));
  if private.ai_month_free_usd(this_month) < p_usd_upper then
    raise exception 'AI_MONTH_EXHAUSTED' using errcode = 'PT409';
  end if;
  insert into private.ai_month_holds (op_key, month, subject_id, usd_upper)
  values ('crew_looks:' || mine, this_month, null, p_usd_upper)
  on conflict (op_key) do update set usd_upper = excluded.usd_upper, created_at = now();
  insert into private.crew_looks (home_id, content_id, month, counted_by, holder)
  select home, asked.id, this_month, mine, mine from (select distinct unnest(p_contents) as id) as asked
  on conflict (home_id, content_id) do update set holder = excluded.holder, held_at = now();
  return 'included';
end;
$$;

-- The end of a job that was `included`. One that kept nothing counts nothing.
create function public.service_crew_looks_settle(p_user uuid, p_team uuid, p_job text, p_kept boolean) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  mine text := p_user::text || ':' || p_job;
begin
  delete from private.ai_month_holds as h where h.op_key = 'crew_looks:' || mine;
  if not coalesce(p_kept, false) then
    delete from private.crew_looks as l
     where l.home_id = coalesce(private.space_home(p_team), p_team) and l.counted_by = mine;
  end if;
end;
$$;

-- 7. The team of spaces, as its people see it --------------------------------------------------------

create function public.crew_overview(p_team uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  home uuid := private.space_home(p_team);
begin
  if me is null or not private.can(p_team, 'view', me) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  -- The head: the spaces, who works there and how full they are. Not one file.
  if private.crew_runs(p_team, me) and coalesce(home, p_team) = p_team
     and (home is not null or private.space_on_team(p_team)) then
    return jsonb_build_object('role', 'head',
      'spaces', (
        select jsonb_agg(jsonb_build_object(
            'id', t.id, 'name', t.name, 'owner', private.person_label(t.owner_id), 'own', t.id = p_team,
            'people', (select coalesce(jsonb_agg(private.person_label(m.user_id) order by m.joined_at, m.id), '[]'::jsonb)
                         from public.team_members as m where m.team_id = t.id and m.status = 'active'),
            'usedBytes', private.space_used_bytes(t.id), 'capacityBytes', private.space_capacity_bytes(t.id),
            'lapsed', not private.space_on_team(t.id),
            'gives', case when coalesce(c.gives_inserts, true) then 'on'
                          when c.gives_asked_at is not null then 'asked' else 'off' end,
            'clips', case when coalesce(c.gives_inserts, true) then
              (select count(*) from private.space_insert_given(t.id)) end,
            -- Of how many the clips are, while they are still being looked at.
            'total', case when coalesce(c.gives_inserts, true) then private.space_insert_total(t.id) end
          ) order by t.id <> p_team, lower(t.name), t.id)
          from public.teams as t
          left join private.crew_spaces as c on c.team_id = t.id
         where t.id = p_team or c.home_id = p_team),
      'asks', (
        select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'email', a.email,
                 'until', a.created_at + interval '14 days') order by a.created_at desc, a.id), '[]'::jsonb)
          from private.crew_asks as a
         where a.home_id = p_team and a.created_at >= now() - interval '14 days'));
  end if;
  -- Whoever joined: whose team it is, and their own word about their inserts.
  if home is not null and home <> p_team
     and exists (select 1 from public.teams as t where t.id = p_team and t.owner_id = me) then
    return (
      select jsonb_build_object('role', 'joined',
          'head', private.person_label(coalesce(private.pool_manager(home), h.owner_id)), 'home', h.name,
          'gives', case when c.gives_inserts then 'on' when c.gives_asked_at is not null then 'asked' else 'off' end,
          'clips', (select count(*) from private.space_insert_given(p_team)),
          'spaces', (select count(*) from private.crew_spaces as o where o.home_id = home),
          'bySoty', c.added_by is distinct from me, 'since', c.joined_at)
        from private.crew_spaces as c join public.teams as h on h.id = c.home_id
       where c.team_id = p_team);
  end if;
  return jsonb_build_object('role', 'none');
end;
$$;

-- Whoever is asked to join, with which of their spaces they can.
create function public.my_crew_asks() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', a.id, 'home', h.name, 'head', private.person_label(a.asked_by),
      'spaces', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name) order by t.created_at, t.id),
                                 '[]'::jsonb)
                   from public.teams as t
                  where t.owner_id = auth.uid() and t.status = 'active' and t.id <> a.home_id
                    and private.space_home(t.id) is null and private.space_is_r2(t.id))
    ) order by a.created_at desc, a.id), '[]'::jsonb)
    from private.crew_asks as a
    join public.teams as h on h.id = a.home_id and h.status = 'active'
   where private.crew_ask_of(a.id) is not null;
$$;

-- 8. Who may call what ----------------------------------------------------------------------------

-- None of these keeps a file in use, so the search for files of finished tasks may pass them by. Without
-- these lines that search stops for the whole database (private.task_cleanup_coverage_verified).
create or replace function pg_temp.edit(p_function regprocedure, p_old text, p_new text) returns void
language plpgsql as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  if (length(body) - length(replace(body, p_old, ''))) <> length(p_old) then
    raise exception 'INSERTS_PATCH_MISSING: % in %', left(p_old, 80), p_function;
  end if;
  execute replace(body, p_old, p_new);
end;
$$;
select pg_temp.edit('private.task_cleanup_exempt_tables()'::regprocedure,
$a$    ('private', 'space_catalog_uncounted', 'catalog_id,team_id', 'stored bytes, not the file that shows them'),
$a$,
$b$    ('private', 'space_catalog_uncounted', 'catalog_id,team_id', 'stored bytes, not the file that shows them'),
    ('private', 'space_insert_roots', 'team_id,folder_id,name,description,added_by', 'what lies in the picked folders; the montages made of it are searched'),
    ('private', 'space_insert_sets', 'team_id,run_by,run_job', 'what lies in the picked folders; the montages made of it are searched'),
    ('private', 'space_insert_clips', 'team_id,material_id,content_id,root_id,folder_id,name', 'what lies in the picked folders; the montages made of it are searched'),
    ('private', 'crew_looks', 'home_id,content_id,counted_by,holder', 'what a picture shows, by its content'),
$b$);

-- The ticket the local app downloads a clip with.
select pg_temp.edit('private.consume_team_transfer_grant(bytea,text)'::regprocedure,
$a$if not private.can(grant_row.team_id, permission, grant_row.actor_id) then$a$,
$b$if not private.can(grant_row.team_id, permission, grant_row.actor_id)
     and not (grant_row.purpose = 'download_range'
       and private.reads_insert(grant_row.actor_id, grant_row.team_id, grant_row.material_id)) then$b$);

do $grants$
declare
  made regprocedure;
begin
  foreach made in array array[
    'private.inserts_manage(uuid, uuid)', 'private.inserts_manager(uuid)', 'private.insert_sources(uuid)',
    'private.crew_reads(uuid, uuid)', 'private.insert_reader(uuid, uuid)', 'private.space_insert_tree(uuid)',
    'private.space_insert_state(uuid, integer)', 'private.space_insert_given(uuid)',
    'private.insert_materials(uuid, uuid[])', 'private.reads_insert(uuid, uuid, uuid)',
    'private.space_inserts_left(uuid)', 'private.space_gives_inserts(uuid)', 'private.space_insert_moved()',
    'private.space_insert_run(uuid)', 'private.space_insert_total(uuid)',
    'public.space_inserts(uuid)', 'public.space_insert_clips(uuid, uuid, uuid[])',
    'public.space_insert_facts(uuid, uuid[])', 'public.space_inserts_review(uuid, integer)',
    'public.space_inserts_work(uuid, integer)', 'public.add_space_insert_roots(uuid, uuid[])',
    'public.set_space_insert_root(uuid, uuid, boolean, text)',
    'public.hold_space_inserts(uuid, text, text, integer, integer)', 'public.refresh_space_inserts(uuid, integer)',
    'public.crew_overview(uuid)', 'public.my_crew_asks()',
    'public.service_space_insert_reader(uuid, uuid)', 'public.service_space_insert_file(uuid, uuid, uuid)',
    'public.service_crew_looks_batch(uuid, uuid, uuid, text[], text, integer)',
    'public.service_crew_looks_take(uuid, uuid, text[], text, numeric)',
    'public.service_crew_looks_settle(uuid, uuid, text, boolean)'
  ]::regprocedure[] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', made);
    if (select p.pronamespace = 'public'::regnamespace from pg_proc as p where p.oid = made) then
      execute format('grant execute on function %s to %s', made,
        case when (select p.proname like 'service\_%' from pg_proc as p where p.oid = made)
             then 'service_role' else 'authenticated' end);
    end if;
  end loop;
end
$grants$;
