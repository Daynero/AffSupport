-- A catalog whose table or video is in the trash keeps its schedule on hold, and gets it back when
-- it returns.
--
-- Production, space 2febab06, since 2026-12-09: five catalogs whose video went to the trash kept
-- their 2-hour schedule. Every slot opened a round that could do nothing and ended
-- `failed SOURCE_CHANGED` within a second — 12 failed rounds a day per catalog that nobody can
-- see, because a catalog that is not live is not listed in the manager at all
-- (`private.live_product_catalogs`). For a catalog without a publication the claim does the
-- opposite and deletes the item (20260915140000), so its schedule is lost for good, also after
-- the catalog is restored.
--
-- Now, every minute:
--   * a scheduled catalog that is not live gives its interval to `private.catalog_schedule_holds`
--     with the reason (`sheet_trashed`, `video_trashed`, `source_unavailable`) and leaves the
--     schedule: no more rounds open for it. A round it still holds with nobody working on it ends
--     `failed SOURCE_CHANGED` — the code these rounds already end with;
--   * a held catalog that is live again gets its interval back, its next run at the nearest slot
--     in the future. An interval a person set meanwhile is kept.
-- The trash shows the reason on the row of the trashed table or video
-- (`public.list_team_catalog_schedule_holds`).
--
-- Not touched by the pass: a catalog with a live lease (a worker, or a round whose videos are
-- being prepared), a catalog under reconciliation, a schedule paused by the tariff.
--
-- The claim is the other place a schedule was lost: it deletes the item of a catalog that is not
-- live while the item holds a round, whoever leases it. It now hands the interval to the same
-- hold first (one seam in `private.claim_catalog_updater_items`), so the pass and the claim cannot
-- race for the item: whichever comes first keeps the schedule.
--
-- A round the pass ends whose table was already written and verified ends `partial` (its video
-- did not come), not `failed`.
--
-- The 43 video requests the diagnostics show as `accepted` in that space are not live requests:
-- they are rounds that failed before a request row was written, which
-- `analytics_catalog_updater_video_requests` projects as `accepted` unless the attempt was
-- cancelled. Nothing waits on them, and with the schedule on hold no new ones appear; the view is
-- left as it is.
--
-- Additive: one table, new functions, one cron job, one seam in the claim.

begin;

create table if not exists private.catalog_schedule_holds (
  catalog_material_id uuid primary key
    references public.team_product_catalogs(material_id) on delete cascade,
  team_id uuid not null references public.teams(id) on delete cascade,
  update_interval text not null
    check (private.catalog_updater_interval(update_interval) is not null),
  reason text not null check (reason in ('sheet_trashed', 'video_trashed', 'source_unavailable')),
  held_at timestamptz not null default clock_timestamp()
);
create index if not exists catalog_schedule_holds_team_idx
  on private.catalog_schedule_holds (team_id);
alter table private.catalog_schedule_holds enable row level security;
alter table private.catalog_schedule_holds force row level security;
revoke all on private.catalog_schedule_holds from public, anon, authenticated, service_role;
-- A table named catalog_* is in the task-cleanup inventory (private.task_cleanup_reference_tables).
create or replace trigger task_cleanup_reference_fence
  before insert or update on private.catalog_schedule_holds
  for each row execute function private.guard_task_cleanup_reference();

