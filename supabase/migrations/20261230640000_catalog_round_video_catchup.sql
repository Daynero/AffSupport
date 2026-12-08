-- perf-pickup (2026-12-07): the video a round deferred catches up when the computer comes back.
--
-- 20261230620000 lets a scheduled round update its catalog without re-stitching when the computer
-- that makes the videos sleeps, and shows «Відео попереднє». A Mac that sleeps every night at the
-- round's hour would keep the previous video for good: the next scheduled round would find it
-- asleep again. Coordinator's decision 2026-12-07: when that computer is back, open one catch-up
-- round that only replaces the video.
--
-- private.open_catalog_video_catchups (every minute, a few catalogs per pass):
-- * the catalog's latest attempt ended «partial» because its videos were deferred
--   (snapshot.video_deferred_at), and that attempt was not itself a catch-up — one per deferral,
--   so a computer that dark-wakes and sleeps again does not get a round every time;
-- * the round's actor has a live background delegation seen after the deferral and within the
--   last 2 minutes (a claim or a probe: the agent works again; from the next agent release, only
--   after a full wake);
-- * re-stitch is still on, the space is not R2, the catalog's next scheduled round is more than an
--   hour away (that one replaces the video anyway), and no round is open.
-- The round opens as an ordinary scheduled one (so the 10/45-minute deadline still covers it). A
-- BEFORE INSERT trigger, on only for this call, turns everything off but the video: no new texts,
-- IDs, products or link variation. Images: a space on the global image pool redraws its pictures in
-- every round (the pool's own rule, catalog-updater/claim-preparation.ts); that stays.
--
-- Additive and idempotent: a column, two functions, a trigger, a cron job. Rollback: ROLLBACK.md.
begin;

alter table private.catalog_variant_round_snapshots
  add column if not exists catchup_of uuid;

create or replace function private.catalog_round_video_catchup_profile()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if current_setting('soty.catalog_video_catchup',true) is distinct from 'on' then return new;end if;
 new.profile_snapshot:=(coalesce(new.profile_snapshot,'{}'::jsonb)-'growCount')||jsonb_build_object(
  'refreshImages',false,'refreshTexts',false,'growProducts',false,'randomLinkVariation',false,
  'changeIds',false,'videoCatchup',true);
 return new;
end $$;
revoke all on function private.catalog_round_video_catchup_profile() from public,anon,authenticated,service_role;
-- Named to fire after catalog_round_variant_profile (BEFORE triggers run in name order), which
-- writes the profile's flags over the snapshot.
drop trigger if exists catalog_round_video_catchup on public.team_catalog_update_attempts;
create trigger catalog_round_video_catchup before insert on public.team_catalog_update_attempts
 for each row execute function private.catalog_round_video_catchup_profile();

create or replace function private.open_catalog_video_catchups(p_limit integer default 5)
returns integer language plpgsql security definer set search_path='' as $$
declare c record;opened integer:=0;due timestamptz;moved integer;
begin
 if p_limit is null or p_limit not between 1 and 20 then raise exception 'INVALID_INPUT' using errcode='22023';end if;
 for c in
  select s.team_id,s.catalog_material_id,s.attempt_id
  from private.catalog_variant_round_snapshots s
  join public.team_catalog_update_attempts a on a.attempt_id=s.attempt_id and a.team_id=s.team_id
  join public.team_catalog_updater_items i on i.catalog_material_id=s.catalog_material_id and i.team_id=s.team_id
  join public.team_catalog_update_profiles p on p.catalog_material_id=s.catalog_material_id
  where s.source_kind='updater' and s.video_deferred_at is not null and s.catchup_of is null
    and a.result='partial' and a.ended_at>clock_timestamp()-interval '7 days'
    and not exists(select 1 from public.team_catalog_update_attempts later
      where later.catalog_material_id=s.catalog_material_id and later.started_at>a.started_at)
    and i.round_due_at is null and not i.reconciliation_required and i.update_interval is not null
    and (i.next_run_at is null or i.next_run_at>clock_timestamp()+interval '1 hour')
    and p.restitch and not private.space_is_r2(s.team_id) and private.team_workspace_allowed(s.team_id)
    and exists(select 1 from public.team_materials m where m.id=s.catalog_material_id and m.team_id=s.team_id and m.lifecycle='active')
    and exists(select 1 from private.team_recovery_delegations d
      where d.team_id=s.team_id and d.actor_id=s.actor_id and d.revoked_at is null and d.expires_at>clock_timestamp()
        and greatest(d.last_claim_at,d.last_probe_at)>greatest(s.video_deferred_at,clock_timestamp()-interval '2 minutes'))
    and not private.settle_row_deferred('catalog_round_video_catchup',s.attempt_id)
  order by a.ended_at limit p_limit
 loop
  begin
   -- The opener's lock: a team whose updater is busy right now is tried on the next pass.
   perform 1 from public.team_catalog_updaters where team_id=c.team_id for update skip locked;
   if not found then continue;end if;
   due:=clock_timestamp();
   perform set_config('soty.catalog_video_catchup','on',true);
   update public.team_catalog_updater_items set round_due_at=due,next_attempt_at=due,attempts=0
    where catalog_material_id=c.catalog_material_id and team_id=c.team_id and round_due_at is null
      and not reconciliation_required
      and not exists(select 1 from private.catalog_update_reconciliations q where q.catalog_material_id=c.catalog_material_id);
   get diagnostics moved=row_count;
   perform set_config('soty.catalog_video_catchup','off',true);
   if moved>0 then
    update private.catalog_variant_round_snapshots n set catchup_of=c.attempt_id
     from public.team_catalog_update_attempts a
     where a.attempt_id=n.attempt_id and a.catalog_material_id=c.catalog_material_id and a.round_due_at=due;
    perform private.sync_catalog_updater(c.team_id);
    opened:=opened+1;
   end if;
   perform private.clear_settle_row_failure('catalog_round_video_catchup',c.attempt_id);
  exception when others then
   perform set_config('soty.catalog_video_catchup','off',true);
   perform private.note_settle_row_failure('catalog_round_video_catchup',c.attempt_id,sqlstate,sqlerrm);
  end;
 end loop;
 return opened;
end $$;
revoke all on function private.open_catalog_video_catchups(integer) from public,anon,authenticated,service_role;

do $cron$
begin
 if exists(select 1 from pg_namespace where nspname='cron') then
  if exists(select 1 from cron.job where jobname='soty-catalog-round-video-catchup') then
   perform cron.unschedule('soty-catalog-round-video-catchup');
  end if;
  perform cron.schedule('soty-catalog-round-video-catchup','* * * * *',$job$select private.open_catalog_video_catchups()$job$);
 end if;
end $cron$;

commit;
