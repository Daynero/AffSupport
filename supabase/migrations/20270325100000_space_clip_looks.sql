-- What the AI sees in the clips of an R2 space, and the themes a folder's clips are put into.
--
-- A look belongs to a content (the same bytes are looked at once, wherever they lie); themes and
-- the place of a clip among them belong to a folder. Nobody reads the tables: members go through
-- space_clip_sights and move_space_clip, the Edge Function through the service functions.
--
-- The names are not team_/launch_/catalog_, there is no jsonb column and no foreign key to
-- team_materials, so the attachment-cleanup inventory does not take these tables in.
--
-- Forward-only: existing rows are not changed. Reverse step in ROLLBACK.md.

-- The trigger and the foreign keys wait for the writers of live tables, and those behind them wait
-- too: better to fail and be run again than to hold uploads.
set local lock_timeout = '3s';

insert into private.ai_features (id) values ('clip_looks');

-- 1. Tables -----------------------------------------------------------------------------------

create table private.space_clip_looks (
  team_id uuid not null references public.teams (id) on delete cascade,
  content_id text not null check (content_id ~ '^[0-9a-f]{64}$'),
  version integer not null check (version between 1 and 9999),
  refused boolean not null,
  shows text check (char_length(shows) between 1 and 160),
  action text check (char_length(action) <= 100),
  subject text check (char_length(subject) <= 60),
  tags text[] check (
    cardinality(tags) <= 6 and array_position(tags, null) is null
    and char_length(array_to_string(tags, '')) <= 240),
  writing text check (char_length(writing) <= 160),
  sure real check (sure between 0 and 1),
  created_at timestamptz not null default now(),
  primary key (team_id, content_id, version),
  check (refused = (shows is null)),
  check (refused or num_nulls(action, subject, tags, writing, sure) = 0)
);

-- A clip somebody is having looked at now: nobody else is asked to pay for it meanwhile.
create table private.space_clip_looking (
  team_id uuid not null references public.teams (id) on delete cascade,
  content_id text not null check (content_id ~ '^[0-9a-f]{64}$'),
  holder text not null check (char_length(holder) <= 200),
  until timestamptz not null,
  primary key (team_id, content_id)
);

create table private.space_clip_folders (
  team_id uuid not null references public.teams (id) on delete cascade,
  folder_id uuid not null,
  started_at timestamptz not null default now(),
  -- Who asked to have it looked at and did not stop it: only for them does it go on by itself.
  started_by uuid[] not null default '{}',
  -- The lease of the one sorting that runs, and how many were taken on a Kyiv day.
  sort_lease uuid,
  sorting_until timestamptz,
  sort_day date,
  sort_tries integer not null default 0,
  primary key (team_id, folder_id)
);

create table private.space_clip_themes (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams (id) on delete cascade,
  folder_id uuid not null,
  name text not null check (char_length(name) between 1 and 40),
  family text not null check (char_length(family) between 1 and 40),
  about text not null check (char_length(about) <= 160),
  created_at timestamptz not null default now()
);
create unique index space_clip_themes_name_idx
  on private.space_clip_themes (team_id, folder_id, lower(name));

-- No theme on a row means none of the themes there were fits: the clip is not asked about again,
-- unless the folder had no themes at all then.
create table private.space_clip_sorted (
  team_id uuid not null references public.teams (id) on delete cascade,
  folder_id uuid not null,
  content_id text not null check (content_id ~ '^[0-9a-f]{64}$'),
  theme_id uuid references private.space_clip_themes (id) on delete set null,
  by_hand boolean not null default false,
  primary key (team_id, folder_id, content_id)
);
create index space_clip_sorted_content_idx on private.space_clip_sorted (team_id, content_id);
create index space_clip_sorted_theme_idx on private.space_clip_sorted (theme_id)
  where theme_id is not null;

alter table private.space_clip_looks enable row level security;
alter table private.space_clip_looks force row level security;
alter table private.space_clip_looking enable row level security;
alter table private.space_clip_looking force row level security;
alter table private.space_clip_folders enable row level security;
alter table private.space_clip_folders force row level security;
alter table private.space_clip_themes enable row level security;
alter table private.space_clip_themes force row level security;
alter table private.space_clip_sorted enable row level security;
alter table private.space_clip_sorted force row level security;
revoke all on table private.space_clip_looks, private.space_clip_looking,
  private.space_clip_folders,
  private.space_clip_themes, private.space_clip_sorted
