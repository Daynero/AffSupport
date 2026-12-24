-- Team auto-expansion: takes 20270324110000, 120000, 200000, 300000 and 20270325100000 back, to the database as it
-- stood before them. Before supabase/rollback/20270225_billing.sql: this feature is built on 099.
-- tests/billing-rollback.test.ts applies them, runs this file and compares.
--
-- One transaction. It refuses while an invitation waits for a seat nobody paid for: without this
-- feature it would take a paid one. The owner takes such invitations back or pays first. The web
-- and the edge go back first. Settings, limits and the journal of decisions go with their tables;
-- plans, seats, invoices and files stay as they are.

begin;
set local lock_timeout = '10s';

lock table private.billing_expansion_needs, private.billing_expansion_spaces in access exclusive mode;

do $refuse$
declare
  waiting bigint;
begin
  select count(*) into waiting from private.billing_expansion_needs as n
  join public.team_invitations as i on i.id = n.invitation_id
  where n.state = 'waiting' and i.state = 'pending' and i.expires_at > now();
  if waiting > 0 then
    raise exception 'EXPANSION_ROLLBACK_REFUSED: % invitations wait for a seat to be paid for', waiting using errcode = '55000';
  end if;
end $refuse$;

delete from public.space_tariff_notices where kind = 'expansion';
delete from public.team_error_codes where code in ('SEATS_BUDGET', 'SEAT_AWAITS_PAYMENT');

do $cron$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.unschedule(job.jobid) from cron.job as job where job.jobname = 'soty-expansion';
  end if;
end $cron$;

drop view public.analytics_billing_expansion, public.analytics_billing_expansion_now;
drop trigger space_tariffs_expansion on public.space_tariffs;
drop trigger team_invitations_expansion_seat on public.team_invitations;

-- ---------------------------------------------------------------------------------------------
-- The bodies as they were.

