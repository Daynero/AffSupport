-- 093 W5: a small plan does not open 25 GB.
--
-- The capacity of an R2 space stays 25 GB (decimal) unless the owner has an administrator's
-- override, which still comes first. One branch is new: when the space holds a live tariff whose
-- plan gives LESS than 25 GB per seat (today: 'student' 2, 'start' 5), the limit is
-- storage_gb_per_seat x seats (base + extra) x 1e9 bytes. Solo, Team, a space without a tariff,
-- an override and a Drive space are exactly as before. Every caller (upload checks, the usage
-- view, the sweeper, the analytics view) goes through this one function, so the smaller limit is
-- shown and enforced without any new text.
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
          and plan.storage_gb_per_seat < 25
        order by tariff.ends_on desc, tariff.created_at desc
        limit 1),
      25000000000)
    from public.teams team
    left join public.storage_r2_pilots pilot on pilot.user_id = team.owner_id and pilot.removed_at is null
    where team.id = p_team and team.storage_backend = 'r2'), 0);
$$;
