-- Team auto-expansion (specs/099-payments/team-auto-expansion.md), part 4: what the owner's screen
-- needs of the server. Still behind `billing_settings.expansion_enabled`.
--
-- 1. The owner's sum has no ceiling a person can reach: the price of storage and the number of
--    buyers go on past what one plan was allowed before.
-- 2. The limit of a buyer holds, and who takes how much is shown, whether or not the team may grow.
-- 3. A new limit takes back the requests that no longer fit it, and lets through those that do.
-- 4. What a file stopped by a limit would cost is said before the limit is raised.
-- 5. A limit of nothing stops the uploads of a buyer.
-- 6. A renewal offers to leave out every empty seat, whoever bought it.
-- 7. A file that was paid for comes in: past the limit of its buyer, also one set while the invoice
--    was open, and from another computer.

-- ---------------------------------------------------------------------------------------------
-- 1. No ceiling.

alter table private.billing_storage_points drop constraint billing_storage_points_gb_check;
alter table private.billing_storage_points add constraint billing_storage_points_gb_check
  check (gb between 10 and 2000000 and gb % 10 = 0);
alter table public.space_tariffs drop constraint space_tariffs_extra_storage_check;
alter table public.space_tariffs add constraint space_tariffs_extra_storage_check
  check (extra_storage_gb between 0 and 2000000 and extra_storage_gb % 10 = 0);
alter table private.billing_invoices drop constraint billing_invoices_storage_check;
alter table private.billing_invoices add constraint billing_invoices_storage_check
  check (storage_gb between 0 and 2000000);
alter table public.space_tariffs drop constraint space_tariffs_extra_check;
alter table public.space_tariffs add constraint space_tariffs_extra_check check (extra_seats between 0 and 9999);
alter table private.billing_invoices drop constraint billing_invoices_seats_check;
alter table private.billing_invoices add constraint billing_invoices_seats_check check (extra_seats between 0 and 9999);
-- One invoice stays under the 100000000 cents a payment is taken up to (20270225*).

-- Each gigabyte after the sixth terabyte costs what the last one before it did.
insert into private.billing_storage_points (gb, cents) values (2000000, 9007000);
alter table private.billing_price_rules drop constraint billing_price_rules_limits_check;
alter table private.billing_price_rules add constraint billing_price_rules_limits_check check (
  solo_helpers_max between 0 and 900 and team_buyers_max between 2 and 9000
  and team_helpers_max between 0 and 900 and helper_storage_gb >= 0 and helper_cells >= 0
  and round_cents between 1 and 1000 and year_months between 1 and 12 and storage_full_cents_per_gb > 0);
update private.billing_price_rules set team_buyers_max = 9000 where team_buyers_max = 500;

-- ---------------------------------------------------------------------------------------------
-- 2–4. Limits.

-- Zero: the group uploads nothing.
alter table private.billing_expansion_limits drop constraint billing_expansion_limits_gb_check;
alter table private.billing_expansion_limits add constraint billing_expansion_limits_gb_check
  check (limit_gb between 0 and 2000000);

