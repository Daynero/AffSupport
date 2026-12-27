-- 099 «Приведи друга» with money out (owner, 2026-12-24), part 4 of 4: who hears about it.
--
-- * A payout request goes to SOTY's support in Telegram with its number, sum and address, and the
--   person gets a letter (decision 13). The request itself never waits for either: with no bot it is
--   in the administrator's list all the same.
-- * Bonus cells that burn are named three times: when they are given, 14 days and 3 days before the
--   last day (decision 18). Cells already spent are not reminded of.
--
-- Rows are derived from the requests and the grants once a minute, so nothing that gives cells or
-- takes a request has to know about messages. The edge function `referral-notices` sends them.

-- It changes tables people pay through: rather fail and be run again than hold everyone up behind one lock.
set lock_timeout = '450ms';

create table private.referral_notices (
  id uuid primary key default gen_random_uuid(),
  kind text not null,
  request_id uuid references public.referral_requests(id) on delete cascade,
  bonus_id bigint references private.ai_credit_bonuses(id) on delete cascade,
  state text not null default 'pending',
  attempts integer not null default 0,
  lease_until timestamptz,
  last_error text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint referral_notices_kind_check check (
    (kind in ('request_support', 'request_letter') and request_id is not null and bonus_id is null)
    or (kind in ('cells_given', 'cells_14', 'cells_3') and bonus_id is not null and request_id is null)),
  constraint referral_notices_state_check check (state in ('pending', 'sent', 'skipped', 'failed'))
);
create unique index referral_notices_request_idx on private.referral_notices (request_id, kind) where request_id is not null;
create unique index referral_notices_bonus_idx on private.referral_notices (bonus_id, kind) where bonus_id is not null;
create index referral_notices_pending_idx on private.referral_notices (created_at) where state = 'pending';
alter table private.referral_notices enable row level security;
alter table private.referral_notices force row level security;
revoke all on table private.referral_notices from public, anon, authenticated;

create index ai_credit_bonuses_expiry_idx on private.ai_credit_bonuses (expires_on) where expires_on is not null;
create index referral_requests_payouts_idx on public.referral_requests (requested_at) where kind = 'usdt';

create function private.queue_referral_notices()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  today date := private.kyiv_today();
  asked integer;
  burning integer;
begin
  -- The fifth try took it and never answered.
  update private.referral_notices as n
     set state = 'failed', last_error = coalesce(n.last_error, 'NO_ANSWER'), updated_at = clock_timestamp()
   where n.state = 'pending' and n.attempts >= 5 and n.lease_until <= clock_timestamp();
  if not private.referral_cash_open() then
    return 0;
  end if;
  insert into private.referral_notices (kind, request_id)
  select kind.name, r.id
  from public.referral_requests as r
  cross join (values ('request_support'), ('request_letter')) as kind (name)
  where r.kind = 'usdt' and r.requested_at > now() - interval '2 days'
  on conflict do nothing;
  get diagnostics asked = row_count;
  insert into private.referral_notices (kind, bonus_id)
  select due.kind, b.id
  from private.ai_credit_bonuses as b
  cross join lateral (
    select 'cells_given' as kind where b.created_at > now() - interval '2 days'
    union all select 'cells_14' where b.expires_on - today between 4 and 14
    union all select 'cells_3' where b.expires_on - today between 0 and 3
  ) as due
  where b.expires_on >= today
    and b.amount > coalesce((select sum(u.amount) from private.ai_credit_bonus_uses as u where u.bonus_id = b.id), 0)
  on conflict do nothing;
  get diagnostics burning = row_count;
  return asked + burning;
end;
$$;

create function public.service_claim_referral_notices(p_limit integer default 20)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  notice private.referral_notices%rowtype;
  item jsonb;
  claimed jsonb := '[]'::jsonb;
