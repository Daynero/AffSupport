-- perf-pickup (2026-12-07): a computer that went to sleep no longer spends a variant's retries.
--
-- Production 2026-12-03..12-07, after 20261226810000 shipped: 112 catalog variants still ended
-- PROCESS_RESULT_UNCERTAIN, 109 of them in scheduled update rounds, two people with agent 1.7.2
-- on Macs that sleep (dark wakes every 30–60 minutes, at every hour of the day). Not one of them
-- was requeued as unstarted: `unstarted_requeues` is 0 on every variant in production.
--
-- Why: 20261226810000 taught the free requeue to release_silent_catalog_video_variants, which
-- runs only when a computer takes its set over after a restart, or when a page takes it over.
-- A sleeping Mac does neither. Its silent run is ended by the per-minute sweeps instead
-- (service_sweep_catalog_updater_rounds, service_settle_catalog_video_cancellations: 15 minutes
-- of silence, confirmed 2 minutes later — the 1 080 s every one of these failures lasted), and
-- they go through retry_failed_catalog_video_variant, which always spends a retry. Two dark
-- wakes later the variant was terminal and the round failed (62 scheduled rounds failed
-- PROCESS_RESULT_UNCERTAIN in 14 days, p50 3.9 h; 35 variants terminal; 114 never retried).
--
-- Now the sweep path makes the same distinction the takeover path does, by what the run did
-- rather than by which bookkeeping it reached: a run that never got going — no progress, no
-- byte moved, no upload, and no heartbeat later than two minutes after its admission — is
-- requeued under a new identity without spending a retry. Its input is not at fault; the
-- computer left. Bounded by the same counter, raised from 8 to 24: a Mac asleep through a night
-- dark-wakes every 30–60 minutes (production: one lost admission per 30–60 minutes per person),
-- so eight was spent by about three in the morning and the round died anyway. 24 covers a
-- night and most of a day; past it the ordinary two retries apply, so a run that dies the same
-- silent way every time still ends. The takeover path keeps its own limit of eight.
--
-- Safety is the sweep's own: the old operation is failed first (no late finalize can attach to
-- the retired identity), its grant rounds are deleted, and the variant gets a new request id,
-- exactly as the retry beside it does. Only the counter that is spent differs.
--
-- Additive: retry_failed_catalog_video_variant is patched at one seam and refuses to apply if
-- it moved; applying twice changes nothing. Rollback: see ROLLBACK.md.
begin;

alter table private.catalog_video_variants
  drop constraint if exists catalog_video_variants_unstarted_requeues_check;
alter table private.catalog_video_variants
  add constraint catalog_video_variants_unstarted_requeues_check
    check (unstarted_requeues between 0 and 24);

do $sleep$
declare d text;
 needle text:=$find$  update public.team_operations set state='failed',error_code='PROCESS_RESULT_UNCERTAIN',retryable=false,finished_at=clock_timestamp(),updated_at=clock_timestamp() where id=o.id returning * into o;
 end if;$find$;
begin
 select pg_get_functiondef('private.retry_failed_catalog_video_variant(uuid,integer)'::regprocedure) into d;
 if strpos(d,'sleep_requeue')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then raise exception 'VARIANT_SLEEP_REQUEUE_SEAM_CHANGED';end if;
 d:=replace(d,needle,$add$  -- sleep_requeue: silent from the start. The computer left (it slept, lost its network, quit)
  -- before the run did anything; the input is not at fault, so no retry is spent.
  if v.unstarted_requeues<24 and o.progress=0 and coalesce(o.bytes_completed,0)=0
   and (v.heartbeat_at is null or v.heartbeat_at<o.created_at+interval '2 minutes')
   and not exists(select 1 from private.process_upload_ownership w where w.operation_id=o.id)
  then
   update public.team_operations set state='failed',error_code='PROCESS_RESULT_UNCERTAIN',retryable=false,finished_at=clock_timestamp(),updated_at=clock_timestamp() where id=o.id;
   fresh:=gen_random_uuid();
   delete from private.catalog_video_grant_rounds where video_set_id=p_set and video_variant_index=p_index;
   update private.catalog_video_variants set original_request_id=coalesce(original_request_id,request_id),request_id=fresh,operation_id=null,state='queued',dispatch_credential_hash=null,dispatch_native_instance_id=null,grant_refreshes=0,silence_observed_at=null,unstarted_requeues=unstarted_requeues+1
    where video_set_id=p_set and video_variant_index=p_index;
   update private.catalog_video_sets set revision=revision+1,state=case when exists(select 1 from private.catalog_video_variants where video_set_id=p_set and state='unknown') then 'unknown' else 'preparing' end,updated_at=clock_timestamp() where id=p_set;
   return jsonb_build_object('kind','requeued','requestId',fresh,'attempt',v.retry_count);
  end if;
$add$||needle);
 execute d;
end $sleep$;

commit;