-- `people`: whether there is a list of who takes how much. `limits`: whether the owner's limits hold.
-- `on`: whether the team may grow at all.
create or replace function private.expansion_active(p_team uuid, p_resource text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not coalesce((select s.expansion_enabled from private.billing_settings as s where s.id), false) then
    return false;
  end if;
  return private.billing_is_open()
    and (p_resource = 'people' or exists (
      select 1 from private.billing_expansion_spaces as e
      join public.teams as tm on tm.id = e.team_id and tm.owner_id = e.owner_id
      where e.team_id = p_team
        and case p_resource when 'limits' then true when 'on' then e.enabled
              when 'seat' then e.enabled and e.seats when 'storage' then e.enabled and e.storage else false end))
    and (private.expansion_tariff(p_team)).id is not null
    and (p_resource <> 'storage' or private.billing_storage_sold(p_team));
end;
$$;

-- Edits in place: each piece occurs once, or the migration refuses.
create function pg_temp.edit(p_function regprocedure, variadic p_pairs text[]) returns void
language plpgsql as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  for i in 1 .. array_length(p_pairs, 1) / 2 loop
    if array_length(string_to_array(body, p_pairs[2 * i - 1]), 1) is distinct from 2 then
      raise exception '% is not the body this migration knows: %', p_function, p_pairs[2 * i - 1];
    end if;
    body := replace(body, p_pairs[2 * i - 1], p_pairs[2 * i]);
  end loop;
  execute body;
end;
$$;

-- A letter is only about a team that may grow.
select pg_temp.edit('private.expansion_asks_owner(uuid,boolean)',
  $a$private.expansion_active(p_team, 'limits')$a$, $b$private.expansion_active(p_team, 'on')$b$);

select pg_temp.edit('private.expansion_require_owner(uuid,boolean)',
  $a$private.expansion_active(p_team, 'limits')$a$, $b$private.expansion_active(p_team, 'people')$b$);

-- A limit that does not hold is not shown as one: the space changed hands.
select pg_temp.edit('private.expansion_people_view(uuid)',
  $a$l.team_id = p_team and l.buyer_id = g.head and own.buyer)$a$,
  $b$l.team_id = p_team and l.buyer_id = g.head and own.buyer
        and private.expansion_active(p_team, 'limits'))$b$);

-- lift:<buyer>: due, with what the limit of that buyer stops. lifted:<buyer>: everything inside the
-- budget, with the same.
select pg_temp.edit('private.expansion_live(uuid,text)',
  $a$      else false end$a$,
  $b$      else p_scope ~ '^lift(ed)?:' and (
        (n.state = 'waiting' and (n.due or p_scope like 'lifted:%'))
        or (n.state = 'refused' and n.reason = 'group_limit'
          and private.expansion_head(p_team, n.actor_id)::text = split_part(p_scope, ':', 2))) end$b$);

select pg_temp.edit(
  (select p.oid::regprocedure from pg_proc as p
   where p.pronamespace = 'private'::regnamespace and p.proname = 'expansion_target'),
  $a$if p_scope in ('held', 'all', 'asked') then$a$,
  $b$if p_scope in ('held', 'all', 'asked') or p_scope like 'lifted:%' then$b$,
  $a$case p_scope when 'held' then 'due' else 'now' end$a$,
  $b$case when p_scope = 'held' or p_scope like 'lifted:%' then 'due' else 'now' end$b$);

select pg_temp.edit('private.expansion_order(public.space_tariffs,text)',
  $a$private.expansion_target(p_tariff, case p_scope when 'asked' then 'all' else p_scope end)$a$,
  $b$private.expansion_target(p_tariff, case when p_scope = 'asked' then 'all'
    when p_scope like 'lift:%' then 'lifted:' || split_part(p_scope, ':', 2) else p_scope end)$b$);

-- The files a limit stopped, by buyer: the limit that would let them in, and what one payment would
-- be then, together with everything else that waits for money. `order` is null when there is nothing
-- to pay for; `room`: whether they fit without a payment.
create function private.expansion_lifts(p_team uuid, p_tariff public.space_tariffs)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with files as (
    select private.expansion_head(p_team, n.actor_id) as head, n.content_id, min(n.created_at) as at,
      greatest(0, max(n.bytes) - private.expansion_uploading(p_team, n.content_id)) as bytes
    from private.expansion_live(p_team, 'open') as n
    where n.resource = 'storage' and n.state = 'refused' and n.reason = 'group_limit'
    group by 1, 2
  ), stopped as (
    select f.head, sum(f.bytes)::bigint as bytes, count(*) as files, min(f.at) as at from files as f group by f.head
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', s.head, 'name', p.display_name, 'limitGb', l.limit_gb, 'bytes', s.bytes::text, 'files', s.files,
    'toGb', least(2000000, 10 * ceil((l.limit_gb * 1000000000::numeric
      - private.expansion_group_room(p_team, s.head, null, true) + s.bytes) / 10000000000))::integer,
    'room', private.expansion_taken(p_team) + s.bytes <= private.space_capacity_bytes(p_team),
    'order', case when private.expansion_active(p_team, 'storage')
      then private.expansion_order(p_tariff, 'lift:' || s.head::text) end) order by s.at, s.head), '[]'::jsonb)
  from stopped as s
  join private.billing_expansion_limits as l on l.team_id = p_team and l.buyer_id = s.head
  left join public.profiles as p on p.id = s.head;
