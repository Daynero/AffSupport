-- A quick batch whose space closed before it was made (bulk catalogs audit, independent review
-- №10 and №13).
--
-- №10. The claim did not ask whether the space is open: a row sent in the evening met «no
--      permission» after midnight and ended `failed` for good, with nothing to press after payment.
--      Now the rows of a closed space wait, unclaimed; a row the closing caught in the middle goes
--      back to the line without spending a claim; payment starts them again.
-- №13. The sender's day travelled as a key of the stored request, which a drive-ops worker older
--      than the key refuses as malformed. It is the date of the row's name snapshot, which every
--      worker reads.
--
-- Bodies are patched by anchor on what is live, not rewritten. Rollback: ROLLBACK.md.

-- What payment does for the quick rows of a space. The two hours a row may idle count from now:
-- the time the space stood closed was not the row's.
create or replace function private.wake_space_quick_catalogs(p_team uuid)
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare n integer;
begin
  if not private.team_workspace_allowed(p_team) then return 0; end if;
  with due as (
    select r.attempt_id, r.ordinal
    from private.quick_catalog_rows r
    join private.quick_catalog_attempts a on a.id = r.attempt_id
    where a.team_id = p_team and a.canceled_at is null and r.canceled_at is null
      and r.state in ('pending', 'running')
      and (r.lease_until is null or r.lease_until <= clock_timestamp())
    for update of r skip locked
  )
  update private.quick_catalog_rows r
     set next_attempt_at = clock_timestamp(), idle_since = null
    from due where r.attempt_id = due.attempt_id and r.ordinal = due.ordinal;
  get diagnostics n = row_count;
  -- Never fails its caller (20261230380000); the minute's pass takes the rows anyway.
  if n > 0 then perform private.wake_quick_catalog_drain(); end if;
  return n;
end $function$;
revoke all on function private.wake_space_quick_catalogs(uuid) from public, anon, authenticated;

do $patch$
declare p record; src text; hits integer; k integer;
begin
  -- One function at a time, all its pieces at once: half of a pair does not compile.
  for p in
    select v.proc, array_agg(v.times order by v.n) as times,
           array_agg(v.old order by v.n) as olds, array_agg(v.new order by v.n) as news
    from (values
      -- The rows taken, the next one due and the due ones left: none of a closed space.
      (1, 'public.service_claim_quick_catalog_rows(uuid,integer,uuid,integer,integer)', 3,
$old$where a.canceled_at is null and r.canceled_at is null$old$,
$new$where a.canceled_at is null and private.team_workspace_allowed(a.team_id) and r.canceled_at is null$new$),

      (2, 'public.service_settle_quick_catalog_row(uuid,integer,uuid,text,boolean,boolean,boolean)', 1,
$old$  if catalog is null and not canceled and coalesce(p_yield, false) then
$old$,
$new$  -- 20270305130000: the space closed while the row was being made. It waits for payment.
  if catalog is null and not canceled and p_code = 'PERMISSION_DENIED'
     and not private.team_workspace_allowed(attempt.team_id) then
    update private.quick_catalog_rows
       set state = 'pending', claims = greatest(0, claims - 1), error_code = null, idle_since = null,
           next_attempt_at = clock_timestamp(), lease_owner = null, lease_until = null,
           updated_at = clock_timestamp()
     where attempt_id = p_attempt and ordinal = p_ordinal;
    return true;
  end if;
  if catalog is null and not canceled and coalesce(p_yield, false) then
$new$),

      -- The ten-second net does not wake a drain that has nothing it may take.
      (3, 'private.recovery_safety_net()', 1,
$old$where a.canceled_at is null and r.canceled_at is null$old$,
$new$where a.canceled_at is null and private.team_workspace_allowed(a.team_id) and r.canceled_at is null$new$),

      -- A row that waits for payment is not a stuck one.
      (4, 'private.vady_check_catalog_creation_stuck()', 1,
$old$where q.state = 'pending' and q.canceled_at is null$old$,
$new$where q.state = 'pending' and private.team_workspace_allowed(q.team_id) and q.canceled_at is null$new$),

      -- №13.
      (5, 'public.service_admit_quick_catalogs(uuid,uuid,uuid,jsonb)', 1,
$old$ - 'catalogNameTemplate') || jsonb_build_object('nameSnapshot'$old$,
$new$ - 'catalogNameTemplate' - 'nameDate') || jsonb_build_object('nameSnapshot'$new$),
      (6, 'public.service_admit_quick_catalogs(uuid,uuid,uuid,jsonb)', 1,
$old$'date', to_char(attempt.created_at at time zone 'UTC', 'YYYY-MM-DD')$old$,
$new$'date', case when request->>'nameDate' ~ '^\d{4}-\d{2}-\d{2}$' then request->>'nameDate'
          else to_char(attempt.created_at at time zone 'UTC', 'YYYY-MM-DD') end$new$),

      -- Payment. After the piece of 20270305100000, not inside it: that one applied again would not
      -- find itself and go in twice.
      (7, 'private.restore_tariff_catalog_schedules(uuid)', 1,
$old$  perform private.requeue_space_catalog_publications(p_team);$old$,
$new$  perform private.requeue_space_catalog_publications(p_team);
  perform private.wake_space_quick_catalogs(p_team);$new$)
    ) as v(n, proc, times, old, new) group by v.proc order by min(v.n)
  loop
    src := pg_get_functiondef(p.proc::regprocedure);
    for k in 1 .. cardinality(p.olds) loop
      if strpos(src, p.news[k]) > 0 then continue; end if;
      hits := (length(src) - length(replace(src, p.olds[k], ''))) / length(p.olds[k]);
      if hits <> p.times[k] then
        raise exception 'PATCH_ANCHOR_CHANGED' using detail = p.proc || ' #' || k || ': ' || hits;
      end if;
      src := replace(src, p.olds[k], p.news[k]);
    end loop;
    execute src;
  end loop;
end $patch$;
