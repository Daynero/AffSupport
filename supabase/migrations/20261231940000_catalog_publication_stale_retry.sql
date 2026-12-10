-- catalog-flow plan 2.6 (AUDIT 2.4, class 9; WATCHDOG C07). A scheduled publication of links that
-- did not go out on time is closed by private.settle_catalog_stuck_shapes a day after it was due:
-- `blocked`, reason `stale_job` while the catalog's Drive is usable, `target_unavailable` when it
-- is not. Nothing ever moved a `stale_job` again: only «Опублікувати ще раз» did. On production,
-- 2026-12-10, four active catalogs of one space had sat so since 03.12, and one more job stayed
-- `waiting` from 25.11 for good.
--
-- 1. Publish again by itself. Every ten minutes a `stale_job` that was never dispatched (no writer
--    touched the sheet) goes back into the queue, as «Опублікувати ще раз» puts it there, when the
--    target is read again and can be published now: the source video still is the version the
--    job was made for, the video set is ready with every video registered (private.
--    catalog_publication_target_observation, `available`). The catalog must be live, its Drive
--    usable, the policy current and not held, and the person who scheduled it still allowed to
--    publish. At most three times per job (`stale_retries`); a target that stays unavailable is
--    not retried at all, so a job whose videos were cancelled is not spun round for nothing.
-- 2. The day the sweep gives a job is counted from its last self-retry too, so a retried job has
--    its own day and is not closed again within ten minutes.
-- 3. The overdue `waiting` job: its payload had been prepared ahead of the due time
--    (catalog_publication_cell_writes), and the sweep skipped every prepared job. A prepared job
--    that nobody dispatched a day after it was due is as stuck as any other, and is closed the
--    same way: `stale_job` if Drive is usable (and then retried as above), `target_unavailable`
--    if not. Nothing was written to the sheet (no writer fence, not dispatched).
--
-- Additive: two columns with defaults, one function, one cron job, two fragments of the sweep.
-- `target_unavailable` jobs (catalogs in the bin, Drive gone) are not touched.
begin;

alter table private.catalog_video_publication_jobs
  add column stale_retries smallint not null default 0 check (stale_retries between 0 and 3),
  add column stale_retried_at timestamptz;

create function private.patch_function_0294(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_0294_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

-- 2. A self-retried job's day starts again.
select private.patch_function_0294('private.settle_catalog_stuck_shapes(integer)'::regprocedure,
  $f$and greatest(coalesce(p.due_at,j.created_at),j.created_at)<clock_timestamp()-interval '24 hours'$f$,
  $r$and greatest(coalesce(p.due_at,j.created_at),j.created_at,coalesce(j.stale_retried_at,j.created_at))<clock_timestamp()-interval '24 hours'$r$);
-- 3. A prepared job is no exception to the day.
select private.patch_function_0294('private.settle_catalog_stuck_shapes(integer)'::regprocedure,
  $f$    and not exists(select 1 from private.catalog_publication_cell_writes w where w.job_id=j.id)
$f$,
  $r$    -- 20261231940000: a prepared job (cell_writes) nobody dispatched is closed the same way.
$r$);

drop function private.patch_function_0294(regprocedure, text, text);

-- 1. Publish again by itself.
create function private.retry_stale_catalog_publications(p_limit integer default 20) returns integer
language plpgsql security definer set search_path = '' as $fn$
declare r record; n integer := 0;
begin
  if p_limit is null or p_limit not between 1 and 100 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  for r in
    select j.id, j.team_id, j.catalog_material_id
    from private.catalog_video_publication_jobs j
    join private.catalog_video_publication_policies p
      on p.catalog_material_id = j.catalog_material_id and p.revision = j.revision
    join public.team_materials m
      on m.id = j.catalog_material_id and m.team_id = j.team_id and m.lifecycle = 'active'
    where j.state = 'blocked' and j.blocked_reason = 'stale_job'
      and j.dispatched_at is null and j.writer_fence is null
      and j.stale_retries < 3
      and p.mode <> 'held' and not p.legacy_delivery_unverified
      and private.catalog_connection_usable(j.catalog_material_id)
      and private.catalog_publication_target_observation(j.target_id) ->> 'state' = 'available'
      and private.catalog_publication_job_actor_allowed(j.id) is true
      and not private.settle_row_deferred('catalog_publication_stale_retry', j.id)
    order by j.next_attempt_at, j.id
    limit p_limit
  loop
    begin
      perform 1 from public.team_materials where id = r.catalog_material_id for update;
      perform 1 from private.catalog_video_publication_policies
        where catalog_material_id = r.catalog_material_id for update;
      -- What «Опублікувати ще раз» does with an undispatched job (20261224210000), counted.
      update private.catalog_video_publication_jobs
         set state = 'retry_wait', blocked_reason = null, worker_id = null, lease_until = null,
             next_attempt_at = clock_timestamp(), validation_epoch_started_at = null,
             preparation_error_code = null, preparation_error_at = null,
             stale_retries = stale_retries + 1, stale_retried_at = clock_timestamp()
       where id = r.id and state = 'blocked' and blocked_reason = 'stale_job'
         and dispatched_at is null and writer_fence is null and stale_retries < 3;
      if found then
        insert into public.team_catalog_events(team_id, material_id, event_kind)
        values (r.team_id, r.catalog_material_id, 'upserted');
        n := n + 1;
      end if;
      perform private.clear_settle_row_failure('catalog_publication_stale_retry', r.id);
    exception when others then
      perform private.note_settle_row_failure('catalog_publication_stale_retry', r.id, sqlstate, sqlerrm);
    end;
  end loop;
  return n;
end $fn$;
revoke all on function private.retry_stale_catalog_publications(integer)
  from public, anon, authenticated, service_role;

select cron.schedule('soty-catalog-stale-publication-retry', '*/10 * * * *',
  $cron$select private.retry_stale_catalog_publications()$cron$);

commit;
