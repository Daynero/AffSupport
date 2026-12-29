-- The «Team» plan tried out without money (specs/101-team-tariff-trial).
--
-- A Soty administrator puts one person on the trial. For that person alone the payment screens are
-- open and every invoice goes to the stand-in provider: the choice, the invoice, the event, the
-- grant and the refund are the real ones, and no money moves. For everybody else nothing opens, and
-- `billing_is_open()` and the providers' own switches stay as they are.
--
-- * An invoice of the trial is marked for good. It writes no `tariff_payments`, binds nobody to a
--   friend, gives no reward, sells no cells and sends no letter.
-- * The plan as it was before the first «payment» is kept. When the trial ends, by the switch or for
--   one person, it comes back with the days it had left then.
-- * A plan bought on the trial by a Soty administrator has the seats it was bought with. Other spaces
--   of that administrator have none to count, as before.
--
-- Forward-only: no row that is there is rewritten.
-- Reverse: supabase/rollback/20270423100000_team_tariff_trial.sql.

set local lock_timeout = '250ms';

do $locks$
begin
  for attempt in 1..200 loop
    begin
      lock table private.billing_settings, private.billing_invoices in access exclusive mode nowait;
      return;
    exception when lock_not_available then
      perform pg_sleep(0.05);
    end;
  end loop;
  raise lock_not_available using message = 'canceling statement due to lock timeout';
end
$locks$;
set local transaction_timeout = '5s';

alter table private.billing_settings
  -- The one switch of the trial. Off: everybody on it is off it.
  add column trial_enabled boolean not null default false,
  -- The person tries things out: more invoices a day than a buyer ever makes.
  add column trial_invoices_per_day integer not null default 200,
  add constraint billing_settings_trial_per_day_check check (trial_invoices_per_day between 1 and 1000);

-- Kept by the way back: without the mark an invoice of the trial would read as a sale.
alter table private.billing_invoices add column if not exists trial boolean not null default false;
create index billing_invoices_trial_idx on private.billing_invoices (user_id) where trial;

create table private.billing_trials (
  user_id uuid primary key references auth.users(id) on delete cascade,
  added_by uuid references auth.users(id) on delete set null,
  added_at timestamptz not null default now(),
  -- The plan the trial stands on, from its first «payment»; the day of it, and what the plan was.
  -- No `was_plan`: there was no plan before.
  tariff_id uuid references public.space_tariffs(id) on delete set null,
  started_on date,
  was_plan text,
  was_extra_seats integer,
  was_helper_seats integer,
  was_extra_storage_gb integer,
  was_ends_on date,
  was_source text,
  constraint billing_trials_started_check check (tariff_id is null or started_on is not null),
  constraint billing_trials_was_check check (
    num_nulls(was_plan, was_extra_seats, was_helper_seats, was_extra_storage_gb, was_ends_on, was_source) in (0, 6))
);
create unique index billing_trials_tariff_idx on private.billing_trials (tariff_id) where tariff_id is not null;
alter table private.billing_trials enable row level security;
revoke all on private.billing_trials from public, anon, authenticated, service_role;

create function private.billing_trial_mark_stays() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  raise exception 'TRIAL_MARK_STAYS' using errcode = '23514';
end;
$$;
create trigger billing_trial_mark_stays before update of trial on private.billing_invoices
  for each row when (new.trial is distinct from old.trial)
  execute function private.billing_trial_mark_stays();

-- ---------------------------------------------------------------------------------------------
-- Who is on the trial

create function private.billing_on_trial(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.billing_trials as t where t.user_id = p_user)
    and coalesce((select s.trial_enabled from private.billing_settings as s where s.id), false);
$$;