from public, anon, authenticated, service_role;

-- What was seen in a file goes with the file.
create function private.space_clip_forget() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from private.space_clip_looks l
  where l.team_id = new.team_id and l.content_id = new.content_id;
  delete from private.space_clip_looking h
  where h.team_id = new.team_id and h.content_id = new.content_id;
  delete from private.space_clip_sorted s
  where s.team_id = new.team_id and s.content_id = new.content_id;
  return null;
end;
$$;

-- 2. Shared reading ---------------------------------------------------------------------------

-- The clips of a folder: the live video files that lie right in it.
create function private.space_folder_clips(p_team uuid, p_folder uuid)
returns table (material_id uuid, object_id uuid, content_id text)
language sql stable security definer set search_path = '' as $$
  select material.id, object.id, object.content_id
  from public.team_materials as material
  join public.space_objects as object
    on object.id = material.space_object_id and object.team_id = material.team_id
  where material.team_id = p_team
    and material.connection_id is null
    and material.parent_folder_id = p_folder::text
    and material.kind = 'file'
    and material.lifecycle = 'active'
    and object.kind = 'original'
    and object.state <> 'purged'
    and object.content_type like 'video/%';
$$;

create function private.space_clip_theme_list(p_team uuid, p_folder uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(
    jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'family', t.family, 'about', t.about)
              order by t.created_at, t.name),
    '[]'::jsonb)
  from private.space_clip_themes t
  where t.team_id = p_team and t.folder_id = p_folder;
$$;

-- The door of the service functions: the person may edit, and the folder is a live one.
create function private.space_clip_editor(p_user uuid, p_team uuid, p_folder uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_user is null or not private.can(p_team, 'edit', p_user) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_folder is null or private.space_live_folder(p_team, p_folder) is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
end;
$$;

revoke all on function private.space_clip_forget() from public, anon, authenticated, service_role;
revoke all on function private.space_folder_clips(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.space_clip_theme_list(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.space_clip_editor(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- 3. Members ----------------------------------------------------------------------------------

-- One jsonb, not rows: PostgREST cuts a set at 1 000.
create function public.space_clip_sights(p_team uuid, p_folders uuid[]) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_editable boolean;
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  v_editable := coalesce(private.can(p_team, 'edit', auth.uid()), false);
  if p_folders is null or cardinality(p_folders) > 60 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;

  return jsonb_build_object('folders', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', asked.id,
      'started', exists (
        select 1 from private.space_clip_folders f
        where f.team_id = p_team and f.folder_id = asked.id
          and auth.uid() = any (f.started_by)),
      'editable', v_editable,
      'themes', private.space_clip_theme_list(p_team, asked.id),
      'clips', (
        select coalesce(jsonb_agg(jsonb_build_object(
          'materialId', clip.material_id,
          'contentId', clip.content_id,
          'state', case
            when look.refused then 'refused'
            when not look.refused then 'seen'
            when exists (
              select 1 from public.space_objects sprite
              where sprite.derivative_of = clip.object_id and sprite.variant = 'sprite'
                and sprite.state = 'committed') then 'waiting'
            else 'no_picture' end,
          'theme', sorted.theme_id,
          'sorted', sorted.content_id is not null
        ) order by clip.material_id), '[]'::jsonb)
        from private.space_folder_clips(p_team, asked.id) as clip
        left join lateral (
          select l.refused from private.space_clip_looks l
          where l.team_id = p_team and l.content_id = clip.content_id
          order by l.version desc limit 1
        ) as look on true
        left join private.space_clip_sorted sorted
          on sorted.team_id = p_team and sorted.folder_id = asked.id
         and sorted.content_id = clip.content_id
      )
    ) order by asked.place), '[]'::jsonb)
    from unnest(p_folders) with ordinality as asked(id, place)
  ));
end;
$$;

