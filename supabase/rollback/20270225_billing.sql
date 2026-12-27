-- 099 payments: takes 20270225050000, 100000, 200000 and 300000 back, to the database as it stood
-- before them. tests/billing-rollback.test.ts applies them, runs this file and compares.
--
-- Where 20270309100000 (a deleted space waits a week) stands, the index of waiting plans and
-- private.space_tariff_reference_lost are its own, word for word the same: they stay.
--
-- One transaction: it finishes whole or changes nothing. It refuses while there is a record of
-- money (an invoice, a payment, a journal row), while two plans of one email wait for a space, and
-- while a function that stays still names something this file drops. Run it with ON_ERROR_STOP, as
-- the role that applied the migrations. The web and the edge go back first.

begin;
set local lock_timeout = '10s';
-- The billing tables force row security: a role it applies to gets an error here, not an empty count.
set local row_security = off;

lock table private.billing_invoices, private.billing_payments, private.billing_journal
  in access exclusive mode;

do $refuse$
declare
  invoices bigint;
  payments bigint;
  events bigint;
  waiting bigint;
begin
  select count(*) into invoices from private.billing_invoices;
  select count(*) into payments from private.billing_payments;
  select count(*) into events from private.billing_journal;
  if invoices + payments + events > 0 then
    raise exception 'BILLING_ROLLBACK_REFUSED: % invoices, % payments, % journal rows are the record of money',
      invoices, payments, events using errcode = '55000';
  end if;
  -- The old index allows one waiting plan per email. It comes back only without 20270309100000.
  select count(*) into waiting from (
    select 1 from public.space_tariffs as t
    where t.revoked_at is null and t.team_id is null
      and to_regclass('private.space_removals') is null
    group by lower(t.owner_email::text) having count(*) > 1) as email;
  if waiting > 0 then
    raise exception 'BILLING_ROLLBACK_REFUSED: % emails have more than one plan waiting for a space, end all but one',
      waiting using errcode = '55000';
  end if;
end $refuse$;

-- ---------------------------------------------------------------------------------------------
-- Rows of the line's tables. First, before anything of the line is locked.

delete from public.team_error_codes where code = 'HELPER_NOT_ADMIN';
-- Only the names 099 gave: a name chosen later stays.
update public.tariff_plans set name_uk = 'Учень', name_en = 'Student'
 where code = 'student' and name_uk = 'Помічник' and name_en = 'Helper';

do $cron$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.unschedule(job.jobid) from cron.job as job
     where job.jobname in ('soty-billing-finish', 'soty-billing-switch', 'soty-billing-expire');
  end if;
end $cron$;

-- ---------------------------------------------------------------------------------------------
-- What hangs on the tables.

drop view public.analytics_billing_invoices, public.analytics_billing_journal;

drop trigger team_members_seat_kind on public.team_members;
drop trigger team_invitations_seat_kind on public.team_invitations;
drop trigger teams_bind_paid_pilot_space on public.teams;
drop trigger space_tariffs_drop_unpaid_storage on public.space_tariffs;
drop trigger billing_storage_points_get_cheaper on private.billing_storage_points;
drop trigger billing_journal_no_change on private.billing_journal;
drop trigger billing_journal_no_truncate on private.billing_journal;

-- ---------------------------------------------------------------------------------------------
-- The line's functions, as their last migration before 099 wrote them.