create function private.billing_open_to(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.billing_is_open() or private.billing_on_trial(p_user);
$$;

-- An invoice the stand-in may speak of while its own switch is off.
create function private.trial_invoice_open(p_invoice uuid, p_provider text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.billing_invoices as i
    where i.id = p_invoice and i.provider = p_provider and i.trial and private.billing_on_trial(i.user_id));
$$;

-- The space whose plan was bought on the trial, while that plan runs.
create function private.trial_space(p_team uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.billing_trials as t
    join public.space_tariffs as plan on plan.id = t.tariff_id
    where plan.team_id = p_team and plan.revoked_at is null
      and private.tariff_now() < private.kyiv_day_end(plan.ends_on + 3)
      and private.billing_on_trial(t.user_id));
$$;

-- The first «payment» keeps the plan as it was. One plan for one trial.
create function private.trial_keep(p_user uuid, p_tariff uuid, p_before public.space_tariffs) returns void
language plpgsql security definer set search_path = '' as $$
declare
  kept private.billing_trials%rowtype;
begin
  select * into kept from private.billing_trials as t where t.user_id = p_user for update;
  if kept.user_id is null then
    raise exception 'TRIAL_OVER' using errcode = 'P0001';
  end if;
  if kept.tariff_id = p_tariff then
    return;
  end if;
  if exists (select 1 from public.space_tariffs as t where t.id = kept.tariff_id and t.revoked_at is null) then
    raise exception 'SPACE_LIMIT' using errcode = 'P0001';
  end if;
  update private.billing_trials as t
     set tariff_id = p_tariff, started_on = private.kyiv_today(),
         was_plan = p_before.plan_code, was_extra_seats = p_before.extra_seats,
         was_helper_seats = p_before.helper_seats, was_extra_storage_gb = p_before.extra_storage_gb,
         was_ends_on = p_before.ends_on, was_source = p_before.source
   where t.user_id = p_user;
end;
$$;

-- The plan goes back to what it was before the first «payment», with the days it had left on that day. All
-- of them: it served nobody meanwhile, nor after the plan of the trial was over. None before: it is closed.
create function private.trial_back(p_kept private.billing_trials, p_was_allowed boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
  today date := private.kyiv_today();
  previous public.space_tariffs%rowtype;
  tariff public.space_tariffs%rowtype;
begin
  select * into previous from public.space_tariffs as t where t.id = p_kept.tariff_id for update;
  if previous.id is null or previous.revoked_at is not null then
    return;
  end if;
  delete from private.billing_scheduled as s where s.tariff_id = previous.id;
  perform set_config('soty.billing', 'on', true);
  if p_kept.was_plan is null then
    update public.space_tariffs as t set revoked_at = clock_timestamp(), updated_at = clock_timestamp()
     where t.id = previous.id returning * into tariff;
  else
    update public.space_tariffs as t
       set plan_code = p_kept.was_plan, extra_seats = p_kept.was_extra_seats, helper_seats = p_kept.was_helper_seats,
           extra_storage_gb = p_kept.was_extra_storage_gb, source = p_kept.was_source,
           ends_on = p_kept.was_ends_on + (today - p_kept.started_on), updated_at = clock_timestamp()
     where t.id = previous.id returning * into tariff;
  end if;
  perform set_config('soty.billing', 'off', true);
  insert into public.space_tariff_events (tariff_id, team_id, actor_id, kind, before, after)
  values (tariff.id, tariff.team_id, auth.uid(), 'switched',
          private.space_tariff_snapshot(previous),
          private.space_tariff_snapshot(tariff)
            || jsonb_build_object('stoodFrom', p_kept.started_on, 'stoodDays', today - p_kept.started_on));
  perform private.billing_fit_seats(tariff.team_id);
  perform private.after_space_tariff_change(tariff.team_id, p_was_allowed);
end;
$$;

-- «Money» given back for all that holds the plan: the plan of before goes on from this day, and the next
-- «payment» begins anew. False: another invoice of the trial holds it still, or there was no plan before,
-- and the way of every refund is right.
create function private.trial_refunded(p_invoice uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  today date := private.kyiv_today();
  inv private.billing_invoices%rowtype;
  kept private.billing_trials%rowtype;
  was_allowed boolean;
begin
  select * into inv from private.billing_invoices as i where i.id = p_invoice;
  select * into kept from private.billing_trials as t where t.user_id = inv.user_id for update;
  if kept.tariff_id is distinct from inv.tariff_id then
    -- The plan of before is back already: this invoice holds nothing.
    return true;
  end if;
  if inv.kind <> 'plan' or kept.was_plan is null or exists (
    select 1 from private.billing_invoices as o
    where o.tariff_id = inv.tariff_id and o.trial and o.kind = 'plan' and o.id <> inv.id and o.given_at is not null
      and (o.period_to > today or exists (
        select 1 from private.billing_credits as c
        where c.from_invoice = o.id and c.to_invoice = inv.id and c.closed_at is null))
  ) then
    return false;
  end if;
  was_allowed := private.team_workspace_allowed((select t.team_id from public.space_tariffs as t where t.id = inv.tariff_id));
  update private.billing_trials as t
     set tariff_id = null, started_on = null, was_plan = null, was_extra_seats = null, was_helper_seats = null,
         was_extra_storage_gb = null, was_ends_on = null, was_source = null
   where t.user_id = kept.user_id;
  update private.billing_invoices as i
     set period_from = least(i.period_from, today), period_to = least(i.period_to, today)
   where i.tariff_id = inv.tariff_id and i.trial and i.period_to > today;
  perform private.trial_back(kept, was_allowed);
  return true;
end;
$$;

-- The end of the trial for one person. `p_forget` takes the person off the list too.
create function private.trial_end(p_user uuid, p_forget boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
  today date := private.kyiv_today();
  kept private.billing_trials%rowtype;
  previous public.space_tariffs%rowtype;
  was_allowed boolean;
begin
  perform private.billing_lock_person(p_user);
  select * into kept from private.billing_trials as t where t.user_id = p_user for update;
  if kept.user_id is null then
    return;
  end if;
  select * into previous from public.space_tariffs as t where t.id = kept.tariff_id for update;
  if previous.team_id is not null then
    perform 1 from public.teams as tm where tm.id = previous.team_id for update;
    was_allowed := private.team_workspace_allowed(previous.team_id);
  end if;

  if p_forget then
    delete from private.billing_trials as t where t.user_id = p_user;
  else
    update private.billing_trials as t
       set tariff_id = null, started_on = null, was_plan = null, was_extra_seats = null, was_helper_seats = null,
           was_extra_storage_gb = null, was_ends_on = null, was_source = null
     where t.user_id = p_user;
  end if;
  update private.billing_invoices as i
     set status = case when i.status in ('open', 'processing', 'review') then 'canceled' else i.status end,
         attention = null, updated_at = clock_timestamp()
   where i.user_id = p_user and i.trial
     and (i.status in ('open', 'processing', 'review') or i.attention is not null);
  update private.billing_invoices as i
     set period_from = least(i.period_from, today), period_to = least(i.period_to, today)
   where i.user_id = p_user and i.trial and i.period_to > today;
  perform private.trial_back(kept, was_allowed);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- The administrator's side

create function public.admin_billing_trials() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_tariff_admin();
  return jsonb_build_object(
    'enabled', coalesce((select s.trial_enabled from private.billing_settings as s where s.id), false),
    'people', coalesce((
      select jsonb_agg(jsonb_build_object(
        'userId', t.user_id, 'email', (select u.email from auth.users as u where u.id = t.user_id),
        'addedAt', to_jsonb(t.added_at), 'startedOn', t.started_on::text,
        'teamId', plan.team_id, 'spaceName', tm.name, 'planCode', plan.plan_code, 'endsOn', plan.ends_on::text)
        order by t.added_at, t.user_id)
      from private.billing_trials as t
      left join public.space_tariffs as plan on plan.id = t.tariff_id
      left join public.teams as tm on tm.id = plan.team_id), '[]'::jsonb));
end;
$$;

create function public.admin_set_billing_trial(p_enabled boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  person uuid;
begin
  perform private.require_tariff_admin();
  if p_enabled is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  update private.billing_settings as s set trial_enabled = p_enabled where s.id;
  if not p_enabled then
    for person in select t.user_id from private.billing_trials as t order by t.user_id loop
      perform private.trial_end(person, false);
    end loop;
  end if;
  return public.admin_billing_trials();
end;
$$;

create function public.admin_set_billing_trial_person(p_user uuid, p_on boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := private.require_tariff_admin();
begin
  if p_on is null or not private.team_profile_active(p_user) or private.team_confirmed_email(p_user) is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if not p_on then
    perform private.trial_end(p_user, true);
    return public.admin_billing_trials();
  end if;
  perform private.billing_lock_person(p_user);
  -- Real money and the trial do not share a plan.
  if exists (
    select 1 from private.billing_invoices as i
    where i.user_id = p_user and not i.trial
      and (i.status in ('open', 'processing', 'review')
        or (i.given_at is not null and i.period_to > private.kyiv_today()))
  ) then
    raise exception 'TRIAL_HAS_PAID' using errcode = 'P0001';
  end if;
  insert into private.billing_trials (user_id, added_by) values (p_user, actor) on conflict (user_id) do nothing;
  return public.admin_billing_trials();
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- The person's side

-- What the edge function signs an event of: only the person's own invoice of a running trial.
create function public.service_billing_trial_invoice(p_user uuid, p_invoice uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  inv private.billing_invoices%rowtype;
begin
  select * into inv from private.billing_invoices as i where i.id = p_invoice and i.user_id = p_user and i.trial;
  if inv.id is null or not private.billing_on_trial(p_user) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  return jsonb_build_object('provider', inv.provider, 'dueCents', inv.amount_cents - inv.bonus_cents,
    'status', inv.status,
    'paymentId', (select p.external_id from private.billing_payments as p
                  where p.invoice_id = inv.id order by p.created_at desc limit 1));
end;
$$;

-- Whether nobody else's space lives on this person's plan. The pool of spaces answers it (20270423110000).
create function private.trial_alone(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select true;
$$;

-- As if days had gone by: the last days, the days off the plan and what follows them are seen today
-- and not in a month. Only while the plan holds nobody else.
create function public.billing_trial_rewind(p_days integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := private.require_billing_person();
  today date := private.kyiv_today();
  kept private.billing_trials%rowtype;
  previous public.space_tariffs%rowtype;
  tariff public.space_tariffs%rowtype;
  was_allowed boolean;
begin
  if p_days is null or p_days not in (1, 7) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.billing_lock_person(uid);
  if not private.billing_on_trial(uid) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  select * into kept from private.billing_trials as t where t.user_id = uid for update;
  select * into previous from public.space_tariffs as t where t.id = kept.tariff_id for update;
  if previous.id is null or previous.revoked_at is not null or previous.ends_on + 3 < today then
    raise exception 'NO_ACTIVE_PLAN' using errcode = 'P0001';
  end if;
  if previous.team_id is not null then
    perform 1 from public.teams as tm where tm.id = previous.team_id for update;
  end if;
  if not private.trial_alone(uid) then
    raise exception 'CREW_NOT_ALONE' using errcode = 'P0001';
  end if;
  was_allowed := private.team_workspace_allowed(previous.team_id);
  update private.billing_invoices as i set period_from = i.period_from - p_days, period_to = i.period_to - p_days
   where i.tariff_id = previous.id and i.trial and i.period_to > today;
  update private.billing_scheduled as s set current_ends_on = s.current_ends_on - p_days
   where s.tariff_id = previous.id;
  perform set_config('soty.billing', 'on', true);
  update public.space_tariffs as t set ends_on = t.ends_on - p_days, updated_at = clock_timestamp()
   where t.id = previous.id returning * into tariff;
  perform set_config('soty.billing', 'off', true);
  insert into public.space_tariff_events (tariff_id, team_id, actor_id, kind, before, after)
  values (tariff.id, tariff.team_id, uid, 'switched',
          private.space_tariff_snapshot(previous),
          private.space_tariff_snapshot(tariff) || jsonb_build_object('trial', true, 'rewound', p_days));
  -- A cheaper plan that waited for the last day comes now, not at the next run of the job.
  perform private.billing_switch_tariff(tariff.id);
  perform private.after_space_tariff_change(tariff.team_id, was_allowed);
  return public.billing_overview();
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- The payment code asks who it is

create or replace function pg_temp.trial_edit(p_function regprocedure, p_old text, p_new text, p_times integer default 1)
returns void language plpgsql as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  if (length(body) - length(replace(body, p_old, ''))) <> length(p_old) * p_times then
    raise exception 'TEAM_TARIFF_PATCH_MISSING: % in %', left(p_old, 80), p_function;
  end if;
  execute replace(body, p_old, p_new);
end;
$$;

do $asks$
declare
  create_fn constant regprocedure := 'public.service_billing_create(uuid,uuid,integer,uuid,text,text,integer,integer,integer,text,integer,boolean,text,text,integer,text)';
  event_fn constant regprocedure := 'public.service_billing_apply_event(text,text,text,uuid,text,integer,text,timestamptz,text)';
  quote_fn constant regprocedure := 'public.billing_quote(uuid,text,text,integer,integer,integer,text,integer)';
  terms_fn constant regprocedure := 'private.billing_terms(uuid,uuid,text,text,integer,integer,integer,text,integer)';
begin
  -- It keeps no file in use. Without this line the search for files of finished tasks stops for the whole
  -- database (private.task_cleanup_coverage_verified).
  perform pg_temp.trial_edit('private.task_cleanup_exempt_tables()',
    '    (''private'', ''ai_credit_boosts'', ''id,user_id,reason'', ''money and allowances''),
',
    '    (''private'', ''ai_credit_boosts'', ''id,user_id,reason'', ''money and allowances''),
    (''private'', ''billing_trials'', ''user_id,added_by,tariff_id,was_plan,was_source'', ''money and allowances''),
');
  -- The screens. Nobody off the trial is answered anything new.
  perform pg_temp.trial_edit('public.billing_open()',
    'case when private.billing_is_open()', 'case when private.billing_open_to(auth.uid())');
  perform pg_temp.trial_edit('public.billing_open()',
    'from public.referral_settings as s where s.id), false))',
    'from public.referral_settings as s where s.id), false) and not private.billing_on_trial(auth.uid()))
      || case when private.billing_on_trial(auth.uid()) then jsonb_build_object(''trial'', true) else ''{}''::jsonb end');
  perform pg_temp.trial_edit('public.billing_overview()',
    'if not private.billing_is_open() then', 'if not private.billing_open_to(uid) then');
  perform pg_temp.trial_edit('public.billing_overview()',
    'from private.billing_providers as p where p.enabled),',
    'from private.billing_providers as p
      where case when private.billing_on_trial(uid) then p.sandbox else p.enabled end),');
  perform pg_temp.trial_edit('public.billing_overview()',
    '''bonusCents'', greatest(0, private.billing_bonus_balance(uid)),',
    '''bonusCents'', case when private.billing_on_trial(uid) then 0
      else greatest(0, private.billing_bonus_balance(uid)) end,');
  perform pg_temp.trial_edit('public.billing_overview()',
    'order by x.created_at desc limit 24) as i), ''[]''::jsonb));',
    'order by x.created_at desc limit 24) as i), ''[]''::jsonb))
    || case when private.billing_on_trial(uid) then jsonb_build_object(''trial'', true) else ''{}''::jsonb end;');
  perform pg_temp.trial_edit(quote_fn,
    'if not private.billing_is_open() then', 'if not private.billing_open_to(uid) then');
  perform pg_temp.trial_edit(quote_fn, '''bonusCents'', private.billing_bonus_free(uid),',
    '''bonusCents'', case when private.billing_on_trial(uid) then 0 else private.billing_bonus_free(uid) end,');
  perform pg_temp.trial_edit('private.billing_invoice_json(private.billing_invoices)',
    '''refundedAt'', to_jsonb(p_invoice.refunded_at)
  );',
    '''refundedAt'', to_jsonb(p_invoice.refunded_at)
  ) || case when p_invoice.trial then jsonb_build_object(''trial'', true) else ''{}''::jsonb end;');
  perform pg_temp.trial_edit('public.admin_list_billing_invoices(boolean)',
    'or x.attention is not null', 'or (x.attention is not null and not x.trial)');

  -- The terms: a trial is one plan, and cells are real ones that cost real money.
  perform pg_temp.trial_edit(terms_fn, '  yearly boolean;
begin', '  yearly boolean;
  on_trial boolean := private.billing_on_trial(p_user);
begin');
  perform pg_temp.trial_edit(terms_fn, '  tariff_id := tariff.id;
', '  tariff_id := tariff.id;
  if on_trial and exists (
    select 1 from private.billing_trials as kept join public.space_tariffs as held on held.id = kept.tariff_id
    where kept.user_id = p_user and held.revoked_at is null and held.id is distinct from tariff.id
  ) then
    reason := ''SPACE_LIMIT'';
    return;
  end if;
');
  perform pg_temp.trial_edit(terms_fn, 'if p_kind = ''cells'' then', 'if p_kind = ''cells'' and not on_trial then');
  perform pg_temp.trial_edit(terms_fn, 'where i.tariff_id = tariff.id and i.kind = ''plan'' and i.status = ''paid''',
    'where i.tariff_id = tariff.id and i.kind = ''plan'' and i.status = ''paid'' and i.trial = on_trial');

  -- What is left of the plan before: money for money, the trial for the trial.
  perform pg_temp.trial_edit('private.billing_unused(uuid)', '  src record;
begin', '  src record;
  on_trial boolean;
begin');
  perform pg_temp.trial_edit('private.billing_unused(uuid)', 'from public.space_tariffs as t where t.id = p_tariff;',
    'from public.space_tariffs as t where t.id = p_tariff;
  on_trial := private.billing_on_trial(tariff.owner_id);');
  perform pg_temp.trial_edit('private.billing_unused(uuid)', 'and i.period_to > today', 'and i.period_to > today and i.trial = on_trial');
  perform pg_temp.trial_edit('private.billing_unused(uuid)', 'where p.tariff_id = p_tariff and p.billing_payment_id is null',
    'where not on_trial and p.tariff_id = p_tariff and p.billing_payment_id is null');

  -- The invoice.
  perform pg_temp.trial_edit(create_fn, '  refused jsonb;
begin', '  refused jsonb;
  on_trial boolean;
begin');
  perform pg_temp.trial_edit(create_fn,
    'if not settings.enabled or not exists (select 1 from private.billing_providers as p where p.enabled) then',
    'if not private.billing_open_to(p_user) then');
  -- Asked again under the person''s lock: the trial may have ended meanwhile.
  perform pg_temp.trial_edit(create_fn,
    'select * into provider from private.billing_providers as p where p.kind = p_method and p.enabled;',
    'on_trial := private.billing_on_trial(p_user);
  if on_trial then
    p_use_bonus := false;
  end if;
  select * into provider from private.billing_providers as p
  where p.kind = p_method and case when on_trial then p.sandbox else p.enabled and settings.enabled end;');
  perform pg_temp.trial_edit(create_fn, '>= settings.invoices_per_day then',
    '>= (case when on_trial then settings.trial_invoices_per_day else settings.invoices_per_day end) then');
  perform pg_temp.trial_edit(create_fn, 'case when p_kind is distinct from ''plan''',
    'case when on_trial or p_kind is distinct from ''plan''');
  perform pg_temp.trial_edit(create_fn, 'provider, expires_at, referral_code
  ) values (', 'provider, expires_at, referral_code, trial
  ) values (');
  perform pg_temp.trial_edit(create_fn, 'now() + make_interval(mins => settings.invoice_minutes), referral
',
    'now() + make_interval(mins => settings.invoice_minutes), referral, on_trial
');

  -- The event. The stand-in speaks only of a trial while its own switch is off.
  perform pg_temp.trial_edit(event_fn, '(provider.sandbox and not provider.enabled)',
    '(provider.sandbox and not provider.enabled
       and not private.trial_invoice_open(p_invoice, p_provider))');

  -- The grant and the refund.
  perform pg_temp.trial_edit('private.billing_settle(uuid)', 'where i.id = p_invoice for update;',
    'where i.id = p_invoice for update;
  if inv.trial and not private.billing_on_trial(inv.user_id) then
    return ''trial_over'';
  end if;');
  perform pg_temp.trial_edit('private.billing_settle(uuid)', 'perform private.referral_lay_parts(inv.user_id);',
    'if not inv.trial then perform private.referral_lay_parts(inv.user_id); end if;', 3);
  perform pg_temp.trial_edit('private.billing_settle(uuid)', 'perform private.referral_bind_paid(inv.id);',
    'if not inv.trial then perform private.referral_bind_paid(inv.id); end if;');
  perform pg_temp.trial_edit('private.billing_settle(uuid)', 'if inv.user_id is not null and private.plan_paid_since(inv.user_id) is null then',
    'if not inv.trial and inv.user_id is not null and private.plan_paid_since(inv.user_id) is null then');
  -- No payment is written down for it: income, a friend''s share and the welcome all grow from those rows.
  perform pg_temp.trial_edit('private.billing_settle(uuid)', 'exit when part <= 0;', 'exit when part <= 0 or inv.trial;');
  perform pg_temp.trial_edit('private.billing_fulfil(uuid)', '  perform set_config(''soty.billing'', ''off'', true);
',
    '  perform set_config(''soty.billing'', ''off'', true);
  if inv.trial then
    perform private.trial_keep(inv.user_id, tariff.id, previous);
  end if;
');
  perform pg_temp.trial_edit('private.billing_fulfil(uuid)', '|| jsonb_build_object(''invoiceId'', inv.id));',
    '|| jsonb_build_object(''invoiceId'', inv.id)
            || case when inv.trial then jsonb_build_object(''trial'', true) else ''{}''::jsonb end);');
  perform pg_temp.trial_edit('private.billing_fulfil(uuid)', 'if change.starts <> ''later'' then',
    'if change.starts <> ''later'' and not inv.trial then');
  perform pg_temp.trial_edit('private.billing_take_back(uuid)', '|| jsonb_build_object(''invoiceId'', inv.id));',
    '|| jsonb_build_object(''invoiceId'', inv.id)
            || case when inv.trial then jsonb_build_object(''trial'', true) else ''{}''::jsonb end);');
  perform pg_temp.trial_edit('private.billing_take_back(uuid)', '  if inv.kind = ''adjust'' and not exists (
    select 1 from private.billing_credits', '  if inv.trial and private.trial_refunded(inv.id) then
    return null;
  end if;

  if inv.kind = ''adjust'' and not exists (
    select 1 from private.billing_credits');
  -- The days of the plan of before stand: the first «payment» loses none.
  perform pg_temp.trial_edit('private.billing_change(uuid,text,integer,integer,integer)',
    '  lost_days := greatest(0, tariff.ends_on - today - credit_days);',
    '  lost_days := case when private.billing_on_trial(tariff.owner_id)
      and not exists (select 1 from private.billing_trials as kept where kept.tariff_id = tariff.id) then 0
    else greatest(0, tariff.ends_on - today - credit_days) end;');
  -- Its days would go with the trial: the code stays unspent.
  perform pg_temp.trial_edit('public.redeem_promo_code(text)',
    '    -- A plan outside the four known ones is never replaced by a code.
', '    if exists (select 1 from private.billing_trials as kept where kept.tariff_id = existing.id) then
      return private.promo_reject(uid, ''PROMO_HAS_PLAN'');
    end if;
    -- A plan outside the four known ones is never replaced by a code.
');
  perform pg_temp.trial_edit('private.billing_switch_tariff(uuid)',
    'private.space_tariff_snapshot(previous), private.space_tariff_snapshot(tariff));',
    'private.space_tariff_snapshot(previous), private.space_tariff_snapshot(tariff)
            || case when exists (select 1 from private.billing_trials as kept where kept.tariff_id = tariff.id)
                 then jsonb_build_object(''trial'', true) else ''{}''::jsonb end);');
  perform pg_temp.trial_edit('private.billing_switch_tariff(uuid)',
    'perform private.queue_space_tariff_letter(tariff.id, ''renewed'');',
    'if not exists (select 1 from private.billing_trials as kept where kept.tariff_id = tariff.id) then
    perform private.queue_space_tariff_letter(tariff.id, ''renewed'');
  end if;');
  perform pg_temp.trial_edit('private.queue_tariff_notices(timestamptz)', 'where candidate.team_id is not null
',
    'where candidate.team_id is not null
      and not exists (select 1 from private.billing_trials as kept where kept.tariff_id = candidate.id)
');

  -- The pool of a team is there for whoever may pay for it.
  perform pg_temp.trial_edit('private.pool_plan(uuid)', 'select tariff.id, plan.code,', 'select tariff.id, plan.code, team.owner_id,');
  perform pg_temp.trial_edit('private.pool_plan(uuid)', 'and private.billing_is_open()', 'and private.billing_open_to(live.owner_id)');
  perform pg_temp.trial_edit('private.team_pool_diagnosis(uuid)', 'private.billing_is_open()',
    'private.billing_open_to((select tm.owner_id from public.teams as tm where tm.id = p_team))');

  -- An administrator's plan bought on the trial has its own seats and its own last day.
  perform pg_temp.trial_edit('private.team_seat_limit(uuid)', 'where team.id = p_team
', 'where team.id = p_team and not private.trial_space(p_team)
');
  perform pg_temp.trial_edit('private.team_buyer_limit(uuid)', 'where team.id = p_team)', 'where team.id = p_team and not private.trial_space(p_team))');
  perform pg_temp.trial_edit('private.space_tariff_state(uuid,timestamptz)', 'where owner_admin.user_id = owner) then',
    'where owner_admin.user_id = owner)
     and not private.trial_space(p_team) then');

  -- What was paid for which days: the trial between them is not a deal, and the days after it moved.
  perform pg_temp.trial_edit('private.tariff_payment_days(uuid,date,boolean)', 'e.undone_at is null and not (e.after ? ''promo'')',
    'e.undone_at is null and not (e.after ? ''promo'') and not (e.after ?| array[''trial'', ''stoodDays''])');
  perform pg_temp.trial_edit('private.tariff_payment_left(uuid)', '           e.kind, e.after ? ''promo'' as promo,',
    '           e.kind, (e.after ->> ''stoodDays'')::integer as stood_days, (e.after ->> ''stoodFrom'')::date as stood_from,
           e.after ? ''promo'' as promo,');
  perform pg_temp.trial_edit('private.tariff_payment_left(uuid)', 'e.undone_at is null and e.after ? ''endsOn''',
    'e.undone_at is null and e.after ? ''endsOn'' and not (e.after ? ''trial'')');
  perform pg_temp.trial_edit('private.tariff_payment_left(uuid)', 'row_number() over (order by p.created_at, p.id), null, null,',
    'row_number() over (order by p.created_at, p.id), null, null, null, null,');
  perform pg_temp.trial_edit('private.tariff_payment_left(uuid)', '    -- Approving a Google account leaves its event without `before`: the event ahead of it knows the day.
    first_day :=', '    if step.stood_days is not null then
      -- The plan stood still: the paid days that were ahead of it are ahead of it again.
      select array_agg(case when d >= step.stood_from then d + step.stood_days else d end order by i)
      into fell from unnest(fell) with ordinality as x(d, i);
      fell := coalesce(fell, ''{}'');
      had := step.until;
      continue;
    end if;

    -- Approving a Google account leaves its event without `before`: the event ahead of it knows the day.
    first_day :=');
end
$asks$;

do $grants$
declare
  fn regprocedure;
begin
  foreach fn in array array[
    'private.billing_trial_mark_stays()', 'private.billing_on_trial(uuid)', 'private.billing_open_to(uuid)',
    'private.trial_invoice_open(uuid,text)', 'private.trial_space(uuid)', 'private.trial_alone(uuid)',
    'private.trial_keep(uuid,uuid,public.space_tariffs)', 'private.trial_end(uuid,boolean)',
    'private.trial_back(private.billing_trials,boolean)', 'private.trial_refunded(uuid)',
    'public.admin_billing_trials()', 'public.admin_set_billing_trial(boolean)',
    'public.admin_set_billing_trial_person(uuid,boolean)', 'public.service_billing_trial_invoice(uuid,uuid)',
    'public.billing_trial_rewind(integer)']::regprocedure[]
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', fn);
  end loop;
end
$grants$;
grant execute on function public.admin_billing_trials() to authenticated;
grant execute on function public.admin_set_billing_trial(boolean) to authenticated;
grant execute on function public.admin_set_billing_trial_person(uuid, boolean) to authenticated;
grant execute on function public.billing_trial_rewind(integer) to authenticated;
grant execute on function public.service_billing_trial_invoice(uuid, uuid) to service_role;
