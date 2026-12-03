-- A page that takes over the run of a lapsed background lease now lets that lease go.
--
-- Found in review, 2026-12-03 (20261226260000): a page may hand over a variation whose background
-- lease has lapsed — it is answered `running`, with the run the lease opened, and its own agent
-- goes on with that run. The lapsed lease stayed on the variation (`job_id` set), so the member's
-- next background claim took it for an abandoned run and failed it PROCESS_FAILED in its
-- lapsed-lease loop, while the page's agent was still making it: a spent attempt, and work thrown
-- away mid-way.
--
-- What changes: when service_space_catalog_variant_run hands a variation over and a lapsed lease
-- still sits on it, the lease is cleared in the same transaction. The run is the page's from then
-- on, like any run a page made: the sweep's no-lease rule (the long silence) is what ends it if the
-- page goes away. The heartbeat of the agent that held the lease finds no job and is told to stop,
-- so two computers do not go on with one run. A live lease is untouched: the page is still told
-- `background` and waits.
--
-- Patched in place at one seam; refuses to apply if the seam has moved.
begin;

do $run$
declare d text;
 needle text := $find$  if v_source.id is null then raise exception 'SOURCE_CHANGED' using errcode = '55000'; end if;$find$;
begin
 select pg_get_functiondef('public.service_space_catalog_variant_run(uuid,uuid,uuid,integer)'::regprocedure) into d;
 if strpos(d, 'page_takeover_releases_lease') > 0 then return; end if;
 if (length(d) - length(replace(d, needle, ''))) / length(needle) <> 1 then
  raise exception 'SPACE_VARIANT_RUN_SEAM_CHANGED';
 end if;
 d := replace(d, needle, needle || $add$
  -- page_takeover_releases_lease: a lapsed lease (a live one returned `background` above) no
  -- longer owns the variation once a page hands it over; left set, the next background claim
  -- failed the run the page's agent was making.
  if v.job_id is not null then
    update private.space_catalog_variants
       set job_id = null, lease_hash = null, lease_expires_at = null, updated_at = clock_timestamp()
     where set_id = p_set and ordinal = p_index;
  end if;$add$);
 execute d;
end $run$;

commit;
