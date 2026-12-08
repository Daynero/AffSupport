-- perf-pickup (2026-12-08): an R2 variation whose computer went to sleep mid-run no longer spends one
-- of its three attempts.
--
-- Coordinator's decision 2026-12-08 (owner: «поставив на ніч — не зробилось» is not acceptable): a
-- run that started and went silent goes back to the queue, as the Drive lane does
-- (20261230600000); a variation fails only for an error of its own video, not for a sleeping
-- computer.
--
-- Before: an R2 run that began (its execution fence taken) and then went silent was failed
-- * by the member's next claim, in its lapsed-lease loop (PROCESS_FAILED) — the computer waking
--   up, or another of the member's computers, asking for work; or
-- * by the sweep (AGENT_STALLED), ten minutes after its lease lapsed, or two hours after its last
--   sign of life when no lease held it (a page's run).
-- Either way the next run was the next attempt, and three nights of a laptop closed mid-video
-- failed the variation. A run that never began is already handed out again as it is
-- (20261226830000).
--
-- Now, at both places, right after the run is failed: the variation goes back to the attempt it
-- was on, under a new request id (a run's key is `space-variant:<request>:<attempt>`, so the next
-- run is a new one and the failed one stays as it was), its never-started hand-outs counted
-- afresh. Not at once every time: the background claim takes it again after 0, 1, 2, 4, 8, 16, then
-- 30 minutes (`silent_retry_at`, private.catalog_restitch_lapse_pause of 20261230650000), so a
-- computer that keeps dying mid-run is not handed the same video every minute; a person's open
-- page may still take it at once. Bounded: 24 such requeues per variation (`silent_requeues`,
-- some 9 hours of pauses); past that the old rule applies. A run its agent fails — an error of the video — is not touched, and the 7-day stop
-- (20261230670000) still ends a creation whose computer never comes back.
--
-- The plan still names the variation by its first request id: a resumed creation admits its set
-- again with the plan's ids (service_admit_space_catalog_variants), and a set whose ids differ is
-- answered PROCESS_RESULT_UNCERTAIN — the creation failed while its video was being made (perf-bench
-- on beta, 2026-12-08: R2-C). So the first id is kept in `plan_request_id`, and the admission
-- compares that.
--
-- Additive and idempotent: three columns, one function, four seams (each refuses to apply if moved).
-- Rollback: ROLLBACK.md.
begin;

alter table private.space_catalog_variants
  add column if not exists silent_requeues smallint not null default 0
    check (silent_requeues between 0 and 24),
  add column if not exists silent_retry_at timestamptz,
  -- The request id the creation's plan names, once a requeue gave the variation a new one.
  add column if not exists plan_request_id uuid;

-- The variation whose run p_operation was just failed for silence goes back to its attempt.
create or replace function private.requeue_silent_space_variant(p_set uuid,p_ordinal integer,p_operation uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 update private.space_catalog_variants v
    set plan_request_id=coalesce(v.plan_request_id,v.request_id),request_id=gen_random_uuid(),attempt=v.attempt-1,silent_requeues=v.silent_requeues+1,
        silent_retry_at=clock_timestamp()+private.catalog_restitch_lapse_pause(v.silent_requeues),
        unstarted_handouts=0,updated_at=clock_timestamp()
  where v.set_id=p_set and v.ordinal=p_ordinal and v.operation_id=p_operation
    and v.attempt>0 and v.silent_requeues<24 and v.output_material_id is null
    and exists(select 1 from public.team_operations o where o.id=p_operation and o.state='failed'
                and o.error_code in('AGENT_STALLED','PROCESS_FAILED'));
 return found;
end $$;
revoke all on function private.requeue_silent_space_variant(uuid,integer,uuid)
 from public,anon,authenticated,service_role;

-- 1. The sweep --------------------------------------------------------------------------------
do $sweep$
declare d text;
 needle text:=$find$     where set_id = r.set_id and ordinal = r.ordinal;
    v_swept := v_swept + 1;$find$;
begin
 select pg_get_functiondef('private.sweep_space_catalog_variant_runs(interval,interval,integer)'::regprocedure) into d;
 if strpos(d,'requeue_silent_space_variant')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then raise exception 'SPACE_VARIANT_SWEEP_SEAM_CHANGED';end if;
 d:=replace(d,needle,$add$     where set_id = r.set_id and ordinal = r.ordinal;
    -- perf-pickup: a sleeping computer does not spend the variation's attempt.
    perform private.requeue_silent_space_variant(r.set_id, r.ordinal, r.operation_id);
    v_swept := v_swept + 1;$add$);
 execute d;
end $sweep$;

-- 2. The member's claim, in its lapsed-lease loop ---------------------------------------------
do $claim$
declare d text;
 needle text:=$find$        v_lapsed.operation_id, 'failed', 'failed', 100, null, 'PROCESS_FAILED', true);
    end if;$find$;
begin
 select pg_get_functiondef('public.service_claim_space_catalog_variant(uuid,uuid,bytea,integer)'::regprocedure) into d;
 if strpos(d,'requeue_silent_space_variant')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then raise exception 'SPACE_VARIANT_CLAIM_SEAM_CHANGED';end if;
 d:=replace(d,needle,$add$        v_lapsed.operation_id, 'failed', 'failed', 100, null, 'PROCESS_FAILED', true);
      -- perf-pickup: a sleeping computer does not spend the variation's attempt.
      perform private.requeue_silent_space_variant(v_lapsed.set_id, v_lapsed.ordinal, v_lapsed.operation_id);
    end if;$add$);
 execute d;
end $claim$;

-- 3. The claim's pick waits out the pause ------------------------------------------------------
do $pick$
declare d text;
 needle text:=$find$    and v2.job_id is null
    and private.space_catalog_variant_state(v2) = 'pending'
  order by s2.created_at, s2.id, v2.ordinal$find$;
begin
 select pg_get_functiondef('public.service_claim_space_catalog_variant(uuid,uuid,bytea,integer)'::regprocedure) into d;
 if strpos(d,'silent_retry_at')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then raise exception 'SPACE_VARIANT_PICK_SEAM_CHANGED';end if;
 d:=replace(d,needle,$add$    and v2.job_id is null
    and private.space_catalog_variant_state(v2) = 'pending'
    -- perf-pickup: a variation requeued for a silent computer waits out its pause.
    and (v2.silent_retry_at is null or v2.silent_retry_at <= clock_timestamp())
  order by s2.created_at, s2.id, v2.ordinal$add$);
 execute d;
end $pick$;

-- 4. A resumed creation's admission knows the variation by the plan's id ------------------------
do $admit$
declare d text;
 needle text:=$find$(select array_agg(v.request_id order by v.ordinal) from private.space_catalog_variants v where v.set_id = s.id)$find$;
begin
 select pg_get_functiondef('public.service_admit_space_catalog_variants(uuid,uuid,uuid,uuid,uuid,uuid[],jsonb,text)'::regprocedure) into d;
 if strpos(d,'plan_request_id')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then raise exception 'SPACE_VARIANT_ADMIT_SEAM_CHANGED';end if;
 d:=replace(d,needle,$add$(select array_agg(coalesce(v.plan_request_id, v.request_id) order by v.ordinal) from private.space_catalog_variants v where v.set_id = s.id)$add$);
 execute d;
end $admit$;

commit;
