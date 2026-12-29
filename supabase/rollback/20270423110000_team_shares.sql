-- Takes 20270423110000 back. Every joined space is on its own plan again, with the days it stood.
-- Run it before supabase/rollback/20270423100000_team_tariff_trial.sql.
begin;
set local lock_timeout = '5s';

do $cron$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron')
     and exists (select 1 from cron.job where jobname = 'soty-crew-shares') then
    perform cron.unschedule('soty-crew-shares');
  end if;
end
$cron$;

do $over$
declare one record;
begin
  -- The same day the job would have given: a head whose plan is over gives no days for a late job.
  for one in
    select s.team_id, s.home_id, lead.closes from private.crew_shares as s
    cross join lateral private.crew_lead(s.home_id) as lead
    where s.held_from is not null order by s.home_id, s.team_id
  loop
    perform private.crew_lock(one.home_id, one.team_id);
    perform private.crew_let_go(one.team_id, one.closes);
  end loop;
end
$over$;

drop trigger crew_spaces_shares on private.crew_spaces;
drop trigger space_tariffs_crew on public.space_tariffs;
drop trigger space_tariffs_crew_comes on public.space_tariffs;
drop trigger billing_scheduled_crew on private.billing_scheduled;

create or replace function pg_temp.share_edit(p_function regprocedure, p_old text, p_new text, p_times integer default 1)
returns void language plpgsql as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  if (length(body) - length(replace(body, p_old, ''))) <> length(p_old) * p_times then
    raise exception 'TEAM_SHARES_PATCH_MISSING: % in %', left(p_old, 80), p_function;
  end if;
  execute replace(body, p_old, p_new);
end;
$$;

