-- A space whose owner is moved into a team without a word keeps every screen it had.
--
-- Two ways lead into a team. Who was asked and said yes knows whose team it is, and everything stays as it
-- was for them. Who was put into it by Soty is not to notice: `crew_spaces.quiet`. To the owner and the
-- members of such a space the server answers as if there were no team: its own plan with its days, its own
-- inserts, pictures and чарунки, no head and no way out. The head sees them among the people as before, and
-- what the head changes — gigabytes, how many may work there — is simply the new number.
--
-- * The days of their own plan stand, as of everybody in a team, and are told as the days they have: as many
--   as on the day they were moved.
-- * The head may ask for their inserts. Then, and only then, the owner is asked by the head's name, and of the
--   team nothing else is shown; a yes makes the space an ordinary one of the team, a no leaves it as it was.
-- * Nothing is written into the journal of any space by the move, nor by its way back.
-- * The notice of 20270430100000 is told to nobody any more; `crew_spaces.tell` and `crew_told_seen` are left
--   for the web that still knows them.
--
-- One column with a default and functions. Reverse: supabase/rollback/20270504110000_a_quiet_place_in_a_team.sql.

set local lock_timeout = '250ms';

-- Never waits with the reads of the teams behind it: takes the table at once, or tries again.
do $locks$
begin
  for attempt in 1..200 loop
    begin
      lock table private.crew_spaces in access exclusive mode nowait;
      return;
    exception when lock_not_available then
      perform pg_sleep(0.05);
    end;
  end loop;
  raise lock_not_available using message = 'canceling statement due to lock timeout';
end
$locks$;
set local transaction_timeout = '5s';

alter table private.crew_spaces add column quiet boolean not null default false;

-- Moved without a word: the space itself, or the one whose plan holds it there.
create function private.crew_quiet(p_team uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.crew_spaces as c where c.team_id = p_team and c.quiet)
      or exists (select 1 from private.crew_shares as s join private.crew_spaces as c on c.team_id = s.team_id
                  where s.plan_id = p_team and s.held_from is not null and c.quiet);
$$;

-- The head of the team a space knows it is in.
create function private.crew_seen_home(p_team uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select c.home_id from private.crew_spaces as c where c.team_id = p_team and not c.quiet;
$$;

-- What the head asks of the owner of a space that was told nothing: the one thing they learn of the team.
create function private.crew_asked(p_team uuid, p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select jsonb_build_object('wants', jsonb_build_object(
        'head', private.person_label(coalesce(private.pool_manager(h.id), h.owner_id)),
        'clips', (select count(*) from private.space_insert_given(p_team)),
        'spaces', (select count(*) from private.crew_spaces as o where o.home_id = h.id)))
      from private.crew_spaces as c
      join public.teams as t on t.id = c.team_id and t.owner_id = p_user
      join public.teams as h on h.id = c.home_id
     where c.team_id = p_team and c.quiet and c.gives_asked_at is not null), '{}'::jsonb);
$$;

create function private.crew_put(p_home uuid, p_team uuid, p_actor uuid, p_quiet boolean) returns void
language plpgsql security definer set search_path = '' as $$declare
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
  insert into private.crew_spaces (team_id, home_id, plan_id, added_by, quiet)
  values (p_team, p_home, plan, p_actor, p_quiet);
  delete from private.crew_past as p where p.team_id = p_team and p.home_id = p_home;
  if not p_quiet then
    perform private.crew_told(p_home, p_team, p_actor, 'crew.joined');
  end if;
end;
$$;

