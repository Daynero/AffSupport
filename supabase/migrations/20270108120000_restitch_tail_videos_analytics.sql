-- 086: the shared pool of tail videos, readable by the analytics CLI.
--
-- `private.restitch_global_videos` is not reachable by the SELECT-only analytics role, and it holds
-- the object key and the checksum, which a report never needs. This view is the narrow projection:
-- the pool's state and how often each video was handed out, nothing that names or opens an object.
-- Same access as the other `analytics_*` views: security_invoker off, nobody but the analytics role.
-- Additive and idempotent; ROLLBACK.md names the reverse step.
begin;

create or replace view public.analytics_restitch_global_videos with (security_invoker = false) as
  select
    v.id,
    v.state,
    v.duration_seconds,
    v.width,
    v.height,
    v.frame_rate,
    v.size_bytes,
    v.issued_count,
    v.added_at,
    v.retired_at
  from private.restitch_global_videos v;

revoke all on public.analytics_restitch_global_videos from public, anon, authenticated, service_role;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'wishly_analytics_ro') then
    grant select on public.analytics_restitch_global_videos to wishly_analytics_ro;
  end if;
end $$;

commit;
