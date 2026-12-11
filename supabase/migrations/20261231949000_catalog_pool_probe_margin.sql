-- Production 2026-12-10 (launch ac854273, Goor R2): the catalog step failed with
-- GLOBAL_IMAGE_READINESS_UNKNOWN 23 s after seven minutes of video, and at 14:52:35 one picture
-- (c05f72b4) failed one probe run and refused the catalogs of two other spaces until 14:56.
--
-- 1. Serving freshness. service_catalog_global_validate_rows / _allocate / _readiness require
--    serving_verified_at within 120 s. Only a successful probe refreshes it, and the probe ran
--    only once serving was older than 60 s and a ready picture's next probe (60 s after its last)
--    was due: the cron ticks every 30 s, so serving was refreshed every 80–100 s (production
--    15:02:12, 15:03:40, 15:05:20). One missed tick reached 120 s. Now a tick probes once serving
--    is older than 15 s and a ready picture is due 25 s after its last success, so every tick
--    refreshes serving: about every 30 s, at most ~35 s with the run's own start-up. Two missed
--    ticks give 30·3 + 5 = 95 s < 120 s. The 120 s window itself — the guarantee that the pool's
--    public serving was proven by a real anonymous fetch within two minutes — is unchanged.
--    Cost: the worker is invoked every 30 s already (cron); a tick now probes up to 8 pictures
--    (one anonymous GET each, plus one authenticated R2 GET) on every tick instead of every third.
-- 2. The worker call has its own 10 s timeout instead of 65 s. On 2026-12-10 pg_net spent 60 s
--    in DNS for every request of a batch (net._http_response 14:54:41, "DNS time: 60000 ms");
--    the worker answers at once and does its run in the background (catalog-global-images/index.ts),
--    so 10 s is only for reaching it.
-- 3. A picture leaves 'ready' only after two failed probe runs in a row. The worker already tries
--    twice within one run (catalog-global-images/worker.ts), milliseconds apart, so one passing
--    network fault took a ready picture out at once and refused every catalog that held it
--    (validate_rows checks each drawn picture). Now the first failed run of a picture whose
--    24-hour content proof is still valid keeps it ready, counts the failure and makes it the
--    first candidate of the next tick (due in 10 s); a second failed run in a row sets it
--    'unknown' as before. A success clears the count. A picture already unknown, or with an
--    expired content proof, is set unknown by its first failure, as before.
--
-- Changed by exact replacement of anchored fragments, so a definition that moved under this
-- migration fails loudly. Applying it twice changes nothing. Writes no rows.
-- Forward-only; ROLLBACK.md names the reverse step.
begin;

alter table private.catalog_global_images
  add column if not exists probe_failures smallint not null default 0;

create function private.patch_function_1231949(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  -- Applied already: this very replacement is in the body.
  if pg_catalog.strpos(d, p_replace) > 0 then return; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_1231949_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

-- 1. A tick probes once serving is older than 15 s; a suspect picture is a candidate too.
select private.patch_function_1231949(
  'public.service_catalog_global_work(text,text,jsonb)'::regprocedure,
  $f$c.serving_verified_at<=clock_timestamp()-interval '60 seconds'$f$,
  $r$c.serving_verified_at<=clock_timestamp()-interval '15 seconds' or z.probe_failures>0$r$);

-- 3. A ready picture with one failed run is probed first on the next tick.
select private.patch_function_1231949(
  'public.service_catalog_global_work(text,text,jsonb)'::regprocedure,
  $f$order by (z.state='ready') desc,z.content_verified_at nulls first,z.id limit 8$f$,
  $r$order by (z.state='ready' and z.probe_failures>0) desc,(z.state='ready') desc,z.content_verified_at nulls first,z.id limit 8$r$);

-- 1 + 3. A success clears the count; a ready picture is due again in 25 s.
select private.patch_function_1231949(
  'public.service_catalog_global_work(text,text,jsonb)'::regprocedure,
  $f$set state='ready',next_probe_at=clock_timestamp()+interval '60 seconds',$f$,
  $r$set state='ready',probe_failures=0,next_probe_at=clock_timestamp()+interval '25 seconds',$r$);

-- 3. The first failed run of a ready picture with a valid content proof keeps it ready.
select private.patch_function_1231949(
  'public.service_catalog_global_work(text,text,jsonb)'::regprocedure,
  $f$set state='unknown',next_probe_at=clock_timestamp()+interval '1 minute' where id=i.id$f$,
  $r$set state=case when i.state='ready' and i.probe_failures=0 and i.content_expires_at>clock_timestamp() then 'ready' else 'unknown' end,
    next_probe_at=clock_timestamp()+case when i.state='ready' and i.probe_failures=0 and i.content_expires_at>clock_timestamp() then interval '10 seconds' else interval '1 minute' end,
    probe_failures=least(i.probe_failures+1,1000) where id=i.id$r$);

-- 2. The worker call gives up after 10 s, well inside the 30 s tick.
select private.patch_function_1231949(
  'private.invoke_catalog_global_images_worker()'::regprocedure,
  $f$timeout_milliseconds:=65000$f$,
  $r$timeout_milliseconds:=10000$r$);

drop function private.patch_function_1231949(regprocedure, text, text);

commit;
