-- Studio (087): a paid job whose run died gives the money back by itself.
--
-- A run is an edge function: its wall clock, a deploy or a crash can end it after the charge and
-- before it finished or refunded. Such a job stands `running`, and until now its чарунки came back
-- only when the same key was claimed again. The key is made from what was asked, so a person who
-- changed the wish, the folders or the video, or reloaded the page after a refused key, never
-- claimed it again, and had paid for nothing.
--
-- private.refund_stale_ai_jobs (every five minutes) fails and refunds each job that has stood
-- `running` for ten minutes: longer than an edge function may live, and twice the time after which
-- the claim takes a run for dead. A result that was delivered but could not be kept is refunded
-- too: that mistake goes in the person's favour.
--
-- Additive: one index, one function, one cron job. Reverse step in ROLLBACK.md.

set local lock_timeout = '1950ms';

create index ai_jobs_running on private.ai_jobs (updated_at) where state = 'running';

create function private.refund_stale_ai_jobs(
  p_limit integer default 100,
  p_after interval default interval '10 minutes'
)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_job record;
  v_count integer := 0;
begin
  if p_limit is null or p_limit not between 1 and 1000
     or p_after is null or p_after < interval '5 minutes' then
    raise exception 'INVALID_INPUT' using errcode = 'PT409';
  end if;
  for v_job in
    select j.op_key, j.user_id from private.ai_jobs j
    where j.state = 'running' and j.updated_at < now() - p_after
    order by j.updated_at
    limit p_limit
    for update skip locked
  loop
    begin
      perform public.service_ai_job_fail(v_job.user_id, v_job.op_key);
      v_count := v_count + 1;
    exception when others then
      -- One job that cannot be refunded keeps none of the others waiting; it is tried again.
      raise warning 'ai job refund failed: %', sqlstate;
    end;
  end loop;
  return v_count;
end;
$$;

revoke all on function private.refund_stale_ai_jobs(integer, interval)
  from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('soty-ai-jobs-stale-refund', '*/5 * * * *',
      'select private.refund_stale_ai_jobs()');
  end if;
end;
$$;
