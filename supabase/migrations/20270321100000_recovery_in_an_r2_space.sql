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
--    When a space was opened is written down here, for every space: private.workspace_recoveries
--    knows only the ones a pause was recorded for, and a space of quick catalogs alone has none.
-- 3. «Cancel» of a batch with something ready stopped the rows in the line and left the ones it had
--    stopped for a silent computer. The form had those back already, so «Retry» in the old batch
--    made the same catalog a second time. They are canceled with the rest.
--
-- Bodies are patched by anchor on what is live, not rewritten. Rollback: ROLLBACK.md.
set local lock_timeout = '1950ms';

create table if not exists private.space_openings (
  team_id uuid primary key references public.teams(id) on delete cascade,
  opened_at timestamptz not null default clock_timestamp()
);
alter table private.space_openings enable row level security;
alter table private.space_openings force row level security;
revoke all on private.space_openings from public, anon, authenticated, service_role;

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
$old$  -- 20270305130000: the space closed while the row was being made. It waits for payment.
$old$,
-- Before that piece, not inside it: that one applied again would not find itself and go in twice.
$new$  -- 20270321100000: paid for between the refusal and this answer.
  if catalog is null and not canceled and p_code = 'PERMISSION_DENIED'
     and private.team_workspace_allowed(attempt.team_id)
     and exists (select 1 from private.space_openings paid
                  where paid.team_id = attempt.team_id
                    and paid.opened_at > clock_timestamp() - interval '15 minutes')
     and row_record.claims < 5 then
    update private.quick_catalog_rows
       set state = 'pending', error_code = null, idle_since = null,
           next_attempt_at = clock_timestamp() + interval '10 seconds', lease_owner = null,
           lease_until = null, updated_at = clock_timestamp()
     where attempt_id = p_attempt and ordinal = p_ordinal;
    return true;
  end if;
  -- 20270305130000: the space closed while the row was being made. It waits for payment.
$new$),
      -- Every payment comes through here, in the transaction that opens the space.
      (3, 'private.wake_space_quick_catalogs(uuid)',
$old$  if not private.team_workspace_allowed(p_team) then return 0; end if;
$old$,
$new$  if not private.team_workspace_allowed(p_team) then return 0; end if;
  insert into private.space_openings(team_id) values (p_team)
    on conflict (team_id) do update set opened_at = excluded.opened_at;
$new$),
      (4, 'public.cancel_quick_catalog_unfinished(uuid,uuid,uuid)',
$old$     where r.attempt_id = v_attempt and r.state in ('pending', 'running') order by r.ordinal$old$,
$new$     where r.attempt_id = v_attempt and (r.state in ('pending', 'running')
       -- 20270321100000: stopped for a silent computer, «Retry» still stands at it.
       or (r.state = 'failed' and exists (
            select 1 from private.catalog_generation_intents ri
              join private.creation_closures rc on rc.intent_id = ri.id
             where ri.team_id = r.team_id and ri.actor_id = actor
               and ri.request_key = 'product-catalog:' || r.child_key
               and rc.reason = 'no_computer'
               and ri.state not in ('registered', 'canceled', 'cleanup_pending')))) order by r.ordinal$new$)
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
