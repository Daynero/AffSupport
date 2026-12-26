-- 093 W6 follow-up: the referral share is earned in money and can leave in two ways, both by hand.
--   * USDT: everything available, once it reaches the minimum (`request_referral_payout`);
--   * Soty: any amount from $1 spent on the person's own plan, cells or storage
--     (`request_referral_spend`).
-- Nothing here moves money, switches a plan or talks to the outside: a request lands in the
-- administrator's list, the administrator does the work with the tools they already have and
-- presses «done» (or rejects it). Earlier files of the wave are not edited; `my_referrals` is
-- re-created whole.
--
-- The balance is counted, not attached to rows:
--   available = accruals not voided whose hold has passed
--             - requests in state 'requested' or 'done'          (never below 0)
-- A rejected request therefore gives its amount back by itself, and a refund after a done request
-- can only bring the balance to 0 (the debt is paid off by the next accruals).

-- ---------------------------------------------------------------------------------------------
-- Settings: 30 days of hold, a minimum payout, a switch for the USDT way.

set local lock_timeout = '950ms';

alter table public.referral_settings
  add column min_payout_usd numeric(10, 2) not null default 20,
  add column payouts_enabled boolean not null default true,
  add constraint referral_settings_min_payout_check check (min_payout_usd >= 0);
alter table public.referral_settings alter column hold_days set default 30;
update public.referral_settings set hold_days = 30;

-- Accruals recorded under the old 14-day hold wait the new 30 days (nothing was paid before).
update public.referral_accruals as a
   set confirm_after = p.paid_on + 30
  from public.tariff_payments as p
 where p.id = a.payment_id;

-- ---------------------------------------------------------------------------------------------
-- Requests

create table public.referral_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  kind text not null,
  amount_usd numeric(10, 2) not null,
  wallet text,
  network text,
  purpose text,
  user_note text,
  status text not null default 'requested',
  requested_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references auth.users(id) on delete set null,
  admin_note text,
  constraint referral_requests_kind_check check (kind in ('usdt', 'soty')),
  constraint referral_requests_amount_check check (amount_usd > 0),
  constraint referral_requests_status_check check (status in ('requested', 'done', 'rejected')),
  constraint referral_requests_shape_check check (
    (kind = 'usdt' and wallet is not null and network = 'TRC20' and purpose is null)
    or (kind = 'soty' and wallet is null and network is null and purpose in ('plan', 'cells', 'storage'))),
  constraint referral_requests_user_note_check check (user_note is null or char_length(user_note) <= 200),
  constraint referral_requests_admin_note_check check (admin_note is null or char_length(admin_note) <= 500)
);
-- One open request of each kind per person.
create unique index referral_requests_open_idx
  on public.referral_requests (user_id, kind) where status = 'requested';
create index referral_requests_user_idx on public.referral_requests (user_id, requested_at);

alter table public.referral_requests enable row level security;
alter table public.referral_requests force row level security;
revoke all on public.referral_requests from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The balance

create function private.referral_available(p_user uuid)
returns numeric
language sql
stable
security definer
set search_path = ''
as $$
  select greatest(0,
    coalesce((select sum(a.amount_usd) from public.referral_accruals as a
              where a.referrer_id = p_user and a.voided_at is null
                and private.kyiv_today() >= a.confirm_after), 0)
    - coalesce((select sum(r.amount_usd) from public.referral_requests as r
                where r.user_id = p_user and r.status in ('requested', 'done')), 0));
