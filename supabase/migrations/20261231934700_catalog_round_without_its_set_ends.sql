-- A round that needs its own video set ends at the video deadline; it is not sent on without it.
--
-- The video deadline (`private.defer_catalog_round_videos`, 20261230620000, 20261230660000) lets
-- a round whose computer does not make its videos update the table with the previous video. A
-- round that adds products on a video-set target cannot do that: its new rows come only with its
-- own ready set (`private.catalog_nonvideo_update_context`, 20261207178000). Released without the
-- set, the ordinary write answered CATALOG_PUBLICATION_PENDING on each of its five tries
-- (20261231931000), the round ended `failed` with that code 36 minutes later, and it did so on
-- every slot: the table was never updated and the reason shown was not the reason.
-- Read from the code; not measured on production (the read role does not see the attempts).
--
-- Now the deadline does not release such a round (`private.catalog_round_needs_its_set`,
-- 20261231934000; a 'source' target grows without a set and is deferred as before). It ends it
-- there, `failed` — nothing was written, so it is not `partial` — through
-- `private.close_catalog_variant_round` (20261224200000: the request and its sets cancelled, the
-- code on the catalog, the item free), and the reason stays beside the result in
-- `actual_changes._videoKeptReason`, the key of 20261231934000 and 20261231934500:
--   * the computer is silent (no sign of life for three minutes — the deadline's own measure — or
--     no computer at all): COMPUTER_SILENT and `_computerSeenAt`. The code is the one
--     `settle_catalog_round_limits` (20261224220000) gives a computer that does not take its
--     work: what the computer itself reported (`agent_block_code`), else AGENT_STALLED;
--     AGENT_REQUIRED when the person has no background work in the space;
--   * the round was not taken because two computers are in conflict or Soty is too old: that
--     code. The code is the reason; there is no key;
--   * the computer works and the round's time is over (45 minutes; a person's own round: 2
--     hours): VIDEO_NOT_READY, code PROCESS_FAILED.
-- The released web has a sentence for each of these codes.
--
-- While the computer is there and the round's time is not over, the round keeps its place. The
-- deadline's «no beat of a variant for three minutes» is also true of a set that waits in the
-- queue of a working computer, and «not adopted» of a round whose computer came back a minute ago
-- (it is offered again every 1–15 minutes and ends by itself after 2 hours,
-- `private.note_catalog_variant_round_wait`). For another round that costs one round's video; for
-- this one it would cost the round. Such a round is left out of the deadline's list rather than
-- passed over inside it: the list is the ten oldest, and rounds that only wait would hold the
-- places of rounds that are due.
--
-- Two seams in `private.defer_catalog_round_videos(integer)`, each found in the live body (a seam
-- that moved stops the migration). Additive and idempotent.

begin;

-- When the round's computer last showed life: the one the round is bound to, or any of the
-- person's while no computer has taken it. Null when there is none.
create or replace function private.catalog_round_computer_seen(p_attempt uuid) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select case when r.request_id is null
    then private.catalog_executor_last_seen(n.team_id, n.actor_id, null)
    else greatest(
      private.catalog_executor_last_seen(r.team_id, r.actor_id, r.executor_id),
      (select max(v.heartbeat_at) from private.catalog_video_variants as v
        where v.video_set_id in (select x.set_id from private.catalog_round_sets(r.set_id) as x)))
    end
  from private.catalog_variant_round_snapshots as n
  left join private.catalog_updater_variant_requests as r on r.attempt_id = n.attempt_id
  where n.attempt_id = p_attempt
$$;
revoke all on function private.catalog_round_computer_seen(uuid)
  from public, anon, authenticated, service_role;

