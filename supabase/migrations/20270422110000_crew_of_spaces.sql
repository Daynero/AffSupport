-- A team of spaces (owner, 2026-12-29): the space of the head, on a tariff with people in it, and the
-- spaces that joined it. Nothing is merged: files, people, tariff and room stay each space's own, and
-- the head reads no files of another space.
--
-- * There is no «team» row of its own: a team is the rows with one `home_id`. The head's space has a
--   row too, from the first space that joins until the last one leaves.
-- * A row comes and goes in two functions only, crew_put and crew_drop, under the locks of both spaces
--   (the head's first). What a tariff does with it hangs on the insert and the delete of that row.
-- * Whether a space is on a team tariff is one rule, private.space_on_team_at.
--
-- The tables have no jsonb, no foreign key to team_materials and are not team_/launch_/catalog_, so the
-- attachment-cleanup inventory does not take them in.
--
-- Forward-only: existing rows are not changed. Reverse step in ROLLBACK.md.

set local lock_timeout = '250ms';

-- Both tables the foreign keys, the column and the trigger lock, at once or not at all (as 20270331100000).
do $locks$
begin
  for attempt in 1..200 loop
    begin
      lock table public.teams in share row exclusive mode nowait;
      lock table private.billing_price_rules in access exclusive mode nowait;
      return;
    exception when lock_not_available then
      perform pg_sleep(0.05);
    end;
  end loop;
  raise lock_not_available using message = 'canceling statement due to lock timeout';
end
$locks$;
set local transaction_timeout = '2s';

-- How many new clips of the team's inserts a month are looked at within the tariff, for the whole team.
alter table private.billing_price_rules
  add column team_clips_month integer not null default 3000 check (team_clips_month >= 0);

-- 1. Tables ---------------------------------------------------------------------------------------

create table private.crew_spaces (
  team_id uuid primary key references public.teams (id) on delete cascade,
  home_id uuid not null references public.teams (id) on delete cascade,
  -- The space whose tariff it came in with: its own, or the old Google Drive one of the same owner. One
  -- tariff is counted for one space, so its days cannot be given back twice.
  plan_id uuid references public.teams (id) on delete set null,
  gives_inserts boolean not null default false,
  gave_at timestamptz,
  -- The head asked for the inserts of this space, and its owner has not answered.
  gives_asked_at timestamptz,
  -- It gives them no more, and what was composed of them still reads them until then.
  gave_until timestamptz,
  joined_at timestamptz not null default now(),
  added_by uuid
);
create index crew_spaces_home_idx on private.crew_spaces (home_id);
create unique index crew_spaces_plan_idx on private.crew_spaces (plan_id);

create table private.crew_asks (
  id uuid primary key default gen_random_uuid(),
  home_id uuid not null references public.teams (id) on delete cascade,
  email text not null check (email = lower(email) and char_length(email) between 3 and 320),
  asked_by uuid not null,
  created_at timestamptz not null default now(),
  unique (home_id, email)
);
create index crew_asks_email_idx on private.crew_asks (email);

-- Who was in a team a short while ago: a montage composed then still reads its clips.
create table private.crew_past (
  team_id uuid not null references public.teams (id) on delete cascade,
  home_id uuid not null references public.teams (id) on delete cascade,
  gave boolean not null,
  until timestamptz not null,
  primary key (team_id, home_id)
);
create index crew_past_home_idx on private.crew_past (home_id);

alter table private.crew_spaces enable row level security;
alter table private.crew_spaces force row level security;
alter table private.crew_asks enable row level security;
alter table private.crew_asks force row level security;
alter table private.crew_past enable row level security;
alter table private.crew_past force row level security;
revoke all on table private.crew_spaces, private.crew_asks, private.crew_past
  from public, anon, authenticated, service_role;

-- 2. The rules ------------------------------------------------------------------------------------

create function private.space_home(p_team uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select c.home_id from private.crew_spaces as c where c.team_id = p_team;
$$;

-- A live tariff of its own at a moment, with the three days of grace, as everywhere.
create function private.crew_plan_live(p_team uuid, p_at timestamptz) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.space_tariffs as t
                  where t.team_id = p_team and t.starts_at <= p_at
                    and (t.revoked_at is null or t.revoked_at > p_at)
                    and p_at < private.kyiv_day_end(t.ends_on + 3));
$$;

-- The spaces moved off Google Drive (20261226860000) are open without a tariff, as storage pilots, and
-- their owners go on paying for the old ones. So the tariff of a space without its own is that of an old
-- space of the same owner: of the one it was copied from, or of any when it is the owner's only space on
-- Soty's storage. `p_chosen`: a person named this very space, and which of several it is, is settled.
create function private.crew_plan_else(p_team uuid, p_at timestamptz, p_chosen boolean) returns uuid
language sql stable security definer set search_path = '' as $$
  select old.id
    from public.teams as me
    join public.teams as old on old.owner_id = me.owner_id and old.status = 'active' and old.storage_backend = 'drive'
    left join lateral (
      select run.target_team_id as id from private.space_copy_runs as run
        join public.teams as made on made.id = run.target_team_id
         and made.status = 'active' and made.owner_id = old.owner_id
       where run.source_team_id = old.id
       order by run.created_at desc limit 1) as copy on true
   where me.id = p_team and me.status = 'active' and private.space_is_r2(me.id)
     and private.crew_plan_live(old.id, p_at)
     and not exists (select 1 from private.crew_spaces as c where c.plan_id = old.id and c.team_id <> me.id)
     and (p_chosen or copy.id = me.id or (copy.id is null and not exists (
           select 1 from public.teams as twin
            where twin.owner_id = me.owner_id and twin.id <> me.id and twin.status = 'active'
              and private.space_is_r2(twin.id))))
   order by (copy.id is not distinct from me.id) desc, old.created_at, old.id
   limit 1;
$$;

-- The space whose tariff this one lives on at a moment; null when there is none.
create function private.crew_plan_at(p_team uuid, p_at timestamptz) returns uuid
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select p_team where private.crew_plan_live(p_team, p_at)),
    (select c.plan_id from private.crew_spaces as c
       join public.teams as me on me.id = c.team_id
       join public.teams as old on old.id = c.plan_id and old.owner_id = me.owner_id
      where c.team_id = p_team),
    private.crew_plan_else(p_team, p_at, false));
