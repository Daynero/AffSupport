-- The R2 lane's counterpart of 20261226810000 (which is the Drive lane's): a variation's run
-- that never reached the computer does not spend one of the variation's three attempts.
--
-- Seen on the beta, 2026-12-03: the API gateway was cut for a minute while team-recovery was
-- handing a variation out. The server had leased the variation, opened its run and issued its
-- tickets; the computer never read the answer. Nothing ran. Fifteen minutes later the sweep
-- failed the run as AGENT_STALLED and the variation went on to attempt 2 of 3 — the same shape
-- as production's 229 Drive variants that ended «result unknown» without ever starting. A
-- laptop that sleeps in the middle of the request (a dark wake lasts ten seconds) does this
-- three times in a night, and the variation is failed with no run ever begun.
--
-- What changes: such a run is handed out again as it is — the same operation, the same
-- attempt, a new lease and new tickets — instead of being failed and replaced.
--
--  * «Never started» is read from what the server itself holds, all of it: the run is still
--    open and has its intent; no execution fence was taken (an agent takes it before it does
--    anything, and only one can ever be taken per run); none of its tickets was used; no
--    output upload exists; and nobody was handed the run after the lease lapsed (a page that
--    takes a lapsed lease's run over issues tickets then). Because the fence admits one
--    execution per run for good, handing the same run out again cannot start it twice.
--  * Bounded: three such hand-outs per variation. Past that the old rule applies — the run is
--    failed, the next attempt is counted — so a claim whose answer is lost every time still
--    ends, and is still seen.
--  * The sweep leaves such a run for the next claim instead of failing it ten minutes after
--    its lease lapsed. A computer that stays away is still given up on after the long silence
--    (two hours, as a run with no lease is): every run still ends.
--  * The dialog's read says what it said before at the same moment (ten minutes after the
--    lease lapsed): Soty on the computer stopped answering — now naming the attempt that is
--    still owed rather than the next one.
--  * A hand-out that hands nothing — the space's pictures cannot be drawn now, or the computer
--    is too old for them — is held like a variation with no run (the defer the lane already
--    has) and is not counted: only an answer that was sent and lost is one of the three.
--
-- Deploy order: this migration before the functions, as always. With the old function code the
-- re-handed run is opened again under its own key (the same run is found) and bound as the
-- binding it already is; the new code skips that and takes the run the claim names.
--
-- Additive: one counter column, one predicate; four functions are patched in place at their
-- seams and refuse to apply if a seam has moved.
begin;

alter table private.space_catalog_variants
  add column if not exists unstarted_handouts integer not null default 0
    check (unstarted_handouts between 0 and 3);

-- True when a leased variation's run may be handed out again as it is: it never started (see
-- the head of this file) and the variation has such hand-outs left.
create or replace function private.space_catalog_variant_rehand(v private.space_catalog_variants)
returns boolean
language sql stable security definer set search_path = '' as $$
  select v.job_id is not null
    and v.lease_expires_at is not null
    and v.unstarted_handouts < 3
    and v.output_material_id is null
    and exists (
      select 1 from public.team_operations o
      where o.id = v.operation_id and o.team_id = v.team_id and o.kind = 'process'
        and o.state in ('pending', 'running')
        and exists (select 1 from private.team_operation_intents i where i.operation_id = o.id)
        and not exists (select 1 from private.team_recovery_execution_fences f where f.operation_id = o.id)
        and not exists (select 1 from private.team_transfer_grants g
                         where g.operation_id = o.id and (g.uses > 0 or g.created_at > v.lease_expires_at))
        and not exists (select 1 from public.space_uploads u
                         where u.team_id = o.team_id and u.actor_id = o.actor_id and u.ingress = 'agent_output'
                           and u.idempotency_key = 'process_output_' || o.id::text));
$$;
revoke all on function private.space_catalog_variant_rehand(private.space_catalog_variants)
  from public, anon, authenticated, service_role;

