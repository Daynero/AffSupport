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
-- Advisory only; an older web ignores it. Each function patched at one seam; refuses to apply if it moved;
-- applying twice changes nothing. Rollback: see ROLLBACK.md.
begin;

do $presence$
declare d text;
 needle text:=$find$  return detail_value || jsonb_build_object('pendingCatalogName', reserved);$find$;
begin
 select pg_get_functiondef('public.get_launch(uuid,uuid,uuid)'::regprocedure) into d;
 if strpos(d,'video_sets_computer')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then raise exception 'LAUNCH_COMPUTER_PRESENCE_SEAM_CHANGED';end if;
 d:=replace(d,needle,$add$  -- perf-pickup: what the launch's videos wait for (a computer, since when, last seen).
  generation := nullif(detail_value#>>'{generation,id}', '')::uuid;
  detail_value := detail_value || jsonb_build_object('pendingCatalogName', reserved);
  if generation is not null and jsonb_typeof(detail_value->'generation') = 'object' then
    detail_value := coalesce((select jsonb_set(detail_value, '{generation,computer}', y.c) from (
        select private.video_sets_computer(p_team, array(
          select s.id from private.catalog_video_sets s
            join private.catalog_generation_intents i on i.id = s.catalog_intent_id and i.team_id = s.team_id
           where i.team_id = p_team and i.request_key = 'launch:' || generation::text || ':catalog')) c) y
       where y.c is not null), detail_value);
  end if;
  return detail_value;$add$);
 execute d;
end $presence$;

-- Quick catalogs: each pending/running row of the receipt gains `computer` (null when none of its
-- Drive sets waits; an R2 space's sets are handed to the open page and are not counted here).
do $quick$
declare d text;
 needle text:=$find$            then jsonb_build_object('done', r.video_done, 'total', r.video_total) end,$find$;
begin
 select pg_get_functiondef('private.quick_catalog_receipt(uuid)'::regprocedure) into d;
 if strpos(d,'video_sets_computer')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then raise exception 'QUICK_CATALOG_COMPUTER_PRESENCE_SEAM_CHANGED';end if;
 d:=replace(d,needle,needle||$add$
          -- perf-pickup: what the row's videos wait for (a computer, since when, last seen).
          'computer', case when r.state in ('pending', 'running') then private.video_sets_computer(r.team_id, array(
            select s.id from private.catalog_generation_intents i
              join private.catalog_video_sets s on s.catalog_intent_id = i.id and s.team_id = i.team_id
             where i.team_id = r.team_id and i.actor_id = a.actor_id
               and i.request_key = 'product-catalog:' || r.child_key)) end,$add$);
 execute d;
end $quick$;

commit;
