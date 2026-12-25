-- Vady 2026-12-13 (bf7d77e6, work place R2): private.close_catalog_creation also writes to a quick
-- row that had ALREADY failed (to replace the general PROCESS_FAILED with the code the video
-- failed with), and it stamped updated_at = now. When 20261231997200 let the sweep close two
-- attempts their person had stopped on 09.12, the rows read as failures of 13.12 and
-- catalog.creation_failed reported them as new. updated_at is when the row failed: closing its
-- creation later does not move it. A row that was still pending or running is stamped as before.
-- Forward-only; reverse steps in ROLLBACK.md.
do $patch$
declare d text;
  needle constant text := $find$             updated_at = clock_timestamp()
       where attempt_id = v_row.attempt_id and ordinal = v_row.ordinal$find$;
begin
  select pg_get_functiondef('private.close_catalog_creation(uuid,text,text)'::regprocedure) into d;
  if length(d) - length(replace(d, needle, '')) <> length(needle) then
    raise exception 'CREATION_CLOSE_ROW_SEAM_MOVED';
  end if;
  execute replace(d, needle, $replace$             updated_at = case when state = 'failed' then updated_at else clock_timestamp() end
       where attempt_id = v_row.attempt_id and ordinal = v_row.ordinal$replace$);
end $patch$;