$$;

select pg_temp.edit('public.team_expansion(uuid)',
  $a$    'monthCents', held.before_cents,$a$,
  $b$    'monthCents', held.before_cents,
    -- Bought by the year: a month of it is cheaper than the price list says.
    'yearly', coalesce((
      select i.months = 12 from private.billing_invoices as i
      where i.tariff_id = tariff.id and i.kind = 'plan' and i.status = 'paid'
      order by i.paid_at desc limit 1), false),
    'lifts', private.expansion_lifts(p_team, tariff),$b$);

-- What a limit stopped goes on being the limit's business when the growing is turned off.
select pg_temp.edit('public.set_team_expansion(uuid,integer,boolean,integer,boolean,boolean,boolean)',
  $a$x.resource = 'storage' and not (p_enabled and p_storage)$a$,
  $b$x.resource = 'storage' and x.reason is distinct from 'group_limit' and not (p_enabled and p_storage)$b$);

-- What this buyer's group waits for past its limit is taken back, the newest first, so that nothing
-- is bought for it. Returns what is left of the limit; null without one.
create function private.expansion_over_limit(p_team uuid, p_head uuid)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  room bigint;
  file record;
  n private.billing_expansion_needs%rowtype;
begin
  -- With everything they wait for in it; null without a limit.
  room := private.expansion_group_room(p_team, p_head, null, true);
  for file in
    select w.content_id, greatest(0, max(w.bytes) - private.expansion_uploading(p_team, w.content_id)) as bytes
    from private.expansion_live(p_team, 'held') as w
    where w.resource = 'storage' and private.expansion_head(p_team, w.actor_id) = p_head
    group by w.content_id order by max(w.created_at) desc, w.content_id desc
  loop
    exit when room is null or room >= 0;
    for n in
      update private.billing_expansion_needs as x
         set state = 'canceled', reason = null, settled_at = clock_timestamp()
       where x.team_id = p_team and x.state = 'waiting' and x.content_id = file.content_id
         and private.expansion_head(p_team, x.actor_id) = p_head
      returning x.*
    loop
      perform private.expansion_note(p_team, 'canceled', 'limit', n);
    end loop;
    room := room + file.bytes;
  end loop;
  return room;
end;
$$;