-- Why a catalog is not live, as the trash shows it; null when its table and video are both there.
create or replace function private.catalog_schedule_hold_reason(p_catalog uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case when sheet.lifecycle <> 'active' then 'sheet_trashed'
              when video.id is not null and video.lifecycle <> 'active' then 'video_trashed'
              when sheet.companion_kind = 'product_catalog' and video.category = 'video' then null
              else 'source_unavailable' end
  from public.team_materials as sheet
  left join public.team_materials as video on video.id = sheet.companion_of
  where sheet.id = p_catalog
$$;
revoke all on function private.catalog_schedule_hold_reason(uuid)
  from public, anon, authenticated, service_role;

create or replace function private.settle_catalog_schedule_holds(p_limit integer default 50)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c record; i public.team_catalog_updater_items%rowtype;
  h private.catalog_schedule_holds%rowtype; why text; held integer := 0; resumed integer := 0;
begin
  if p_limit is null or p_limit not between 1 and 200 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;

  -- (1) A scheduled catalog that is not live.
  for c in
    select item.team_id, item.catalog_material_id
    from public.team_catalog_updater_items as item
    join public.team_materials as sheet on sheet.id = item.catalog_material_id
    left join public.team_materials as video on video.id = sheet.companion_of
    where item.update_interval is not null and item.tariff_pause_id is null
      and not item.reconciliation_required
      and (item.lease_expires_at is null or item.lease_expires_at <= clock_timestamp())
      and (sheet.lifecycle = 'active' and sheet.companion_kind = 'product_catalog'
           and video.lifecycle = 'active' and video.category = 'video') is not true
      and not private.settle_row_deferred('catalog_schedule_hold', item.catalog_material_id)
    order by item.next_run_at limit p_limit
  loop
    begin
      perform 1 from public.team_catalog_updaters where team_id = c.team_id for update;
      select * into i from public.team_catalog_updater_items
       where catalog_material_id = c.catalog_material_id and team_id = c.team_id for update;
      if i.catalog_material_id is null or i.update_interval is null
         or i.tariff_pause_id is not null or i.reconciliation_required
         or (i.lease_expires_at is not null and i.lease_expires_at > clock_timestamp())
         or exists (select 1 from private.catalog_update_reconciliations as rec
                     where rec.catalog_material_id = i.catalog_material_id) then
        continue;
      end if;
      why := private.catalog_schedule_hold_reason(i.catalog_material_id);
      if why is null then continue; end if;
      insert into private.catalog_schedule_holds as hold
        (catalog_material_id, team_id, update_interval, reason)
      values (i.catalog_material_id, i.team_id, i.update_interval, why)
      on conflict (catalog_material_id) do update
        set update_interval = excluded.update_interval, reason = excluded.reason;
      if i.round_due_at is not null then
        if exists (select 1 from public.team_catalog_update_attempts as a
                    where a.catalog_material_id = i.catalog_material_id and a.team_id = i.team_id
                      and a.round_due_at = i.round_due_at and a.result = 'running'
                      and a.delivery_verified_at is not null) then
          -- Its table is written and verified; only the video did not come. That is not a failure.
          perform private.end_catalog_round(i.catalog_material_id, i.round_due_at, 'partial', null);
        else
          perform private.end_catalog_round(i.catalog_material_id, i.round_due_at, 'failed',
            'SOURCE_CHANGED');
        end if;
      end if;
      update public.team_catalog_updater_items
         set update_interval = null, next_run_at = null
       where catalog_material_id = i.catalog_material_id;
      -- The item has nothing left to do and goes; the updater's own next run is recomputed.
      perform private.sync_catalog_updater(i.team_id);
      perform private.clear_settle_row_failure('catalog_schedule_hold', c.catalog_material_id);
      held := held + 1;
    exception when others then
      perform private.note_settle_row_failure('catalog_schedule_hold', c.catalog_material_id,
        sqlstate, sqlerrm);
    end;
  end loop;

  -- (2) A held catalog that is live again.
  for c in
    select hold.team_id, hold.catalog_material_id
    from private.catalog_schedule_holds as hold
    join public.team_materials as sheet on sheet.id = hold.catalog_material_id
    join public.team_materials as video on video.id = sheet.companion_of
    where sheet.lifecycle = 'active' and sheet.companion_kind = 'product_catalog'
      and video.lifecycle = 'active' and video.category = 'video'
      and not private.settle_row_deferred('catalog_schedule_resume', hold.catalog_material_id)
    order by hold.held_at limit p_limit
  loop
    begin
      insert into public.team_catalog_updaters (team_id) values (c.team_id)
      on conflict (team_id) do nothing;
      perform 1 from public.team_catalog_updaters where team_id = c.team_id for update;
      delete from private.catalog_schedule_holds
       where catalog_material_id = c.catalog_material_id returning * into h;
      if h.catalog_material_id is null then continue; end if;
      if not exists (select 1 from private.live_product_catalogs(h.team_id) as live
                      where live.catalog_material_id = h.catalog_material_id) then
        raise exception 'CATALOG_NOT_LIVE';
      end if;
      insert into public.team_catalog_updater_items as item
        (catalog_material_id, team_id, update_interval, next_run_at)
      values (h.catalog_material_id, h.team_id, h.update_interval,
        private.next_catalog_schedule(h.update_interval,
          (select profile.schedule from public.team_catalog_update_profiles as profile
            where profile.catalog_material_id = h.catalog_material_id),
          clock_timestamp(), null))
      on conflict (catalog_material_id) do update
        set update_interval = excluded.update_interval, next_run_at = excluded.next_run_at
        -- An interval a person set meanwhile, or a tariff pause, is kept.
        where item.update_interval is null and item.paused_interval is null
          and item.tariff_pause_id is null;
      perform private.sync_catalog_updater(h.team_id);
      perform private.clear_settle_row_failure('catalog_schedule_resume', c.catalog_material_id);
      resumed := resumed + 1;
    exception when others then
      perform private.note_settle_row_failure('catalog_schedule_resume', c.catalog_material_id,
        sqlstate, sqlerrm);
    end;
  end loop;

  return jsonb_build_object('held', held, 'resumed', resumed);
end $$;
revoke all on function private.settle_catalog_schedule_holds(integer)
  from public, anon, authenticated, service_role;

-- The claim deletes the item of a catalog that is not live while it holds a round, under a lease
-- or not (`private.claim_catalog_updater_items`, the loop from 20260915140000), and the pass above
-- leaves a leased item alone. So the claim hands the schedule to the hold before the item goes;
-- the catalog's return then brings it back like any other (the item is made anew).
-- Never raises: the claim serves every catalog, and a hold that cannot be written is the old
-- behaviour for one catalog, noted where the passes note their failed rows.
create or replace function private.keep_deleted_catalog_schedule(
  p_team uuid, p_catalog uuid, p_interval text
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_interval is null or private.catalog_updater_interval(p_interval) is null then return; end if;
  begin
    insert into private.catalog_schedule_holds as hold
      (catalog_material_id, team_id, update_interval, reason)
    select c.material_id, c.team_id, p_interval,
           coalesce(private.catalog_schedule_hold_reason(c.material_id), 'source_unavailable')
    from public.team_product_catalogs as c
    where c.material_id = p_catalog and c.team_id = p_team
    on conflict (catalog_material_id) do update
      set update_interval = excluded.update_interval, reason = excluded.reason;
  exception when others then
    perform private.note_settle_row_failure('catalog_schedule_hold', p_catalog, sqlstate, sqlerrm);
  end;
end $$;
revoke all on function private.keep_deleted_catalog_schedule(uuid, uuid, text)
  from public, anon, authenticated, service_role;

do $claim$
declare d text;
 needle constant text := $find$    returning item.team_id, item.catalog_material_id
  loop
    insert into public.team_catalog_events (team_id, material_id, event_kind)
    values (gone.team_id, gone.catalog_material_id, 'upserted');$find$;
begin
 select pg_get_functiondef('private.claim_catalog_updater_items(text,integer,integer)'::regprocedure) into d;
 if strpos(d,'keep_deleted_catalog_schedule')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then
  raise exception 'CATALOG_CLAIM_SCHEDULE_HOLD_SEAM_MOVED';
 end if;
 d:=replace(d,needle,$add$    returning item.team_id, item.catalog_material_id, item.update_interval
  loop
    -- 20261231933000: the schedule waits in the hold for the catalog's return.
    perform private.keep_deleted_catalog_schedule(gone.team_id, gone.catalog_material_id, gone.update_interval);
    insert into public.team_catalog_events (team_id, material_id, event_kind)
    values (gone.team_id, gone.catalog_material_id, 'upserted');$add$);
 execute d;
end $claim$;

-- What the trash shows: the trashed table or video whose catalog's schedule is on hold.
create or replace function public.list_team_catalog_schedule_holds(p_team uuid)
returns table (
  material_id uuid, catalog_material_id uuid, reason text, update_interval text,
  held_at timestamptz
)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  return query
    select source.id, hold.catalog_material_id, hold.reason, hold.update_interval, hold.held_at
    from private.catalog_schedule_holds as hold
    join public.team_materials as sheet on sheet.id = hold.catalog_material_id
    join public.team_materials as source
      on source.team_id = p_team and source.id in (sheet.id, sheet.companion_of)
     and source.lifecycle <> 'active'
    where hold.team_id = p_team
    order by hold.held_at desc, source.id;
end;
$$;
revoke all on function public.list_team_catalog_schedule_holds(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.list_team_catalog_schedule_holds(uuid) to authenticated;

do $cron$
begin
 if exists(select 1 from pg_namespace where nspname='cron') then
  if exists(select 1 from cron.job where jobname='soty-catalog-schedule-holds') then
   perform cron.unschedule('soty-catalog-schedule-holds');
  end if;
  perform cron.schedule('soty-catalog-schedule-holds','* * * * *',$job$select private.settle_catalog_schedule_holds()$job$);
 end if;
end $cron$;

commit;
