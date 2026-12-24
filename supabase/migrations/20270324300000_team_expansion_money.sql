-- Team auto-expansion (specs/099-payments/team-auto-expansion.md), part 3: money.
--
-- Nothing here takes money. What a team asked for is paid as any change of a plan is (099, kind
-- `adjust`), one invoice for everything that waits; a smaller plan begins with the paid renewal
-- (099, `later`). This part tells the owner that somebody waits, counts what a renewal can do
-- without, and shows the read-only analytics role the journal.

-- Who pays. The one place to change when the owner can leave money in advance: `owner` is a payment
-- they confirm themselves every time.
create function private.expansion_pay_source(p_team uuid)
returns text
language sql
immutable
set search_path = ''
as $$ select 'owner'::text $$;

-- ---------------------------------------------------------------------------------------------
-- A letter to the owner: somebody waits. One a day for a space, whatever number waits, and never
-- twice about the same need.

alter table public.space_tariff_notices drop constraint space_tariff_notices_kind_check;
alter table public.space_tariff_notices add constraint space_tariff_notices_kind_check check (kind in (
  'warn_3d', 'warn_1d', 'grace', 'blocked', 'granted', 'renewed', 'member_nudge', 'expansion'
));

-- The last letter never went out: its reason was gone for a while, or the mail was refused.
create function private.expansion_unsent(p_team uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select n.state in ('superseded', 'failed') from public.space_tariff_notices as n
    where n.tariff_id = (private.expansion_tariff(p_team)).id and n.kind = 'expansion'
    order by n.period_end desc limit 1), false);
$$;

create function private.expansion_asks_owner(p_team uuid, p_untold boolean default false)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.expansion_pay_source(p_team) = 'owner'
    and private.expansion_active(p_team, 'limits')
    and exists (select 1 from private.expansion_live(p_team, 'asked') as n
                join public.teams as tm on tm.id = n.team_id
                -- Not about the owner's own file; an invitation is due because the person came.
                where (n.invitation_id is not null or n.actor_id is distinct from tm.owner_id)
                  and not (p_untold and n.told and not private.expansion_unsent(p_team)));
$$;

do $due$
declare
  body text := pg_get_functiondef('private.tariff_notice_still_due(public.space_tariff_notices)'::regprocedure);
  mark constant text := E'  if p_notice.kind in (''granted'', ''renewed'') then\n';
begin
  if array_length(string_to_array(body, mark), 1) <> 2 then
    raise exception 'tariff_notice_still_due is not the body this migration knows';
  end if;
  execute replace(body, mark, $new$  if p_notice.kind = 'expansion' then
    -- 20270324300000: paid, canceled or yesterday's: nothing to say any more.
    return tariff.team_id is not null and tariff.revoked_at is null
      and p_notice.period_end >= private.kyiv_today() - 1
      and private.expansion_asks_owner(tariff.team_id);
  end if;
$new$ || mark);
end $due$;