begin
  for notice in
    select candidate.* from private.referral_notices as candidate
    where candidate.state = 'pending' and candidate.attempts < 5
      and (candidate.lease_until is null or candidate.lease_until <= clock_timestamp())
    order by candidate.created_at, candidate.id
    limit least(greatest(coalesce(p_limit, 20), 1), 100)
    for update skip locked
  loop
    item := null;
    if notice.request_id is not null then
      select jsonb_build_object('number', r.number, 'amountUsd', r.amount_usd, 'feeUsd', coalesce(r.fee_usd, 0),
               'userId', r.user_id, 'wallet', case when notice.kind = 'request_support' then r.wallet end)
        into item
      from public.referral_requests as r
      -- Support hears of a request that is still open; the person gets their letter anyway.
      where r.id = notice.request_id and (notice.kind = 'request_letter' or r.status = 'requested');
    else
      select jsonb_build_object('cells', case when notice.kind = 'cells_given' then b.amount else l.left_amount end,
               'expiresOn', l.expires_on::text, 'userId', b.user_id)
        into item
      from private.ai_credit_bonuses as b
      cross join lateral private.ai_bonus_lots(b.user_id) as l
      where b.id = notice.bonus_id and l.bonus_id = b.id;
    end if;
    if item is null or (notice.kind <> 'request_support' and item ->> 'userId' is null) then
      update private.referral_notices as n
         set state = 'skipped', updated_at = clock_timestamp() where n.id = notice.id;
      continue;
    end if;
    update private.referral_notices as n
       set attempts = n.attempts + 1, lease_until = clock_timestamp() + interval '5 minutes',
           updated_at = clock_timestamp()
     where n.id = notice.id;
    if notice.kind <> 'request_support' then
      item := item || (
        select jsonb_build_object('recipientEmail', lower(btrim(u.email)), 'recipientName', p.display_name,
                                  'locale', case when p.language = 'en' then 'en' else 'uk' end)
        from auth.users as u left join public.profiles as p on p.id = u.id
        where u.id = (item ->> 'userId')::uuid);
    end if;
    claimed := claimed || jsonb_build_array((item - 'userId') || jsonb_build_object('id', notice.id, 'kind', notice.kind));
  end loop;
  return claimed;
end;
$$;

