-- perf-pickup (2026-12-07): a manual or retry update no longer waits for a sleeping computer for hours
-- either. Coordinator's decision 2026-12-07 (owner: «поставив на ніч — не зробилось» is not
-- acceptable): the same «Відео попереднє» as a scheduled round (20261230620000), with longer limits —
-- the person asked for a new video now and may be at the computer: 30 minutes with no sign of the
-- computer working, or 2 hours whatever moves.
--
-- Before, from the code (inventory 2026-12-07):
-- * a variant round (a catalog with a publication policy), manual or retry, adopted and then left by
--   a computer that went to sleep mid-video: the screen said «Готуємо відео для заміни…» until the
--   stuck-shape sweep failed it after 24–36 hours; not adopted for want of a computer: 2 hours, then
--   failed AGENT_REQUIRED (20261224220000);
-- * a legacy round (one re-stitched spare per catalog: Drive without a publication policy, and every
--   R2 round): a manual or retry round waited for the spare with no limit of its own while the job's
--   lease lived, then the 6-hour sweep failed it PROCESS_FAILED with no reason a person can read.
--   A scheduled one already took the video it had after 30 minutes unless a copy was running —
--   with no limit on a copy that runs for hours.
--
-- Now:
-- 1. private.defer_catalog_round_videos (20261230620000) covers manual and retry rounds: 30 minutes
--    after the round opened with no variant beat in the last 3 minutes, or 2 hours; scheduled ones
--    keep 10 and 45 minutes. Same action: the round's request and sets are cancelled, the regular
--    write is released with `video_deferred_at`, the round ends «partial» («Відео попереднє»).
-- 2. private.claim_catalog_updater_items (legacy rounds): any round, manual and retry included, takes
--    the video it has after 30 minutes when no copy is running (no live lease on its job), and after
--    2 hours even when one is. The job is not touched: a copy that finishes becomes the spare of the
--    next round.
--
-- Additive and idempotent: one function of this branch re-created, one seam in the claim (refuses to
-- apply if moved). Rollback: ROLLBACK.md.
begin;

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
    and a0.result='running' and a0.trigger_kind in('schedule','manual','retry')
    -- 20261230660000: a person's own round waits longer than the schedule's.
    and a0.started_at<clock_timestamp()-case when a0.trigger_kind='schedule' then interval '10 minutes' else interval '30 minutes' end
    and not i0.reconciliation_required
    and exists(select 1 from private.catalog_video_publication_policies p where p.catalog_material_id=s.catalog_material_id)
    and (
     -- Not adopted: only for want of a computer. Other waits (a changed source, a refused
     -- permission, Drive) keep their own handling.
     (q.request_id is null and s.failure_code in('AGENT_REQUIRED','AGENT_ID_CONFLICT','AGENT_UPDATE_REQUIRED')
      and (i0.lease_owner is null or i0.lease_expires_at<=clock_timestamp()))
     or (q.request_id is not null and q.canceled_at is null and q.publication_receipt is null
      and i0.lease_owner='catalog-variants:'||q.request_id::text
      and (a0.started_at<clock_timestamp()-case when a0.trigger_kind='schedule' then interval '45 minutes' else interval '2 hours' end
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

-- Legacy rounds: the person's round takes the video it has too, and a running copy holds none past 2 h.
do $claim$
declare d text;
 needle text:=$find$or (coalesce(attempt.trigger_kind, 'unknown') not in ('manual', 'retry')$find$;
begin
 select pg_get_functiondef('private.claim_catalog_updater_items(text,integer,integer)'::regprocedure) into d;
 if strpos(d,'20261230660000')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then raise exception 'CATALOG_LEGACY_ROUND_DEADLINE_SEAM_CHANGED';end if;
 d:=replace(d,needle,$add$or item.round_due_at <= clock_timestamp() - interval '2 hours' -- 20261230660000
        or (true$add$);
 execute d;
end $claim$;

commit;