-- Whoever asks holds the space already, and a payment takes the plan first and the space after it:
-- waiting for the plan here would stop them both. A plan that is being changed gets its letter from
-- the sweep, if anybody still waits then.
create function private.expansion_tell(p_team uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  tariff uuid := (private.expansion_tariff(p_team)).id;
begin
  if tariff is null or not private.expansion_asks_owner(p_team, true) then
    return;
  end if;
  perform 1 from public.space_tariffs as t where t.id = tariff for key share skip locked;
  if found then
    insert into public.space_tariff_notices (tariff_id, kind, period_end)
    values (tariff, 'expansion', private.kyiv_today())
    on conflict (tariff_id, kind, period_end) do update
      set state = 'pending', attempts = 0, lease_until = null, updated_at = clock_timestamp()
      -- Today's was dropped, for nobody waited then: it goes now. One the mail refused three times
      -- is tried again tomorrow.
      where space_tariff_notices.state = 'superseded';
    -- One goes, or went, today already: whoever asked since is in tomorrow's, if they still wait.
    if found then
      update private.billing_expansion_needs as x set told = true
       where x.id in (select n.id from private.expansion_live(p_team, 'asked') as n) and not x.told;
    end if;
  end if;
end;
$$;

create function private.expansion_need_told()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- A letter is never a reason to refuse an invitation or a file.
  begin
    perform private.expansion_tell(new.team_id);
  exception when others then
    raise warning 'expansion_need_told %: %', new.id, sqlerrm;
  end;
  return null;
end;
$$;
create trigger billing_expansion_needs_told
  after insert or update of state, reason, due on private.billing_expansion_needs
  for each row when ((new.state = 'waiting' and new.due) or (new.state = 'refused' and new.reason = 'over_budget'))
  execute function private.expansion_need_told();

-- ---------------------------------------------------------------------------------------------
-- What time changes: seats and room that got free, what ran out, a letter not written yet.

-- A seat left, a file deleted, an invitation run out: nobody has to come for the next in line.
create function private.expansion_sweep()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  space record;
  started constant timestamptz := clock_timestamp();
  moved integer := 0;
begin
  for space in
    -- In no order on purpose: teams that wait for weeks must not keep the others out of the 200.
    select n.team_id from private.billing_expansion_needs as n
    where n.state in ('waiting', 'refused', 'ready') group by n.team_id order by random() limit 200
  loop
    -- Every team it has seen stays locked until the end, and its people wait: not for long.
    exit when clock_timestamp() > started + interval '3 seconds';
    -- It holds many teams at once, so it waits for none: a busy one has its turn in five minutes.
    perform 1 from public.teams as tm where tm.id = space.team_id for no key update skip locked;
    continue when not found;
    begin
      moved := moved + private.expansion_settle(space.team_id) + private.expansion_trim(space.team_id);
      perform private.expansion_tell(space.team_id);
    exception when query_canceled or others then
      raise warning 'expansion_sweep %: %', space.team_id, sqlerrm;
    end;
  end loop;
  return moved;
end;
$$;

do $cron$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if exists (select 1 from cron.job where jobname = 'soty-expansion') then
      perform cron.unschedule('soty-expansion');
    end if;
    perform cron.schedule('soty-expansion', '*/5 * * * *',
      $job$set statement_timeout = '30s'; select private.expansion_sweep()$job$);
  end if;
end $cron$;

-- ---------------------------------------------------------------------------------------------
-- What a renewal can do without.

-- The plan to renew: without the seats and gigabytes auto-expansion added and nobody uses. People,
-- what the budget holds and every file have to fit, also when a seat takes its gigabytes away.
-- The owner sees it, may change it, and it begins only with the paid renewal.
create function private.expansion_renewal_terms(
  p_tariff public.space_tariffs,
  out buyers integer, out helpers integer, out storage_gb integer, out before_cents integer, out after_cents integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  c record;
  held record;
  e private.billing_expansion_spaces%rowtype;
  bytes numeric;
  people integer;
  b integer;
  h integer;
  gb integer;
  cents integer;
begin
  select * into c from private.expansion_seats(p_tariff);
  buyers := c.buyers;
  helpers := c.helpers;
  storage_gb := p_tariff.extra_storage_gb;
  before_cents := private.billing_month_cents(p_tariff.plan_code, p_tariff.extra_seats, p_tariff.helper_seats, storage_gb);
  after_cents := before_cents;
  select * into e from private.billing_expansion_spaces as x where x.team_id = p_tariff.team_id;
  if not private.expansion_active(p_tariff.team_id, 'limits') or not e.shrink then
    return;
  end if;
  select count(*) filter (where n.seat_kind = 'buyer')::integer as buyers,
         (count(*) filter (where n.resource = 'seat') - count(n.member_id))::integer as people,
         (select coalesce(sum(file.bytes), 0) from (
            select greatest(0, max(f.bytes) - private.expansion_uploading(p_tariff.team_id, f.content_id)) as bytes
            from private.expansion_live(p_tariff.team_id, 'held') as f
            where f.resource = 'storage' group by f.content_id) as file) as bytes
    into held from private.expansion_live(p_tariff.team_id, 'held') as n;
  people := c.buyers_used + c.helpers_used + held.people;
  bytes := private.expansion_taken(p_tariff.team_id) + held.bytes;
  -- Only taken away, never swapped: a seat whose gigabytes are in use stays, or its packs do.
  -- Of what fits, the cheapest.
  foreach b in array array[c.buyers, greatest(c.buyers - e.auto_buyers, c.buyers_used + held.buyers)] loop
    foreach h in array array[c.helpers, greatest(c.helpers - e.auto_helpers, people - b)] loop
      gb := greatest(p_tariff.extra_storage_gb - e.auto_storage_gb, 0);
      if bytes > private.expansion_capacity(p_tariff, b, h, gb) then
        gb := gb + 10 * ceil((bytes - private.expansion_capacity(p_tariff, b, h, gb, true)) / 10000000000)::integer;
      end if;
      select private.billing_month_cents(plan.code, b - plan.base_seats + h, h, gb) into cents
      from public.tariff_plans as plan where plan.code = p_tariff.plan_code;
      if b <= c.buyers and h <= c.helpers and gb <= p_tariff.extra_storage_gb
         and b >= c.buyers_used + held.buyers and b + h >= people
         and bytes <= private.expansion_capacity(p_tariff, b, h, gb) and cents < after_cents then
        buyers := b;
        helpers := h;
        storage_gb := gb;
        after_cents := cents;
      end if;
    end loop;
  end loop;
end;
$$;

-- For the renewal on the paying screen; null when there is nothing to leave out.
create function public.team_expansion_renewal(p_team uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  tariff public.space_tariffs%rowtype;
  c record;
  terms record;
begin
  if not exists (
    select 1 from public.teams as tm
    where tm.id = p_team and tm.owner_id = auth.uid() and tm.status = 'active') then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  tariff := private.expansion_tariff(p_team);
  if tariff.id is null or private.billing_next(tariff.id) is not null then
    return null;
  end if;
  select * into terms from private.expansion_renewal_terms(tariff);
  if terms.after_cents is null or terms.after_cents >= terms.before_cents then
    return null;
  end if;
  select * into c from private.expansion_seats(tariff);
  return jsonb_build_object(
    'buyers', terms.buyers, 'helpers', terms.helpers, 'storageGb', terms.storage_gb,
    'fewerBuyers', c.buyers - terms.buyers, 'fewerHelpers', c.helpers - terms.helpers,
    'fewerStorageGb', tariff.extra_storage_gb - terms.storage_gb,
    'monthCents', terms.after_cents, 'beforeCents', terms.before_cents);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Analytics: what the engine decided, for the read-only role. No person, space, file or email.

create view public.analytics_billing_expansion with (security_invoker = false) as
  select l.id, l.need_id, l.invoice_id, l.kind, l.outcome, l.resource, l.seat_kind, l.amount,
         l.before_cents, l.after_cents, l.flow_id, l.operation_id, l.attempt_id, l.created_at
    from private.billing_expansion_log as l;

create view public.analytics_billing_expansion_now with (security_invoker = false) as
  select n.resource, n.state, n.reason, n.due, count(*) as needs,
         count(*) filter (where n.expires_at <= now()) as overdue, min(n.created_at) as oldest_at
    from private.billing_expansion_needs as n
   where n.state in ('waiting', 'refused', 'ready') group by n.resource, n.state, n.reason, n.due;

revoke all on public.analytics_billing_expansion, public.analytics_billing_expansion_now
  from public, anon, authenticated, service_role;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'wishly_analytics_ro') then
    grant select on public.analytics_billing_expansion, public.analytics_billing_expansion_now to wishly_analytics_ro;
  end if;
end $$;

do $grants$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as name from pg_proc as p
    where p.pronamespace = 'private'::regnamespace and p.proname like 'expansion\_%'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.name);
  end loop;
end $grants$;
revoke all on function public.team_expansion_renewal(uuid) from public, anon;
grant execute on function public.team_expansion_renewal(uuid) to authenticated;