$$;
revoke all on function private.referral_available(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- A person asks for money (everything available, from the minimum) …

create function public.request_referral_payout(p_wallet text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  wallet text := btrim(coalesce(p_wallet, ''));
  settings public.referral_settings%rowtype;
  total numeric(10, 2);
  created public.referral_requests%rowtype;
begin
  if uid is null or not private.team_profile_active(uid) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  -- The lock the payment recorder takes for a payer, and the spend function below takes too.
  perform pg_advisory_xact_lock(hashtextextended('referral_payer:' || uid::text, 717));
  select * into settings from public.referral_settings as s where s.id;
  if not settings.payouts_enabled then
    raise exception 'PAYOUT_DISABLED' using errcode = 'P0001';
  end if;
  if wallet !~ '^T[1-9A-HJ-NP-Za-km-z]{33}$' then
    raise exception 'PAYOUT_WALLET_INVALID' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.referral_requests as r
             where r.user_id = uid and r.kind = 'usdt' and r.status = 'requested') then
    raise exception 'REFERRAL_REQUEST_OPEN' using errcode = 'P0001';
  end if;
  total := private.referral_available(uid);
  if total <= 0 or total < settings.min_payout_usd then
    raise exception 'PAYOUT_BELOW_MINIMUM' using errcode = 'P0001';
  end if;
  insert into public.referral_requests (user_id, kind, amount_usd, wallet, network)
  values (uid, 'usdt', total, wallet, 'TRC20')
  returning * into created;
  return jsonb_build_object('id', created.id, 'amountUsd', created.amount_usd,
                            'requestedAt', created.requested_at);
end;
$$;

-- … or to spend any amount from $1 inside Soty.

create function public.request_referral_spend(p_amount numeric, p_purpose text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  note text := nullif(btrim(coalesce(p_note, '')), '');
  created public.referral_requests%rowtype;
begin
  if uid is null or not private.team_profile_active(uid) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_amount is null or p_amount < 1 or p_amount > 100000 or p_amount <> round(p_amount, 2)
     or p_purpose is null or p_purpose not in ('plan', 'cells', 'storage')
     or (note is not null and char_length(note) > 200) then
    raise exception 'REFERRAL_AMOUNT_INVALID' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('referral_payer:' || uid::text, 717));
  if exists (select 1 from public.referral_requests as r
             where r.user_id = uid and r.kind = 'soty' and r.status = 'requested') then
    raise exception 'REFERRAL_REQUEST_OPEN' using errcode = 'P0001';
  end if;
  if p_amount > private.referral_available(uid) then
    raise exception 'REFERRAL_BALANCE_LOW' using errcode = 'P0001';
  end if;
  insert into public.referral_requests (user_id, kind, amount_usd, purpose, user_note)
  values (uid, 'soty', p_amount, p_purpose, note)
  returning * into created;
  return jsonb_build_object('id', created.id, 'amountUsd', created.amount_usd,
                            'requestedAt', created.requested_at);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- The cabinet (body of 20270201600000 plus the balance and the requests).

create or replace function public.my_referrals()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  today date := private.kyiv_today();
  my_code text;
  settings public.referral_settings%rowtype;
begin
  if uid is null or not private.team_profile_active(uid) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  my_code := private.issue_referral_code(uid);
  select * into settings from public.referral_settings as s where s.id;
  return jsonb_build_object(
    'code', my_code,
    'percent', settings.percent,
    'months', settings.months,
    'holdDays', settings.hold_days,
    'minPayoutUsd', settings.min_payout_usd,
    'payoutsEnabled', settings.payouts_enabled,
    'totals', jsonb_build_object(
      -- `pending` and `confirmed` are the older pair: held, and past the hold.
      'pending', coalesce((select sum(a.amount_usd) from public.referral_accruals as a
        where a.referrer_id = uid and a.voided_at is null and today < a.confirm_after), 0),
      'confirmed', coalesce((select sum(a.amount_usd) from public.referral_accruals as a
        where a.referrer_id = uid and a.voided_at is null and today >= a.confirm_after), 0),
      'accrued', coalesce((select sum(a.amount_usd) from public.referral_accruals as a
        where a.referrer_id = uid and a.voided_at is null), 0),
      'onHold', coalesce((select sum(a.amount_usd) from public.referral_accruals as a
        where a.referrer_id = uid and a.voided_at is null and today < a.confirm_after), 0),
      'available', private.referral_available(uid),
      'requested', coalesce((select sum(r.amount_usd) from public.referral_requests as r
        where r.user_id = uid and r.status = 'requested'), 0),
      'paid', coalesce((select sum(r.amount_usd) from public.referral_requests as r
        where r.user_id = uid and r.status = 'done' and r.kind = 'usdt'), 0),
      'spent', coalesce((select sum(r.amount_usd) from public.referral_requests as r
        where r.user_id = uid and r.status = 'done' and r.kind = 'soty'), 0)
    ),
    'openRequests', coalesce((
      select jsonb_agg(jsonb_build_object(
        'kind', r.kind, 'amountUsd', r.amount_usd, 'purpose', r.purpose, 'requestedAt', r.requested_at)
        order by r.requested_at)
      from public.referral_requests as r
      where r.user_id = uid and r.status = 'requested'
    ), '[]'::jsonb),
    'lastDecided', (
      select jsonb_build_object('kind', r.kind, 'status', r.status, 'amountUsd', r.amount_usd,
                                'decidedAt', r.decided_at)
      from public.referral_requests as r
      where r.user_id = uid and r.status <> 'requested'
      order by r.decided_at desc nulls last, r.requested_at desc
      limit 1
    ),
    'people', coalesce((
      select jsonb_agg(jsonb_build_object(
        'n', q.n,
        -- No name: null. The web draws «Учасник {n}» / «Member {n}» in the person's language.
        'name', case
          when q.display_name is not null and btrim(q.display_name) <> '' and q.display_name not like '%@%'
            then split_part(btrim(q.display_name), ' ', 1)
          else null end,
        'plan', q.plan,
        'since', q.since,
        'pending', q.pending,
        'confirmed', q.confirmed) order by q.n)
      from (
        select
          row_number() over (order by att.created_at, att.referred_id) as n,
          pr.display_name,
          (select t.plan_code from public.space_tariffs as t
           where t.owner_id = att.referred_id and t.revoked_at is null and t.ends_on + 3 >= today
           order by t.ends_on desc limit 1) as plan,
          att.created_at::date::text as since,
          coalesce((select sum(a.amount_usd) from public.referral_accruals as a
                    where a.referrer_id = uid and a.referred_id = att.referred_id
                      and a.voided_at is null and today < a.confirm_after), 0) as pending,
          coalesce((select sum(a.amount_usd) from public.referral_accruals as a
                    where a.referrer_id = uid and a.referred_id = att.referred_id
                      and a.voided_at is null and today >= a.confirm_after), 0) as confirmed
        from public.referral_attributions as att
        left join public.profiles as pr on pr.id = att.referred_id
        where att.referrer_id = uid
      ) as q
    ), '[]'::jsonb)
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Administrator

create function public.admin_list_referral_requests()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_tariff_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', r.id,
      'userId', r.user_id,
      'name', coalesce(nullif(btrim(pr.display_name), ''), u.email),
      'email', u.email,
      'kind', r.kind,
      'amountUsd', r.amount_usd,
      'wallet', r.wallet,
      'network', r.network,
      'purpose', r.purpose,
      'userNote', r.user_note,
      'status', r.status,
      'requestedAt', r.requested_at,
      'decidedAt', r.decided_at,
      'adminNote', r.admin_note
    ) order by (r.status = 'requested') desc, r.requested_at desc)
    from (select * from public.referral_requests order by requested_at desc limit 500) as r
    left join auth.users as u on u.id = r.user_id
    left join public.profiles as pr on pr.id = r.user_id
  ), '[]'::jsonb);