-- 20270201600000
create or replace function public.admin_record_tariff_payment(
  p_tariff uuid,
  p_amount numeric,
  p_paid_on date,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := private.require_tariff_admin();
  today date := private.kyiv_today();
  amount numeric(10, 2);
  tariff public.space_tariffs%rowtype;
  plan public.tariff_plans%rowtype;
  settings public.referral_settings%rowtype;
  attribution public.referral_attributions%rowtype;
  payer uuid;
  payment public.tariff_payments%rowtype;
  prior_count integer;
  prior_first date;
  first_paid date;
  accrual public.referral_accruals%rowtype;
  boost_given boolean := false;
  boost_rows integer;
begin
  if p_tariff is null or p_amount is null or p_paid_on is null
     or p_amount <= 0 or p_amount > 100000
     or p_paid_on > today + 1 or p_paid_on < today - 800
     or (p_note is not null and char_length(btrim(p_note)) > 500) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  amount := round(p_amount, 2);
  if amount <= 0 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select * into tariff from public.space_tariffs as t where t.id = p_tariff;
  if tariff.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  select * into plan from public.tariff_plans as p where p.code = tariff.plan_code;
  payer := tariff.owner_id;
  if payer is null then
    select u.id into payer from auth.users as u where lower(u.email) = lower(tariff.owner_email::text);
  end if;
  if payer is not null then
    perform pg_advisory_xact_lock(hashtextextended('referral_payer:' || payer::text, 717));
  end if;

  insert into public.tariff_payments (tariff_id, payer_id, amount_usd, paid_on, note, created_by)
  values (tariff.id, payer, amount, p_paid_on, nullif(btrim(p_note), ''), actor)
  on conflict (tariff_id, paid_on, amount_usd) do nothing
  returning * into payment;
  if payment.id is null then
    -- The same payment again: the first one stands, nothing is accrued twice.
    select * into payment from public.tariff_payments as x
    where x.tariff_id = tariff.id and x.paid_on = p_paid_on and x.amount_usd = amount;
    return jsonb_build_object(
      'duplicate', true,
      'payment', jsonb_build_object('id', payment.id, 'tariffId', payment.tariff_id,
        'amountUsd', payment.amount_usd, 'paidOn', payment.paid_on::text, 'note', payment.note)
    );
  end if;

  select * into settings from public.referral_settings as s where s.id;
  if payer is not null then
    select * into attribution from public.referral_attributions as a where a.referred_id = payer;
    select count(*), min(x.paid_on) into prior_count, prior_first
    from public.tariff_payments as x
    where x.payer_id = payer and x.id <> payment.id and x.voided_at is null;
    first_paid := least(coalesce(prior_first, p_paid_on), p_paid_on);

    if attribution.referred_id is not null then
      -- The person's first payment doubles their daily cells (one plan's worth) for a while, once.
      if prior_count = 0 and settings.bonus_days > 0 and plan.cells_per_seat is not null then
        insert into private.ai_credit_boosts (user_id, extra_daily, starts_on, ends_on, reason)
        values (payer, plan.cells_per_seat,
                p_paid_on, p_paid_on + settings.bonus_days, 'referral')
        on conflict do nothing;
        get diagnostics boost_rows = row_count;
        boost_given := boost_rows > 0;
      end if;
      -- Every payment inside the window earns the referrer a share.
      if settings.accruals_enabled
         and attribution.referrer_id is not null
         and p_paid_on <= (first_paid + make_interval(months => settings.months))::date then
        insert into public.referral_accruals (
          payment_id, referrer_id, referred_id, percent, amount_usd, confirm_after
        ) values (
          payment.id, attribution.referrer_id, payer, settings.percent,
          round(amount * settings.percent / 100, 2), p_paid_on + settings.hold_days
        ) returning * into accrual;
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'duplicate', false,
    'payment', jsonb_build_object('id', payment.id, 'tariffId', payment.tariff_id,
      'amountUsd', payment.amount_usd, 'paidOn', payment.paid_on::text, 'note', payment.note),
    'accrual', case when accrual.id is null then null else jsonb_build_object(
      'id', accrual.id, 'amountUsd', accrual.amount_usd, 'percent', accrual.percent,
      'confirmAfter', accrual.confirm_after::text) end,
    'boostGranted', boost_given
  );
end;
$$;
revoke all on function public.admin_record_tariff_payment(uuid, numeric, date, text) from public, anon;
grant execute on function public.admin_record_tariff_payment(uuid, numeric, date, text) to authenticated;