-- The limits of these buyers changed. What waits for money and no longer fits is taken back: also
-- what an open invoice was made for, which `expansion_let_paid` returns if it is paid. What a limit
-- stopped and fits now goes the usual way: the room there is, or the budget. The rest is asked for
-- again by whoever needs it. What was paid for already stays.
drop function private.expansion_limits_changed(uuid);
create function private.expansion_limits_changed(p_team uuid, p_heads uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  h uuid;
  room bigint;
  file record;
  n private.billing_expansion_needs%rowtype;
  let uuid[] := '{}';
begin
  -- The settling below writes to the owner, once.
  perform set_config('soty.expansion_quiet', 'on', true);
  for h in select distinct x from unnest(p_heads) as x where x is not null loop
    room := private.expansion_over_limit(p_team, h);
    for file in
      select w.content_id, greatest(0, max(w.bytes) - private.expansion_uploading(p_team, w.content_id)) as bytes
      from private.expansion_live(p_team, 'open') as w
      where w.state = 'refused' and w.reason = 'group_limit' and private.expansion_head(p_team, w.actor_id) = h
      group by w.content_id order by min(w.created_at), w.content_id
    loop
      for n in
        update private.billing_expansion_needs as x
           set state = case when room is null or file.bytes <= room then 'refused' else 'canceled' end,
               reason = case when room is null or file.bytes <= room then 'over_budget' end,
               settled_at = case when room is null or file.bytes <= room then null else clock_timestamp() end
         where x.team_id = p_team and x.state = 'refused' and x.reason = 'group_limit' and x.content_id = file.content_id
           and private.expansion_head(p_team, x.actor_id) = h
        returning x.*
      loop
        if n.state = 'canceled' then
          perform private.expansion_note(p_team, 'canceled', 'limit', n);
        else
          let := let || n.id;
        end if;
      end loop;
      if file.bytes <= room then
        room := room - file.bytes;
      end if;
    end loop;
  end loop;

  perform set_config('soty.expansion_quiet', '', true);
  -- The room there is, else the budget, as for anything the budget did not let through.
  perform private.expansion_settle(p_team);
  if not private.expansion_active(p_team, 'storage') then
    for n in
      update private.billing_expansion_needs as x
         set state = 'canceled', reason = null, settled_at = clock_timestamp()
       where x.id = any (let) and x.state = 'refused' returning x.*
    loop
      perform private.expansion_note(p_team, 'canceled', 'off', n);
    end loop;
  end if;
end;
$$;

-- A helper joins a buyer's group; without a buyer, leaves it.
create or replace function public.set_expansion_group(p_team uuid, p_helper uuid, p_buyer uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  head uuid;
begin
  perform private.expansion_require_owner(p_team, true);
  head := private.expansion_head(p_team, p_helper);
  if p_buyer is null then
    delete from private.billing_expansion_groups as g where g.team_id = p_team and g.user_id = p_helper;
  else
    if private.expansion_is_buyer(p_team, p_helper) or not private.expansion_is_buyer(p_team, p_buyer)
       or not exists (select 1 from public.team_members as m
                      where m.team_id = p_team and m.user_id = p_helper and m.status = 'active') then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
    insert into private.billing_expansion_groups as g (team_id, user_id, buyer_id) values (p_team, p_helper, p_buyer)
    on conflict (team_id, user_id) do update set buyer_id = excluded.buyer_id;
  end if;
  perform private.expansion_note(p_team, 'group', case when p_buyer is null then 'left' else 'joined' end);
  perform private.expansion_limits_changed(p_team, array[head, p_helper, p_buyer]);
  return private.expansion_people_view(p_team);
end;
$$;

-- Below what the group already stores it only stops new files; zero stops them all.
create or replace function public.set_expansion_limit(p_team uuid, p_buyer uuid, p_limit_gb integer default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.expansion_require_owner(p_team, true);
  if p_limit_gb is null then
    delete from private.billing_expansion_limits as l where l.team_id = p_team and l.buyer_id = p_buyer;
  else
    if p_limit_gb not between 0 and 2000000 or not private.expansion_is_buyer(p_team, p_buyer) then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
    -- The one who owned the space before: neither their limits nor their budget are the new owner's.
    perform 1 from private.billing_expansion_spaces as e where e.team_id = p_team and e.owner_id <> auth.uid() for update;
    if found then
      delete from private.billing_expansion_limits as l where l.team_id = p_team;
      update private.billing_expansion_spaces as e
         set owner_id = auth.uid(), enabled = false, budget_cents = 0, revision = e.revision + 1, updated_at = clock_timestamp()
       where e.team_id = p_team;
    end if;
    -- A team that never grew: `team_expansion` said revision 0, and so it stays.
    insert into private.billing_expansion_spaces (team_id, owner_id, revision) values (p_team, auth.uid(), 0)
    on conflict (team_id) do nothing;
    insert into private.billing_expansion_limits as l (team_id, buyer_id, limit_gb) values (p_team, p_buyer, p_limit_gb)
    on conflict (team_id, buyer_id) do update set limit_gb = excluded.limit_gb;
  end if;
  perform private.expansion_note(p_team, 'limit', case when p_limit_gb is null then 'off' else 'on' end, null, null, null, p_limit_gb);
  perform private.expansion_limits_changed(p_team, array[p_buyer]);
  return private.expansion_people_view(p_team);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. Every empty seat may be left out of a renewal, with its gigabytes; of the gigabytes bought on
-- their own, those auto-expansion added. Nothing is left out unless the owner says so.

select pg_temp.edit(
  (select p.oid::regprocedure from pg_proc as p
   where p.pronamespace = 'private'::regnamespace and p.proname = 'expansion_renewal_terms'),
  $a$  cents integer;
begin$a$,
  $b$  cents integer;
  base integer := (select plan.base_seats from public.tariff_plans as plan where plan.code = p_tariff.plan_code);
begin$b$,
  $a$if not private.expansion_active(p_tariff.team_id, 'limits') or not e.shrink then$a$,
  $b$if not private.expansion_active(p_tariff.team_id, 'people') then$b$,
  $a$array[c.buyers, greatest(c.buyers - e.auto_buyers, c.buyers_used + held.buyers)]$a$,
  $b$array[c.buyers, greatest(base, c.buyers_used + held.buyers)]$b$,
  $a$array[c.helpers, greatest(c.helpers - e.auto_helpers, people - b)]$a$,
  $b$array[c.helpers, greatest(0, people - b)]$b$,
  $a$greatest(p_tariff.extra_storage_gb - e.auto_storage_gb, 0)$a$,
  $b$greatest(p_tariff.extra_storage_gb - coalesce(e.auto_storage_gb, 0), 0)$b$);

-- ---------------------------------------------------------------------------------------------
-- 7. A file that was paid for comes in.

-- Which invoice is being given or taken back. Not guessed by what it holds: several may hold the same.
select pg_temp.edit('private.billing_attempt(uuid,boolean)',
  $a$begin
  if p_give then
    return private.billing_fulfil(p_invoice);
  end if;
  return private.billing_take_back(p_invoice);
$a$,
  $b$declare
  problem text;
begin
  perform set_config('soty.billing_invoice', p_invoice::text, true);
  if p_give then
    problem := private.billing_fulfil(p_invoice);
  else
    problem := private.billing_take_back(p_invoice);
  end if;
  perform set_config('soty.billing_invoice', '', true);
  return problem;
$b$);

-- That invoice, if it is an addition to this plan. A change made by hand has none.
create function private.expansion_invoice(p_tariff uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select i.id from private.billing_invoices as i
  where i.id = private.expansion_uuid('soty.billing_invoice') and i.tariff_id = p_tariff and i.kind = 'adjust';
$$;

-- Inside a payment nobody is written to file by file: the sweep writes one letter about what is left.
select pg_temp.edit('private.expansion_need_told()',
  $a$begin
  -- A letter$a$,
  $b$begin
  if private.expansion_uuid('soty.billing_invoice') is not null or current_setting('soty.expansion_quiet', true) = 'on' then
    return null;
  end if;
  -- A letter$b$);

-- A folder is hundreds of files, and the owner who raises a limit or the budget waits for all of
-- them: one letter for the lot, and a file no smaller than one the budget has just refused is
-- refused without counting the plan again.
select pg_temp.edit('private.expansion_settle(uuid)',
  $a$  moved integer := 0;
begin$a$,
  $b$  moved integer := 0;
  -- The smallest file refused since something last got its room, and why.
  over bigint;
  over_reason text;
  changed boolean := false;
begin$b$,
  $a$  taken := private.expansion_taken(p_team);
  for n in$a$,
  $b$  taken := private.expansion_taken(p_team);
  perform set_config('soty.expansion_quiet', 'on', true);
  for n in$b$,
  $a$        perform private.expansion_note(p_team, 'granted', case when paid then 'paid' else 'free' end, n);
        moved := moved + 1;
        continue;
      end if;
    else$a$,
  $b$        perform private.expansion_note(p_team, 'granted', case when paid then 'paid' else 'free' end, n);
        moved := moved + 1;
        over := null;
        continue;
      end if;
    else$b$,
  $a$          taken := taken + greatest(0, wants - kept);
        end if;$a$,
  $b$          taken := taken + greatest(0, wants - kept);
        end if;
        over := null;$b$,
  $a$        update private.billing_expansion_needs as x set state = 'waiting', reason = null, due = false where x.id = n.id;$a$,
  $b$        changed := true;
        update private.billing_expansion_needs as x set state = 'waiting', reason = null, due = false where x.id = n.id;$b$,
  $a$      else
        update private.billing_expansion_needs as x set state = 'waiting', reason = null where x.id = n.id;
        select * into target from private.expansion_target(tariff, 'held');
        if target.reason is not null then$a$,
  $b$      elsif n.resource = 'storage' and wants >= over and not exists (
          -- Not for a file somebody waits for already: it costs nothing more.
          select 1 from private.billing_expansion_needs as x
          where x.team_id = p_team and x.state = 'waiting' and x.content_id = n.content_id) then
        target.reason := over_reason;
        update private.billing_expansion_needs as x set reason = over_reason
         where x.id = n.id and x.reason is distinct from over_reason;
      else
        changed := true;
        update private.billing_expansion_needs as x set state = 'waiting', reason = null where x.id = n.id;
        select * into target from private.expansion_target(tariff, 'held');
        if target.reason is not null then
          if n.resource = 'storage' then
            over := least(over, wants);
            over_reason := target.reason;
          end if;$b$,
  $a$  end loop;
  return moved;
end;$a$,
  $b$  end loop;
  perform set_config('soty.expansion_quiet', '', true);
  if changed and private.expansion_uuid('soty.billing_invoice') is null then
    begin
      perform private.expansion_tell(p_team);
    exception when others then
      raise warning 'expansion_settle (letter) %: %', p_team, sqlerrm;
    end;
  end if;
  return moved;
end;$b$);

-- The files this invoice was made for and a limit shut out before the money came wait again: the
-- owner paid for them, and they come in as they would have a minute earlier. Returns their buyers.
create function private.expansion_let_paid(p_team uuid, p_invoice uuid)
returns uuid[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  billed constant timestamptz := (select i.created_at from private.billing_invoices as i where i.id = p_invoice);
  n private.billing_expansion_needs%rowtype;
  again private.billing_expansion_needs%rowtype;
  heads uuid[] := '{}';
begin
  for n in
    with told as (
      select l.need_id, l.id, l.kind, l.outcome, l.created_at < billed as before
      from private.billing_expansion_log as l
      where l.team_id = p_team and l.need_id is not null and l.resource = 'storage'
    ), last as (
      select distinct on (t.need_id, t.before) t.* from told as t order by t.need_id, t.before, t.id desc
    )
    select x.* from private.billing_expansion_needs as x
    -- It waited for this payment, and it was a limit that ended the waiting.
    join last as was on was.need_id = x.id and was.before
      -- `granted`: the money for it went back, and it waits again.
      and (was.kind in ('reserved', 'allowed') or (was.kind, was.outcome) = ('granted', 'paid'))
    join last as shut on shut.need_id = x.id and not shut.before
      and (shut.kind, shut.outcome) in (('canceled', 'limit'), ('refused', 'group_limit'))
    where x.team_id = p_team and (x.state = 'canceled' or (x.state = 'refused' and x.reason = 'group_limit'))
    order by x.created_at, x.id
  loop
    -- Asked for once more since: that request goes on, in the place of the first one.
    select * into again from private.billing_expansion_needs as x
    where x.team_id = p_team and x.operation_key = n.operation_key and x.id <> n.id
      and x.state in ('waiting', 'refused', 'ready');
    if again.id is null then
      update private.billing_expansion_needs as x
         set state = 'waiting', reason = null, settled_at = null,
             expires_at = clock_timestamp() + interval '14 days' where x.id = n.id;
    elsif again.state in ('waiting', 'refused') then
      update private.billing_expansion_needs as x
         set state = 'waiting', reason = null, created_at = n.created_at where x.id = again.id;
    else
      continue;
    end if;
    heads := heads || private.expansion_head(p_team, n.actor_id);
  end loop;
  return heads;
end;
$$;

select pg_temp.edit('private.expansion_plan_changed()',
  $a$  asked record;
$a$,
  $b$  asked record;
  shut_out uuid[] := '{}';
$b$,
  $a$          -- The addition that is being given or taken back now, by what it holds. A change made by
          -- hand has none.
          null, (select i.id from private.billing_invoices as i
                 where current_setting('soty.billing', true) = 'on' and i.tariff_id = new.id and i.kind = 'adjust'
                   and (i.given_at is null) = grew and i.extra_seats = abs(new.extra_seats - old.extra_seats)
                   and i.helper_seats = abs(grown_helpers) and i.storage_gb = abs(grown_gb)
                 order by i.updated_at desc limit 1));$a$,
  $b$          null, private.expansion_invoice(new.id));$b$,
  $a$  begin
    perform private.expansion_settle(new.team_id);
$a$,
  $b$  begin
    -- Also when only seats were paid for: they bring gigabytes.
    if grew then
      shut_out := private.expansion_let_paid(new.team_id, private.expansion_invoice(new.id));
    end if;
  exception when query_canceled or others then
    raise warning 'expansion_plan_changed (paid) %: %', new.id, sqlerrm;
  end;
  begin
    perform private.expansion_settle(new.team_id);
    -- What the payment did not reach after all is the limit's business again, and so is what waits
    -- since its money went back.
    perform private.expansion_over_limit(new.team_id, x.head) from (
      select unnest(shut_out) as head
      union select l.buyer_id from private.billing_expansion_limits as l where less and l.team_id = new.team_id) as x;
$b$);
-- What a browser left of a file it sent in parts is not counted here and costs nothing for long: the
-- bucket drops unfinished uploads after a day (config/space-storage/r2-lifecycle.json).

select pg_temp.edit('private.expansion_admit_upload(uuid,uuid,text,bigint,bigint,bigint,text)',
  $a$  answer text;
begin$a$,
  $b$  answer text;
  paid boolean;
  -- Below zero where money went back and the space holds more than it has.
  spare bigint;
  begun bigint;
begin$b$,
  $a$    if grows > 0 and grows > room then$a$,
  $b$    -- The owner paid for this very file: a smaller one that came meanwhile does not shut it out.
    paid := coalesce(was.held and grows <= was.bytes, false);
    if paid and p_bytes > free then
      spare := private.space_capacity_bytes(p_team) - private.space_used_bytes(p_team)
        - private.space_reserved_bytes(p_team) + p_credit - private.expansion_kept(p_team, p_content);
      select coalesce(sum(r.bytes), 0) into begun
      from public.space_uploads as u join public.space_storage_reservations as r on r.id = u.reservation_id
      where u.team_id = p_team and u.actor_id = p_actor and u.declared_content_id = p_content
        and u.state = 'open' and r.state = 'reserved';
    end if;
    if begun > 0 and p_bytes <= spare + begun then
      -- They began it somewhere else and left it there: its room is taken by that upload. The place
      -- they are at now goes on, the other one is over.
      with left_there as (
        update public.space_uploads as u set state = 'aborted', updated_at = now()
         where u.team_id = p_team and u.actor_id = p_actor and u.declared_content_id = p_content and u.state = 'open'
        returning u.reservation_id)
      update public.space_storage_reservations as r set state = 'released', settled_at = now()
       where r.id in (select l.reservation_id from left_there as l) and r.state = 'reserved';
      free := greatest(0, private.space_capacity_bytes(p_team) - private.space_used_bytes(p_team)
        - private.space_reserved_bytes(p_team) + p_credit - private.expansion_kept(p_team, p_content));
    end if;

    if grows > 0 and grows > room and not paid then$b$,
  $a$        perform private.expansion_note(p_team, 'used', 'uploading', n);
      end if;
      return null;$a$,
  $b$        perform private.expansion_note(p_team, 'used', 'uploading', n);
      elsif was.held then
        -- An upload lives a day. What was paid for outlives it by one more, to be tried again.
        update private.billing_expansion_needs as x
           set expires_at = greatest(x.expires_at, clock_timestamp() + interval '48 hours') where x.id = was.id;
      end if;
      return null;$b$,
  $a$          and not (coalesce(was.held, false) and grows <= was.bytes)$a$,
  $b$          and not paid$b$);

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
drop function pg_temp.edit(regprocedure, text[]);
