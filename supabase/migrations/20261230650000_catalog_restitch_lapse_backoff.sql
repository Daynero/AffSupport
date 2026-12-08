-- perf-pickup (2026-12-07): a re-stitch job whose lease keeps lapsing is taken again with a growing
-- pause, not at once.
--
-- Production 2026-12-05 01:27–05:50: one R2 space's spare-video job was claimed 60 times, every
-- 5 minutes (its 300-second lease), each claim's run failing at exactly 300 s: the agent lost its
-- recovery secret (RECOVERY_SECRET_LOST, fixed since: claimStoreVersion 2), re-enrolled and took
-- the job again, and nothing in the queue slowed down. 54 % of the R2 re-stitch failures of two
-- weeks were that one night.
--
-- service_claim_restitch_job (also the R2 path, via service_claim_space_restitch_job) takes a
-- leased job back as soon as its lease lapses. Now:
-- * `lease_lapses` counts the times in a row a lapsed lease was taken over (a heartbeat under the
--   same lease is not one); it returns to 0 once the job leaves 'leased' (done, deferred, failed,
--   requeued by any path);
-- * a lapsed lease is claimable after a pause of 0 (the first lapse: a crash, a restart), then
--   1, 2, 4, 8, 16 minutes, and 30 at most.
-- Queued jobs and their own `next_attempt_at` are untouched.
--
-- Additive and idempotent: a column, a trigger, one seam in the claim (refuses to apply if moved).
-- Rollback: see ROLLBACK.md.
begin;

alter table private.catalog_restitch_jobs
  add column if not exists lease_lapses smallint not null default 0;

create or replace function private.count_catalog_restitch_lease_lapses()
returns trigger language plpgsql set search_path='' as $$
begin
 if old.state='leased' and new.state is distinct from 'leased' then
  new.lease_lapses:=0;
 elsif old.state='leased' and new.state='leased' and old.lease_expires_at<=clock_timestamp()
   and new.lease_token_hash is distinct from old.lease_token_hash then
  new.lease_lapses:=least(old.lease_lapses+1,10);
 end if;
 return new;
end $$;
drop trigger if exists catalog_restitch_lease_lapses on private.catalog_restitch_jobs;
create trigger catalog_restitch_lease_lapses before update on private.catalog_restitch_jobs
 for each row execute function private.count_catalog_restitch_lease_lapses();

create or replace function private.catalog_restitch_lapse_pause(p_lapses smallint)
returns interval language sql immutable set search_path='' as $$
 select case when coalesce(p_lapses,0)<=0 then interval '0'
  else least(interval '30 minutes',interval '1 minute'*power(2,p_lapses-1)) end
$$;

do $claim$
declare d text;
 needle text:=$find$and (job.state='queued' or job.lease_expires_at <= clock_timestamp())$find$;
begin
 select pg_get_functiondef('public.service_claim_restitch_job(uuid,uuid,bytea,integer)'::regprocedure) into d;
 if strpos(d,'catalog_restitch_lapse_pause')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then raise exception 'RESTITCH_LAPSE_BACKOFF_SEAM_CHANGED';end if;
 d:=replace(d,needle,$add$and (job.state='queued' or job.lease_expires_at <= clock_timestamp() - private.catalog_restitch_lapse_pause(job.lease_lapses))$add$);
 execute d;
end $claim$;

commit;