create function public.move_space_clip(p_team uuid, p_folder uuid, p_content text, p_theme uuid)
returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null or not private.can(p_team, 'edit', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if not exists (
       select 1 from private.space_folder_clips(p_team, p_folder) c where c.content_id = p_content)
     or (p_theme is not null and not exists (
       select 1 from private.space_clip_themes t
       where t.id = p_theme and t.team_id = p_team and t.folder_id = p_folder)) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  insert into private.space_clip_sorted (team_id, folder_id, content_id, theme_id, by_hand)
  values (p_team, p_folder, p_content, p_theme, true)
  on conflict (team_id, folder_id, content_id)
  do update set theme_id = excluded.theme_id, by_hand = true;
end;
$$;

-- The folders are not looked at by themselves for this person any more.
create function public.stop_space_clip_looks(p_team uuid, p_folders uuid[]) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_folders is null or cardinality(p_folders) > 60 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  update private.space_clip_folders f
  set started_by = array_remove(f.started_by, auth.uid())
  where f.team_id = p_team and f.folder_id = any (p_folders) and auth.uid() = any (f.started_by);
end;
$$;

-- 4. The Edge Function ------------------------------------------------------------------------

-- Which of the asked clips are still to be looked at, with the sprite to show the model. They are
-- held for this job: another person, tab or folder is not given them, and so does not pay for
-- them. The same job is given them again, and is answered with what it paid for.
create function public.service_space_clip_looks_batch(
  p_user uuid, p_team uuid, p_folder uuid, p_contents text[], p_job text
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_holder text := p_user::text || ':' || p_job;
  v_held text[];
begin
  perform private.space_clip_editor(p_user, p_team, p_folder);
  if p_contents is null or cardinality(p_contents) > 1200 or p_job is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  insert into private.space_clip_folders as f (team_id, folder_id, started_by)
  values (p_team, p_folder, array[p_user])
  on conflict (team_id, folder_id) do update set started_by = f.started_by || p_user
  where not p_user = any (f.started_by);

  with candidate as (
    select asked.content_id
    from (select distinct c.content_id from unnest(p_contents) as c(content_id)) as asked
    where exists (
        select 1 from private.space_folder_clips(p_team, p_folder) as clip
        join public.space_objects d on d.derivative_of = clip.object_id
        where clip.content_id = asked.content_id
          and d.variant = 'sprite' and d.state = 'committed')
      and not exists (
        select 1 from private.space_clip_looks l
        where l.team_id = p_team and l.content_id = asked.content_id)
      and not exists (
        select 1 from private.space_clip_looking h
        where h.team_id = p_team and h.content_id = asked.content_id
          and h.until > now() and h.holder <> v_holder)
    -- In one order, so two jobs never wait for each other.
    order by asked.content_id
    limit 9
  ), held as (
    insert into private.space_clip_looking as h (team_id, content_id, holder, until)
    select p_team, candidate.content_id, v_holder, now() + interval '5 minutes' from candidate
    on conflict (team_id, content_id) do update
      set holder = excluded.holder, until = excluded.until
      where h.until <= now() or h.holder = excluded.holder
    returning h.content_id
  )
  select coalesce(array_agg(held.content_id), '{}') into v_held from held;

  -- Whoever held one until this very moment has kept its look by now.
  delete from private.space_clip_looking h
  where h.team_id = p_team and h.content_id = any (v_held)
    and exists (
      select 1 from private.space_clip_looks l
      where l.team_id = p_team and l.content_id = h.content_id);

  return jsonb_build_object('clips', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'contentId', clip.content_id,
      'key', sprite.r2_key,
      'contentType', sprite.content_type,
      'bytes', sprite.byte_size
    ) order by clip.content_id), '[]'::jsonb)
    from private.space_clip_looking h
    join (
      select distinct on (c.content_id) c.content_id, d.r2_key, d.content_type, d.byte_size
      from private.space_folder_clips(p_team, p_folder) as c
      join public.space_objects d on d.derivative_of = c.object_id
      where c.content_id = any (v_held) and d.variant = 'sprite' and d.state = 'committed'
      order by c.content_id, d.recipe_version desc
    ) as sprite on sprite.content_id = h.content_id
    cross join lateral (select h.content_id) as clip
    where h.team_id = p_team and h.content_id = any (v_held)
  ));
end;
$$;

-- The job ended with nothing kept and nothing paid: its clips are free for anybody.
create function public.service_space_clip_looks_release(p_user uuid, p_team uuid, p_job text)
returns void
language sql volatile security definer set search_path = '' as $$
  delete from private.space_clip_looking h
  where h.team_id = p_team and h.holder = p_user::text || ':' || p_job;
$$;