-- 1. The claim hands a never-started run out again ---------------------------------------------
do $claim$
declare d text;
 declare_needle text := $find$  v_job uuid := gen_random_uuid();$find$;
 loop_needle text := $find$  loop
    if exists (select 1 from public.team_operations o
               where o.id = v_lapsed.operation_id and o.state in ('pending', 'running')) then$find$;
 pick_needle text := $find$  -- The oldest creation first, its variations in order; only what nothing is working on.$find$;
begin
 select pg_get_functiondef('public.service_claim_space_catalog_variant(uuid,uuid,bytea,integer)'::regprocedure) into d;
 if strpos(d, 'unstarted_rehand') > 0 then return; end if;
 if (length(d) - length(replace(d, declare_needle, ''))) / length(declare_needle) <> 1
    or (length(d) - length(replace(d, loop_needle, ''))) / length(loop_needle) <> 1
    or (length(d) - length(replace(d, pick_needle, ''))) / length(pick_needle) <> 1 then
  raise exception 'SPACE_VARIANT_CLAIM_SEAM_CHANGED';
 end if;
 d := replace(d, declare_needle, declare_needle || $add$
  v_again_set uuid;
  v_again_ordinal integer;$add$);
 d := replace(d, loop_needle, $add$  loop
    -- unstarted_rehand: the run this lease opened never reached a computer. It is not failed:
    -- the first such variation is this claim's hand-out, as the run it already is. Only while
    -- the creation still wants it and its source is what was admitted — the pick's own rule.
    if v_again_set is null and exists (
         select 1
         from private.space_catalog_variants v3
         join private.space_catalog_variant_sets s3 on s3.id = v3.set_id
         join private.catalog_generation_intents i3 on i3.id = s3.catalog_intent_id
         join public.team_materials m3 on m3.id = s3.source_material_id and m3.team_id = s3.team_id
         join public.space_objects o3 on o3.id = m3.space_object_id and o3.team_id = m3.team_id
         where v3.set_id = v_lapsed.set_id and v3.ordinal = v_lapsed.ordinal
           and s3.state = 'preparing' and i3.state not in ('canceled', 'registered')
           and m3.lifecycle = 'active' and o3.state = 'committed'
           and o3.content_id = s3.source_content_id
           and private.space_catalog_variant_rehand(v3)) then
      v_again_set := v_lapsed.set_id;
      v_again_ordinal := v_lapsed.ordinal;
      continue;
    end if;
    if exists (select 1 from public.team_operations o
               where o.id = v_lapsed.operation_id and o.state in ('pending', 'running')) then$add$);
 d := replace(d, pick_needle, $add$  -- unstarted_rehand: work the server already opened for this member goes before anything new.
  -- The same attempt and the run itself are named, so nothing new is opened for it.
  if v_again_set is not null then
    select * into s from private.space_catalog_variant_sets where id = v_again_set;
    update private.space_catalog_variants
       set job_id = v_job, lease_hash = p_lease_hash,
           lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds),
           unstarted_handouts = unstarted_handouts + 1,
           updated_at = clock_timestamp()
     where set_id = v_again_set and ordinal = v_again_ordinal
    returning * into v;
    return jsonb_build_object(
      'jobId', v_job,
      'setId', s.id,
      'index', v.ordinal,
      'requestId', v.request_id,
      'attempt', v.attempt,
      'operationId', v.operation_id,
      'destinationFolderId', (select o.destination_folder_id from public.team_operations o where o.id = v.operation_id),
      'sourceMaterialId', s.source_material_id,
      'sourceName', (select m.name from public.team_materials m where m.id = s.source_material_id),
      'variantCount', s.variant_count,
      'settings', s.settings,
      'settingsDigest', s.settings_digest);
  end if;

$add$ || pick_needle);
 execute d;
end $claim$;

-- 2. The sweep leaves it for that claim --------------------------------------------------------
do $sweep$
declare d text;
 needle text := $find$        when v.job_id is not null then
          v.lease_expires_at <= clock_timestamp() - p_lapsed$find$;
