-- 093 W7: the daily cells and the storage follow the plan.
--
-- Cells a day: an administrator's override first (as before); else the best plan the person holds
-- a live tariff of — as its owner, or as an active member of the space it is bound to; a
-- person without a plan gets `no_plan_daily_grant`, except the accounts that existed before
-- `legacy_accounts_before`, who lose nothing (the greater of the base grant and the plan's cells)
-- until `legacy_until`, if one is set. Boosts in force are added on top.
--
-- Storage: any live tariff with a storage figure sets the space's limit to
-- storage_gb_per_seat x (base_seats + extra_seats) x 1e9. Without a tariff 25 GB as before, an
-- administrator's override first, a Drive space unchanged.

set local lock_timeout = '1950ms';

alter table private.ai_settings
  add column if not exists no_plan_daily_grant integer not null default 5
    check (no_plan_daily_grant between 0 and 100000),
  add column if not exists legacy_accounts_before timestamptz,
  add column if not exists legacy_until date;
-- The edge of "current" accounts: whoever signed up before this migration.
update private.ai_settings set legacy_accounts_before = now() where id and legacy_accounts_before is null;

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
