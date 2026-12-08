-- perf-pickup (2026-12-07): a launch says when its videos wait for a computer that is not there.
--
-- Production 2026-12-03..12-07: launch videos waited for a sleeping Mac with the screen showing
-- work in progress. The server does not stop such a launch (the person started it, and the Mac
-- continues it when it wakes); the screen says what it waits for instead (perf-launch-ux owns the
-- words and thresholds).
--
-- get_launch gains `generation.computer`, and each pending row of a quick-catalog receipt
-- (get_quick_catalog_attempt) gains `computer`: {waitingSince, seenAt, now — the server's clock}
-- for the unfinished video sets, from
-- private.video_sets_computer (20261230610000): since when they wait, and when the computer that
-- holds them last talked to the server (a claim or probe of its background work, or a heartbeat of
-- any variant it makes, in the background or on an open page). `seenAt` null with `waitingSince`
-- set: that computer has no background work set up and nothing of it is moving. No `computer` key: nothing waits for a computer.
--
-- An R2 space's launch and quick-catalog videos are its own variation sets
-- (private.space_catalog_variant_sets, 20261226250000), handed out by the same background work of
-- the member's computer (team-recovery): private.space_sets_computer reads them the same way — since
-- when they wait, and the member's last claim or probe, or a variation it holds under a live lease
-- or runs from an open page. private.request_videos_computer answers for a creation's request key
-- whichever kind of set it has.
--
-- Advisory only; an older web ignores it. Each function patched at one seam; refuses to apply if it moved;
-- applying twice changes nothing. Rollback: see ROLLBACK.md.
begin;

create or replace function private.space_sets_computer(p_team uuid,p_sets uuid[])
returns jsonb language sql stable security definer set search_path='' as $$
 with sets as (
  select s.id,s.actor_id,s.created_at from private.space_catalog_variant_sets s
   where s.team_id=p_team and s.id=any(p_sets) and s.state='preparing'
     and exists(select 1 from private.space_catalog_variants v
                 where v.set_id=s.id and private.space_catalog_variant_state(v) in('pending','working'))
 )
 select case when exists(select 1 from sets) then
  jsonb_build_object(
   'waitingSince',(select min(created_at) from sets),
   'seenAt',greatest(
     -- Its background work claiming or probing (every 30–60 s while awake and idle).
     (select max(greatest(d.last_claim_at,d.last_probe_at)) from private.team_recovery_delegations d
       where d.team_id=p_team and d.actor_id in(select actor_id from sets)
         and d.revoked_at is null and d.expires_at>clock_timestamp()),
     -- A variation it holds under a live lease (renewed while it works) …
     (select max(v.updated_at) from private.space_catalog_variant_sets busy
       join private.space_catalog_variants v on v.set_id=busy.id
      where busy.team_id=p_team and busy.actor_id in(select actor_id from sets) and busy.state='preparing'
        and v.lease_expires_at>clock_timestamp()),
     -- … or runs from an open page (the run's own last sign of life).
     (select max(private.space_catalog_variant_run_life(v.operation_id)) from private.space_catalog_variants v
       join public.team_operations o on o.id=v.operation_id and o.team_id=v.team_id
      where v.set_id in(select id from sets) and o.state in('pending','running'))),
   'now',statement_timestamp()) end
$$;
revoke all on function private.space_sets_computer(uuid,uuid[]) from public,anon,authenticated,service_role;

-- A creation's videos, by its request key: Drive sets or R2 sets, whichever it has.
create or replace function private.request_videos_computer(p_team uuid,p_actor uuid,p_key text)
returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(
  private.video_sets_computer(p_team,array(
   select s.id from private.catalog_generation_intents i
     join private.catalog_video_sets s on s.catalog_intent_id=i.id and s.team_id=i.team_id
    where i.team_id=p_team and (p_actor is null or i.actor_id=p_actor) and i.request_key=p_key)),
  private.space_sets_computer(p_team,array(
   select s.id from private.catalog_generation_intents i
     join private.space_catalog_variant_sets s on s.catalog_intent_id=i.id and s.team_id=i.team_id
    where i.team_id=p_team and (p_actor is null or i.actor_id=p_actor) and i.request_key=p_key)))
$$;
revoke all on function private.request_videos_computer(uuid,uuid,text) from public,anon,authenticated,service_role;

do $presence$
declare d text;
 needle text:=$find$  return detail_value || jsonb_build_object('pendingCatalogName', reserved);$find$;
begin
 select pg_get_functiondef('public.get_launch(uuid,uuid,uuid)'::regprocedure) into d;
 if strpos(d,'request_videos_computer')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then raise exception 'LAUNCH_COMPUTER_PRESENCE_SEAM_CHANGED';end if;
 d:=replace(d,needle,$add$  -- perf-pickup: what the launch's videos wait for (a computer, since when, last seen).
  generation := nullif(detail_value#>>'{generation,id}', '')::uuid;
  detail_value := detail_value || jsonb_build_object('pendingCatalogName', reserved);
  if generation is not null and jsonb_typeof(detail_value->'generation') = 'object' then
    detail_value := coalesce((select jsonb_set(detail_value, '{generation,computer}', y.c) from (
        select private.request_videos_computer(p_team, null, 'launch:' || generation::text || ':catalog') c) y
       where y.c is not null), detail_value);
  end if;
  return detail_value;$add$);
 execute d;
end $presence$;

-- Quick catalogs: each pending/running row of the receipt gains `computer` (null when none of its
-- sets, Drive or R2, waits).
do $quick$
declare d text;
 needle text:=$find$            then jsonb_build_object('done', r.video_done, 'total', r.video_total) end,$find$;
begin
 select pg_get_functiondef('private.quick_catalog_receipt(uuid)'::regprocedure) into d;
 if strpos(d,'request_videos_computer')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then raise exception 'QUICK_CATALOG_COMPUTER_PRESENCE_SEAM_CHANGED';end if;
 d:=replace(d,needle,needle||$add$
          -- perf-pickup: what the row's videos wait for (a computer, since when, last seen).
          'computer', case when r.state in ('pending', 'running') then
            private.request_videos_computer(r.team_id, a.actor_id, 'product-catalog:' || r.child_key) end,$add$);
 execute d;
end $quick$;

commit;