create or replace function public.admin_void_tariff_payment(p_payment uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  payment public.tariff_payments%rowtype;
  voided_rows integer;
begin
  perform private.require_tariff_admin();
  if p_payment is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  update public.tariff_payments as p
     set voided_at = coalesce(p.voided_at, now())
   where p.id = p_payment
  returning * into payment;
  if payment.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  update public.referral_accruals as a
     set voided_at = coalesce(a.voided_at, payment.voided_at)
   where a.payment_id = payment.id and a.voided_at is null;
  get diagnostics voided_rows = row_count;
  return jsonb_build_object('id', payment.id, 'voidedAt', to_jsonb(payment.voided_at),
                            'accrualVoided', voided_rows > 0);
end;
$$;
revoke all on function public.admin_void_tariff_payment(uuid) from public, anon;
grant execute on function public.admin_void_tariff_payment(uuid) to authenticated;

-- 20261207110000
create or replace function private.team_seat_limit(p_team uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select case
    when exists (
      select 1 from public.teams as team
      join public.admin_users as owner_admin on owner_admin.user_id = team.owner_id
      where team.id = p_team
    ) then null
    else coalesce((
      select plan.base_seats + tariff.extra_seats
      from public.space_tariffs as tariff
      join public.tariff_plans as plan on plan.code = tariff.plan_code
      where tariff.team_id = p_team
        and (tariff.revoked_at is null or tariff.revoked_at > private.tariff_now())
        and private.tariff_now() < private.kyiv_day_end(tariff.ends_on + 3)
      limit 1
    ),50)
  end;
$function$;
revoke all on function private.team_seat_limit(uuid) from public, anon, authenticated;

create or replace function private.space_tariff_snapshot(p_tariff public.space_tariffs)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'ownerId', p_tariff.owner_id,
    'ownerEmail', p_tariff.owner_email::text,
    'planCode', p_tariff.plan_code,
    'endsOn', p_tariff.ends_on::text,
    'extraSeats', p_tariff.extra_seats,
    'note', p_tariff.note,
    'externalRef', p_tariff.external_ref,
    'revokedAt', p_tariff.revoked_at,
    'teamId', p_tariff.team_id
  );
$$;
revoke all on function private.space_tariff_snapshot(public.space_tariffs) from public, anon, authenticated;

-- 20261229410000
create or replace function private.r2_space_limit(p_user uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce((select p.max_spaces::integer from public.storage_r2_pilots p
                   where p.user_id = p_user and p.removed_at is null), 1);
$$;
revoke all on function private.r2_space_limit(uuid) from public, anon, authenticated;

-- 20261206141000, unless 20270309100000 holds the same body as its own.
do $lost$
begin
if to_regclass('private.space_removals') is null then
create or replace function private.space_tariff_reference_lost()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if old.owner_id is not null and new.owner_id is null and new.revoked_at is null then
    new.revoked_at := private.tariff_now();
    new.updated_at := clock_timestamp();
    insert into public.space_tariff_events (tariff_id, team_id, kind, before, after)
    values (new.id, new.team_id, 'owner_deleted',
            jsonb_build_object('revokedAt', null), jsonb_build_object('revokedAt', new.revoked_at));
  end if;
  if old.team_id is not null and new.team_id is null and new.revoked_at is null
     and exists (
       select 1 from public.space_tariffs as other
       where other.id <> new.id and other.team_id is null and other.revoked_at is null
         and lower(other.owner_email::text) = lower(new.owner_email::text)
     ) then
    new.revoked_at := private.tariff_now();
    new.updated_at := clock_timestamp();
  end if;
  return new;
end;
$function$;
revoke all on function private.space_tariff_reference_lost() from public, anon, authenticated;
end if;
end $lost$;

-- 20270201700000
create or replace function private.space_capacity_bytes(p_team uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select coalesce(
      pilot.max_space_bytes,
      (select (plan.storage_gb_per_seat::numeric * (plan.base_seats + tariff.extra_seats) * 1000000000)::bigint
         from public.space_tariffs tariff
         join public.tariff_plans plan on plan.code = tariff.plan_code
        where tariff.team_id = team.id
          and (tariff.revoked_at is null or tariff.revoked_at > private.tariff_now())
          and private.tariff_now() < private.kyiv_day_end(tariff.ends_on + 3)
          and plan.storage_gb_per_seat is not null
        order by tariff.ends_on desc, tariff.created_at desc
        limit 1),
      25000000000)
    from public.teams team
    left join public.storage_r2_pilots pilot on pilot.user_id = team.owner_id and pilot.removed_at is null
    where team.id = p_team and team.storage_backend = 'r2'), 0);
$$;
revoke all on function private.space_capacity_bytes(uuid) from public, anon, authenticated;

create or replace function private.ai_daily_grant(p_user uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select g.daily_grant from private.ai_credit_grants g where g.user_id = p_user),
    (select
       case
         when s.legacy_accounts_before is null then s.base_daily_grant
         when exists (
           select 1 from auth.users u
           where u.id = p_user
             -- An account with no creation time (a hand-made row) counts as a current one.
             and (u.created_at is null or u.created_at < s.legacy_accounts_before)
             and (s.legacy_until is null or private.kyiv_today() <= s.legacy_until)
         ) then greatest(s.base_daily_grant, coalesce(plan_cells.cells, 0))
         else coalesce(plan_cells.cells, s.no_plan_daily_grant)
       end
     from private.ai_settings s
     cross join lateral (
       select max(plan.cells_per_seat) as cells
       from public.space_tariffs t
       join public.tariff_plans plan on plan.code = t.plan_code
       where (t.revoked_at is null or t.revoked_at > private.tariff_now())
         and private.tariff_now() < private.kyiv_day_end(t.ends_on + 3)
         and plan.cells_per_seat is not null
         and (
           t.owner_id = p_user
           or exists (
             select 1 from public.team_members m
             where m.team_id = t.team_id and m.user_id = p_user and m.status = 'active'
           )
         )
     ) as plan_cells
     where s.id)
  ) + coalesce((
    select sum(b.extra_daily)::integer
    from private.ai_credit_boosts b
    where b.user_id = p_user
      and private.kyiv_today() >= b.starts_on
      and private.kyiv_today() < b.ends_on
  ), 0);
