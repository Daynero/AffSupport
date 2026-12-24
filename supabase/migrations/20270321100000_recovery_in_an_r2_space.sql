-- What payment brings back in an R2 space (bulk catalogs, left-overs).
--
-- 1. private.dispatch_workspace_recovery asked every preview, archive and clean-up of a paused space
--    for a connected Drive. An R2 space has none, so each stood `waiting_drive` for good, and the
--    person was told to connect a Google Drive their space does not use. In R2 nothing is dispatched
--    for them: the queues of the space's own storage are gated by its access and go on by
--    themselves, so the pause is over for the item the moment the space is open. Items stuck
--    already are taken by the next minute's sweep, which asks `waiting_dependency` again.
-- 2. A row of a quick batch refused while its space was closed, and settled a moment after the
--    payment, met an open space: 20270305130000 did not know it and the row ended `failed`. It goes
--    round again while the payment is fresh. The claim is spent, so a real refusal still ends.
--
-- Bodies are patched by anchor on what is live, not rewritten. Rollback: ROLLBACK.md.
do $patch$
declare p record; src text; hits integer; k integer;
begin
  for p in
    select v.proc, array_agg(v.old order by v.n) as olds, array_agg(v.new order by v.n) as news
    from (values
      (1, 'private.dispatch_workspace_recovery(uuid)',
$old$      if not exists(select 1 from public.team_drive_connections where team_id=p_team and state='connected') then outcome:='waiting_drive'; end if;$old$,
$new$      if private.space_is_r2(p_team) then
        update private.workspace_recovery_items set state='completed',stage='terminal',reason_code=null,
          finished_at=clock_timestamp(),updated_at=clock_timestamp() where id=entry.item_id;
        continue;
      elsif not exists(select 1 from public.team_drive_connections where team_id=p_team and state='connected') then outcome:='waiting_drive'; end if;$new$),
      (2, 'public.service_settle_quick_catalog_row(uuid,integer,uuid,text,boolean,boolean,boolean)',
$old$  if catalog is null and not canceled and coalesce(p_yield, false) then
$old$,
$new$  -- 20270321100000: paid for between the refusal and this answer.
  if catalog is null and not canceled and p_code = 'PERMISSION_DENIED'
     and exists (select 1 from private.workspace_recoveries paid
                  where paid.team_id = attempt.team_id
                    and paid.registered_at > clock_timestamp() - interval '15 minutes')
     and row_record.claims < 5 then
    update private.quick_catalog_rows
       set state = 'pending', error_code = null, idle_since = null,
           next_attempt_at = clock_timestamp() + interval '10 seconds', lease_owner = null,
           lease_until = null, updated_at = clock_timestamp()
     where attempt_id = p_attempt and ordinal = p_ordinal;
    return true;
  end if;
  if catalog is null and not canceled and coalesce(p_yield, false) then
$new$)
    ) as v(n, proc, old, new) group by v.proc order by min(v.n)
  loop
    src := pg_get_functiondef(p.proc::regprocedure);
    for k in 1 .. cardinality(p.olds) loop
      if strpos(src, p.news[k]) > 0 then continue; end if;
      hits := (length(src) - length(replace(src, p.olds[k], ''))) / length(p.olds[k]);
      if hits <> 1 then
        raise exception 'PATCH_ANCHOR_CHANGED' using detail = p.proc || ' #' || k || ': ' || hits;
      end if;
      src := replace(src, p.olds[k], p.news[k]);
    end loop;
    execute src;
  end loop;
end $patch$;
