-- Production 2026-11-26..12-03: 229 catalog variants ended PROCESS_RESULT_UNCERTAIN at
-- 'awaiting_agent' (none the week before), six people, most of them overnight.
--
-- What happened each time: the server admitted the variant (created its operation), the
-- computer never read the answer — it slept in the middle of the request (a Mac's dark wake
-- lasts about ten seconds), lost its network, or timed out five seconds before the broker did —
-- and nothing ran. Fifteen minutes later the silence sweep failed the operation and requeued
-- the variant as a *retry*, spending one of its two. A sleeping laptop wakes every quarter of
-- an hour, so by morning both were spent on runs that had never started, and the round closed
-- failed. In 101 of the 229 the same computer was meanwhile handed other, fresh sets: the
-- claim order put the interrupted one behind every set never claimed before.
--
-- Two changes, both to the order of things rather than to what is allowed:
--
--  1. A variant whose operation never started — no execution fence consumed, no heartbeat,
--     no transfer grant, no upload, no output — is requeued without spending a retry. Nothing
--     of it exists anywhere, so there is nothing a second run could duplicate. Bounded per
--     variant (eight): past that the ordinary two retries apply, and the set still ends.
--  2. A set that already holds an admitted, live operation is claimed before fresh ones. Its
--     own cooldown still applies, so a set that keeps failing cannot hold the others.
--
-- Additive: one counter column; the two functions are patched in place at their seams and
-- refuse to apply if a seam has moved.
begin;

alter table private.catalog_video_variants
  add column if not exists unstarted_requeues integer not null default 0
    check (unstarted_requeues between 0 and 8);

do $release$
declare d text;
 needle text:=$find$  update public.team_operations set state='failed',error_code='PROCESS_RESULT_UNCERTAIN',retryable=false,finished_at=clock_timestamp(),updated_at=clock_timestamp() where id=o.id;
  answer:=private.retry_failed_catalog_video_variant(p_set,v.video_variant_index);$find$;
begin
 select pg_get_functiondef('private.release_silent_catalog_video_variants(uuid,interval)'::regprocedure) into d;
 if strpos(d,'unstarted_requeues')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then raise exception 'VARIANT_SILENT_RELEASE_SEAM_CHANGED';end if;
 d:=replace(d,needle,$add$  -- Never started: the admission's answer was lost and nothing ran. The same conditions
  -- under which a reconcile would let the computer continue this very operation, so
  -- retiring it cannot leave a second copy of anything; the requeue spends no retry.
  if v.unstarted_requeues<8
   and (v.operation_id is null or v.operation_id=o.id)
   and (v.heartbeat_at is null or v.heartbeat_at<o.created_at)
   and o.source_material_id=s.source_material_id
   and private.process_upload_settled(o.id)
   and not exists(select 1 from private.team_recovery_execution_fences f where f.operation_id=o.id)
   and not exists(select 1 from private.catalog_video_grant_rounds r where r.video_set_id=p_set and r.video_variant_index=v.video_variant_index)
   and exists(select 1 from private.team_operation_intents i where i.operation_id=o.id and i.team_id=s.team_id and i.tool_id='restitch' and i.expected_source_version=s.source_version and i.provider_result_id is null)
  then
   update public.team_operations set state='failed',error_code='PROCESS_RESULT_UNCERTAIN',retryable=false,finished_at=clock_timestamp(),updated_at=clock_timestamp() where id=o.id;
   update private.catalog_video_variants set original_request_id=coalesce(original_request_id,request_id),request_id=gen_random_uuid(),operation_id=null,state='queued',dispatch_credential_hash=null,dispatch_native_instance_id=null,grant_refreshes=0,silence_observed_at=null,unstarted_requeues=unstarted_requeues+1
    where video_set_id=p_set and video_variant_index=v.video_variant_index;
   update private.catalog_video_sets set revision=revision+1,state=case when exists(select 1 from private.catalog_video_variants where video_set_id=p_set and state='unknown') then 'unknown' else 'preparing' end,updated_at=clock_timestamp() where id=p_set;
   n:=n+1;
   continue;
  end if;
$add$||needle);
 execute d;
end $release$;

do $claim$
declare d text;
 needle text:=$find$  order by q.last_claim_at nulls first,v.created_at,v.id for update of v skip locked limit 10$find$;
begin
 select pg_get_functiondef('public.service_claim_catalog_video_set(bytea,uuid,integer)'::regprocedure) into d;
 if strpos(d,'interrupted_first')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then raise exception 'VARIANT_CLAIM_ORDER_SEAM_CHANGED';end if;
 d:=replace(d,needle,$add$  -- interrupted_first: work the server already admitted for this computer is continued
  -- before anything new is started (its operation is given up as silent otherwise).
  order by exists(
    select 1 from private.catalog_video_variants cv join public.team_operations o
      on o.team_id=v.team_id and o.actor_id=v.actor_id and o.kind='process' and o.idempotency_key='catalog-variant:'||cv.request_id::text
    where cv.video_set_id=v.id and cv.state in('working','unknown') and o.state in('pending','running')
   ) desc,q.last_claim_at nulls first,v.created_at,v.id for update of v skip locked limit 10$add$);
 execute d;
end $claim$;

commit;
