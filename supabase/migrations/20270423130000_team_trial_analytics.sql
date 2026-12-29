-- 101 — what the analytics CLI reads of the trial and of the shares of a team. Two projections, ids and
-- numbers only; no table, no row and no function a person calls is changed.
--   `billing`                  tells an invoice of the trial from a sale (the column stands last: a view
--                              that is there may only grow at its end).
--   `space-storage <space>`    says whose plan the space lives on, its share, since when, and its own days.

set local lock_timeout = '1950ms';

create or replace view public.analytics_billing_invoices with (security_invoker = false) as
  select i.id, i.kind, i.plan_code, i.months, i.provider, i.status, i.attention,
         i.amount_cents, i.bonus_cents,
         coalesce((select sum(p.amount_cents) from private.billing_payments as p
                    where p.invoice_id = i.id and p.currency = 'USD'), 0)::bigint
           as received_cents,
         coalesce((select sum(p.amount_cents - p.kept_cents) from private.billing_payments as p
                    where p.invoice_id = i.id and p.currency = 'USD'), 0)::bigint
           as refunded_cents,
         (i.checkout_url is not null) as page_opened,
         i.created_at, i.expires_at, i.paid_at, i.refunded_at, i.updated_at,
         -- The money went back and what it bought is still there.
         (i.status = 'refunded' and i.given_at is not null) as take_back_pending,
         i.trial
    from private.billing_invoices as i;

create function private.crew_diagnosis(p_team uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
      'home_id', c.home_id,
      'head', c.home_id = p_team,
      'joined_at', c.joined_at,
      -- Whether the spaces of the team live on the head's plan now, and its last day.
      'plan_held', lead.held, 'plan_until', lead.until,
      'trial', private.trial_space(c.home_id),
      'held_from', s.held_from,
      'share', case when s.held_from is not null then
        jsonb_build_object('gb', s.gb, 'buyers', s.buyers, 'helpers', s.helpers) end,
      'uses', jsonb_build_object('gb', b.used_gb, 'buyers', b.used_buyers, 'people', b.people),
      'days_stand', (select x.crew_days_stand from private.billing_settings as x where x.id),
      -- The plan of its own, untouched while it is on the team, and the space where it lies: this one, or
      -- the old one of the same owner.
      'own', (select jsonb_build_object('space_id', own.team_id, 'plan', own.plan_code, 'ends_on', own.ends_on,
                'revoked', own.revoked_at is not null and own.revoked_at <= private.tariff_now())
                from private.team_current_tariff(coalesce(s.plan_id, private.crew_plan(p_team), p_team),
                  private.tariff_now()) as own where own.id is not null))
    || case when c.home_id = p_team and lead.held then jsonb_build_object(
      'pool', (select to_jsonb(x) from private.crew_pool(p_team) as x),
      'free', (select to_jsonb(x) from private.crew_free(p_team) as x)) else '{}'::jsonb end
    || case when c.home_id = p_team then jsonb_build_object(
      'needs', private.crew_needs(p_team, '{}'),
      'spaces', (select coalesce(jsonb_agg(jsonb_build_object('team_id', o.team_id, 'held_from', x.held_from,
                          'gb', x.gb, 'buyers', x.buyers, 'helpers', x.helpers) order by o.team_id), '[]'::jsonb)
                   from private.crew_spaces as o
                   left join private.crew_shares as x on x.team_id = o.team_id
                  where o.home_id = p_team and o.team_id <> p_team)) else '{}'::jsonb end
    from private.crew_spaces as c
    cross join lateral private.crew_lead(c.home_id) as lead
    cross join lateral private.crew_brings(p_team) as b
    left join private.crew_shares as s on s.team_id = c.team_id
   where c.team_id = p_team;
$$;

create view public.analytics_crew_spaces with (security_invoker = false) as
  select c.team_id, private.crew_diagnosis(c.team_id) as crew from private.crew_spaces as c;

revoke all on public.analytics_crew_spaces from public, anon, authenticated, service_role;
revoke all on function private.crew_diagnosis(uuid) from public, anon, authenticated, service_role;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'wishly_analytics_ro') then
    grant select on public.analytics_crew_spaces to wishly_analytics_ro;
    -- A function a view calls is checked against the reader (20261231929000).
    grant execute on function private.crew_diagnosis(uuid) to wishly_analytics_ro;
  end if;
end $$;
