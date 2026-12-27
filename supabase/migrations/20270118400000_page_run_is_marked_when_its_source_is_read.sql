-- A page's run is marked alive each time its computer trades the source ticket.
--
-- 20270118300000 lets the sweep take a page run again after thirty minutes without a sign of life.
-- The independent review found that reading the source was no sign of life: the sweep looks at
-- when the run was opened, handed out and uploaded to, never at its ticket being used. The agent
-- reads the source in pieces and trades the ticket again each time the read grant lapses (at most
-- ten minutes: process.ts, SOURCE_TICKET_USES), so a slow read of a large source, or one paused
-- on the way, went silent for the sweep while it was working.
--
-- private.consume_team_transfer_grant now also touches the open operation of a `process_input`
-- ticket (`updated_at`, which private.space_catalog_variant_run_life already reads). It changes
-- nothing else: the trigger on team_operations fire on `state`, not on this column.
-- Not covered, and said so: a render that runs for more than thirty minutes on the computer after
-- the source was read and before the output upload starts. That needs a heartbeat of the render
-- itself.
--
-- Forward-only, one seam (refuses to apply if moved; applying twice changes nothing).
begin;

do $seam$
declare
  d text := pg_catalog.pg_get_functiondef('private.consume_team_transfer_grant(bytea,text)'::regprocedure);
  needle constant text := E'  update private.team_transfer_grants\n  set uses = uses + 1\n  where id = grant_row.id;\n';
begin
  if strpos(d, 'process_input'' and grant_row.operation_id is not null') > 0 then return; end if;
  if (length(d) - length(replace(d, needle, ''))) / length(needle) <> 1 then
    raise exception 'CONSUME_TRANSFER_GRANT_SEAM_CHANGED';
  end if;
  d := replace(d, needle, needle
    || E'\n  -- 20270118400000: the source read of a run is a sign that its computer is on it.\n'
    || E'  if grant_row.purpose = ''process_input'' and grant_row.operation_id is not null then\n'
    || E'    update public.team_operations\n'
    || E'       set updated_at = clock_timestamp()\n'
    || E'     where id = grant_row.operation_id and state in (''pending'', ''running'');\n'
    || E'  end if;\n');
  execute d;
end
$seam$;

commit;