-- A null look is a refusal. A file purged while the model looked at it keeps nothing.
create function public.service_space_clip_looks_save(p_team uuid, p_version integer, p_looks jsonb)
returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if p_team is null or p_version is null or jsonb_typeof(p_looks) is distinct from 'array' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  insert into private.space_clip_looks
    (team_id, content_id, version, refused, shows, action, subject, tags, writing, sure)
  select p_team, item.content_id, p_version, seen.look is null,
         seen.look ->> 'shows',
         seen.look ->> 'action',
         seen.look ->> 'subject',
         case when seen.look is not null then
           array(select jsonb_array_elements_text(seen.look -> 'tags')) end,
         seen.look ->> 'text',
         (seen.look ->> 'sure')::real
  from (
    select e.value ->> 'contentId' as content_id, e.value -> 'look' as look
    from jsonb_array_elements(p_looks) as e
  ) as item
  cross join lateral (select nullif(item.look, 'null'::jsonb) as look) as seen
  where exists (
    select 1 from public.space_objects o
    where o.team_id = p_team and o.content_id = item.content_id
      and o.kind = 'original' and o.state <> 'purged')
  on conflict do nothing;
  delete from private.space_clip_looking h
  where h.team_id = p_team and h.content_id in (
    select e.value ->> 'contentId' from jsonb_array_elements(p_looks) as e);
end;
$$;

-- Takes the three-minute lease of a folder's sorting and hands out what the model is asked with.
create function public.service_space_clip_sort_begin(p_user uuid, p_team uuid, p_folder uuid)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_row private.space_clip_folders;
  v_today date := private.kyiv_today();
  v_lease uuid := gen_random_uuid();
  v_clips jsonb;
  v_unsorted boolean;
begin
  perform private.space_clip_editor(p_user, p_team, p_folder);
  insert into private.space_clip_folders (team_id, folder_id) values (p_team, p_folder)
  on conflict do nothing;
  select * into v_row from private.space_clip_folders f
  where f.team_id = p_team and f.folder_id = p_folder for update;

  -- The unsorted come first, so the cap never leaves one of them out for good.
  select coalesce(jsonb_agg(jsonb_build_object(
           'contentId', seen.content_id,
           'look', seen.look,
           'sorted', seen.sorted
         ) order by seen.sorted, seen.content_id), '[]'::jsonb),
         coalesce(bool_or(not seen.placed), false)
  into v_clips, v_unsorted
  from (
    select clip.content_id,
           jsonb_build_object('shows', look.shows, 'action', look.action, 'subject', look.subject,
                              'tags', look.tags, 'text', look.writing, 'sure', look.sure) as look,
           sorted.content_id is not null as placed,
           -- What was placed while there were no themes is sorted with the first of them.
           sorted.content_id is not null and (
             sorted.theme_id is not null or sorted.by_hand or exists (
               select 1 from private.space_clip_themes t
               where t.team_id = p_team and t.folder_id = p_folder)) as sorted
    from (
      select distinct c.content_id from private.space_folder_clips(p_team, p_folder) as c
    ) as clip
    join lateral (
      select * from private.space_clip_looks l
      where l.team_id = p_team and l.content_id = clip.content_id
      order by l.version desc limit 1
    ) as look on not look.refused
    left join private.space_clip_sorted sorted
      on sorted.team_id = p_team and sorted.folder_id = p_folder
     and sorted.content_id = clip.content_id
    order by sorted.content_id is not null, clip.content_id
    limit 1200
  ) as seen;

  if not v_unsorted then
    return jsonb_build_object('state', 'nothing');
  end if;
  if v_row.sorting_until > now() then
    return jsonb_build_object('state', 'busy');
  end if;
  if v_row.sort_day = v_today and v_row.sort_tries >= 20 then
    return jsonb_build_object('state', 'spent');
  end if;
  update private.space_clip_folders f
  set sorting_until = now() + interval '3 minutes',
      sort_lease = v_lease,
      sort_day = v_today,
      sort_tries = case when f.sort_day = v_today then f.sort_tries + 1 else 1 end
  where f.team_id = p_team and f.folder_id = p_folder;

  return jsonb_build_object(
    'state', 'claimed',
    'lease', v_lease,
    'folder', (select m.name from public.team_materials m where m.id = p_folder and m.team_id = p_team),
    'themes', private.space_clip_theme_list(p_team, p_folder),
    'clips', v_clips);
