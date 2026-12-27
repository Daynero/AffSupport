-- `private.cleanup_cron_history` read the whole of `cron.job_run_details` every five minutes: it took
-- the first 500 expired rows in `runid` order, and there are almost never 500 of them, so the limit
-- never stopped the scan. Beta, 2026-12-23: 342 858 rows, 67 978 buffers and 147 ms to find 12 rows.
--
-- pg_cron takes `runid` from a sequence when it writes the row and `start_time` after that, so
-- expired rows can only stand at the low end of the primary key. The cleaner now walks the key in
-- pages of 500 and stops at the page where runs younger than the cutoff begin. The rule that picks a
-- row is the same, letter for letter: an ended run (`succeeded`, `failed`) whose `end_time` is more
-- than seven days old, lowest `runid` first, at most 500 a call. Rows it never removed (no
-- `end_time`: a run lost to a restart) stay, are stepped over and cannot stop the walk.
--
-- Two differences are possible. A run that waited more than ten minutes between its row and its
-- start may stop the walk early; what stands behind it goes once its own start is seven days old.
-- And if the sequence ever starts again below old rows (pg_cron re-created, its history kept), those
-- old rows stay until somebody deletes them: ROLLBACK.md has the statement.
--
-- Same signature, lock, answer, grants and schedule. Rollback: ROLLBACK.md.
begin;

do $guard$
declare
  body text;
begin
  select p.prosrc into strict body from pg_catalog.pg_proc p
   where p.oid = 'private.cleanup_cron_history(integer)'::regprocedure;
  -- 20261202110000's body, or this one when the file is run again.
  if pg_catalog.md5(body) <> '18b367fbe3cce293543f84e2de2db690'
     and pg_catalog.strpos(body, '-- 20270220100000') = 0 then
    raise exception 'CRON_HISTORY_CLEANUP_BODY_MOVED';
  end if;
end;
$guard$;

create or replace function private.cleanup_cron_history(p_limit integer default 500)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  removed integer;
  cutoff timestamptz := pg_catalog.clock_timestamp() - interval '7 days';
  wanted integer := least(greatest(coalesce(p_limit, 500), 1), 500);
  victims bigint[] := '{}';
  page_victims bigint[];
  page_rows integer;
  page_last bigint;
  page_is_recent boolean;
  after_runid bigint := -1;
begin
  if pg_catalog.to_regclass('cron.job_run_details') is null then return 0; end if;
  -- Managed cron history may permit SELECT/DELETE without UPDATE, which
  -- SELECT FOR UPDATE would require. Serialize this cleaner without that grant.
  if not pg_catalog.pg_try_advisory_xact_lock(
    pg_catalog.hashtextextended('soty:cron-history-retention', 0)
  ) then return 0; end if;

  -- 20270220100000: only the expired end of the key is read. The page size is written out, not
  -- passed in: with a known limit the planner always walks the primary key.
  loop
    select pg_catalog.count(*), pg_catalog.max(page.runid),
           coalesce(pg_catalog.bool_or(page.start_time >= cutoff + interval '10 minutes'), false),
           coalesce(pg_catalog.array_agg(page.runid order by page.runid)
             filter (where page.end_time < cutoff and page.status in ('succeeded', 'failed')), '{}')
      into page_rows, page_last, page_is_recent, page_victims
      from (
        select d.runid, d.status, d.start_time, d.end_time
        from cron.job_run_details d
        where d.runid > after_runid
        -- pg_cron owns this managed table. Reuse its runid primary key rather
        -- than requiring ownership to create an additional extension-table index.
        order by d.runid
        limit 500
      ) page;
    victims := victims || page_victims;
    exit when page_rows < 500 or page_is_recent
      or pg_catalog.cardinality(victims) >= wanted;
    after_runid := page_last;
  end loop;

  if pg_catalog.cardinality(victims) = 0 then return 0; end if;
  delete from cron.job_run_details d
  where d.runid = any (victims[1:wanted])
    and d.end_time < cutoff and d.status in ('succeeded', 'failed');
  get diagnostics removed = row_count;
  return removed;
end;
$$;
revoke all on function private.cleanup_cron_history(integer)
  from public, anon, authenticated, service_role;

commit;
