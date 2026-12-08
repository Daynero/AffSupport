-- perf-pickup (2026-12-07): the catalog manager can say that its videos wait for a computer that
-- is not there, instead of «Готуємо відео для заміни…».
--
-- Production 2026-12-03..12-07: scheduled rounds waited p90 2.2 h for their first video, almost
-- all of them for one of two Macs that slept (dark wakes every 30–60 minutes). For all that
-- time the row read «Готуємо відео для заміни…» / «Очікуємо підготовку відео…»: work in
-- progress, while nothing was being made and nothing would be until the Mac woke.
--
-- The snapshot row gains `executor_seen_at`: the last time the computer that holds this row's
-- unfinished video sets talked to the server — a claim or a probe of its background work
-- (every 30–60 s while it is awake and idle), or a heartbeat of any variant it is making (every
-- 30 s while it works, in the background or on an open page). The web reads a long silence as «the computer is
-- not here» (asleep, off, or Soty quit). Absent when there is no such set or no live delegation
-- (a round without videos), so the row keeps what it said before.
--
-- An R2 space's round has no variation sets: it waits for the catalog's spare video
-- (private.catalog_restitch_jobs, 20261227200000), which the background work of any member's
-- computer takes. There `executor_seen_at` is the last claim or probe of any live delegation of
-- the space, or now while a lease on that job lives; absent when no job waits.
--
-- Advisory only, like the other runtime fields (20261224230000): an older web ignores it.
-- Additive: catalog_manager_runtime is patched at one seam and refuses to apply if it moved;
-- applying twice changes nothing. Rollback: see ROLLBACK.md.
begin;

-- The snapshot asks this for every catalog row; unfinished sets are few, so the index is small.
create index if not exists catalog_video_sets_unfinished_catalog_idx
 on private.catalog_video_sets(team_id,catalog_material_id) where state in('accepted','preparing','unknown');
create index if not exists catalog_video_sets_unfinished_executor_idx
 on private.catalog_video_sets(team_id,executor_id) where state in('accepted','preparing','unknown');

-- The computer behind some unfinished video sets: since when they wait, and when it last talked to
-- the server. Shared by the catalog manager (below) and the launch screens (20261230630000).
create or replace function private.video_sets_computer(p_team uuid,p_sets uuid[])
returns jsonb language sql stable security definer set search_path='' as $$
 with sets as (
  select s.id,s.team_id,s.actor_id,s.executor_id,s.created_at from private.catalog_video_sets s
   where s.team_id=p_team and s.id=any(p_sets) and s.state in('accepted','preparing','unknown')
 )
 select case when exists(select 1 from sets) then
  jsonb_build_object(
   'waitingSince',(select min(created_at) from sets),
   'seenAt',greatest(
     -- Its background work claiming or probing (every 30–60 s while awake and idle).
     (select max(greatest(d.last_claim_at,d.last_probe_at)) from private.team_recovery_delegations d
       where (d.team_id,d.actor_id,d.installation_id) in(select team_id,actor_id,executor_id from sets)
         and d.revoked_at is null and d.expires_at>clock_timestamp()),
     -- Any variant it is making, in the background or on an open page (every 30 s).
     (select max(v.heartbeat_at) from private.catalog_video_sets busy
       join private.catalog_video_variants v on v.video_set_id=busy.id and v.state='working'
      where busy.team_id=p_team and busy.executor_id in(select executor_id from sets)
        and busy.state in('accepted','preparing','unknown'))),
   'now',statement_timestamp()) end
$$;
revoke all on function private.video_sets_computer(uuid,uuid[]) from public,anon,authenticated,service_role;

create or replace function private.catalog_executor_seen_at(p_team uuid,p_catalog uuid,p_set uuid)
returns timestamptz language sql stable security definer set search_path='' as $$
 select case when private.space_is_r2(p_team) then (
  select greatest(
    (select max(greatest(d.last_claim_at,d.last_probe_at)) from private.team_recovery_delegations d
      where d.team_id=p_team and d.revoked_at is null and d.expires_at>clock_timestamp()),
    case when j.state='leased' and j.lease_expires_at>clock_timestamp() then clock_timestamp() end)
  from private.catalog_restitch_jobs j
  where j.catalog_material_id=p_catalog and j.team_id=p_team and j.state in('queued','leased'))
 else (private.video_sets_computer(p_team,array(
   select s.id from private.catalog_video_sets s
    where s.team_id=p_team and s.state in('accepted','preparing','unknown')
      -- A round's sets and a catalog's first videos carry the catalog; p_set covers an older set.
      and (s.catalog_material_id=p_catalog or s.id in(select x.set_id from private.catalog_round_sets(p_set) x))
 ))->>'seenAt')::timestamptz end
$$;
revoke all on function private.catalog_executor_seen_at(uuid,uuid,uuid) from public,anon,authenticated,service_role;

do $seen$
declare d text;
 needle text:=$find$  'round_next_attempt_at',case when i.round_due_at is not null then i.next_attempt_at end,$find$;
begin
 select pg_get_functiondef('private.catalog_manager_runtime(uuid,uuid,uuid)'::regprocedure) into d;
 if strpos(d,'executor_seen_at')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then raise exception 'CATALOG_EXECUTOR_SEEN_SEAM_CHANGED';end if;
 d:=replace(d,needle,$add$  -- perf-pickup: when the computer holding this row's videos last talked to the server.
  'executor_seen_at',private.catalog_executor_seen_at(p_team,p_catalog,p_set),
$add$||needle);
 execute d;
end $seen$;

commit;
