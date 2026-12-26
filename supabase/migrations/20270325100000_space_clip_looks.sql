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
set local lock_timeout = '600ms';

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
  -- The lease of the one sorting that runs, and how many were taken on a Kyiv day.
  sort_lease uuid,
  sorting_until timestamptz,
  sort_day date,
  sort_tries integer not null default 0,
  primary key (team_id, folder_id)
);

-- Whether a folder's new clips are looked at by themselves for a person, who pays for them. The
-- first press turns it on; what the person chose after that is changed by nobody else.
create table private.space_clip_auto (
  team_id uuid not null references public.teams (id) on delete cascade,
  folder_id uuid not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  is_on boolean not null,
  primary key (team_id, folder_id, user_id)
);

-- What was looked at by itself on a Kyiv day: it is counted here, not in the page, so two tabs
-- have one limit. A file removed the same day still counts.
create table private.space_clip_auto_looks (
  team_id uuid not null references public.teams (id) on delete cascade,
  folder_id uuid not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  content_id text not null check (content_id ~ '^[0-9a-f]{64}$'),
  day date not null,
  holder text not null check (char_length(holder) <= 200),
  primary key (team_id, folder_id, user_id, content_id)
);

-- A sprite that could not be read. It says nothing of the clip: another sprite is tried at once,
-- and this one again a day later.
create table private.space_clip_blind (
  team_id uuid not null references public.teams (id) on delete cascade,
  content_id text not null check (content_id ~ '^[0-9a-f]{64}$'),
  sprite_id uuid not null,
  until timestamptz not null,
  primary key (team_id, content_id)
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
alter table private.space_clip_auto enable row level security;
alter table private.space_clip_auto force row level security;
alter table private.space_clip_auto_looks enable row level security;
alter table private.space_clip_auto_looks force row level security;
alter table private.space_clip_blind enable row level security;
alter table private.space_clip_blind force row level security;
alter table private.space_clip_themes enable row level security;
alter table private.space_clip_themes force row level security;
alter table private.space_clip_sorted enable row level security;
alter table private.space_clip_sorted force row level security;
revoke all on table private.space_clip_looks, private.space_clip_looking,
  private.space_clip_folders, private.space_clip_auto, private.space_clip_auto_looks,
  private.space_clip_blind, private.space_clip_themes, private.space_clip_sorted
from public, anon, authenticated, service_role;

-- What was seen in a file goes with the file.
create function private.space_clip_forget() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from private.space_clip_looks l
  where l.team_id = new.team_id and l.content_id = new.content_id;
  delete from private.space_clip_looking h
  where h.team_id = new.team_id and h.content_id = new.content_id;
  delete from private.space_clip_blind b
  where b.team_id = new.team_id and b.content_id = new.content_id;
  delete from private.space_clip_sorted s
  where s.team_id = new.team_id and s.content_id = new.content_id;
  return null;
end;
$$;

-- 2. Shared reading ---------------------------------------------------------------------------

-- The clips of a folder: the live video files that lie right in it. `rows`: without it Postgres
-- counts on a thousand for every call, and the plans built on that are slow to make.
create function private.space_folder_clips(p_team uuid, p_folder uuid)
returns table (material_id uuid, object_id uuid, content_id text)
language sql stable security definer rows 200 set search_path = '' as $$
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

-- The sprite a clip is looked at by: the newest there is, unless it could not be read.
create function private.space_clip_sprite(p_team uuid, p_object uuid, p_content text) returns uuid
language sql stable security definer set search_path = '' as $$
  select newest.id
  from (
    select d.id from public.space_objects d
    where d.derivative_of = p_object and d.variant = 'sprite' and d.state = 'committed'
    order by d.recipe_version desc, d.created_at desc limit 1
  ) as newest
  where not exists (
    select 1 from private.space_clip_blind b
    where b.team_id = p_team and b.content_id = p_content
      and b.sprite_id = newest.id and b.until > now());
$$;

-- How many more clips of a folder may be looked at today without a press, for one person: nine, and
-- three чарунки at most. A чарунка is three clips of one job, so clips that come one by one would
-- otherwise cost three times what the switch says.
create function private.space_clip_auto_left(p_team uuid, p_folder uuid, p_user uuid)
returns integer
language sql stable security definer set search_path = '' as $$
  select greatest(0, least(
    9 - coalesce(sum(job.clips), 0),
    3 * (3 - coalesce(sum(ceil(job.clips / 3.0)), 0))))::integer
  from (
    select count(*) as clips from private.space_clip_auto_looks a
    where a.team_id = p_team and a.folder_id = p_folder and a.user_id = p_user
      and a.day = private.kyiv_today()
    group by a.holder
  ) as job;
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
revoke all on function private.space_clip_sprite(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function private.space_clip_auto_left(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.space_clip_theme_list(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.space_clip_editor(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- 3. Members ----------------------------------------------------------------------------------

-- One jsonb, not rows: PostgREST cuts a set at 1 000. `p_version` is the question asked now: what
-- was seen with an older one is still used and not paid for again, what was refused is asked anew.
create function public.space_clip_sights(p_team uuid, p_folders uuid[], p_version integer)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_editable boolean;
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  v_editable := coalesce(private.can(p_team, 'edit', auth.uid()), false);
  if p_folders is null or cardinality(p_folders) > 60 or p_version is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;

  return jsonb_build_object('folders', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', asked.id,
      'auto', exists (
        select 1 from private.space_clip_auto a
        where a.team_id = p_team and a.folder_id = asked.id
          and a.user_id = auth.uid() and a.is_on),
      -- Nothing was chosen yet: the first press turns it on, and the page says so beside it.
      'autoNew', not exists (
        select 1 from private.space_clip_auto a
        where a.team_id = p_team and a.folder_id = asked.id and a.user_id = auth.uid()),
      'autoLeft', private.space_clip_auto_left(p_team, asked.id, auth.uid()),
      'editable', v_editable,
      'themes', private.space_clip_theme_list(p_team, asked.id),
      'clips', (
        select coalesce(jsonb_agg(jsonb_build_object(
          'materialId', clip.material_id,
          'contentId', clip.content_id,
          'state', case
            when look.refused then 'refused'
            when not look.refused then 'seen'
            when private.space_clip_sprite(p_team, clip.object_id, clip.content_id) is not null
              then 'waiting'
            else 'no_picture' end,
          'theme', sorted.theme_id,
          'sorted', sorted.content_id is not null
        ) order by clip.material_id), '[]'::jsonb)
        from private.space_folder_clips(p_team, asked.id) as clip
        left join lateral (
          select l.refused from private.space_clip_looks l
          where l.team_id = p_team and l.content_id = clip.content_id
          and (not l.refused or l.version >= p_version)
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

-- Whether new clips of the folders are looked at by themselves for this person, in every tab.
create function public.set_space_clip_auto(p_team uuid, p_folders uuid[], p_on boolean)
returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  -- Who may not edit any more can still turn it off.
  if auth.uid() is null or not private.can(
       p_team, case when p_on then 'edit' else 'view' end, auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_on is null or p_folders is null or cardinality(p_folders) > 60 or exists (
       select 1 from unnest(p_folders) as asked(id)
       where asked.id is null
          or (p_on and private.space_live_folder(p_team, asked.id) is null)) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  insert into private.space_clip_auto as a (team_id, folder_id, user_id, is_on)
  select distinct p_team, asked.id, auth.uid(), p_on from unnest(p_folders) as asked(id)
  order by asked.id
  on conflict (team_id, folder_id, user_id) do update set is_on = excluded.is_on;
end;
$$;

-- 4. The Edge Function ------------------------------------------------------------------------

-- Which of the asked clips are still to be looked at, with the sprite to show the model. They are
-- held for this job: another person, tab or folder is not given them, and so does not pay for
-- them. The same job is given them again, and is answered with what it paid for.
--
-- What nobody pressed for is given only to a person who has it on, and nine clips of a folder a
-- day at most; `p_pressed` is a press on the button with the price.
create function public.service_space_clip_looks_batch(
  p_user uuid, p_team uuid, p_folder uuid, p_contents text[], p_job text,
  p_version integer, p_pressed boolean
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_holder text := p_user::text || ':' || p_job;
  v_held text[];
  v_left integer := 0;
  v_today date := private.kyiv_today();
begin
  perform private.space_clip_editor(p_user, p_team, p_folder);
  if p_contents is null or cardinality(p_contents) > 1200 or p_job is null
     or p_version is null or p_pressed is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if p_pressed then
    -- Only the first press turns it on: every batch of a press comes through here, and must not
    -- undo what the person has turned off in another tab meanwhile.
    insert into private.space_clip_auto (team_id, folder_id, user_id, is_on)
    values (p_team, p_folder, p_user, true)
    on conflict do nothing;
  else
    -- Batches sent together wait for each other here, so they are counted one after another.
    perform 1 from private.space_clip_auto a
    where a.team_id = p_team and a.folder_id = p_folder and a.user_id = p_user and a.is_on
    for update;
    if not found then
      return jsonb_build_object('clips', '[]'::jsonb);
    end if;
    delete from private.space_clip_auto_looks a
    where a.team_id = p_team and a.folder_id = p_folder and a.user_id = p_user and a.day < v_today;
    v_left := private.space_clip_auto_left(p_team, p_folder, p_user);
  end if;

  with free as (
    select asked.content_id, exists (
        select 1 from private.space_clip_auto_looks a
        where a.team_id = p_team and a.folder_id = p_folder and a.user_id = p_user
          and a.content_id = asked.content_id) as counted
    from (select distinct c.content_id from unnest(p_contents) as c(content_id)) as asked
    where exists (
        select 1 from private.space_folder_clips(p_team, p_folder) as clip
        where clip.content_id = asked.content_id
          and private.space_clip_sprite(p_team, clip.object_id, clip.content_id) is not null)
      and not exists (
        select 1 from private.space_clip_looks l
        where l.team_id = p_team and l.content_id = asked.content_id
          and (not l.refused or l.version >= p_version))
      and not exists (
        select 1 from private.space_clip_looking h
        where h.team_id = p_team and h.content_id = asked.content_id
          and h.until > now() and h.holder <> v_holder)
  ), candidate as (
    select placed.content_id
    from (
      select free.content_id, free.counted,
             row_number() over (partition by free.counted order by free.content_id) as place
      from free
    ) as placed
    where p_pressed or placed.counted or placed.place <= v_left
    -- In one order, so two jobs never wait for each other.
    order by placed.content_id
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
      where l.team_id = p_team and l.content_id = h.content_id
          and (not l.refused or l.version >= p_version));

  if not p_pressed then
    insert into private.space_clip_auto_looks as a
      (team_id, folder_id, user_id, content_id, day, holder)
    select p_team, p_folder, p_user, h.content_id, v_today, v_holder
    from private.space_clip_looking h
    where h.team_id = p_team and h.content_id = any (v_held)
    on conflict (team_id, folder_id, user_id, content_id) do update set holder = excluded.holder;
  end if;

  return jsonb_build_object('clips', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'contentId', clip.content_id,
      'spriteId', sprite.id,
      'key', sprite.r2_key,
      'contentType', sprite.content_type,
      'bytes', sprite.byte_size
    ) order by clip.content_id), '[]'::jsonb)
    from private.space_clip_looking h
    join (
      select distinct on (c.content_id) c.content_id, d.id, d.r2_key, d.content_type, d.byte_size
      from private.space_folder_clips(p_team, p_folder) as c
      join public.space_objects d
        on d.id = private.space_clip_sprite(p_team, c.object_id, c.content_id)
      where c.content_id = any (v_held)
      order by c.content_id
    ) as sprite on sprite.content_id = h.content_id
    cross join lateral (select h.content_id) as clip
    where h.team_id = p_team and h.content_id = any (v_held)
  ));
end;
$$;

-- The job ended with nothing kept and nothing paid: its clips are free for anybody, and are not
-- counted as looked at by themselves. Two tabs may ask with one key: while the other still runs, or
-- has paid and is about to keep the looks, they stay held.
create function public.service_space_clip_looks_release(p_user uuid, p_team uuid, p_job text)
returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if exists (
    select 1 from private.ai_jobs j
    where j.op_key = 'clip_looks:' || p_job and j.user_id = p_user and j.state <> 'failed'
  ) then
    return;
  end if;
  delete from private.space_clip_auto_looks a
  where a.team_id = p_team and a.user_id = p_user and a.holder = p_user::text || ':' || p_job
    -- What this job has kept before is paid for, is not held any more, and stays counted.
    and exists (
      select 1 from private.space_clip_looking h
      where h.team_id = p_team and h.content_id = a.content_id and h.holder = a.holder);
  delete from private.space_clip_looking h
  where h.team_id = p_team and h.holder = p_user::text || ':' || p_job;
end;
$$;

-- The sprites that could not be read, of the clips a job holds. Nothing is known of the clips and
-- nothing is paid for them.
create function public.service_space_clip_looks_blind(
  p_user uuid, p_team uuid, p_job text, p_sprites uuid[]
) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_holder text := p_user::text || ':' || p_job;
  v_blind text[];
begin
  if p_user is null or p_team is null or p_job is null or p_sprites is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  with blind as (
    insert into private.space_clip_blind as b (team_id, content_id, sprite_id, until)
    select p_team, clip.content_id, sprite.id, now() + interval '1 day'
    from public.space_objects sprite
    join public.space_objects clip
      on clip.id = sprite.derivative_of and clip.team_id = sprite.team_id
    where sprite.team_id = p_team and sprite.id = any (p_sprites) and sprite.variant = 'sprite'
      and clip.state <> 'purged'
    order by clip.content_id
    on conflict (team_id, content_id)
    do update set sprite_id = excluded.sprite_id, until = excluded.until
    returning b.content_id
  )
  select coalesce(array_agg(blind.content_id), '{}') into v_blind from blind;
  delete from private.space_clip_auto_looks a
  where a.team_id = p_team and a.user_id = p_user and a.holder = v_holder
    and a.content_id = any (v_blind);
  delete from private.space_clip_looking h
  where h.team_id = p_team and h.holder = v_holder and h.content_id = any (v_blind);
end;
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

revoke all on function public.set_space_clip_auto(uuid, uuid[], boolean) from public, anon, authenticated, service_role;
grant execute on function public.set_space_clip_auto(uuid, uuid[], boolean) to authenticated;
revoke all on function public.space_clip_sights(uuid, uuid[], integer) from public, anon, authenticated, service_role;
revoke all on function public.move_space_clip(uuid, uuid, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.space_clip_sights(uuid, uuid[], integer) to authenticated;
grant execute on function public.move_space_clip(uuid, uuid, text, uuid) to authenticated;
revoke all on function public.service_space_clip_looks_batch(uuid, uuid, uuid, text[], text, integer, boolean) from public, anon, authenticated;
revoke all on function public.service_space_clip_looks_save(uuid, integer, jsonb) from public, anon, authenticated;
revoke all on function public.service_space_clip_sort_begin(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.service_space_clip_sort_save(uuid, uuid, uuid, jsonb, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.service_space_clip_looks_batch(uuid, uuid, uuid, text[], text, integer, boolean) to service_role;
grant execute on function public.service_space_clip_looks_save(uuid, integer, jsonb) to service_role;
grant execute on function public.service_space_clip_sort_begin(uuid, uuid, uuid) to service_role;
grant execute on function public.service_space_clip_sort_save(uuid, uuid, uuid, jsonb, jsonb, boolean) to service_role;
revoke all on function public.service_space_clip_looks_release(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.service_space_clip_looks_release(uuid, uuid, text) to service_role;
revoke all on function public.service_space_clip_looks_blind(uuid, uuid, text, uuid[]) from public, anon, authenticated;
grant execute on function public.service_space_clip_looks_blind(uuid, uuid, text, uuid[]) to service_role;

-- 5. A job that did a part of what was paid for -------------------------------------------------

-- Keeps the result of a paid job and gives back what it did not cost, in one step: a job is either
-- done and charged `p_charge`, or still runs and is refunded whole by the stale refund
-- (20270112100000). Once only: a ledger has one refund for a key, and a job that does not run any
-- more is not touched. The bonus part goes back first: the day's grant was spent first. The price of
-- the row stays the one that was asked: a replay of the key is known by it.
create function public.service_ai_job_finish_part(
  p_user uuid, p_op_key text, p_result jsonb, p_charge integer
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_debit private.ai_credit_ledger;
begin
  if p_user is null or p_op_key is null or jsonb_typeof(p_result) is distinct from 'object'
     or p_charge is null or p_charge < 1 then
    raise exception 'INVALID_INPUT' using errcode = 'PT409';
  end if;
  update private.ai_jobs
  set state = 'done', result = p_result, updated_at = now()
  where op_key = p_op_key and user_id = p_user and state = 'running';
  if found then
    perform pg_advisory_xact_lock(hashtextextended('ai_credits:' || p_user::text, 0));
    select * into v_debit from private.ai_credit_ledger l
    where l.user_id = p_user and l.op_key = p_op_key and l.kind = 'debit';
    if v_debit.amount > p_charge then
      insert into private.ai_credit_ledger
        (user_id, op_key, kind, kyiv_day, feature, amount, price_version, bonus_amount)
      values (p_user, p_op_key, 'refund', v_debit.kyiv_day, v_debit.feature,
        v_debit.amount - p_charge, v_debit.price_version,
        least(v_debit.bonus_amount, v_debit.amount - p_charge))
      on conflict (user_id, op_key, kind) do nothing;
    end if;
  end if;
  return private.ai_credits_snapshot(p_user);
end;
$$;
revoke all on function public.service_ai_job_finish_part(uuid, text, jsonb, integer) from public, anon, authenticated;
grant execute on function public.service_ai_job_finish_part(uuid, text, jsonb, integer) to service_role;

-- Last, so the lock on the live table is held for as short as it can be.
create trigger space_objects_clip_forget after update of state on public.space_objects
  for each row when (new.kind = 'original' and new.state = 'purged' and old.state <> 'purged')
  execute function private.space_clip_forget();
