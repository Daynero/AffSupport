-- 093 W4+W5 (3/3): the read-only analytics projection of where people came from.
--
-- One row per account: how they arrived (code, ref, src, direct), the label, when, and whether
-- they hold a live tariff now. No address, no device, no page: only the label the person brought.
-- Read by `npm run analytics -- acquisition`.

create view public.analytics_acquisition as
select s.user_id,
       s.kind,
       s.value,
       s.created_at,
       exists (
         select 1 from public.space_tariffs as t
         where t.owner_id = s.user_id
           and (t.revoked_at is null or t.revoked_at > now())
           -- the day-end of `private.kyiv_day_end`, written out: the analytics role cannot reach `private`
           and now() < ((t.ends_on + 4)::timestamp at time zone 'Europe/Kyiv')
       ) as has_live_tariff
from public.acquisition_sources as s;

revoke all on public.analytics_acquisition from public, anon, authenticated;
grant select on public.analytics_acquisition to service_role;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'wishly_analytics_ro') then
    grant select on public.analytics_acquisition to wishly_analytics_ro;
  end if;
end; $$;