$$;

-- The one it is in a team with, or would come in with.
create function private.crew_plan(p_team uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select coalesce(private.crew_plan_at(p_team, private.tariff_now()),
                  private.crew_plan_else(p_team, private.tariff_now(), true));
$$;

-- On a team tariff at a moment: a live tariff with people in it, a space of a Soty administrator, or a
-- live tariff in a space whose head is on one.
create function private.space_on_team_at(p_team uuid, p_at timestamptz) returns boolean
language sql stable security definer set search_path = '' as $$
  with side as (
    select s.id, s.owner_id, private.crew_plan_at(s.id, p_at) as plan_id
      from public.teams as s
     where s.id in (p_team, private.space_home(p_team)) and s.status = 'active'
  ), tariff as (
    select side.id as team_id, plan.invites_allowed
      from side
      join public.space_tariffs as t on t.team_id = side.plan_id
      join public.tariff_plans as plan on plan.code = t.plan_code
     where t.starts_at <= p_at
       and (t.revoked_at is null or t.revoked_at > p_at)
       and p_at < private.kyiv_day_end(t.ends_on + 3)
  ), team as (
    select s.id, exists (select 1 from public.admin_users as a where a.user_id = s.owner_id)
             or exists (select 1 from tariff where tariff.team_id = s.id and tariff.invites_allowed) as whole
      from side as s
  )
  select coalesce((
    select mine.whole or (
        exists (select 1 from tariff where tariff.team_id = p_team)
        and exists (select 1 from team as head where head.id <> p_team and head.whole))
      from team as mine where mine.id = p_team), false);
$$;

create function private.space_on_team(p_team uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.space_on_team_at(p_team, private.tariff_now());
$$;

create function private.crew_runs(p_home uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.pool_runs(p_home, p_user)
     and exists (select 1 from public.teams as t where t.id = p_home and t.status = 'active');
$$;

-- Why these spaces cannot be taken in, as a code; null when they can. The tariff says it (places, room).
create function private.crew_refusal(p_home uuid, p_teams uuid[]) returns text
language sql stable security definer set search_path = '' as $$ select null::text; $$;

-- Of a person of another space: never their address, which some have for a name.
create function private.person_label(p_user uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(btrim(split_part(coalesce(nullif(btrim(p.display_name), ''), p.email), '@', 1)), '')
    from public.profiles as p where p.id = p_user;
$$;

-- How long what was composed of a team's inserts reads them after they are given no more.
create function private.crew_keeps() returns interval
language sql immutable set search_path = '' as $$ select interval '7 days' $$;

-- 3. In and out: the only two places --------------------------------------------------------------

create function private.crew_lock(p_home uuid, p_team uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform 1 from public.teams as t where t.id = p_home for update;
  if p_team <> p_home then
    perform 1 from public.teams as t where t.id = p_team for update;
  end if;
end;
$$;

-- In the history of the head's space, under a key that every site that is out reads.
create function private.crew_told(p_home uuid, p_team uuid, p_actor uuid, p_action text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  target jsonb := jsonb_build_object('note', (select left(t.name, 120) from public.teams as t where t.id = p_team));
begin
  if p_actor is null then
    perform private.record_team_system_audit(p_home, p_action, target);
  else
    perform private.record_team_audit(p_home, p_actor, p_action, target, 'succeeded', null);
  end if;
end;
$$;

create function private.crew_put(p_home uuid, p_team uuid, p_actor uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  refusal text;
  plan uuid;
begin
  perform private.crew_lock(p_home, p_team);
  if p_home = p_team
     or (select count(*) from public.teams as t
          where t.id in (p_home, p_team) and t.status = 'active' and private.space_is_r2(t.id)) <> 2 then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  -- Already in: the same press twice.
  if private.space_home(p_team) = p_home then return; end if;
  -- One team for a space; a head leads one, and does not join another with it.
  if private.space_home(p_team) is not null or coalesce(private.space_home(p_home), p_home) <> p_home then
    raise exception 'WRONG_STATE' using errcode = 'PT409';
  end if;
  refusal := private.crew_refusal(p_home, array[p_team]);
  if refusal is not null then
    raise exception '%', refusal using errcode = 'PT409';
  end if;
  -- Two spaces of one owner may be let in at once, and there is one tariff for them: the second waits
  -- here, and then does not find it.
  perform 1 from public.teams as t where t.id = private.crew_plan(p_team) for update;
  plan := private.crew_plan(p_team);
  insert into private.crew_spaces (team_id, home_id, plan_id, gives_inserts, gave_at, added_by)
  values (p_home, p_home, private.crew_plan(p_home), true, now(), p_actor)
  on conflict (team_id) do nothing;
  insert into private.crew_spaces (team_id, home_id, plan_id, added_by) values (p_team, p_home, plan, p_actor);
  delete from private.crew_past as p where p.team_id = p_team and p.home_id = p_home;
  perform private.crew_told(p_home, p_team, p_actor, 'crew.joined');
end;
$$;

create function private.crew_drop(p_team uuid, p_actor uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  home uuid := private.space_home(p_team);
  gone uuid;
begin
  if home is null then return; end if;
  perform private.crew_lock(home, p_team);
  -- It may have left while the locks were waited for. The head goes with everybody.
  for gone in
    select c.team_id from private.crew_spaces as c
     where c.home_id = home and c.team_id <> home and p_team in (c.team_id, home)
     order by c.team_id
  loop
    insert into private.crew_past as p (team_id, home_id, gave, until)
    select c.team_id, home, c.gives_inserts or coalesce(c.gave_until > now(), false), now() + private.crew_keeps()
      from private.crew_spaces as c where c.team_id = gone
    on conflict (team_id, home_id) do update set gave = excluded.gave, until = excluded.until;
    delete from private.crew_spaces as c where c.team_id = gone;
    perform private.crew_told(home, gone, p_actor, 'crew.left');
  end loop;
  if not exists (select 1 from private.crew_spaces as c where c.home_id = home and c.team_id <> home) then
    insert into private.crew_past as p (team_id, home_id, gave, until)
    select c.team_id, home, c.gives_inserts or coalesce(c.gave_until > now(), false), now() + private.crew_keeps()
      from private.crew_spaces as c where c.team_id = home
    on conflict (team_id, home_id) do update set gave = excluded.gave, until = excluded.until;
    delete from private.crew_spaces as c where c.team_id = home;
  end if;
  delete from private.crew_past as p where p.until < now();
end;
$$;

-- A deleted space leaves its team at once, and a deleted head's space ends it. One that is brought back
-- is asked again.
create function private.crew_space_archived() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.crew_drop(new.id, auth.uid());
  delete from private.crew_asks as a where a.home_id = new.id;
  return null;
end;
$$;
create trigger teams_crew_archived after update of status on public.teams
  for each row when (new.status <> 'active' and old.status = 'active')
  execute function private.crew_space_archived();

-- 4. The head -------------------------------------------------------------------------------------

create function private.crew_head(p_home uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not private.crew_runs(p_home, auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if coalesce(private.space_home(p_home), p_home) <> p_home or not private.space_on_team(p_home) then
    raise exception 'WRONG_STATE' using errcode = 'PT409';
  end if;
end;
$$;

-- Asked by the email of the space's owner. Whether there is such a person, and what they pay for, is
-- not told: that is theirs.
create function public.crew_ask(p_home uuid, p_email text) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  address text := lower(btrim(coalesce(p_email, '')));
  made uuid;
begin
  perform private.crew_head(p_home);
  if address !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or char_length(address) > 320 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.crew_lock(p_home, p_home);
  delete from private.crew_asks as a where a.home_id = p_home and a.created_at < now() - interval '14 days';
  if (select count(*) from private.crew_asks as a where a.home_id = p_home) >= 100 then
    raise exception 'RATE_LIMITED' using errcode = 'PT409';
  end if;
  insert into private.crew_asks as a (home_id, email, asked_by) values (p_home, address, auth.uid())
  on conflict (home_id, email) do update set created_at = now(), asked_by = excluded.asked_by
  returning a.id into made;
  return made;
end;
$$;

create function public.crew_take_back(p_ask uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  delete from private.crew_asks as a
   where a.id = p_ask and auth.uid() is not null and private.crew_runs(a.home_id, auth.uid());
end;
$$;

create function public.crew_remove(p_home uuid, p_team uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null or not private.crew_runs(p_home, auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_team = p_home then
    raise exception 'WRONG_STATE' using errcode = 'PT409';
  end if;
  if private.space_home(p_team) = p_home then
    perform private.crew_drop(p_team, auth.uid());
  end if;
end;
$$;

-- The head's own inserts are given by the head's word. Of another space they are asked for, and off
-- takes back the ask or the inserts.
create function public.crew_set_gives(p_home uuid, p_team uuid, p_on boolean) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.crew_head(p_home);
  if p_on is null then raise exception 'INVALID_INPUT' using errcode = '22023'; end if;
  perform private.crew_gives(p_home, p_team, p_on, p_team = p_home);
end;
$$;

-- `p_whole`: the word of whoever the inserts belong to. Without it «on» only asks.
create function private.crew_gives(p_home uuid, p_team uuid, p_on boolean, p_whole boolean) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  update private.crew_spaces as c set
    gives_inserts = case when p_on then c.gives_inserts or p_whole else false end,
    gave_at = case when p_on and p_whole and not c.gives_inserts then now() else c.gave_at end,
    gave_until = case when p_on then c.gave_until
                      when c.gives_inserts then now() + private.crew_keeps() else c.gave_until end,
    gives_asked_at = case when p_on and not p_whole and not c.gives_inserts then now() end
  where c.team_id = p_team and c.home_id = p_home;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
end;
$$;

-- 5. The owner of a space -------------------------------------------------------------------------

create function private.crew_ask_of(p_ask uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select a.home_id from private.crew_asks as a
   where a.id = p_ask and a.created_at >= now() - interval '14 days'
     and a.email = (select lower(u.email) from auth.users as u
                     where u.id = auth.uid() and u.email_confirmed_at is not null);
$$;

create function public.crew_join(p_ask uuid, p_team uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  home uuid := private.crew_ask_of(p_ask);
begin
  if home is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if not exists (select 1 from public.teams as t
                  where t.id = p_team and t.owner_id = auth.uid() and t.status = 'active') then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  perform private.crew_put(home, p_team, auth.uid());
  delete from private.crew_asks as a where a.id = p_ask;
end;
$$;

create function public.crew_decline(p_ask uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if private.crew_ask_of(p_ask) is not null then
    delete from private.crew_asks as a where a.id = p_ask;
  end if;
end;
$$;

create function private.crew_owner(p_team uuid) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  home uuid := private.space_home(p_team);
begin
  if auth.uid() is null or not exists (
       select 1 from public.teams as t where t.id = p_team and t.owner_id = auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  return nullif(home, p_team);
end;
$$;

create function public.crew_leave(p_team uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if private.crew_owner(p_team) is not null then
    perform private.crew_drop(p_team, auth.uid());
  end if;
end;
$$;

create function public.crew_answer_gives(p_team uuid, p_on boolean) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  home uuid := private.crew_owner(p_team);
begin
  if p_on is null then raise exception 'INVALID_INPUT' using errcode = '22023'; end if;
  if home is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  -- «On» answers an ask of the head: a team is given nothing it did not ask for.
  if p_on and not exists (select 1 from private.crew_spaces as c
      where c.team_id = p_team and (c.gives_inserts or c.gives_asked_at is not null)) then
    raise exception 'WRONG_STATE' using errcode = 'PT409';
  end if;
  perform private.crew_gives(home, p_team, p_on, true);
end;
$$;

-- 6. A Soty administrator: many spaces at once ----------------------------------------------------

create function private.crew_admin() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not coalesce(public.is_admin(), false) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
end;
$$;

-- `already`, `other_crew`, `drive` (a space that is not on Soty's storage is in no team), `no_tariff`, or
-- the tariff's own refusal; `add` when it can be.
create function private.crew_verdict(p_home uuid, p_team uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when p_team = p_home or private.space_home(p_team) = p_home then 'already'
    when private.space_home(p_team) is not null then 'other_crew'
    when not private.space_is_r2(p_team) then 'drive'
    when private.crew_plan(p_team) is null then 'no_tariff'
    else 'add' end;
$$;

-- Every live tariff, and the space that would come into a team with it: the one it is on, or, for an old
-- one on Google Drive, the space of the same owner on Soty's storage. `space_id` is null when there is no
-- such space; `choose` says that there are several, each in a row of its own, and a person picks one.
create function public.admin_crew_candidates()
returns table (plan_id uuid, plan_space text, space_id uuid, space text, choose boolean, owner text, plan text,
               ends_on date, people integer, used_bytes bigint, home_id uuid)
language plpgsql stable security definer rows 50 set search_path = '' as $$
begin
  perform private.crew_admin();
  return query
  select t.id, t.name, comes.id, comes.name, coalesce(comes.several, false),
         private.person_label(t.owner_id), live.plan_code, live.ends_on,
         (select count(*)::integer from public.team_members as m where m.team_id = comes.id and m.status = 'active'),
         private.space_used_bytes(comes.id), private.space_home(comes.id)
    from public.teams as t
    join lateral (
      select s.plan_code, s.ends_on from public.space_tariffs as s
       where s.team_id = t.id and (s.revoked_at is null or s.revoked_at > private.tariff_now())
         and private.tariff_now() < private.kyiv_day_end(s.ends_on + 3)
       order by s.ends_on desc limit 1) as live on true
    left join lateral (
      select r.id, r.name, count(*) over () > 1 as several from public.teams as r
       where r.owner_id = t.owner_id and r.status = 'active' and private.space_is_r2(r.id)
         and (r.id = t.id or (t.storage_backend = 'drive'
              and not private.crew_plan_live(r.id, private.tariff_now())))) as comes on true
   where t.status = 'active'
   order by t.name, t.id, comes.name, comes.id;
end;
$$;

-- All of them or none: one that cannot be taken in stops the rest, and the dry run says which, and with
-- whose tariff each comes. Two that would come with one tariff are `choose`.
create function public.admin_crew_add_spaces(p_home uuid, p_teams uuid[], p_dry_run boolean default true)
returns table (space_id uuid, plan_id uuid, verdict text)
language plpgsql volatile security definer rows 50 set search_path = '' as $$
declare
  asked uuid;
  refusal text;
begin
  perform private.crew_admin();
  if p_teams is null or cardinality(p_teams) not between 1 and 200 or p_dry_run is null
     or not private.space_on_team(p_home) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  refusal := private.crew_refusal(p_home, p_teams);
  if not p_dry_run then
    if refusal is not null then raise exception '%', refusal using errcode = 'PT409'; end if;
    for asked in select distinct x.id from unnest(p_teams) as x(id) order by x.id loop
      if private.crew_verdict(p_home, asked) not in ('add', 'already') then
        raise exception 'WRONG_STATE' using errcode = 'PT409';
      end if;
      if asked <> p_home then perform private.crew_put(p_home, asked, auth.uid()); end if;
    end loop;
  end if;
  return query
  select v.id, v.plan, case when v.said <> 'add' then v.said
                            when count(*) filter (where v.said = 'add') over (partition by v.plan) > 1 then 'choose'
                            else coalesce(refusal, 'add') end
    from (select x.id, private.crew_plan(x.id) as plan, private.crew_verdict(p_home, x.id) as said
            from (select distinct u.id from unnest(p_teams) as u(id)) as x) as v
   order by v.id;
end;
$$;

create function public.admin_crew_remove_spaces(p_home uuid, p_teams uuid[]) returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
  asked uuid;
  gone integer := 0;
begin
  perform private.crew_admin();
  if p_teams is null or cardinality(p_teams) > 200 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  for asked in select distinct x.id from unnest(p_teams) as x(id) where x.id <> p_home order by x.id loop
    if private.space_home(asked) = p_home then
      perform private.crew_drop(asked, auth.uid());
      gone := gone + 1;
    end if;
  end loop;
  return gone;
end;
$$;

-- 7. Who may call what ----------------------------------------------------------------------------

-- None of these keeps a file in use, so the search for files of finished tasks may pass them by. Without
-- these lines that search stops for the whole database (private.task_cleanup_coverage_verified).
create or replace function pg_temp.edit(p_function regprocedure, p_old text, p_new text) returns void
language plpgsql as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  if (length(body) - length(replace(body, p_old, ''))) <> length(p_old) then
    raise exception 'CREW_PATCH_MISSING: % in %', left(p_old, 80), p_function;
  end if;
  execute replace(body, p_old, p_new);
end;
$$;
select pg_temp.edit('private.task_cleanup_exempt_tables()'::regprocedure,
$a$    ('private', 'space_catalog_uncounted', 'catalog_id,team_id', 'stored bytes, not the file that shows them'),
$a$,
$b$    ('private', 'space_catalog_uncounted', 'catalog_id,team_id', 'stored bytes, not the file that shows them'),
    ('private', 'crew_spaces', 'team_id,home_id,plan_id,added_by', 'spaces, attempts and receipts'),
    ('private', 'crew_asks', 'id,home_id,email,asked_by', 'spaces, attempts and receipts'),
    ('private', 'crew_past', 'team_id,home_id', 'spaces, attempts and receipts'),
$b$);

do $grants$
declare
  made regprocedure;
begin
  foreach made in array array[
    'private.crew_plan_live(uuid, timestamptz)', 'private.crew_plan_else(uuid, timestamptz, boolean)',
    'private.crew_plan_at(uuid, timestamptz)', 'private.crew_plan(uuid)',
    'private.space_home(uuid)', 'private.space_on_team_at(uuid, timestamptz)', 'private.space_on_team(uuid)',
    'private.crew_runs(uuid, uuid)', 'private.crew_refusal(uuid, uuid[])', 'private.person_label(uuid)',
    'private.crew_keeps()', 'private.crew_lock(uuid, uuid)', 'private.crew_put(uuid, uuid, uuid)',
    'private.crew_told(uuid, uuid, uuid, text)',
    'private.crew_drop(uuid, uuid)', 'private.crew_space_archived()', 'private.crew_head(uuid)',
    'private.crew_gives(uuid, uuid, boolean, boolean)', 'private.crew_ask_of(uuid)', 'private.crew_owner(uuid)',
    'private.crew_admin()', 'private.crew_verdict(uuid, uuid)',
    'public.crew_ask(uuid, text)', 'public.crew_take_back(uuid)', 'public.crew_remove(uuid, uuid)',
    'public.crew_set_gives(uuid, uuid, boolean)', 'public.crew_join(uuid, uuid)', 'public.crew_decline(uuid)',
    'public.crew_leave(uuid)', 'public.crew_answer_gives(uuid, boolean)', 'public.admin_crew_candidates()',
    'public.admin_crew_add_spaces(uuid, uuid[], boolean)', 'public.admin_crew_remove_spaces(uuid, uuid[])'
  ]::regprocedure[] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', made);
    if made::text not like 'private.%' then
      execute format('grant execute on function %s to authenticated', made);
    end if;
  end loop;
end
$grants$;