$$;
revoke all on function private.ai_daily_grant(uuid) from public, anon, authenticated;

-- 099 edited three more in place; the same edits, the other way round. A body it does not know
-- stops the rollback.
do $edited$
declare
  d text;
  found_at text;
begin
  d := pg_get_functiondef('public.transfer_ownership(uuid,uuid,text)'::regprocedure);
  found_at := 'private.r2_space_ordinary_limit(p_to_user)';
  if array_length(string_to_array(d, found_at), 1) <> 2 then
    raise exception 'transfer_ownership is not the body this rollback knows';
  end if;
  execute replace(d, found_at, 'private.r2_space_limit(p_to_user)');

  d := pg_get_functiondef('public.admin_update_space_tariff(uuid,text,date,integer,text,text)'::regprocedure);
  found_at := $f$  if coalesce(p_plan, previous.plan_code) = previous.plan_code and new_extra = previous.extra_seats then
    select * into plan from public.tariff_plans as p where p.code = previous.plan_code;
  else
    plan := private.checked_tariff_terms(coalesce(p_plan, previous.plan_code), new_extra);
  end if;$f$;
  if array_length(string_to_array(d, found_at), 1) <> 2 then
    raise exception 'admin_update_space_tariff is not the body this rollback knows';
  end if;
  execute replace(d, found_at,
    '  plan := private.checked_tariff_terms(coalesce(p_plan, previous.plan_code), new_extra);');

  d := pg_get_functiondef('public.admin_undo_space_tariff_event(uuid)'::regprocedure);
  foreach found_at in array array[
    $f$
         helper_seats = coalesce((event.before ->> 'helperSeats')::integer,
           least(tariff.helper_seats, (event.before ->> 'extraSeats')::integer)),
         extra_storage_gb = coalesce((event.before ->> 'extraStorageGb')::integer, tariff.extra_storage_gb),$f$,
    $f$  perform set_config('soty.billing', 'on', true);
$f$,
    $f$  perform set_config('soty.billing', 'off', true);
$f$] loop
    if array_length(string_to_array(d, found_at), 1) <> 2 then
      raise exception 'admin_undo_space_tariff_event is not the body this rollback knows';
    end if;
    d := replace(d, found_at, '');
  end loop;
  execute d;