-- Sent, skipped (nothing to send with, or the beta), or failed: a failure waits out its lease before
-- it is tried again, and the fifth is final.
create function public.service_finish_referral_notice(
  p_id uuid, p_sent boolean, p_error text default null, p_skipped boolean default false
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update private.referral_notices as n
     set state = case when coalesce(p_skipped, false) then 'skipped'
                      when coalesce(p_sent, false) then 'sent'
                      when n.attempts >= 5 then 'failed' else 'pending' end,
         sent_at = case when coalesce(p_sent, false) and not coalesce(p_skipped, false) then clock_timestamp() end,
         last_error = left(p_error, 200),
         updated_at = clock_timestamp()
   where n.id = p_id and n.state = 'pending';
  return found;
end;
$$;

create or replace function public.admin_list_referral_requests()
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
      'number', r.number,
      'feeUsd', r.fee_usd,
      'sentUsd', r.sent_usd,
      'txHash', r.tx_hash,
      -- How the messages about it went: 'pending', 'sent', 'skipped' (nothing to send with) or 'failed'.
      'telegram', (select n.state from private.referral_notices as n where n.request_id = r.id and n.kind = 'request_support'),
      'letter', (select n.state from private.referral_notices as n where n.request_id = r.id and n.kind = 'request_letter'),
      -- False: a refund since then took the money away. Look before the transfer, not after it.
      'covered', case when r.status = 'requested' and r.user_id is not null
                      then private.billing_bonus_balance(r.user_id) >= 0 end,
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

create function private.invoke_referral_notices()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  endpoint text;
  worker_secret text;
  request_id bigint;
begin
  perform private.queue_referral_notices();
  if not exists (
    select 1 from private.referral_notices as n
    where n.state = 'pending' and n.attempts < 5 and (n.lease_until is null or n.lease_until <= clock_timestamp())
  ) then
    return null;
  end if;
  -- The function's URL, beside catalog-sync, as the tariff letters find theirs.
  select case when secret.decrypted_secret ~ '^https?://[^[:space:]]+/catalog-sync$'
              then regexp_replace(secret.decrypted_secret, '/catalog-sync$', '/referral-notices') end into endpoint
  from vault.decrypted_secrets as secret where secret.name = 'wishly_catalog_sync_url'
  order by secret.created_at desc limit 1;
  select secret.decrypted_secret into worker_secret
  from vault.decrypted_secrets as secret where secret.name = 'wishly_catalog_sync_secret'
  order by secret.created_at desc limit 1;
  if endpoint is null or worker_secret is null or char_length(worker_secret) < 32 then
    return null;
  end if;
  select net.http_post(
    url := endpoint,
    headers := pg_catalog.jsonb_build_object('content-type', 'application/json',
      'x-catalog-sync-secret', worker_secret),
    body := '{"scheduled":true}'::jsonb, timeout_milliseconds := 60000
  ) into request_id;
  return request_id;
end;
$$;

-- What the read-only analytics role may see: where each request stands and how its messages went, and
-- the counts of codes and people. No person, address, wallet, hash or code.
create view public.analytics_referral_requests with (security_invoker = false) as
  select r.id, r.kind, r.status, r.amount_usd, r.fee_usd, r.sent_usd, r.requested_at, r.decided_at,
         (select n.state from private.referral_notices as n where n.request_id = r.id and n.kind = 'request_support') as telegram,
         (select n.state from private.referral_notices as n where n.request_id = r.id and n.kind = 'request_letter') as letter
    from public.referral_requests as r;

create view public.analytics_referral_totals with (security_invoker = false) as
  select s.cash_open,
         (select count(*) from private.referral_partners as p where p.active) as partners,
         (select count(*) from private.referral_public_codes as c) as public_codes,
         (select count(*) from private.referral_public_codes as c where not c.active) as public_codes_off,
         (select count(*) from public.promo_codes as c where c.referrer_id is not null) as student_codes,
         (select count(*) from public.promo_redemptions as r join public.promo_codes as c on c.id = r.code_id
           where c.referrer_id is not null) as student_codes_used,
         (select count(*) from public.referral_attributions as a where a.source = 'personal') as people_personal,
         (select count(*) from public.referral_attributions as a where a.source = 'partner') as people_partner,
         (select count(*) from public.referral_attributions as a where a.source = 'student') as people_student,
         (select coalesce(sum(a.amount_usd), 0) from public.referral_accruals as a where a.voided_at is null) as accrued_usd,
         (select count(*) from private.referral_notices as n
           where n.state = 'pending' and n.created_at < now() - interval '15 minutes') as notices_late,
         (select count(*) from private.referral_notices as n where n.state = 'failed') as notices_failed
    from public.referral_settings as s where s.id;

revoke all on public.analytics_referral_requests, public.analytics_referral_totals
  from public, anon, authenticated, service_role;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'wishly_analytics_ro') then
    grant select on public.analytics_referral_requests, public.analytics_referral_totals to wishly_analytics_ro;
  end if;
end $$;

revoke all on function private.queue_referral_notices() from public, anon, authenticated;
revoke all on function private.invoke_referral_notices() from public, anon, authenticated;
revoke all on function public.service_claim_referral_notices(integer) from public, anon, authenticated;
revoke all on function public.service_finish_referral_notice(uuid, boolean, text, boolean) from public, anon, authenticated;
grant execute on function public.service_claim_referral_notices(integer) to service_role;
grant execute on function public.service_finish_referral_notice(uuid, boolean, text, boolean) to service_role;

select cron.unschedule(job.jobid) from cron.job as job where job.jobname = 'soty-referral-notices';
select cron.schedule('soty-referral-notices', '* * * * *', $cron$select private.invoke_referral_notices()$cron$);

reset lock_timeout;
