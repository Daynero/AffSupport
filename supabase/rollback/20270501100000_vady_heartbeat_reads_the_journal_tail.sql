-- Takes 20270501100000 back: the heartbeat reads the whole of cron.job_run_details again.
--   psql -v ON_ERROR_STOP=1 -f supabase/rollback/20270501100000_vady_heartbeat_reads_the_journal_tail.sql
begin;
set local lock_timeout = '1900ms';

do $edit$
declare
  body text;
  changed text;
begin
  select p.prosrc into strict body from pg_catalog.pg_proc p
    where p.oid = 'private.vady_heartbeat()'::regprocedure;
  if pg_catalog.md5(body) = 'dc6ab7acbdbc822506ad54a0821330c5' then return; end if;
  if pg_catalog.md5(body) <> 'd67b4a5829822492d4f848e3b18ea3ab' then
    raise exception 'VADY_HEARTBEAT_BODY_MOVED';
  end if;
  changed := pg_catalog.replace(pg_catalog.replace(pg_catalog.pg_get_functiondef('private.vady_heartbeat()'::regprocedure),
$old$  last_message text;
  watched bigint[];
$old$, $new$  last_message text;
$new$),
$old$      -- 20270501100000: the journal is read from its newest run back and no further than its last
      -- 10 000 runs. The limit is written out: with a known one the planner walks the primary key.
      watched := array(select job.jobid from cron.job as job where job.jobname = 'soty-vady-checks');
      if pg_catalog.cardinality(watched) > 0 then
        select count(*)::integer, (count(*) filter (where recent.status = 'failed'))::integer,
               (array_agg(pg_catalog.left(recent.return_message, 200) order by recent.runid desc))[1]
          into finished, failures, last_message
          from (
            select tail.runid, tail.status, tail.return_message
            from (
              select detail.runid, detail.jobid, detail.status, detail.return_message
              from cron.job_run_details as detail
              order by detail.runid desc
              limit 10000
            ) as tail
            where tail.jobid = any (watched) and tail.status in ('succeeded', 'failed')
            order by tail.runid desc
            limit 3
          ) as recent;
      end if;
$old$, $new$      select count(*)::integer, (count(*) filter (where recent.status = 'failed'))::integer,
             (array_agg(pg_catalog.left(recent.return_message, 200) order by recent.start_time desc))[1]
        into finished, failures, last_message
        from (
          select detail.status, detail.return_message, detail.start_time
          from cron.job_run_details as detail
          join cron.job as job on job.jobid = detail.jobid
          where job.jobname = 'soty-vady-checks' and detail.status in ('succeeded', 'failed')
          order by detail.start_time desc
          limit 3
        ) as recent;
$new$);
  execute changed;
  select p.prosrc into strict body from pg_catalog.pg_proc p
    where p.oid = 'private.vady_heartbeat()'::regprocedure;
  if pg_catalog.md5(body) <> 'dc6ab7acbdbc822506ad54a0821330c5' then
    raise exception 'VADY_HEARTBEAT_PATCH_MISSING';
  end if;
end;
$edit$;

commit;
