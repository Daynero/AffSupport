-- Vady: the heartbeat reads the end of pg_cron's journal, not the whole of it.
--
-- To learn how the last three runs of 'soty-vady-checks' ended, `private.vady_heartbeat` joined all of
-- `cron.job_run_details` and sorted it by `start_time`, which has no index. A week of history is some
-- 500 000 rows. Beta, 2027-01-01: 14 600 buffers, 13 300 of them from outside shared_buffers, in 46 ms
-- when the disk is free and in more than the job's 15 s when it is not: 24 of 96 beats in two days were
-- cancelled there. A cancelled beat says nothing at all: `when others` does not catch it, so the second
-- witness took the first (no pass recorded) down with it. Production: 444 000 rows, 1.2 to 1.5 s a beat.
--
-- pg_cron takes `runid` from a sequence as it starts a run, and a job does not run beside itself, so the
-- last three runs of a job are its three highest `runid`. The heartbeat now walks the primary key down
-- from the newest run and stops at the third. The schema of pg_cron is not touched.
--
-- Two differences. It looks at the last 10 000 runs of all jobs, some three hours at today's 3 200 an hour,
-- where three runs of the detector take half an hour. A detector with fewer than three ended runs in
-- there is not `runs_failing`; that it does not run is `no_recent_run`. And if the sequence ever starts
-- again below old rows (pg_cron re-created, its history kept), the old rows stand in front until they go.
--
-- Same signature, answer, grants, schedule and timeout. Rollback: ROLLBACK.md.
begin;
set local lock_timeout = '1900ms';

do $edit$
declare
  body text;
  changed text;
begin
  select p.prosrc into strict body from pg_catalog.pg_proc p
    where p.oid = 'private.vady_heartbeat()'::regprocedure;
  if pg_catalog.md5(body) = 'd67b4a5829822492d4f848e3b18ea3ab' then return; end if;
  if pg_catalog.md5(body) <> 'dc6ab7acbdbc822506ad54a0821330c5' then
    raise exception 'VADY_HEARTBEAT_BODY_MOVED';
  end if;
  changed := pg_catalog.replace(pg_catalog.replace(pg_catalog.pg_get_functiondef('private.vady_heartbeat()'::regprocedure),
$old$  last_message text;
$old$, $new$  last_message text;
  watched bigint[];
$new$),
$old$      select count(*)::integer, (count(*) filter (where recent.status = 'failed'))::integer,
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
$old$, $new$      -- 20270501100000: the journal is read from its newest run back and no further than its last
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
$new$);
  execute changed;
  select p.prosrc into strict body from pg_catalog.pg_proc p
    where p.oid = 'private.vady_heartbeat()'::regprocedure;
  if pg_catalog.md5(body) <> 'd67b4a5829822492d4f848e3b18ea3ab' then
    raise exception 'VADY_HEARTBEAT_PATCH_MISSING';
  end if;
end;
$edit$;

commit;