-- 20261130100000
create or replace function private.team_pending_invites(p_team uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer
  from public.team_invitations as invitation
  where invitation.team_id = p_team
    and invitation.state = 'pending'
    and invitation.expires_at > now();
$$;

-- 20261130100000
create or replace function private.assert_team_seat_free(
  p_team uuid,
  p_count_invitations boolean default true,
  p_exclude_invitation uuid default null,
  p_exclude_email text default null
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  seat_limit integer := private.team_seat_limit(p_team);
  used integer;
begin
  if seat_limit is null then
    return;
  end if;
  used := private.team_seat_members(p_team);
  if p_count_invitations then
    used := used + (
      select count(*)::integer
      from public.team_invitations as invitation
      where invitation.team_id = p_team
        and invitation.state = 'pending'
        and invitation.expires_at > now()
        and invitation.id is distinct from p_exclude_invitation
        and (p_exclude_email is null or lower(invitation.target_email::text) <> lower(p_exclude_email))
    );
  end if;
  if used >= seat_limit then
    raise exception 'SEATS_FULL' using errcode = '22023';
  end if;
end;
$$;

-- 20270225200000
create or replace function private.team_buyers(p_team uuid, p_admins_only boolean default false)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select (select count(*) from public.team_members as m join public.teams as team on team.id = m.team_id
          where m.team_id = p_team and m.status = 'active'
            and (m.user_id = team.owner_id or m.base_role = 'admin'
                 or (not p_admins_only and m.seat_kind = 'buyer'))
            and not exists (select 1 from public.admin_users as staff where staff.user_id = m.user_id))::integer
    + (select count(*) from public.team_invitations as i
       where i.team_id = p_team and i.state = 'pending' and i.expires_at > now()
         and (i.initial_role = 'admin' or (not p_admins_only and i.seat_kind = 'buyer')))::integer;
$$;

-- 20270225200000
create or replace function private.team_seat_kind_assign()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  buyers integer := private.team_buyer_limit(new.team_id);
  is_admin boolean;
begin
  if tg_table_name = 'team_invitations' then
    is_admin := new.initial_role = 'admin';
    new.seat_kind := case when buyers is null or private.team_buyers(new.team_id) < buyers then 'buyer' else 'helper' end;
  else
    is_admin := new.base_role = 'admin';
    if new.status <> 'active' then
      return new;
    end if;
    if exists (select 1 from public.teams as team where team.id = new.team_id and team.owner_id = new.user_id) then
      new.seat_kind := 'buyer';
      return new;
    end if;
    if tg_op = 'INSERT' or old.status <> 'active' then
      new.seat_kind := case when buyers is null then 'buyer' else coalesce((
        select i.seat_kind from public.team_invitations as i
        where i.team_id = new.team_id
          and lower(i.target_email::text) = lower(private.team_confirmed_email(new.user_id)::text)
        order by i.created_at desc limit 1),
        case when private.team_buyers(new.team_id) < buyers then 'buyer' else 'helper' end) end;
    elsif is_admin and (buyers is null or private.team_buyers(new.team_id) < buyers) then
      -- A helper made an administrator takes a free buyer's seat.
      new.seat_kind := 'buyer';
    end if;
  end if;
  if is_admin and buyers is not null and new.seat_kind = 'helper' then
    raise exception 'HELPER_NOT_ADMIN' using errcode = '22023';
  end if;
  return new;
end;
$$;

-- 20270225200000
create or replace function private.billing_fit_seats(p_team uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  over integer := private.team_buyers(p_team) - private.team_buyer_limit(p_team);
  moved integer;
begin
  if coalesce(over, 0) <= 0 then
    return;
  end if;
  update public.team_invitations as i set seat_kind = 'helper', updated_at = clock_timestamp()
   where i.id in (
     select x.id from public.team_invitations as x
     where x.team_id = p_team and x.state = 'pending' and x.expires_at > now()
       and x.initial_role <> 'admin' and x.seat_kind = 'buyer'
     order by x.created_at desc limit over);
  get diagnostics moved = row_count;
  update public.team_members as m set seat_kind = 'helper', updated_at = clock_timestamp()
   where m.id in (
     select x.id from public.team_members as x join public.teams as team on team.id = x.team_id
     where x.team_id = p_team and x.status = 'active' and x.user_id <> team.owner_id
       and x.base_role <> 'admin' and x.seat_kind = 'buyer'
       and not exists (select 1 from public.admin_users as staff where staff.user_id = x.user_id)
     order by x.joined_at desc limit over - moved);
end;
$$;

-- 20270225200000
create or replace function public.team_seats(p_team uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  buyers integer := private.team_buyer_limit(p_team);
  used integer;
begin
  if not private.can(p_team, 'manage_members', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if buyers is null then
    return jsonb_build_object('split', false);
  end if;
  used := private.team_buyers(p_team);
  return jsonb_build_object(
    'split', true,
    'buyers', jsonb_build_object('total', buyers, 'used', used),
    'helpers', jsonb_build_object('total', private.team_seat_limit(p_team) - buyers,
                                  'used', private.team_seats_used(p_team) - used),
    'members', coalesce((
      select jsonb_object_agg(m.user_id, case when m.user_id = team.owner_id or m.base_role = 'admin' then 'buyer' else m.seat_kind end)
      from public.team_members as m join public.teams as team on team.id = m.team_id
      where m.team_id = p_team and m.status = 'active'), '{}'::jsonb),
    'invitations', coalesce((
      select jsonb_object_agg(i.id, case when i.initial_role = 'admin' then 'buyer' else i.seat_kind end)
      from public.team_invitations as i
      where i.team_id = p_team and i.state = 'pending' and i.expires_at > now()), '{}'::jsonb));
end;
$$;

-- 20270225200000
create or replace function public.set_team_seat(p_team uuid, p_kind text, p_user uuid default null, p_invitation uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner uuid;
  buyers integer;
  held text;
  role text;
begin
  if not private.can(p_team, 'manage_members', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('buyer', 'helper') or (p_user is null) = (p_invitation is null) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select tm.owner_id into owner from public.teams as tm where tm.id = p_team and tm.status = 'active' for update;
  buyers := private.team_buyer_limit(p_team);
  if owner is null or buyers is null then
    raise exception 'WRONG_STATE' using errcode = 'P0001';
  end if;
  if p_user is not null then
    select m.seat_kind, case when m.user_id = owner then 'admin' else m.base_role end into held, role
    from public.team_members as m where m.team_id = p_team and m.user_id = p_user and m.status = 'active' for update;
  else
    select i.seat_kind, i.initial_role into held, role from public.team_invitations as i
    where i.id = p_invitation and i.team_id = p_team and i.state = 'pending' for update;
  end if;
  if held is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if role = 'admin' then
    if p_kind = 'helper' then
      raise exception 'HELPER_NOT_ADMIN' using errcode = '22023';
    end if;
  elsif held <> p_kind then
    if p_kind = 'buyer' and private.team_buyers(p_team) >= buyers then
      raise exception 'SEATS_FULL' using errcode = '22023';
    end if;
    update public.team_members as m set seat_kind = p_kind, updated_at = clock_timestamp()
     where p_user is not null and m.team_id = p_team and m.user_id = p_user and m.status = 'active';
    update public.team_invitations as i set seat_kind = p_kind, updated_at = clock_timestamp()
     where p_invitation is not null and i.id = p_invitation;
  end if;
  return public.team_seats(p_team);
end;
$$;

-- 20270225200000
create or replace function private.billing_attempt(p_invoice uuid, p_give boolean)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_give then
    return private.billing_fulfil(p_invoice);
  end if;
  return private.billing_take_back(p_invoice);
exception when others then
  if sqlstate in ('40P01', '55P03') or left(sqlstate, 2) in ('08', '53', '57', '58') then
    raise;
  end if;
  return left(case when p_give then '' else 'REFUND_' end
    || coalesce(nullif(btrim(sqlerrm), ''), sqlstate), 60);
end;
$$;

-- 20261226280000
create or replace function private.space_free_bytes(p_team uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select greatest(0, private.space_capacity_bytes(p_team) - private.space_used_bytes(p_team)
    - private.space_reserved_bytes(p_team));
$$;

do $bodies$
declare
  body text := pg_get_functiondef('public.service_admit_space_upload(uuid,jsonb)'::regprocedure);
  now_end constant text := $now$ else private.space_replacement_credit(v_team, v_replace.material_id, v_replace.expected_content_id) end;
  v_free := greatest(0, v_capacity - private.space_used_bytes(v_team) - private.space_reserved_bytes(v_team) + v_credit);
  -- team_expansion (20270324200000): room that is paid for, a buyer's limit, and what to ask the owner.
  v_short := private.expansion_admit_upload(v_team, p_actor, v_content, v_bytes, v_credit, v_free, p_input ->> 'operationId');
  if v_short is not null then
    return v_short;
  end if;
$now$;
  was_end constant text := $was$ else private.space_replacement_credit(v_team, v_replace.material_id, v_replace.expected_content_id) end);
  if v_bytes > v_free then
    return jsonb_build_object('kind', 'quota', 'needBytes', v_bytes::text, 'freeBytes', v_free::text);
  end if;
$was$;
  was_sum constant text := $was$  v_free := greatest(0, v_capacity - private.space_used_bytes(v_team) - private.space_reserved_bytes(v_team)
    + case when$was$;
begin
  if array_length(string_to_array(body, now_end), 1) <> 2 or array_length(string_to_array(body, '  v_credit := case when'), 1) <> 2
     or array_length(string_to_array(body, E'\n  v_credit bigint;\n  v_short jsonb;\n'), 1) <> 2 then
    raise exception 'EXPANSION_ROLLBACK_REFUSED: service_admit_space_upload was changed since' using errcode = '55000';
  end if;
  body := replace(body, E'\n  v_credit bigint;\n  v_short jsonb;\n', E'\n');
  body := replace(body, '  v_credit := case when', was_sum);
  execute replace(body, now_end, was_end);

  body := pg_get_functiondef('private.tariff_notice_still_due(public.space_tariff_notices)'::regprocedure);
  if array_length(string_to_array(body, $now$  if p_notice.kind = 'expansion' then
    -- 20270324300000: paid, canceled or yesterday's: nothing to say any more.
    return tariff.team_id is not null and tariff.revoked_at is null
      and p_notice.period_end >= private.kyiv_today() - 1
      and private.expansion_asks_owner(tariff.team_id);
  end if;
$now$), 1) <> 2 then
    raise exception 'EXPANSION_ROLLBACK_REFUSED: tariff_notice_still_due was changed since' using errcode = '55000';
  end if;
  execute replace(body, $now$  if p_notice.kind = 'expansion' then
    -- 20270324300000: paid, canceled or yesterday's: nothing to say any more.
    return tariff.team_id is not null and tariff.revoked_at is null
      and p_notice.period_end >= private.kyiv_today() - 1
      and private.expansion_asks_owner(tariff.team_id);
  end if;
$now$, '');

  body := pg_get_functiondef('public.accept_invitation(uuid,text)'::regprocedure);
  if array_length(string_to_array(body, $now$  -- 20270324120000: its seat, not that of another invitation of the same person.
  perform set_config('soty.accepted_invitation', invitation_row.id::text, true);
$now$), 1) <> 2
     or array_length(string_to_array(body, $now$  -- 20270324120000: whoever is in needs no second seat, so the owner is not asked to pay for one.
  update public.team_invitations as other
  set state = 'revoked', responded_at = clock_timestamp(), updated_at = clock_timestamp()
  where other.team_id = invitation_row.team_id and other.id <> invitation_row.id and other.state = 'pending'
    and (other.target_user_id = actor or other.target_email = private.team_confirmed_email(actor))
    and private.expansion_unpaid(other.id);
$now$), 1) <> 2 then
    raise exception 'EXPANSION_ROLLBACK_REFUSED: accept_invitation was changed since' using errcode = '55000';
  end if;
  execute replace(replace(body, $now$  -- 20270324120000: whoever is in needs no second seat, so the owner is not asked to pay for one.
  update public.team_invitations as other
  set state = 'revoked', responded_at = clock_timestamp(), updated_at = clock_timestamp()
  where other.team_id = invitation_row.team_id and other.id <> invitation_row.id and other.state = 'pending'
    and (other.target_user_id = actor or other.target_email = private.team_confirmed_email(actor))
    and private.expansion_unpaid(other.id);
$now$, ''), $now$  -- 20270324120000: its seat, not that of another invitation of the same person.
  perform set_config('soty.accepted_invitation', invitation_row.id::text, true);
$now$, '');
end $bodies$;

-- ---------------------------------------------------------------------------------------------
-- What the feature added.

drop table private.billing_expansion_needs, private.billing_expansion_log, private.billing_expansion_limits,
  private.billing_expansion_groups, private.billing_expansion_spaces cascade;
do $functions$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as name from pg_proc as p join pg_namespace as n on n.oid = p.pronamespace
    where (n.nspname = 'private' and p.proname like 'expansion\_%')
       or (n.nspname = 'public' and p.proname in ('team_expansion', 'set_team_expansion', 'team_expansion_people', 'set_expansion_group',
         'set_expansion_limit', 'team_expansion_renewal', 'create_seat_invitation', 'ask_team_seat', 'knock_team_seat'))
  loop
    execute format('drop function if exists %s cascade', f.name);
  end loop;
end $functions$;
drop index public.space_uploads_object_idx, public.space_uploads_reservation_idx;

-- 20270325100000: the ceilings of 20270225100000. Each refuses while a plan or an invoice is past it.
delete from private.billing_storage_points where gb = 2000000;
set constraints all immediate;
alter table private.billing_storage_points drop constraint billing_storage_points_gb_check;
alter table private.billing_storage_points add constraint billing_storage_points_gb_check
  check (gb between 10 and 10000 and gb % 10 = 0);
alter table public.space_tariffs drop constraint space_tariffs_extra_storage_check;
alter table public.space_tariffs add constraint space_tariffs_extra_storage_check
  check (extra_storage_gb between 0 and 10000 and extra_storage_gb % 10 = 0);
alter table public.space_tariffs drop constraint space_tariffs_extra_check;
alter table public.space_tariffs add constraint space_tariffs_extra_check check (extra_seats between 0 and 1999);
alter table private.billing_invoices drop constraint billing_invoices_storage_check;
alter table private.billing_invoices add constraint billing_invoices_storage_check check (storage_gb between 0 and 10000);
alter table private.billing_invoices drop constraint billing_invoices_seats_check;
alter table private.billing_invoices add constraint billing_invoices_seats_check check (extra_seats between 0 and 1999);
update private.billing_price_rules set team_buyers_max = 500 where team_buyers_max = 9000;
alter table private.billing_price_rules drop constraint billing_price_rules_limits_check;
alter table private.billing_price_rules add constraint billing_price_rules_limits_check check (
  solo_helpers_max between 0 and 900 and team_buyers_max between 2 and 900
  and team_helpers_max between 0 and 900 and helper_storage_gb >= 0 and helper_cells >= 0
  and round_cents between 1 and 1000 and year_months between 1 and 12 and storage_full_cents_per_gb > 0);
alter table private.billing_settings drop column expansion_enabled;
alter table public.space_tariff_notices drop constraint space_tariff_notices_kind_check;
alter table public.space_tariff_notices add constraint space_tariff_notices_kind_check check (kind in (
  'warn_3d', 'warn_1d', 'grace', 'blocked', 'granted', 'renewed', 'member_nudge'
));

do $callers$
declare
  callers text;
begin
  select string_agg(p.oid::regprocedure::text, ', ') into callers
  from pg_proc as p join pg_namespace as n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private')
    and p.prosrc ~ '\m(private\.expansion_|billing_expansion_|expansion_enabled|team_expansion|knock_team_seat|ask_team_seat|create_seat_invitation)';
  if callers is not null then
    raise exception 'EXPANSION_ROLLBACK_REFUSED: still in use by %', callers using errcode = '55000';
  end if;
end $callers$;

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations
     where version in ('20270324110000', '20270324120000', '20270324200000', '20270324300000', '20270325100000');
  end if;
end $history$;

commit;