end $edited$;

-- ---------------------------------------------------------------------------------------------
-- The functions of 099, by the names its own access block uses. No `cascade`: anything that still
-- depends on one stops the rollback.

do $functions$
declare
  fn regprocedure;
begin
  for fn in
    select p.oid::regprocedure from pg_proc as p join pg_namespace as n on n.oid = p.pronamespace
    where (n.nspname = 'private' and (p.proname like 'billing\_%'
             or p.proname in ('record_tariff_payment', 'require_billing_person', 'team_buyer_limit', 'team_buyers',
                              'team_seat_kind_assign', 'r2_space_ordinary_limit', 'has_guest_limit')))
       or (n.nspname = 'public' and p.proname in (
             'team_seats', 'set_team_seat', 'billing_open', 'billing_overview', 'billing_quote', 'billing_invoice', 'billing_cancel',
             'service_billing_create', 'service_billing_attach', 'service_billing_apply_event',
             'admin_list_billing_invoices', 'admin_retry_billing_invoice', 'admin_mark_billing_refunded',
             'admin_close_billing_attention', 'admin_list_billing_orphans', 'admin_close_billing_orphan'))
  loop
    execute format('drop function %s', fn);
  end loop;
end $functions$;

-- ---------------------------------------------------------------------------------------------
-- Columns, checks, indexes, tables.

drop index public.tariff_payments_once_idx, public.tariff_payments_billing_idx;
alter table public.tariff_payments drop column billing_payment_id;
create unique index tariff_payments_once_idx on public.tariff_payments (tariff_id, paid_on, amount_usd);

do $waiting$
begin
  if to_regclass('private.space_removals') is null then
    drop index public.space_tariffs_unbound_email_idx;
    create unique index space_tariffs_unbound_email_idx
      on public.space_tariffs (lower(owner_email::text)) where revoked_at is null and team_id is null;
  end if;
end $waiting$;

alter table public.team_members drop column seat_kind;
alter table public.team_invitations drop column seat_kind;
-- The checks of these columns leave with them.
alter table public.space_tariffs drop column helper_seats, drop column extra_storage_gb;

alter table public.space_tariffs drop constraint space_tariffs_source_check;
alter table public.space_tariffs add constraint space_tariffs_source_check
  check (source in ('manual', 'trial'));
alter table public.space_tariff_events drop constraint space_tariff_events_kind_check;
alter table public.space_tariff_events add constraint space_tariff_events_kind_check check (kind in (
  'granted', 'updated', 'extended', 'ended_today', 'ended_now', 'undone', 'member_removed',
  'invitation_revoked', 'bound', 'claimed', 'owner_deleted'
));

drop table private.billing_scheduled, private.billing_credits, private.billing_payments,
  private.billing_invoices, private.billing_journal, private.billing_cell_packs,
  private.billing_storage_points, private.billing_price_rules, private.billing_settings,
  private.billing_providers;

-- ---------------------------------------------------------------------------------------------
-- Postgres does not follow calls inside a body: a function that still names something dropped
-- would fail at its next call.

do $callers$
declare
  callers text;
begin
  select string_agg(p.oid::regprocedure::text, ', ') into callers
  from pg_proc as p join pg_namespace as n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private')
    and p.prosrc ~ '\m(private\.billing_|record_tariff_payment|require_billing_person|team_buyer_limit|team_buyers|team_seats\M|set_team_seat\M|r2_space_ordinary_limit|has_guest_limit|seat_kind|helper_seats|extra_storage_gb|billing_payment_id)';
  if callers is not null then
    raise exception 'BILLING_ROLLBACK_REFUSED: still in use by %', callers using errcode = '55000';
  end if;
end $callers$;

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations
     where version in ('20270225050000', '20270225100000', '20270225200000', '20270225300000');
  end if;
end $history$;

commit;
