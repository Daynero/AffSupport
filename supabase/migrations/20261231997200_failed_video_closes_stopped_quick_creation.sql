-- Vady 2026-12-12 (#10, prod 9a4ed457): a quick-catalog creation whose person stopped the attempt
-- (row `canceled`, 08.12 19:37) kept being resumed for four days with a variation out of its three
-- runs. creation_close_plan answered NULL for a canceled row with every reason but `stale`
-- («the row's own cancel ends it»), but that cancel never reached the creation: it stood
-- `interrupted` with its set `preparing`. The failed-video sweep now closes it too (the person's
-- Stop on the set; close_catalog_creation never touches a canceled row, only pending/running ones).
-- A creation held by a live lease is still `busy`; the other reasons keep the old answer.
do $patch$
declare d text;
  needle text := $find$    elsif v_row_canceled then
      -- The person stopped it: the row's own cancel ends it.
      return null;$find$;
begin
  select pg_get_functiondef('private.creation_close_plan(uuid,text)'::regprocedure) into d;
  if strpos(d, needle) = 0 then raise exception 'CREATION_CLOSE_PLAN_SEAM_MOVED'; end if;
  d := replace(d, needle, $replace$    elsif v_row_canceled and p_reason <> 'video_failed' then
      -- The person stopped it: the row's own cancel ends it. A video that failed for good is
      -- closed anyway: the cancel did not always reach the creation (prod 9a4ed457).
      return null;$replace$);
  execute d;
end $patch$;
