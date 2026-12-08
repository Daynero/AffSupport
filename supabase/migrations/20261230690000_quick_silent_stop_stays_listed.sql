-- perf-pickup (2026-12-08): a quick-catalog batch stopped by a week without its computer stays in
-- the person's history.
--
-- Found by perf-bench on beta: 20261230670000 stops such a row the way a person's cancel does (the
-- row settles `canceled`) and records why in private.agent_silence_quick_stops. The history list
-- (public.list_quick_catalog_attempts) counts only rows that are not canceled and drops a batch
-- with none (`having count(*) filter (where r.state <> 'canceled') > 0`) — right for a batch the
-- person canceled, wrong here: when the week stopped every row of a batch, its card vanished, and
-- with it the one place that says «stopped: the computer did not answer for 7 days».
--
-- Now a row the week stopped counts as one of the batch's (its `total`), and the item says how
-- many were so stopped (`stopped`, a new field older pages ignore). A row the person canceled is
-- left out as before; the receipt already names each stopped row (`stoppedFor`, 670000).
--
-- Additive and idempotent: three seams in one function, each refuses to apply if it moved.
-- Rollback: ROLLBACK.md.
begin;

do $list$
declare
 d text;
 join_needle text:=$find$    join private.quick_catalog_rows r on r.attempt_id = a.id and r.team_id = a.team_id
    where a.team_id = p_team and a.actor_id = actor and a.canceled_at is null$find$;
 count_needle text:=$find$count(*) filter (where r.state <> 'canceled')$find$;
 json_needle text:=$find$'active', active, 'names', names$find$;
 n_join integer; n_count integer; n_json integer;
begin
 select pg_get_functiondef('public.list_quick_catalog_attempts(uuid,integer,timestamptz,uuid)'::regprocedure) into d;
 if strpos(d,'agent_silence_quick_stops')>0 then return;end if;
 n_join:=(length(d)-length(replace(d,join_needle,'')))/length(join_needle);
 n_count:=(length(d)-length(replace(d,count_needle,'')))/length(count_needle);
 n_json:=(length(d)-length(replace(d,json_needle,'')))/length(json_needle);
 -- `total` and the `having` that drops a batch with no row of its own.
 if n_join<>1 or n_count<>2 or n_json<>1 then
  raise exception 'QUICK_LIST_SILENT_STOP_SEAM_CHANGED (join %, count %, json %)',n_join,n_count,n_json;
 end if;
 d:=replace(d,join_needle,$add$    join private.quick_catalog_rows r on r.attempt_id = a.id and r.team_id = a.team_id
    -- perf-pickup: a row stopped by a week without its computer stays the batch's.
    left join private.agent_silence_quick_stops x on x.attempt_id = r.attempt_id and x.ordinal = r.ordinal
    where a.team_id = p_team and a.actor_id = actor and a.canceled_at is null$add$);
 d:=replace(d,count_needle,$add$count(*) filter (where r.state <> 'canceled' or x.attempt_id is not null)$add$);
 d:=replace(d,$find$      count(*) filter (where r.state in ('pending', 'running')) as active$find$,
   $add$      count(*) filter (where r.state in ('pending', 'running')) as active,
      count(*) filter (where x.attempt_id is not null) as stopped$add$);
 if strpos(d,'as stopped')=0 then raise exception 'QUICK_LIST_SILENT_STOP_SEAM_CHANGED (active)';end if;
 d:=replace(d,json_needle,$add$'active', active, 'stopped', stopped, 'names', names$add$);
 execute d;
end $list$;

commit;
