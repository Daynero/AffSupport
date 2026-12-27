-- «Cancel» of ONE row of a quick-catalog batch leaves the videos of its creation running.
--
-- 20270118300000 made the whole-batch cancel (cancel_quick_catalog_attempt) take down the variation
-- set of every creation that already waits for its videos. The per-row cancel
-- (cancel_quick_catalog_row, US2.6) was not touched: its row shows «canceled» at once, and the
-- computer goes on re-stitching the row's variations (beta 2026-12-19: ffmpeg for twelve minutes
-- after the row was taken away), because the set stays `preparing` and its operations `running`.
--
-- The same helper, now for one ordinal: a creation that waits for its videos (intent
-- `interrupted`, no operation, a `preparing` set) is taken down as the person's own Stop does
-- (service_cancel_space_catalog_variants); the agent's next variant heartbeat is then answered
-- «canceled» and the stitch ends. A creation that moved on, or one the person may not process, is
-- left: «Cancel» itself must not fail for it.
--
-- Forward-only, one seam (refuses to apply if moved; applying twice changes nothing).
begin;

create or replace function private.cancel_waiting_creation_video(p_attempt uuid, p_ordinal integer)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  c record;
  v_done integer := 0;
begin
  for c in
    select i.team_id, i.actor_id, i.request_key
    from private.quick_catalog_attempts as a
    join private.quick_catalog_rows as r on r.attempt_id = a.id
    join private.catalog_generation_intents as i
      on i.request_key = 'product-catalog:' || r.child_key and i.team_id = r.team_id and i.actor_id = a.actor_id
    where a.id = p_attempt and r.ordinal = p_ordinal
      and i.state = 'interrupted' and i.operation_id is null
      and exists (select 1 from private.space_catalog_variant_sets as s
                   where s.catalog_intent_id = i.id and s.state = 'preparing')
  loop
    begin
      perform public.service_cancel_space_catalog_variants(c.team_id, c.actor_id, c.request_key);
      v_done := v_done + 1;
    exception when others then
      raise warning 'cancel_waiting_creation_video: %', sqlerrm;
    end;
  end loop;
  return v_done;
end
$$;
revoke all on function private.cancel_waiting_creation_video(uuid, integer) from public, anon, authenticated, service_role;

do $seam$
declare
  d text := pg_catalog.pg_get_functiondef('public.cancel_quick_catalog_row(uuid,uuid,integer,uuid)'::regprocedure);
  needle constant text := E'  return private.quick_catalog_receipt(attempt.id);';
begin
  if strpos(d, 'cancel_waiting_creation_video') > 0 then return; end if;
  if (length(d) - length(replace(d, needle, ''))) / length(needle) <> 1 then
    raise exception 'CANCEL_QUICK_CATALOG_ROW_SEAM_CHANGED';
  end if;
  d := replace(d, needle,
    E'  -- 20270119600000: the row''s creation that already waits for its videos takes its set down.\n'
    || E'  perform private.cancel_waiting_creation_video(attempt.id, p_ordinal);\n'
    || needle);
  execute d;
end
$seam$;

commit;