end;
$$;

-- Adds themes and places clips. A clip that has a place keeps it, a person's above all; a theme
-- name nobody has leaves its clip to be asked again. Each save but the last holds the lease longer;
-- one whose lease was taken over keeps nothing and is answered with null.
create function public.service_space_clip_sort_save(
  p_team uuid, p_folder uuid, p_lease uuid, p_themes jsonb, p_clips jsonb, p_done boolean
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if p_team is null or p_folder is null or p_lease is null
     or jsonb_typeof(p_themes) is distinct from 'array'
     or jsonb_typeof(p_clips) is distinct from 'array' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform 1 from private.space_clip_folders f
  where f.team_id = p_team and f.folder_id = p_folder and f.sort_lease = p_lease
  for update;
  if not found then
    return null;
  end if;
  -- What was placed while there were no themes is asked about with the first of them, even when
  -- this sorting does not come to it.
  if jsonb_array_length(p_themes) > 0 and not exists (
       select 1 from private.space_clip_themes t
       where t.team_id = p_team and t.folder_id = p_folder) then
    delete from private.space_clip_sorted s
    where s.team_id = p_team and s.folder_id = p_folder and s.theme_id is null and not s.by_hand;
  end if;
  insert into private.space_clip_themes (team_id, folder_id, name, family, about)
  select p_team, p_folder, e.value ->> 'name', e.value ->> 'family', e.value ->> 'about'
  from jsonb_array_elements(p_themes) as e
  on conflict do nothing;

  insert into private.space_clip_sorted as s (team_id, folder_id, content_id, theme_id)
  select distinct on (item.content_id) p_team, p_folder, item.content_id, theme.id
  from (
    select e.value ->> 'contentId' as content_id, e.value ->> 'theme' as theme
    from jsonb_array_elements(p_clips) as e
  ) as item
  left join private.space_clip_themes theme
    on theme.team_id = p_team and theme.folder_id = p_folder
   and lower(theme.name) = lower(item.theme)
  where (item.theme is null or theme.id is not null)
    and item.content_id in (
      select c.content_id from private.space_folder_clips(p_team, p_folder) as c)
  order by item.content_id
  on conflict (team_id, folder_id, content_id) do update set theme_id = excluded.theme_id
  where s.theme_id is null and not s.by_hand and excluded.theme_id is not null;

  update private.space_clip_folders f
  set sorting_until = case when p_done then null else now() + interval '3 minutes' end,
      sort_lease = case when p_done then null else p_lease end
  where f.team_id = p_team and f.folder_id = p_folder;
  return private.space_clip_theme_list(p_team, p_folder);
end;
$$;

revoke all on function public.stop_space_clip_looks(uuid, uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.stop_space_clip_looks(uuid, uuid[]) to authenticated;
revoke all on function public.space_clip_sights(uuid, uuid[]) from public, anon, authenticated, service_role;
revoke all on function public.move_space_clip(uuid, uuid, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.space_clip_sights(uuid, uuid[]) to authenticated;
grant execute on function public.move_space_clip(uuid, uuid, text, uuid) to authenticated;
revoke all on function public.service_space_clip_looks_batch(uuid, uuid, uuid, text[], text) from public, anon, authenticated;
revoke all on function public.service_space_clip_looks_save(uuid, integer, jsonb) from public, anon, authenticated;
revoke all on function public.service_space_clip_sort_begin(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.service_space_clip_sort_save(uuid, uuid, uuid, jsonb, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.service_space_clip_looks_batch(uuid, uuid, uuid, text[], text) to service_role;
grant execute on function public.service_space_clip_looks_save(uuid, integer, jsonb) to service_role;
grant execute on function public.service_space_clip_sort_begin(uuid, uuid, uuid) to service_role;
grant execute on function public.service_space_clip_sort_save(uuid, uuid, uuid, jsonb, jsonb, boolean) to service_role;
revoke all on function public.service_space_clip_looks_release(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.service_space_clip_looks_release(uuid, uuid, text) to service_role;

-- Last, so the lock on the live table is held for as short as it can be.
create trigger space_objects_clip_forget after update of state on public.space_objects
  for each row when (new.kind = 'original' and new.state = 'purged' and old.state <> 'purged')
  execute function private.space_clip_forget();