-- What the video deadline does with a round that needs its own set. Null: the round does not
-- need one (the deadline defers its video as before). {"keep": true}: its computer is there and
-- its time is not over. Else how it ends: {"code", "reason"?, "computerSeenAt"?}.
create or replace function private.catalog_round_set_verdict(p_attempt uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case
    when not private.catalog_round_needs_its_set(p_attempt) then null
    -- Not taken, and not for want of a computer: the code is the reason.
    when r.request_id is null and n.failure_code is distinct from 'AGENT_REQUIRED' then
      jsonb_build_object('code', coalesce(n.failure_code, 'PROCESS_FAILED'))
    when s.seen > clock_timestamp() - interval '3 minutes' then
      case when r.request_id is null
             or a.started_at >= clock_timestamp() - case when a.trigger_kind = 'schedule'
                  then interval '45 minutes' else interval '2 hours' end
        then jsonb_build_object('keep', true)
        else jsonb_build_object('code', 'PROCESS_FAILED', 'reason', 'VIDEO_NOT_READY')
      end
    else jsonb_strip_nulls(jsonb_build_object(
      'reason', 'COMPUTER_SILENT', 'computerSeenAt', s.seen,
      'code', coalesce((
        select case when d.agent_block_code ~ '^[A-Z_]{2,64}$' then d.agent_block_code
                    else 'AGENT_STALLED' end
          from private.team_recovery_delegations as d
         where d.team_id = n.team_id and d.actor_id = coalesce(r.actor_id, n.actor_id)
           and d.revoked_at is null and d.expires_at > clock_timestamp()
           and (r.executor_id is null or d.installation_id = r.executor_id)
         order by d.created_at desc limit 1), 'AGENT_REQUIRED')))
  end
  from private.catalog_variant_round_snapshots as n
  join public.team_catalog_update_attempts as a on a.attempt_id = n.attempt_id
  left join private.catalog_updater_variant_requests as r on r.attempt_id = n.attempt_id
  cross join lateral (select private.catalog_round_computer_seen(n.attempt_id) as seen) as s
  where n.attempt_id = p_attempt
$$;
revoke all on function private.catalog_round_set_verdict(uuid)
  from public, anon, authenticated, service_role;

create or replace function private.catalog_round_keeps_its_time(p_attempt uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((private.catalog_round_set_verdict(p_attempt) ->> 'keep')::boolean, false)
$$;
revoke all on function private.catalog_round_keeps_its_time(uuid)
  from public, anon, authenticated, service_role;

-- Ends the round as its verdict says and returns the code; null when the round stays. The caller
-- holds the locks of the deadline (updater, item, attempt, request, snapshot).
create or replace function private.end_catalog_round_without_its_set(p_attempt uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v jsonb := private.catalog_round_set_verdict(p_attempt);
begin
  if v is null or v ? 'keep' then return null; end if;
  -- Before the end: the reason is written on a round that still runs.
  update public.team_catalog_update_attempts
     set actual_changes = coalesce(actual_changes, '{}'::jsonb) || jsonb_strip_nulls(
           jsonb_build_object('_videoKeptReason', v -> 'reason', '_computerSeenAt', v -> 'computerSeenAt'))
   where attempt_id = p_attempt and result = 'running' and v ? 'reason';
  perform private.close_catalog_variant_round(p_attempt, v ->> 'code');
  return v ->> 'code';
end $$;
revoke all on function private.end_catalog_round_without_its_set(uuid)
  from public, anon, authenticated, service_role;

do $deadline$
declare d text;
 listed constant text := $find$    and not private.settle_row_deferred('catalog_round_video_deadline',s.attempt_id)$find$;
 released constant text := $find$   if r.request_id is not null then
    perform private.hold_catalog_updater_variant_publication(r);$find$;
begin
 select pg_get_functiondef('private.defer_catalog_round_videos(integer)'::regprocedure) into d;
 if strpos(d,'end_catalog_round_without_its_set')>0 then return;end if;
 if (length(d)-length(replace(d,listed,'')))/length(listed)<>1
    or (length(d)-length(replace(d,released,'')))/length(released)<>1 then
  raise exception 'CATALOG_DEADLINE_OWN_SET_SEAM_MOVED';
 end if;
 d:=replace(d,listed,$add$    -- 20261231934700: a round that needs its own set keeps its place while its computer is there.
    and not private.catalog_round_keeps_its_time(s.attempt_id)
$add$||listed);
 d:=replace(d,released,$add$   -- 20261231934700: a round that needs its own set has no table to write without it; it ends here.
   if private.catalog_round_needs_its_set(c.attempt_id) then
    if private.end_catalog_round_without_its_set(c.attempt_id) is not null then
     perform private.clear_settle_row_failure('catalog_round_video_deadline',c.attempt_id);
     done:=done+1;
    end if;
    continue;
   end if;
$add$||released);
 execute d;
end $deadline$;

commit;
