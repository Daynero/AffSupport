-- A round is not handed to a computer that has been silent for two hours, and the catalog says
-- that its video stayed because the computer does not answer.
--
-- Production 2026-12-10, space ec7bc82c (Drive): since 2026-12-08 no video set of its rounds
-- reaches `ready` (on 12-05..12-07 they did). Adoption
-- (`public.service_adopt_catalog_variant_round`) counts as executors every delegation of the
-- catalog's actor that is not revoked and not expired, whatever it did last. Delegation 7cc4a838
-- (installation 6650b1ad) last claimed on 2026-12-07 21:35. So AGENT_REQUIRED never comes: every
-- round makes a set and binds it to the silent Mac, the variants stand `queued`, after 10 minutes
-- the video deadline (20261230620000) cancels the set and the round ends `partial`. The manager
-- reads «Відео попереднє», the history «Таблицю оновлено»; nothing tells the person that the
-- computer is gone. Space 2febab06 shows the same.
--
-- (a) Adoption takes a computer only if it showed life in the last two hours: a claim, a probe or
-- a rotation of its background work, the creation of its delegation, or a beat of a variant it is
-- making (a computer busy with a long video does not claim).
--
-- Why two hours. The agent journal on production, 14 days to 2026-12-10, 45 computers with
-- background work; silence is the gap between two records of one computer. How often a computer
-- that has been silent for a time is back within the next 10 minutes — the time the deadline
-- gives a bound set before it cancels it:
--   silent 20 min -> 31 % (424 of 1 382)      silent 3 h  -> 2.4 % (6 of 251)
--   silent 30 min -> 15 % (139 of 958)        silent 6 h  -> 1.9 % (3 of 155)
--   silent 1 h    -> 36 % (246 of 676)        silent 12 h -> 1.2 % (1 of 84)
--   silent 2 h    -> 3.9 % (12 of 308)        silent 24 h -> 3.8 % (1 of 26)
-- A sleeping Mac wakes in the dark every 30–60 minutes (20261230610000), which is the rise at one
-- hour. Under two hours a bound set has a real chance and nothing changes. Past two hours 96 sets
-- of 100 were made only to be cancelled. The four are not lost either: a round that is not adopted
-- is offered again every 1–2 minutes (`private.note_catalog_variant_round_wait`), and the first
-- claim of a computer that wakes makes it present.
--
-- With no such computer the round takes the path it already has for «no computer»
-- (AGENT_REQUIRED): no set is made, the round waits 10 minutes (a person's own: 30), then the
-- table is updated and the round ends `partial` (20261230620000, 20261230660000).
--
-- (b) The reason goes with the result. When the deadline defers a round and its computer has not
-- shown life for three minutes (the deadline's own measure of a working computer), the attempt
-- gets `actual_changes._videoKeptReason = 'COMPUTER_SILENT'` and `_computerSeenAt` — when the
-- computer was last seen, absent if it never was. Keys that begin with `_` outlive the worker's
-- summary (20261207210000), as for `PUBLICATION_HELD` (20261231934000). A round deferred while its
-- computer works (45 minutes were not enough) gets no reason: its video is simply not ready.
-- The manager's snapshot row carries the same for the catalog's latest round as `video_kept`
-- (advisory, like the other runtime fields: an older web ignores it). For a silent computer it is
-- given only while the computer stays silent, so the row never says «does not answer» about a
-- computer that is back.
--
-- Three seams, each found in the live body (a seam that moved stops the migration):
-- `public.service_adopt_catalog_variant_round`, `private.defer_catalog_round_videos`,
-- `private.catalog_manager_runtime`. Additive and idempotent.

begin;

create or replace function private.catalog_executor_silence_limit() returns interval
language sql immutable set search_path = '' as $$ select interval '2 hours' $$;
revoke all on function private.catalog_executor_silence_limit()
  from public, anon, authenticated, service_role;

-- When a person's computer last showed life in a space; any of the person's computers when
-- p_installation is null. Null when there is none.
create or replace function private.catalog_executor_last_seen(
  p_team uuid, p_actor uuid, p_installation uuid
) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select greatest(
    (select max(greatest(coalesce(d.last_claim_at, '-infinity'), coalesce(d.last_probe_at, '-infinity'),
                         coalesce(d.last_rotation_at, '-infinity'), d.created_at))
       from private.team_recovery_delegations as d
      where d.team_id = p_team and d.actor_id = p_actor and d.revoked_at is null
        and (p_installation is null or d.installation_id = p_installation)),
    (select max(v.heartbeat_at)
       from private.catalog_video_sets as s
       join private.catalog_video_variants as v on v.video_set_id = s.id and v.state = 'working'
      where s.team_id = p_team and s.actor_id = p_actor
        and s.state in ('accepted', 'preparing', 'unknown')
        and (p_installation is null or s.executor_id = p_installation)))
$$;
revoke all on function private.catalog_executor_last_seen(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

-- Called by the video deadline just before it releases the round for the ordinary write.
create or replace function private.note_catalog_round_computer_silent(p_attempt uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare n private.catalog_variant_round_snapshots%rowtype;
  r private.catalog_updater_variant_requests%rowtype; seen timestamptz;
begin
  select * into n from private.catalog_variant_round_snapshots where attempt_id = p_attempt;
  if n.attempt_id is null then return; end if;
  select * into r from private.catalog_updater_variant_requests where attempt_id = p_attempt;
  if r.request_id is null then
    -- Not adopted. Only «no computer» is a computer's silence; two computers in conflict or an
    -- old Soty have their own words.
    if n.failure_code is distinct from 'AGENT_REQUIRED' then return; end if;
    seen := private.catalog_executor_last_seen(n.team_id, n.actor_id, null);
  else
    seen := greatest(
      private.catalog_executor_last_seen(r.team_id, r.actor_id, r.executor_id),
      (select max(v.heartbeat_at) from private.catalog_video_variants as v
        where v.video_set_id in (select x.set_id from private.catalog_round_sets(r.set_id) as x)));
  end if;
  -- The computer is there; its video was only not ready in time.
  if seen > clock_timestamp() - interval '3 minutes' then return; end if;
  update public.team_catalog_update_attempts
     set actual_changes = coalesce(actual_changes, '{}'::jsonb) || jsonb_strip_nulls(
           jsonb_build_object('_videoKeptReason', 'COMPUTER_SILENT', '_computerSeenAt', seen))
   where attempt_id = p_attempt and result = 'running';
end $$;
revoke all on function private.note_catalog_round_computer_silent(uuid)
  from public, anon, authenticated, service_role;

-- What the manager's row says about the catalog's latest round, when that round kept the video
-- for a reason a person can act on.
create or replace function private.catalog_video_kept_note(p_team uuid, p_catalog uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case
    when a.result = 'partial' and a.actual_changes ->> '_videoKeptReason' = 'PUBLICATION_HELD' then
      jsonb_build_object('reason', 'PUBLICATION_HELD')
    when a.result = 'partial' and a.actual_changes ->> '_videoKeptReason' = 'COMPUTER_SILENT'
      -- Only while the computer stays silent.
      and not coalesce((
        select private.catalog_executor_last_seen(p_team, n.actor_id, null) > a.ended_at
        from private.catalog_variant_round_snapshots as n where n.attempt_id = a.attempt_id), false) then
      jsonb_strip_nulls(jsonb_build_object('reason', 'COMPUTER_SILENT',
        'computerSeenAt', a.actual_changes ->> '_computerSeenAt'))
  end
  from (select x.attempt_id, x.result, x.actual_changes, x.ended_at
          from public.team_catalog_update_attempts as x
         where x.catalog_material_id = p_catalog and x.team_id = p_team
         order by x.started_at desc limit 1) as a
$$;
revoke all on function private.catalog_video_kept_note(uuid, uuid)
  from public, anon, authenticated, service_role;

do $adopt$
declare d text;
 needle constant text := $find$ select count(*)::integer,min(d.installation_id::text)::uuid into executors,host from private.team_recovery_delegations d where d.team_id=p_team and d.actor_id=p_actor and d.revoked_at is null and d.expires_at>clock_timestamp()and(p_executor is null or d.installation_id=p_executor);$find$;
begin
 select pg_get_functiondef('public.service_adopt_catalog_variant_round(uuid,uuid,uuid,uuid,uuid)'::regprocedure) into d;
 if strpos(d,'catalog_executor_silence_limit')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then
  raise exception 'CATALOG_ADOPT_EXECUTOR_SEAM_MOVED';
 end if;
 d:=replace(d,needle,$add$ -- 20261231934500: a computer silent for longer than the limit is not there; the round waits as for no computer.
 select count(*)::integer,min(d.installation_id::text)::uuid into executors,host from private.team_recovery_delegations d where d.team_id=p_team and d.actor_id=p_actor and d.revoked_at is null and d.expires_at>clock_timestamp()and(p_executor is null or d.installation_id=p_executor)and private.catalog_executor_last_seen(d.team_id,d.actor_id,d.installation_id)>clock_timestamp()-private.catalog_executor_silence_limit();$add$);
 execute d;
end $adopt$;

do $defer$
declare d text;
 needle constant text := $find$   update private.catalog_variant_round_snapshots set regular_released=true,video_deferred_at=clock_timestamp()
    where attempt_id=c.attempt_id;$find$;
begin
 select pg_get_functiondef('private.defer_catalog_round_videos(integer)'::regprocedure) into d;
 if strpos(d,'note_catalog_round_computer_silent')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then
  raise exception 'CATALOG_DEADLINE_REASON_SEAM_MOVED';
 end if;
 d:=replace(d,needle,$add$   -- 20261231934500: the result says when the video stayed because the computer is silent.
   perform private.note_catalog_round_computer_silent(c.attempt_id);
$add$||needle);
 execute d;
end $defer$;

do $runtime$
declare d text;
 needle constant text := $find$  'round_next_attempt_at',case when i.round_due_at is not null then i.next_attempt_at end,$find$;
begin
 select pg_get_functiondef('private.catalog_manager_runtime(uuid,uuid,uuid)'::regprocedure) into d;
 if strpos(d,'catalog_video_kept_note')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then
  raise exception 'CATALOG_RUNTIME_VIDEO_KEPT_SEAM_MOVED';
 end if;
 d:=replace(d,needle,$add$  -- 20261231934500: why the catalog's latest round kept the previous video.
  'video_kept',private.catalog_video_kept_note(p_team,p_catalog),
$add$||needle);
 execute d;
end $runtime$;

commit;
