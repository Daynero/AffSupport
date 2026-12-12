-- perf-pickup (2026-12-07): a scheduled update no longer waits hours for a computer to re-stitch its
-- video. After a short deadline the catalog is updated without re-stitching — texts, images and IDs
-- as planned, the video cells left on the previous video — and the round ends «partial», which the
-- manager shows as «Відео попереднє». The next scheduled round re-stitches again.
--
-- Owner, 2026-12-07: «Щоб юзери не зверталися, що щось зависло або поставили на ніч, а воно не
-- зробилось. Якщо агента нема або комп вимкнули, оновлення має пройти просто без перезашивки.»
--
-- Production, 14 days to 2026-12-07, scheduled rounds with re-stitch (all of them variant rounds
-- with a publication policy): 862 succeeded, 344 of them after more than 10 minutes (p90 188 min);
-- 110 failed (PROCESS_RESULT_UNCERTAIN p50 235 min, AGENT_STALLED at the 6-hour limit,
-- PROCESS_FAILED) and 10 were cancelled after 86–205 minutes. Almost all of it is two Macs that
-- slept. The «keep the previous video» outcome existed only for the legacy spare model; a variant
-- round could end only in success, failed or cancelled, so a sleeping computer held the whole
-- catalog — texts, images, IDs — for hours and then failed it.
--
-- The deadline (private.defer_catalog_round_videos, every minute):
-- * a scheduled variant round whose regular write is still held for its videos;
-- * 10 minutes after the round opened with no sign of the computer working on it: no variant beat
--   in the last 3 minutes (a working agent beats every 30 s). Asleep, off, Soty quit, or no
--   computer at all (adoption found no executor: AGENT_REQUIRED and its kin);
-- * or 45 minutes whatever moves: a video that still is not ready by then is not worth holding the
--   catalog for.
-- What it does: the round's request is cancelled and its sets with it (a run in progress is asked to
-- stop, exactly as when a round is cancelled), the regular write is released with
-- `video_deferred_at`, and the item is due now. The per-minute updater claims it, the non-video
-- writer updates the sheet and leaves the video cells as they are, and service_complete_catalog_update
-- ends the attempt «partial» instead of waiting for a delivery that will not come.
--
-- Not deferred: manual and retry rounds (the person asked for the video now and sees the wait), a
-- round whose publication is already under way (receipt set), a round no item owns any more (the
-- existing sweeps close those). A released snapshot is never adopted again (patched below), so a
-- worker tick that listed the round a moment earlier cannot open a new request for it.
--
-- Additive and idempotent: one new column, one new function and cron job, three functions patched at
-- a seam each (each refuses to apply if its seam moved; applying twice changes nothing). An older
-- worker needs nothing new: it claims the released item as for any released round.
-- Rollback: see ROLLBACK.md.
begin;

alter table private.catalog_variant_round_snapshots
  add column if not exists video_deferred_at timestamptz;

create or replace function private.defer_catalog_round_videos(p_limit integer default 10)
returns integer language plpgsql security definer set search_path='' as $$
declare c record;i public.team_catalog_updater_items%rowtype;a public.team_catalog_update_attempts%rowtype;
 r private.catalog_updater_variant_requests%rowtype;n private.catalog_variant_round_snapshots%rowtype;done integer:=0;
begin
 if p_limit is null or p_limit not between 1 and 50 then raise exception 'INVALID_INPUT' using errcode='22023';end if;
 for c in
  select s.team_id,s.catalog_material_id,s.attempt_id
  from private.catalog_variant_round_snapshots s
  join public.team_catalog_update_attempts a0 on a0.attempt_id=s.attempt_id and a0.team_id=s.team_id
  join public.team_catalog_updater_items i0 on i0.catalog_material_id=s.catalog_material_id and i0.team_id=s.team_id
   and i0.round_due_at=a0.round_due_at
  left join private.catalog_updater_variant_requests q on q.attempt_id=s.attempt_id
  where s.source_kind='updater' and not s.regular_released and s.regular_verified_at is null
    and a0.result='running' and a0.trigger_kind='schedule'
    and a0.started_at<clock_timestamp()-interval '10 minutes'
    and not i0.reconciliation_required
    and exists(select 1 from private.catalog_video_publication_policies p where p.catalog_material_id=s.catalog_material_id)
    and (
     -- Not adopted: only for want of a computer. Other waits (a changed source, a refused
     -- permission, Drive) keep their own handling.
     (q.request_id is null and s.failure_code in('AGENT_REQUIRED','AGENT_ID_CONFLICT','AGENT_UPDATE_REQUIRED')
      and (i0.lease_owner is null or i0.lease_expires_at<=clock_timestamp()))
     or (q.request_id is not null and q.canceled_at is null and q.publication_receipt is null
      and i0.lease_owner='catalog-variants:'||q.request_id::text
      and (a0.started_at<clock_timestamp()-interval '45 minutes'
       or not exists(select 1 from private.catalog_video_variants live
         where live.video_set_id in(select x.set_id from private.catalog_round_sets(q.set_id) x)
           and live.heartbeat_at>clock_timestamp()-interval '3 minutes'))))
    and not private.settle_row_deferred('catalog_round_video_deadline',s.attempt_id)
  order by a0.started_at limit p_limit
 loop
  begin
   -- The lock order of adoption and release: updater, item, attempt, request, snapshot.
   perform 1 from public.team_catalog_updaters where team_id=c.team_id for update;
   select * into i from public.team_catalog_updater_items where catalog_material_id=c.catalog_material_id and team_id=c.team_id for update;
   select * into a from public.team_catalog_update_attempts where attempt_id=c.attempt_id for update;
   select * into r from private.catalog_updater_variant_requests where attempt_id=c.attempt_id for update;
   select * into n from private.catalog_variant_round_snapshots where attempt_id=c.attempt_id for update;
   if a.result<>'running' or i.round_due_at is distinct from a.round_due_at or n.regular_released
      or (r.request_id is not null and (r.canceled_at is not null or r.publication_receipt is not null)) then
    continue;
   end if;
   if r.request_id is not null then
    perform private.hold_catalog_updater_variant_publication(r);
    update private.catalog_updater_variant_requests set canceled_at=clock_timestamp() where request_id=r.request_id;
    perform private.cancel_catalog_round_sets(r.set_id);
   end if;
   update private.catalog_variant_round_snapshots set regular_released=true,video_deferred_at=clock_timestamp()
    where attempt_id=c.attempt_id;
   update public.team_catalog_updater_items set lease_owner=null,lease_expires_at=null,next_attempt_at=clock_timestamp()
    where catalog_material_id=c.catalog_material_id and team_id=c.team_id and round_due_at=a.round_due_at;
   insert into public.team_catalog_events(team_id,material_id,event_kind) values(c.team_id,c.catalog_material_id,'sync_state');
   perform private.clear_settle_row_failure('catalog_round_video_deadline',c.attempt_id);
   done:=done+1;
  exception when others then
   perform private.note_settle_row_failure('catalog_round_video_deadline',c.attempt_id,sqlstate,sqlerrm);
  end;
 end loop;
 return done;