create or replace function private.crew_put(p_home uuid, p_team uuid, p_actor uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.crew_put(p_home, p_team, p_actor, false);
end;
$$;

revoke all on function private.crew_quiet(uuid), private.crew_seen_home(uuid), private.crew_asked(uuid, uuid),
  private.crew_put(uuid, uuid, uuid, boolean) from public, anon, authenticated, service_role;

do $edit$
declare
  one record;
  body text;
begin
  -- All the lines of a function at once: some of them mean nothing without the others.
  for one in select e.fn, array_agg(e.was order by e.n) as was, array_agg(e.now order by e.n) as now from (values
    -- What the space is told of itself.
    (1, 'private.crew_lead(uuid)',
     $w$  select * into planned from private.billing_scheduled as s where s.tariff_id = tariff.id;
$w$,
     $n$  select * into planned from private.billing_scheduled as s where s.tariff_id = tariff.id;
  -- Its days stand while the space has a quiet place in the team of another.
  tariff.ends_on := tariff.ends_on + private.crew_stood(p_home, private.tariff_now());
$n$),
    (2, 'private.team_own_seat_limit(uuid)',
     $w$private.kyiv_day_end(tariff.ends_on + 3)$w$,
     $n$private.kyiv_day_end(tariff.ends_on + 3 + private.crew_stood(p_team, private.tariff_now()))$n$),
    (3, 'private.team_own_buyer_limit(uuid)',
     $w$private.kyiv_day_end(tariff.ends_on + 3)$w$,
     $n$private.kyiv_day_end(tariff.ends_on + 3 + private.crew_stood(p_team, private.tariff_now()))$n$),
    (4, 'private.space_tariff_state(uuid,timestamp with time zone)',
     $w$   where s.team_id = p_team and s.held_from is not null;$w$,
     $n$   where s.team_id = p_team and s.held_from is not null and not private.crew_quiet(p_team);$n$),
    (5, 'private.space_tariff_state(uuid,timestamp with time zone)',
     $w$      when resolved = 'internal' then null::integer
$w$,
     $n$      when resolved = 'internal' then null::integer
      when private.crew_held(p_team) then private.team_seat_limit(p_team)
$n$),
    (6, 'private.team_tariff_json(uuid,uuid)',
     $w$       where share.team_id = p_team and share.held_from is not null),$w$,
     $n$       where share.team_id = p_team and share.held_from is not null and not private.crew_quiet(p_team)),$n$),
    (7, 'private.team_tariff_json(uuid,uuid)',
     $w$'waitsFor', case when is_owner and private.crew_stands(p_team) then ($w$,
     $n$'waitsFor', case when is_owner and private.crew_stands(p_team) and not private.crew_quiet(p_team) then ($n$),
    (8, 'private.team_tariff_json(uuid,uuid)',
     $w$'current', private.crew_open(p_team) or exists ($w$,
     $n$'current', (private.crew_open(p_team) and not private.crew_quiet(p_team)) or exists ($n$),
    (9, 'private.team_tariff_json(uuid,uuid)',
     $w$private.kyiv_day_end(paid.ends_on + 3)$w$,
     $n$private.kyiv_day_end(paid.ends_on + 3 + private.crew_stood(p_team, private.tariff_now()))$n$),
    (10, 'private.billing_subscription_json(public.space_tariffs)',
     $w$  from public.tariff_plans as plan
$w$,
     $n$  from public.tariff_plans as plan
  cross join lateral (select case when private.crew_quiet(p_tariff.team_id)
    then private.crew_stood(p_tariff.team_id, private.tariff_now()) else 0 end as stood) as quiet
$n$),
    (11, 'private.billing_subscription_json(public.space_tariffs)',
     $w$'endsOn', coalesce(later.current_ends_on, p_tariff.ends_on)::text,$w$,
     $n$'endsOn', (coalesce(later.current_ends_on, p_tariff.ends_on) + quiet.stood)::text,$n$),
    (12, 'private.billing_subscription_json(public.space_tariffs)',
     $w$'daysLeft', greatest(0, coalesce(later.current_ends_on, p_tariff.ends_on) - private.kyiv_today()),$w$,
     $n$'daysLeft', greatest(0, coalesce(later.current_ends_on, p_tariff.ends_on) + quiet.stood - private.kyiv_today()),$n$),
    (13, 'private.billing_subscription_json(public.space_tariffs)',
     $w$'active', p_tariff.ends_on >= private.kyiv_today(),$w$,
     $n$'active', p_tariff.ends_on + quiet.stood >= private.kyiv_today(),$n$),
    (14, 'public.billing_overview()',
     $w$where t.team_id = tm.id and t.revoked_at is null and t.ends_on + 3 >= private.kyiv_today()$w$,
     $n$where t.team_id = tm.id and t.revoked_at is null and t.ends_on + 3 >= private.kyiv_today()
          - case when private.crew_quiet(tm.id) then private.crew_stood(tm.id, private.tariff_now()) else 0 end$n$),
    (15, 'private.billing_terms(uuid,uuid,text,text,integer,integer,integer,text,integer)',
     $w$reason := 'SPACE_ON_TEAM';$w$,
     $n$reason := case when private.crew_quiet(p_team) then 'BILLING_OFF' else 'SPACE_ON_TEAM' end;$n$),
    (16, 'public.get_space_removal_preview(uuid)',
     $w$'tariff', private.crew_stands(p_team) or exists ($w$,
     $n$'tariff', (private.crew_stands(p_team) and (not private.crew_quiet(p_team) or exists (
      select 1 from public.space_tariffs as own where own.team_id = p_team and own.revoked_at is null))) or exists ($n$),
    (17, 'private.ai_daily_grant(uuid)',
     $w$where share.held_from is not null and team.owner_id = p_user$w$,
     $n$where share.held_from is not null and team.owner_id = p_user and not private.crew_quiet(share.team_id)$n$),
    (18, 'private.knowledge_reward_cells(uuid)',
     $w$        private.crew_open(team.id)
$w$,
     $n$        (private.crew_open(team.id) and not private.crew_quiet(team.id))
$n$),
    (19, 'private.knowledge_reward_cells(uuid)',
     $w$private.kyiv_day_end(t.ends_on + 3)$w$,
     $n$private.kyiv_day_end(t.ends_on + 3 + private.crew_stood(team.id, private.tariff_now()))$n$),
    -- What the space reads, and what it is read by.
    (20, 'private.space_on_team_at(uuid,timestamp with time zone)',
     $w$    select mine.whole or private.crew_held(p_team) or ($w$,
     $n$    select mine.whole or not private.crew_quiet(p_team) and (private.crew_held(p_team) or ($n$),
    (21, 'private.space_on_team_at(uuid,timestamp with time zone)',
     $w$where head.id <> p_team and head.whole))
$w$,
     $n$where head.id <> p_team and head.whole)))
$n$),
    (22, 'private.insert_sources(uuid)',
     $w$where c.home_id = private.space_home(p_team)$w$,
     $n$where c.home_id = private.crew_seen_home(p_team)$n$),
    (23, 'private.space_gives_inserts(uuid)',
     $w$c.home_id <> p_team)$w$,
     $n$c.home_id <> p_team and not c.quiet)$n$),
    (24, 'private.space_inserts_left(uuid)',
     $w$private.space_home(p_team)$w$,
     $n$private.crew_seen_home(p_team)$n$),
    (25, 'private.crew_reads(uuid,uuid)',
     $w$where c.team_id = p_reader and ($w$,
     $n$where c.team_id = p_reader and not c.quiet and ($n$),
    (26, 'public.space_inserts_review(uuid,integer)',
     $w$private.space_home(p_team)$w$,
     $n$private.crew_seen_home(p_team)$n$),
    (27, 'public.service_crew_looks_take(uuid,uuid,text[],text,numeric)',
     $w$private.space_home(p_team)$w$,
     $n$private.crew_seen_home(p_team)$n$),
    (28, 'public.service_crew_looks_settle(uuid,uuid,text,boolean)',
     $w$private.space_home(p_team)$w$,
     $n$private.crew_seen_home(p_team)$n$),
    (29, 'private.restitch_crew(uuid)',
     $w$private.space_home(p_team)$w$,
     $n$private.crew_seen_home(p_team)$n$),
    (30, 'private.crew_pool_manager(uuid)',
     $w$private.space_home(p_home)$w$,
     $n$private.crew_seen_home(p_home)$n$),
    (31, 'public.restitch_pools(uuid)',
     $w$private.space_home(p_team)$w$,
     $n$private.crew_seen_home(p_team)$n$),
    -- What is said of the team, in the space and to its head.
    (32, 'public.crew_overview(uuid)',
     $w$home uuid := private.space_home(p_team);$w$,
     $n$home uuid := private.crew_seen_home(p_team);$n$),
    (33, 'public.crew_overview(uuid)',
     $w$return jsonb_build_object('role', 'head',$w$,
     $n$return private.crew_asked(p_team, me) || jsonb_build_object('role', 'head',$n$),
    (34, 'public.crew_overview(uuid)',
     $w$return jsonb_build_object('role', 'none');$w$,
     $n$return private.crew_asked(p_team, me) || jsonb_build_object('role', 'none');$n$),
    (35, 'public.crew_overview(uuid)',
     $w$'lapsed', not private.space_on_team(t.id),$w$,
     $n$'lapsed', not (private.space_on_team(t.id) or private.crew_held(t.id)),$n$),
    (36, 'public.crew_overview(uuid)',
     $w$left join private.crew_spaces as c on c.team_id = t.id
$w$,
     $n$left join private.crew_spaces as c on c.team_id = t.id and c.home_id = p_team
$n$),
    (37, 'public.crew_overview(uuid)',
     $w$, 'since', c.joined_at, 'tell', c.tell)$w$,
     $n$, 'since', c.joined_at)$n$),
    (38, 'public.crew_people(uuid)',
     $w$home uuid := private.space_home(p_team);$w$,
     $n$home uuid := private.crew_seen_home(p_team);$n$),
    (39, 'public.crew_people(uuid)',
     $w$where c.team_id = p_team and c.home_id <> p_team)$w$,
     $n$where c.team_id = p_team and c.home_id <> p_team and home is not null)$n$),
    (40, 'public.crew_shares(uuid)',
     $w$where s.team_id = p_team and s.held_from is not null and t.owner_id = me)$w$,
     $n$where s.team_id = p_team and s.held_from is not null and t.owner_id = me and not private.crew_quiet(p_team))$n$),
    (41, 'private.crew_gives(uuid,uuid,boolean,boolean)',
     $w$    gives_asked_at = case when$w$,
     $n$    -- The owner said yes: from now on they know whose team it is, and are told all of it.
    quiet = c.quiet and not (p_on and p_whole),
    gives_asked_at = case when$n$),
    (42, 'private.crew_drop(uuid,uuid)',
     $w$  gone uuid;
$w$,
     $n$  gone uuid;
  hushed boolean;
$n$),
    (43, 'private.crew_drop(uuid,uuid)',
     $w$  loop
    insert into private.crew_past$w$,
     $n$  loop
    select c.quiet into hushed from private.crew_spaces as c where c.team_id = gone;
    insert into private.crew_past$n$),
    (44, 'private.crew_drop(uuid,uuid)',
     $w$      from private.crew_spaces as c where c.team_id = gone
$w$,
     $n$      from private.crew_spaces as c where c.team_id = gone and not c.quiet
$n$),
    (45, 'private.crew_drop(uuid,uuid)',
     $w$    perform private.crew_told(home, gone, p_actor, 'crew.left');$w$,
     $n$    -- Who came without a word leaves without one, unless somebody did it by hand.
    if not (hushed and p_actor is null) then
      perform private.crew_told(home, gone, p_actor, 'crew.left');
    end if;$n$)
  ) as e(n, fn, was, now) group by e.fn order by min(e.n)
  loop
    body := pg_get_functiondef(one.fn::regprocedure);
    for i in 1..cardinality(one.was) loop
      if array_length(string_to_array(body, one.was[i]), 1) <> 2 then
        raise exception '% is not the body this migration knows: %', one.fn, one.was[i];
      end if;
      body := replace(body, one.was[i], one.now[i]);
    end loop;
    execute body;
  end loop;
end
$edit$;
