-- «Повторити» on a stopped R2 Launch did nothing (production, 2026-12-16).
--
-- A variation of an R2 space set has three attempts; the third failure leaves it `failed` for
-- good (private.space_catalog_variant_state: attempt >= 3), and one failed variation makes the
-- whole set `unknown`. The owner's disk filled up mid-Launch: two of three variations failed
-- SCREEN_MUX_FAILED / SCREEN_SILENCE_FAILED three times within forty seconds and spent every
-- attempt. Once space was freed, each «Повторити» (retry_launch_generation) started a new attempt
-- of the generation, which admitted the same set again (the plan is the same), read it `unknown`
-- in service_wait_launch_catalog_video and stopped the generation within a second. Nothing was
-- ever handed to the computer: its claims stayed empty, and the Launch could not be finished.
--
-- The Drive path settles failed variations on resume (service_retry_failed_catalog_video_variants);
-- the R2 path never had anything like it (launch-catalog.ts skips it for a space).
--
-- Now a person's explicit retry of the generation gives every variation of its R2 sets that
-- used its attempts up a new request and a fresh budget, exactly as the silent requeue does
-- (20261230680000): the plan keeps its original request id, the old failed operation stays as
-- history, a new run gets a new operation. What it does not touch:
--  * a variation with output, or one whose run may still be going (state registered / working);
--  * a variation closed by a verdict on its input (failure_code: the screens are unsupported,
--    the picture pool is dead) — the same input would fail the same way;
--  * a canceled set, and any Drive set.
-- The automatic recovery never comes here; only retry_launch_generation, which a person presses.
begin;

create function private.renew_exhausted_launch_space_variants(p_team uuid, p_generation uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare renewed integer;
begin
  update private.space_catalog_variants v
     set plan_request_id = coalesce(v.plan_request_id, v.request_id),
         request_id = gen_random_uuid(),
         attempt = 0,
         silent_requeues = 0,
         silent_retry_at = null,
         unstarted_handouts = 0,
         job_id = null, lease_hash = null, lease_expires_at = null,
         updated_at = clock_timestamp()
    from private.space_catalog_variant_sets s
   where s.id = v.set_id and s.team_id = p_team and s.state = 'preparing'
     and s.id in (select x.set_id from private.launch_space_video_sets(p_team, p_generation) x)
     and v.output_material_id is null
     and v.failure_code is null
     and private.space_catalog_variant_state(v) = 'failed';
  get diagnostics renewed = row_count;
  return renewed;
end $$;
revoke all on function private.renew_exhausted_launch_space_variants(uuid, uuid)
  from public, anon, authenticated, service_role;

do $patch$
declare d text;
  anchor constant text := $a$perform private.launch_signal(p_team,g.launch_id,l.aggregate_version);perform private.launch_remember(p_team,p_key,'generation-retry',payload,result);$a$;
begin
  select pg_get_functiondef('public.retry_launch_generation(uuid,uuid,text)'::regprocedure) into d;
  if strpos(d, anchor) = 0 then raise exception 'LAUNCH_RETRY_RENEW_PATCH_MISSING'; end if;
  d := replace(d, anchor,
    'perform private.renew_exhausted_launch_space_variants(p_team,g.id);' || anchor);
  execute d;
end $patch$;

commit;