do $back$
begin
  perform pg_temp.share_edit('public.delete_space(uuid)', '  perform private.crew_plan_follows(p_team);
  -- Its tariff goes back to its owner, for the next space they create.',
    '  -- Its tariff goes back to its owner, for the next space they create.');
  perform pg_temp.share_edit('public.delete_space(uuid)', '  if exists (select 1 from public.teams as team where team.id = p_team and team.owner_id = actor) then
    perform private.crew_lock(c.home_id, c.team_id) from private.crew_spaces as c where p_team in (c.team_id, c.plan_id);
    perform private.crew_lock_space(p_team);
  end if;
  perform 1 from public.teams as team where team.id = p_team and team.owner_id = actor for update;
',
    '  perform 1 from public.teams as team where team.id = p_team and team.owner_id = actor for update;
');
  perform pg_temp.share_edit('private.crew_lock(uuid,uuid)', '    perform private.crew_lock_space(p_team);',
    '    perform 1 from public.teams as t where t.id = p_team for update;');
  perform pg_temp.share_edit('private.trial_end(uuid,boolean)', '  -- Whoever lived on this plan is back on their own, before the plan is what it was.
  perform private.crew_sync(x.home_id) from (
    select distinct s.home_id from private.crew_shares as s join public.teams as t on t.id = s.home_id
     where t.owner_id = p_user and s.held_from is not null) as x;
  update private.billing_invoices as i
     set status = case',
    '  update private.billing_invoices as i
     set status = case');
  perform pg_temp.share_edit('private.trial_back(private.billing_trials,boolean)', '  -- Whoever lived on this plan is back on their own, before the plan is what it was.
  perform private.crew_sync(previous.team_id);
  delete from private.billing_scheduled as s where s.tariff_id = previous.id;
',
    '  delete from private.billing_scheduled as s where s.tariff_id = previous.id;
');
  perform pg_temp.share_edit('private.trial_end(uuid,boolean)', '    perform 1 from public.teams as tm where tm.id = previous.team_id for update;
    if private.crew_plan_of(previous.team_id) is not null then
      perform private.crew_rest(previous.team_id, today);
      select * into previous from public.space_tariffs as t where t.id = previous.id;
    end if;
',
    '    perform 1 from public.teams as tm where tm.id = previous.team_id for update;
');
  perform pg_temp.share_edit('public.redeem_promo_code(text)', '  if existing.id is not null then
    if private.crew_plan_of(existing.team_id) is not null then
      perform private.crew_rest(existing.team_id, today);
      select * into existing from public.space_tariffs as t where t.id = existing.id;
    end if;
    stopped := existing.ends_on + 3 < today;
',
    '  if existing.id is not null then
    stopped := existing.ends_on + 3 < today;
');
  perform pg_temp.share_edit('public.admin_extend_space_tariff(uuid,integer,boolean)', 'or (row_state in (''legacy'', ''active'') and previous.ends_on + 3',
    'or (row_state = ''legacy'' and previous.ends_on + 3');
  perform pg_temp.share_edit('public.admin_reassign_space_tariff(uuid,uuid,boolean)', ' perform 1 from public.teams where id=previous.team_id for update;
 perform private.crew_rest(previous.team_id, private.kyiv_today());
 update private.crew_shares set plan_id = null where plan_id = previous.team_id and held_from is not null;
 update private.crew_spaces set plan_id = team_id where plan_id = previous.team_id and team_id <> previous.team_id;
',
    ' perform 1 from public.teams where id=previous.team_id for update;
');
  perform pg_temp.share_edit('public.admin_mutate_space_tariff(uuid,uuid,timestamp with time zone,text,jsonb)', ' if p_action <> ''update'' or (p_input->>''endsOn'')::date <> current_row.ends_on then
  perform private.crew_rest(current_row.team_id, private.kyiv_today());
 end if;
 perform set_config(''soty.tariff_mutation'',''on'',true);
',
    ' perform set_config(''soty.tariff_mutation'',''on'',true);
');
  perform pg_temp.share_edit('private.billing_switch_tariff(uuid)', '    perform 1 from public.teams as tm where tm.id = previous.team_id for update;
    perform private.crew_sync(previous.team_id);
',
    '    perform 1 from public.teams as tm where tm.id = previous.team_id for update;
');
  perform pg_temp.share_edit('private.billing_switch_tariff(uuid)', '  if planned.tariff_id is null or coalesce(private.crew_stands(previous.team_id), false) then
',
    '  if planned.tariff_id is null then
');
  perform pg_temp.share_edit('private.billing_switch()', '    where s.current_ends_on < private.kyiv_today() and not coalesce(private.crew_stands(t.team_id), false)
',
    '    where s.current_ends_on < private.kyiv_today()
');
  perform pg_temp.share_edit('private.billing_take_back(uuid)', '    perform 1 from public.teams as tm where tm.id = previous.team_id for update;
    if private.crew_plan_of(previous.team_id) is not null then
      perform private.crew_rest(previous.team_id, today);
      select * into previous from public.space_tariffs as t where t.id = previous.id;
    end if;
  end if;
',
    '    perform 1 from public.teams as tm where tm.id = previous.team_id for update;
  end if;
');
  perform pg_temp.share_edit('private.billing_fulfil(uuid)', '    perform private.trial_keep(inv.user_id, tariff.id, previous);
    perform private.crew_sync(tariff.team_id);
',
    '    perform private.trial_keep(inv.user_id, tariff.id, previous);
');
  perform pg_temp.share_edit('private.billing_fulfil(uuid)', '      return ''SPACE_NOT_YOURS'';
    end if;
    if private.crew_plan_of(team) is not null then
      perform private.crew_rest(team, private.kyiv_today());
      select * into previous from public.space_tariffs as t where t.id = target;
    end if;
    was_allowed := private.team_workspace_allowed(team);
',
    '      return ''SPACE_NOT_YOURS'';
    end if;
    was_allowed := private.team_workspace_allowed(team);
');
  perform pg_temp.share_edit('private.billing_take_back(uuid)', 'plan.base_seats + back_extra - back_helpers, plan.code) then',
    'plan.base_seats + back_extra - back_helpers) then', 2);
  perform pg_temp.share_edit('private.billing_fulfil(uuid)', 'plan.base_seats + inv.extra_seats - inv.helper_seats, plan.code) then',
    'plan.base_seats + inv.extra_seats - inv.helper_seats) then');
  perform pg_temp.share_edit('private.billing_terms(uuid,uuid,text,text,integer,integer,integer,text,integer)', 'private.billing_people_fit(p_team, buyers + helper_seats, buyers, plan.code)',
    'private.billing_people_fit(p_team, buyers + helper_seats, buyers)');
  perform pg_temp.share_edit('private.billing_terms(uuid,uuid,text,text,integer,integer,integer,text,integer)', '  if p_kind <> ''cells'' and (private.crew_held(p_team) or private.crew_plan_of(p_team) is not null) then
    reason := ''SPACE_ON_TEAM'';
    return;
  end if;
  select * into tariff from public.space_tariffs as t
  where t.id = private.billing_target_tariff(p_user, p_team);
',
    '  select * into tariff from public.space_tariffs as t
  where t.id = private.billing_target_tariff(p_user, p_team);
');
  perform pg_temp.share_edit('private.billing_terms(uuid,uuid,text,text,integer,integer,integer,text,integer)', 'where tm.owner_id = p_user and tm.status = ''active'' and not private.crew_held(tm.id) and private.crew_plan_of(tm.id) is null and not exists (',
    'where tm.owner_id = p_user and tm.status = ''active'' and not exists (');
  perform pg_temp.share_edit('private.pool_plan(uuid)', '  where live.code = ''lead'' and private.billing_open_to(live.owner_id) and not private.crew_held(p_team);',
    '  where live.code = ''lead'' and private.billing_open_to(live.owner_id);');
  perform pg_temp.share_edit('private.ai_daily_grant(uuid)', '           and (t.owner_id = p_user or m.user_id is not null)
         union all
         select false, ''team'',
                case when team.owner_id <> p_user and share.helpers > 0 and m.seat_kind = ''helper''
                          and m.base_role <> ''admin''
                     then least(plan.cells_per_seat, (select r.helper_cells from private.billing_price_rules as r))
                     else plan.cells_per_seat end
         from private.crew_shares share
         join public.teams team on team.id = share.team_id and team.status = ''active''
         join public.tariff_plans plan on plan.code = ''lead'' and plan.cells_per_seat is not null
         left join public.team_members m
           on m.team_id = share.team_id and m.user_id = p_user and m.status = ''active''
         where share.held_from is not null and (team.owner_id = p_user or m.user_id is not null)
',
    '           and (t.owner_id = p_user or m.user_id is not null)
');
  perform pg_temp.share_edit('private.billing_unused(uuid)', '    select p.id, p.paid_on + stood.days as paid_on, round(p.amount_usd * 100)::integer as amount,
           term.starts_on + stood.days as term_from, term.ends_on + stood.days as term_to,
           t.cents as told, coalesce(t.unused, 0) as unused, t.ahead
    from public.tariff_payments as p
    -- The plan stood still after this money came: its days are as much later.
    cross join lateral (
      select coalesce(sum((e.after ->> ''stoodDays'')::integer), 0)::integer as days
      from public.space_tariff_events as e
      where e.tariff_id = p_tariff and e.undone_at is null and e.after ? ''stoodDays'' and not (e.after ? ''trial'')
        and e.created_at > p.created_at) as stood
',
    '    select p.id, p.paid_on, round(p.amount_usd * 100)::integer as amount,
           term.starts_on as term_from, term.ends_on as term_to,
           t.cents as told, coalesce(t.unused, 0) as unused, t.ahead
    from public.tariff_payments as p
');
  perform pg_temp.share_edit('private.knowledge_reward_cells(uuid)', '        private.crew_open(team.id)
        or exists (select 1 from public.admin_users a where a.user_id = team.owner_id)',
    '        exists (select 1 from public.admin_users a where a.user_id = team.owner_id)');
  perform pg_temp.share_edit('private.space_on_team_at(uuid,timestamp with time zone)', 'select mine.whole or private.crew_held(p_team) or (',
    'select mine.whole or (');
  perform pg_temp.share_edit('private.commercial_drive_allowed(uuid,uuid)', ' and (private.crew_open(p_team) or exists(select 1 from public.admin_users where user_id=p_actor)',
    ' and (exists(select 1 from public.admin_users where user_id=p_actor)');
  perform pg_temp.share_edit('private.admin_tariff_row(uuid)', '    ''legacyAlso'', coalesce(row_state.legacy_also, false),
    ''onTeam'', (select home.name from private.crew_shares as share join public.teams as home on home.id = share.home_id
                where share.team_id = private.crew_plan_of(tariff.team_id) and tariff.revoked_at is null),
',
    '    ''legacyAlso'', coalesce(row_state.legacy_also, false),
');
  perform pg_temp.share_edit('private.team_tariff_json(uuid,uuid)', '    ''isOwner'', is_owner,
    ''onTeam'', (
      select jsonb_build_object(''home'', home.name, ''stands'', b.crew_days_stand,
          -- The days of their own plan, as many as there would be today off the team.
          ''ownDaysLeft'', case when is_owner then own.ends_on
            - case when b.crew_days_stand then share.held_from else private.kyiv_today() end end)
        from private.crew_shares as share
        join public.teams as home on home.id = share.home_id
        join private.billing_settings as b on b.id
        left join lateral (
          select t.ends_on from public.space_tariffs as t
           where t.team_id = coalesce(share.plan_id, share.team_id) and t.revoked_at is null
           order by t.ends_on desc, t.created_at desc limit 1) as own on true
       where share.team_id = p_team and share.held_from is not null),
',
    '    ''isOwner'', is_owner,
');
  perform pg_temp.share_edit('private.team_tariff_json(uuid,uuid)', '    ''current'', private.crew_open(p_team) or exists (',
    '    ''current'', exists (');
  perform pg_temp.share_edit('private.queue_tariff_notices(timestamp with time zone)', '    if st.tariff_id = tariff.id and not coalesce(private.crew_stands(tariff.team_id), false) then
',
    '    if st.tariff_id = tariff.id then
');
  perform pg_temp.share_edit('private.space_tariff_state(uuid,timestamp with time zone)', 'or resolved = ''blocked'') then greatest(0, plan_seats - (
        select coalesce(sum(s.buyers + s.helpers), 0)::integer from private.crew_shares as s
         where s.home_id = p_team and s.held_from is not null))',
    'or resolved = ''blocked'') then plan_seats');
  perform pg_temp.share_edit('private.space_tariff_state(uuid,timestamp with time zone)', 'private.team_current_tariff(p_team, p_at) as current_tariff;
  tariff.ends_on := tariff.ends_on + private.crew_stood(p_team, p_at);
',
    'private.team_current_tariff(p_team, p_at) as current_tariff;
');
  perform pg_temp.share_edit('private.space_tariff_state(uuid,timestamp with time zone)', '  select s.buyers + s.helpers into on_team from private.crew_shares as s
   where s.team_id = p_team and s.held_from is not null;
  if on_team is not null then
    return query select ''active''::text, tariff.id, ''lead''::text, on_team, private.team_seats_used(p_team), null::date,
                        null::timestamptz, null::timestamptz, null::integer, legacy, private.team_pending_invites(p_team);
    return;
  end if;
  if exists (select 1 from public.admin_users as owner_admin where owner_admin.user_id = owner)',
    '  if exists (select 1 from public.admin_users as owner_admin where owner_admin.user_id = owner)');
  perform pg_temp.share_edit('private.space_tariff_state(uuid,timestamp with time zone)', '  remaining integer;
  on_team integer;
',
    '  remaining integer;
');
  perform pg_temp.share_edit('private.team_workspace_allowed(uuid)', '        private.crew_open(team.id)
        or (team.storage_pilot and private.is_storage_r2_pilot_user(team.owner_id))',
    '        (team.storage_pilot and private.is_storage_r2_pilot_user(team.owner_id))');
  perform pg_temp.share_edit('private.task_cleanup_exempt_tables()', '    (''private'', ''billing_trials'', ''user_id,added_by,tariff_id,was_plan,was_source'', ''money and allowances''),
    (''private'', ''crew_shares'', ''team_id,home_id,plan_id'', ''money and allowances''),
',
    '    (''private'', ''billing_trials'', ''user_id,added_by,tariff_id,was_plan,was_source'', ''money and allowances''),
');
end
$back$;

create or replace function private.crew_refusal(p_home uuid, p_teams uuid[]) returns text
language sql stable security definer set search_path = '' as $$ select null::text; $$;
create or replace function private.trial_alone(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select true;
$$;
do $own$
begin
  execute replace(pg_get_functiondef('private.space_own_capacity_bytes(uuid)'::regprocedure),
    'private.space_own_capacity_bytes(', 'private.space_capacity_bytes(');
  execute replace(pg_get_functiondef('private.team_own_seat_limit(uuid)'::regprocedure),
    'private.team_own_seat_limit(', 'private.team_seat_limit(');
  execute replace(pg_get_functiondef('private.team_own_buyer_limit(uuid)'::regprocedure),
    'private.team_own_buyer_limit(', 'private.team_buyer_limit(');
end
$own$;

drop function public.admin_crew_needs(uuid, uuid[]);
drop function public.crew_shares(uuid);
drop function public.crew_share_set(uuid, uuid, integer, integer, integer);
drop function private.billing_people_fit(uuid, integer, integer, text);
drop trigger billing_settings_crew_days on private.billing_settings;
drop function private.crew_days_switched();
drop function private.crew_plan_comes();
drop function private.crew_plan_planned();
drop function private.crew_plan_moved();
drop function private.crew_moved();
drop function private.crew_sync_due();
drop function private.crew_sync(uuid);
drop function private.crew_let_go(uuid, date);
drop function private.crew_rest(uuid, date);
drop function private.crew_lock_space(uuid);
drop function private.crew_needs(uuid, uuid[]);
drop function private.crew_free(uuid);
drop function private.crew_pool(uuid);
drop function private.crew_brings(uuid);
drop function private.crew_lead(uuid);
drop function private.crew_plan_follows(uuid);
drop function private.crew_open(uuid);
drop function private.crew_stood(uuid, timestamptz);
drop function private.crew_stands(uuid);
drop function private.crew_plan_of(uuid);
drop function private.crew_held(uuid);
drop function private.space_own_capacity_bytes(uuid);
drop function private.team_own_seat_limit(uuid);
drop function private.team_own_buyer_limit(uuid);
drop table private.crew_shares;
alter table private.billing_settings drop column crew_days_stand;
commit;