begin
 select pg_get_functiondef('private.sweep_space_catalog_variant_runs(interval,interval,integer)'::regprocedure) into d;
 if strpos(d, 'unstarted_rehand') > 0 then return; end if;
 if (length(d) - length(replace(d, needle, ''))) / length(needle) <> 1 then
  raise exception 'SPACE_VARIANT_SWEEP_SEAM_CHANGED';
 end if;
 d := replace(d, needle, $add$        -- unstarted_rehand: a run no computer began waits for the next claim to hand it out
        -- again; it is given up on only after the long silence, as a run with no lease is.
        when v.job_id is not null and private.space_catalog_variant_rehand(v) then
          v.lease_expires_at <= clock_timestamp() - p_silence
          and private.space_catalog_variant_run_life(v.operation_id) <= clock_timestamp() - p_silence
$add$ || needle);
 execute d;
end $sweep$;

-- 3. The dialog's read says so at the moment it used to ----------------------------------------
do $read$
declare d text;
 needle text := $find$    and private.space_catalog_variant_state(v) = 'pending'
  order by v.ordinal limit 1;$find$;
begin
 select pg_get_functiondef('public.service_read_space_catalog_variants(uuid,uuid,text)'::regprocedure) into d;
 if strpos(d, 'unstarted_rehand') > 0 then return; end if;
 if (length(d) - length(replace(d, needle, ''))) / length(needle) <> 1 then
  raise exception 'SPACE_VARIANT_READ_SEAM_CHANGED';
 end if;
 d := replace(d, needle, needle || $add$
  -- unstarted_rehand: a run handed to a computer that never began it is no longer failed ten
  -- minutes after its lease lapsed, but the person is told the same thing at the same moment;
  -- the attempt named is the one still owed.
  if v_retry is null then
    select v.attempt into v_retry
    from private.space_catalog_variants v
    where v.set_id = s.id and v.lease_expires_at <= clock_timestamp() - interval '10 minutes'
      and private.space_catalog_variant_rehand(v)
    order by v.ordinal limit 1;
  end if;$add$);
 execute d;
end $read$;

-- 4. A hand-out that hands nothing is held, and not counted ------------------------------------
do $defer$
declare d text;
 needle text := $find$  if v.set_id is null or private.space_catalog_variant_state(v) <> 'pending' then
    return jsonb_build_object('deferred', false);
  end if;$find$;
begin
 select pg_get_functiondef('public.service_defer_space_catalog_variant_job(uuid,uuid,bytea,integer)'::regprocedure) into d;
 if strpos(d, 'unstarted_rehand') > 0 then return; end if;
 if (length(d) - length(replace(d, needle, ''))) / length(needle) <> 1 then
  raise exception 'SPACE_VARIANT_DEFER_SEAM_CHANGED';
 end if;
 d := replace(d, needle, $add$  if v.set_id is null then
    return jsonb_build_object('deferred', false);
  end if;
  -- unstarted_rehand: a run handed out again that this claim could hand nothing for (no
  -- pictures to draw, a computer too old for them) is held like a variation with no run, and
  -- that hand-out is given back: judged as the variation was before it was counted.
  if private.space_catalog_variant_state(v) = 'working' and v.unstarted_handouts > 0 then
    v.unstarted_handouts := v.unstarted_handouts - 1;
    if not private.space_catalog_variant_rehand(v) then
      return jsonb_build_object('deferred', false);
    end if;
    update private.space_catalog_variants
       set lease_expires_at = clock_timestamp() + make_interval(secs => p_seconds),
           unstarted_handouts = v.unstarted_handouts,
           updated_at = clock_timestamp()
     where set_id = v.set_id and ordinal = v.ordinal;
    return jsonb_build_object('deferred', true);
  end if;
  if private.space_catalog_variant_state(v) <> 'pending' then
    return jsonb_build_object('deferred', false);
  end if;$add$);
 execute d;
end $defer$;

commit;
