-- Takes 20270430100000 back. A team that lives on a standing plan is let go first, by hand and on purpose:
--   select private.crew_standing_end(home_id) from private.crew_standing;
-- Run it before supabase/rollback/20270423110000_team_shares.sql.
begin;
set local lock_timeout = '5s';

do $empty$
begin
  if exists (select 1 from private.crew_standing) then
    raise exception 'STANDING_PLAN_IN_USE';
  end if;
end
$empty$;

drop trigger space_tariffs_standing on public.space_tariffs;
drop trigger teams_crew_standing on public.teams;
drop trigger billing_trials_standing on private.billing_trials;

create or replace function pg_temp.standing_edit(p_function regprocedure, p_old text, p_new text) returns void
language plpgsql as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  if (length(body) - length(replace(body, p_old, ''))) <> length(p_old) then
    raise exception 'STANDING_PLAN_PATCH_MISSING: % in %', left(p_old, 80), p_function;
  end if;
  execute replace(body, p_old, p_new);
end;
$$;

do $edits$
begin
  perform pg_temp.standing_edit('private.space_own_capacity_bytes(uuid)', $t$  select coalesce((select s.gb * 1000000000::bigint from private.crew_standing as s where s.home_id = p_team), (
    select case
$t$,
$t$  select coalesce((
    select case
$t$);
  perform pg_temp.standing_edit('private.team_own_seat_limit(uuid)', $t$  select case
    when private.crew_stays(p_team) then null
    when exists (
$t$,
$t$  select case
    when exists (
$t$);
  perform pg_temp.standing_edit('private.crew_lead(uuid)', $t$  if head.id is not null and private.crew_stays(p_home) then
    held := true;
    return;
  end if;
  select * into tariff from private.team_current_tariff(p_home, private.tariff_now());
$t$,
$t$  select * into tariff from private.team_current_tariff(p_home, private.tariff_now());
$t$);
  perform pg_temp.standing_edit('private.space_tariff_state(uuid,timestamptz)', $t$  if private.crew_stays(p_team)
     and not exists (select 1 from public.admin_users as owner_admin where owner_admin.user_id = owner) then
    return query select 'active'::text, tariff.id, 'lead'::text, null::integer, private.team_seats_used(p_team),
                        null::date, null::timestamptz, null::timestamptz, null::integer, legacy,
                        private.team_pending_invites(p_team);
    return;
  end if;
  if exists (select 1 from public.admin_users as owner_admin where owner_admin.user_id = owner)
     and not private.trial_space(p_team) then
$t$,
$t$  if exists (select 1 from public.admin_users as owner_admin where owner_admin.user_id = owner)
     and not private.trial_space(p_team) then
$t$);
  perform pg_temp.standing_edit('private.crew_drop(uuid,uuid)', $t$c.home_id = home and c.team_id <> home)
     and not private.crew_stays(home) then
$t$,
$t$c.home_id = home and c.team_id <> home) then
$t$);
  perform pg_temp.standing_edit('private.billing_terms(uuid,uuid,text,text,integer,integer,integer,text,integer)', $t$(private.crew_held(p_team) or private.crew_plan_of(p_team) is not null
    or private.crew_stays(p_team)) then
$t$,
$t$(private.crew_held(p_team) or private.crew_plan_of(p_team) is not null) then
$t$);
  perform pg_temp.standing_edit('private.ai_daily_grant(uuid)', $t$           and (private.tariff_now() < private.kyiv_day_end(t.ends_on + 3) or private.crew_stands(t.team_id))
           and plan.cells_per_seat is not null
           and (t.owner_id = p_user or (m.user_id is not null and not private.crew_stays(t.team_id)))
$t$,
$t$           and private.tariff_now() < private.kyiv_day_end(t.ends_on + 3)
           and plan.cells_per_seat is not null
           and (t.owner_id = p_user or m.user_id is not null)
$t$);
  perform pg_temp.standing_edit('private.ai_daily_grant(uuid)', $t$         where share.held_from is not null
           and (team.owner_id = p_user or (m.user_id is not null and not private.crew_stays(share.home_id)))
$t$,
$t$         where share.held_from is not null and (team.owner_id = p_user or m.user_id is not null)
$t$);
  perform pg_temp.standing_edit('private.task_cleanup_exempt_tables()', $t$    ('private', 'crew_shares', 'team_id,home_id,plan_id', 'money and allowances'),
    ('private', 'crew_standing', 'home_id,tariff_id', 'money and allowances'),
$t$,
$t$    ('private', 'crew_shares', 'team_id,home_id,plan_id', 'money and allowances'),
$t$);
end
$edits$;

drop function private.crew_standing_begin(uuid, integer);
drop function private.crew_standing_end(uuid);
drop function private.crew_standing_plan_kept();
drop function private.crew_standing_home_kept();
drop function private.crew_standing_no_trial();
drop function private.crew_stays(uuid);
drop table private.crew_standing;
commit;