end;
$$;

create function public.admin_decide_referral_request(p_id uuid, p_decision text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := private.require_tariff_admin();
  request public.referral_requests%rowtype;
begin
  if p_id is null or p_decision is null or p_decision not in ('done', 'rejected')
     or (p_note is not null and char_length(btrim(p_note)) > 500) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select * into request from public.referral_requests as r where r.id = p_id for update;
  if request.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if request.status <> 'requested' then
    raise exception 'REFERRAL_REQUEST_CLOSED' using errcode = 'P0001';
  end if;
  -- A payment refunded while the request waited may have taken its money away: «done» is refused
  -- unless what the person has earned past the hold still covers everything already done plus
  -- this request. The administrator rejects such a request instead.
  if p_decision = 'done' and request.user_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('referral_payer:' || request.user_id::text, 717));
    if request.amount_usd > coalesce((
         select sum(a.amount_usd) from public.referral_accruals as a
         where a.referrer_id = request.user_id and a.voided_at is null
           and private.kyiv_today() >= a.confirm_after), 0)
       - coalesce((
         select sum(r.amount_usd) from public.referral_requests as r
         where r.user_id = request.user_id and r.status = 'done'), 0) then
      raise exception 'REFERRAL_BALANCE_LOW' using errcode = 'P0001';
    end if;
  end if;
  update public.referral_requests as r
     set status = p_decision, decided_at = now(), decided_by = actor,
         admin_note = nullif(btrim(p_note), '')
   where r.id = request.id;
  return jsonb_build_object('id', request.id, 'status', p_decision);
end;
$$;

revoke all on function public.request_referral_payout(text) from public, anon;
revoke all on function public.request_referral_spend(numeric, text, text) from public, anon;
revoke all on function public.my_referrals() from public, anon;
revoke all on function public.admin_list_referral_requests() from public, anon;
revoke all on function public.admin_decide_referral_request(uuid, text, text) from public, anon;
grant execute on function public.request_referral_payout(text) to authenticated;
grant execute on function public.request_referral_spend(numeric, text, text) to authenticated;
grant execute on function public.my_referrals() to authenticated;
grant execute on function public.admin_list_referral_requests() to authenticated;
grant execute on function public.admin_decide_referral_request(uuid, text, text) to authenticated;