end $$;
revoke all on function private.defer_catalog_round_videos(integer) from public,anon,authenticated,service_role;

-- The regular write of a deferred round ends the round «partial». ----------------------------------
do $complete$
declare d text;
 needle text:=$find$ update public.team_catalog_update_attempts set result='running',ended_at=null,delivery_verified_at=clock_timestamp(),failure_code=null where attempt_id=r.attempt_id;
 update public.team_catalog_updater_items set lease_owner=null,lease_expires_at=null,next_attempt_at='infinity'::timestamptz where catalog_material_id=p_item;$find$;
begin
 select pg_get_functiondef('public.service_complete_catalog_update(uuid,text,integer,uuid,integer,jsonb)'::regprocedure) into d;
 if strpos(d,'video_deferred_at')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then raise exception 'CATALOG_ROUND_DEADLINE_COMPLETE_SEAM_CHANGED';end if;
 d:=replace(d,needle,$add$ if r.video_deferred_at is not null then
  -- perf-pickup: the round's videos were deferred; the catalog is updated, its video is the previous one.
  -- videoReplaced=false: the history reads it as «Таблицю оновлено», the row as «Відео попереднє»,
  -- neither as a problem (catalogRowState.videoKept, CatalogStatusDetails).
  update public.team_catalog_update_attempts set result='partial',ended_at=clock_timestamp(),delivery_verified_at=clock_timestamp(),failure_code=null,
   actual_changes=coalesce(actual_changes,'{}'::jsonb)||jsonb_build_object('videoReplaced',false) where attempt_id=r.attempt_id;
  update public.team_catalog_updater_items set round_due_at=null,attempts=0,lease_owner=null,lease_expires_at=null,next_attempt_at=clock_timestamp() where catalog_material_id=p_item;
  insert into public.team_catalog_events(team_id,material_id,event_kind) values(item.team_id,p_item,'upserted');
  return true;
 end if;
$add$||needle);
 execute d;
end $complete$;

-- A released round is never adopted: neither listed for adoption nor adopted if listed before. ----
do $list$
declare d text;
 needle text:=$find$and not exists(select 1 from private.catalog_updater_variant_requests r where r.attempt_id=s.attempt_id)$find$;
begin
 select pg_get_functiondef('public.service_list_catalog_variant_rounds(integer)'::regprocedure) into d;
 if strpos(d,'not s.regular_released')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then raise exception 'CATALOG_ROUND_DEADLINE_LIST_SEAM_CHANGED';end if;
 d:=replace(d,needle,needle||' and not s.regular_released');
 execute d;
end $list$;

do $adopt$
declare d text;
 needle text:=$find$ if a.result is distinct from 'running'or i.round_due_at is distinct from a.round_due_at$find$;
begin
 select pg_get_functiondef('public.service_adopt_catalog_variant_round(uuid,uuid,uuid,uuid,uuid)'::regprocedure) into d;
 if strpos(d,'snap.regular_released or')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then raise exception 'CATALOG_ROUND_DEADLINE_ADOPT_SEAM_CHANGED';end if;
 d:=replace(d,needle,$add$ if snap.regular_released or a.result is distinct from 'running'or i.round_due_at is distinct from a.round_due_at$add$);
 execute d;
end $adopt$;

do $cron$
begin
 if exists(select 1 from pg_namespace where nspname='cron') then
  if exists(select 1 from cron.job where jobname='soty-catalog-round-video-deadline') then
   perform cron.unschedule('soty-catalog-round-video-deadline');
  end if;
  perform cron.schedule('soty-catalog-round-video-deadline','* * * * *',$job$select private.defer_catalog_round_videos()$job$);
 end if;
end $cron$;

commit;
