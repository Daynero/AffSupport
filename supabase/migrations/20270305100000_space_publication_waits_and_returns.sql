-- The publication of a catalog in an R2 space (bulk catalogs audit, О1 and О2).
--
-- О1. «Опублікувати ще раз» asked Google Drive about a catalog that has no Drive, so it was always
--     refused. It asks the space instead (private.space_catalog_publication_claimable).
-- О2. A job the space stopped never came back by itself:
--     * a closed space blocked its due jobs; now they wait, and payment puts them in the queue;
--     * a job closed after a day was «target_unavailable» for good; the self-retry (three times)
--       now knows an R2 catalog;
--     * no room for the video's copy was an unknown error every five minutes and a dead job after a
--       day; now the job says it waits for room, looks every five minutes and goes on by itself.
--
-- Bodies are patched by anchor on what is live, not rewritten: 20270221110000 (catalogs wait in the
-- trash) edits private.space_catalog_publication_claimable too, and either order works.

-- A catalog of an R2 space that cannot be published now but can be later: the space is closed or
-- the catalog is in the trash. Its job is neither late nor lost.
set local lock_timeout = '1900ms';

create or replace function private.space_catalog_publication_parked(p_catalog uuid)
returns boolean
language sql
stable security definer
set search_path to ''
as $function$
  select exists (
    select 1 from public.team_materials material
    where material.id = p_catalog and material.connection_id is null
      and private.space_is_r2(material.team_id)
      and (material.lifecycle <> 'active' or not private.team_workspace_allowed(material.team_id)));
$function$;
revoke all on function private.space_catalog_publication_parked(uuid) from public, anon, authenticated;

-- What payment does for the publications of a space: the stopped ones go back in the queue, the
-- overdue ones get their day anew (private.settle_catalog_stuck_shapes counts from
-- stale_retried_at). A row somebody holds is skipped; the ten-minute self-retry takes it later.
create or replace function private.requeue_space_catalog_publications(p_team uuid)
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare r record; n integer := 0;
begin
  if not private.space_is_r2(p_team) or not private.team_workspace_allowed(p_team) then return 0; end if;
  for r in
    select j.id, j.catalog_material_id, j.state
    from private.catalog_video_publication_jobs j
    join private.catalog_video_publication_policies p
      on p.catalog_material_id = j.catalog_material_id and p.revision = j.revision
    where j.team_id = p_team and p.mode <> 'held'
      and j.dispatched_at is null and j.writer_fence is null
      and (j.lease_until is null or j.lease_until <= clock_timestamp())
      and ((j.state = 'blocked' and j.blocked_reason in ('target_unavailable', 'stale_job')
            and private.catalog_publication_job_actor_allowed(j.id) is true)
        or (j.state in ('waiting', 'preparing', 'retry_wait')
            and (p.mode = 'immediate' or p.due_at <= clock_timestamp())))
      and private.space_catalog_publication_claimable(j.catalog_material_id)
    order by j.next_attempt_at, j.id
    for update of j skip locked
  loop
    begin
      update private.catalog_video_publication_jobs
         set state = case when r.state = 'blocked' then 'retry_wait' else state end,
             blocked_reason = null, worker_id = null, lease_until = null,
             next_attempt_at = clock_timestamp(), validation_epoch_started_at = null,
             preparation_error_code = null, preparation_error_at = null,
             stale_retries = 0, stale_retried_at = clock_timestamp()
       where id = r.id;
      if r.state = 'blocked' then
        insert into public.team_catalog_events(team_id, material_id, event_kind)
        values (p_team, r.catalog_material_id, 'upserted');
      end if;
      n := n + 1;
    exception when others then
      -- A publication never stops a payment.
      perform private.note_settle_row_failure('catalog_publication_stale_retry', r.id, sqlstate, sqlerrm);
    end;
  end loop;
  return n;
end $function$;
revoke all on function private.requeue_space_catalog_publications(uuid) from public, anon, authenticated;

-- «No room» is a reason of its own beside the Drive ones.
alter table private.catalog_video_publication_jobs
  drop constraint if exists catalog_video_publication_jobs_preparation_error_code_check;
alter table private.catalog_video_publication_jobs
  add constraint catalog_video_publication_jobs_preparation_error_code_check
  check (preparation_error_code in ('SOURCE_CHANGED', 'PERMISSION_DENIED', 'SHARE_NOT_ALLOWED',
    'DRIVE_UNAVAILABLE', 'RATE_LIMITED', 'PROCESS_RESULT_UNCERTAIN', 'INVALID_RESPONSE',
    'STORAGE_QUOTA_EXCEEDED'));

do $patch$
declare p record; src text; hits integer; k integer;
begin
  -- One function at a time, all its pieces at once: half of a pair does not compile.
  for p in
    select v.proc, array_agg(v.old order by v.n) as olds, array_agg(v.new order by v.n) as news
    from (values
      -- A closed space's job waits: neither the claim nor the ten-second wake sees it.
      (1, 'private.space_catalog_publication_claimable(uuid)',
$old$and private.space_is_r2(material.team_id));$old$,
$new$and private.space_is_r2(material.team_id)
      and private.team_workspace_allowed(material.team_id));$new$),

      -- О1.
      (2, 'public.retry_team_catalog_publication(uuid,uuid,uuid)',
$old$  if not private.catalog_connection_usable(p_catalog) then
    raise exception 'NEEDS_REAUTH' using errcode = '55000';
  end if;$old$,
$new$  if not private.catalog_connection_usable(p_catalog)
     and not private.space_catalog_publication_claimable(p_catalog) then
    -- A catalog of an R2 space has no Drive to sign in to again.
    if exists (select 1 from public.team_materials m where m.id = p_catalog and m.connection_id is null) then
      raise exception 'WRONG_STATE' using errcode = '55000';
    end if;
    raise exception 'NEEDS_REAUTH' using errcode = '55000';
  end if;$new$),
      -- The day a job may wait is counted from this press, or the closer takes it back at once.
      (3, 'public.retry_team_catalog_publication(uuid,uuid,uuid)',
$old$         preparation_error_code = null, preparation_error_at = null
   where id = j.id;$old$,
$new$         preparation_error_code = null, preparation_error_at = null,
         stale_retried_at = clock_timestamp()
   where id = j.id;$new$),

      -- The day-old closer: not a parked job, not one that waits for room; and an R2 catalog that
      -- can be published is a stale job, not an unavailable one.
      (4, 'private.settle_catalog_stuck_shapes(integer)',
$old$    -- 20261231940000: a prepared job (cell_writes) nobody dispatched is closed the same way.$old$,
$new$    and j.preparation_error_code is distinct from 'STORAGE_QUOTA_EXCEEDED'
    and not private.space_catalog_publication_parked(j.catalog_material_id)
    -- 20261231940000: a prepared job (cell_writes) nobody dispatched is closed the same way.$new$),
      (5, 'private.settle_catalog_stuck_shapes(integer)',
$old$blocked_reason=case when private.catalog_connection_usable(r.catalog_material_id) then$old$,
$new$blocked_reason=case when private.catalog_connection_usable(r.catalog_material_id)
      or private.space_catalog_publication_claimable(r.catalog_material_id) then$new$),

      -- The self-retry.
      (6, 'private.retry_stale_catalog_publications(integer)',
$old$    where j.state = 'blocked' and j.blocked_reason = 'stale_job'
      and j.dispatched_at is null$old$,
$new$    where j.state = 'blocked'
      and (j.blocked_reason = 'stale_job' or (j.blocked_reason = 'target_unavailable'
        and private.space_catalog_publication_claimable(j.catalog_material_id)))
      and j.dispatched_at is null$new$),
      (7, 'private.retry_stale_catalog_publications(integer)',
$old$      and private.catalog_connection_usable(j.catalog_material_id)$old$,
$new$      and (private.catalog_connection_usable(j.catalog_material_id)
        or private.space_catalog_publication_claimable(j.catalog_material_id))$new$),
      (8, 'private.retry_stale_catalog_publications(integer)',
$old$       where id = r.id and state = 'blocked' and blocked_reason = 'stale_job'$old$,
$new$       where id = r.id and state = 'blocked' and blocked_reason in ('stale_job', 'target_unavailable')$new$),

      -- Payment.
      (9, 'private.restore_tariff_catalog_schedules(uuid)',
$old$  perform private.register_workspace_recovery(p_team);$old$,
$new$  perform private.register_workspace_recovery(p_team);
  perform private.requeue_space_catalog_publications(p_team);$new$),

      -- No room: the context says «waiting» and why, instead of failing as an unknown error.
      (10, 'public.service_space_catalog_publication_context(uuid,uuid)',
$old$  if c.material_id is not null and c.feed_id is not null and t.kind = 'creatives' then$old$,
$new$  update private.catalog_video_publication_jobs set preparation_error_code = null, preparation_error_at = null
   where id = j.id and preparation_error_code = 'STORAGE_QUOTA_EXCEEDED';
  begin -- until the answer: a video link that finds no room is caught below
  if c.material_id is not null and c.feed_id is not null and t.kind = 'creatives' then$new$),
      (11, 'public.service_space_catalog_publication_context(uuid,uuid)',
$old$         'recipeRowIds', plan -> 'recipeRowIds', 'assignmentSeed', plan ->> 'assignmentSeed') end;
end;$old$,
$new$         'recipeRowIds', plan -> 'recipeRowIds', 'assignmentSeed', plan ->> 'assignmentSeed') end;
  exception when others then
    if sqlerrm <> 'STORAGE_QUOTA_EXCEEDED' or c.feed_id is null then raise; end if;
    update private.catalog_video_publication_jobs
       set preparation_error_code = 'STORAGE_QUOTA_EXCEEDED', preparation_error_at = clock_timestamp()
     where id = j.id;
    return jsonb_build_object('state', 'waiting', 'feedId', c.feed_id, 'productCount', c.product_count,
      'sources', jsonb_build_array(jsonb_build_object(
        'materialId', coalesce(t.source_material_id, j.catalog_material_id), 'url', '', 'ready', false)));
  end;
end;$new$),
      (12, 'public.service_defer_catalog_publication(uuid,uuid,text)',
$old$next_attempt_at=clock_timestamp()+interval '0 seconds'$old$,
$new$next_attempt_at=clock_timestamp()+case when p_state='waiting' and preparation_error_code='STORAGE_QUOTA_EXCEEDED' then interval '5 minutes' else interval '0 seconds' end$new$),
      -- An added key: a page that does not know it reads the publication as before.
      (13, 'public.service_read_catalog_publication(uuid,uuid,uuid)',
$old$'blockedReason',j.blocked_reason) end,$old$,
$new$'blockedReason',j.blocked_reason)||case when j.preparation_error_code='STORAGE_QUOTA_EXCEEDED' and j.state in('waiting','preparing','retry_wait') then jsonb_build_object('waitReason','no_room') else '{}'::jsonb end end,$new$),

      -- A parked job is not overdue: nobody at Soty can do anything about it.
      (14, 'private.vady_check_catalog_publication_overdue()',
$old$    and private.vady_catalog_live(policy.catalog_material_id, policy.team_id)$old$,
$new$    and private.vady_catalog_live(policy.catalog_material_id, policy.team_id)
    and not private.space_catalog_publication_parked(policy.catalog_material_id)$new$)
    ) as v(n, proc, old, new) group by v.proc order by min(v.n)
  loop
    src := pg_get_functiondef(p.proc::regprocedure);
    for k in 1 .. cardinality(p.olds) loop
      if strpos(src, p.news[k]) > 0 then continue; end if;
      hits := (length(src) - length(replace(src, p.olds[k], ''))) / length(p.olds[k]);
      if hits <> 1 then
        raise exception 'PATCH_ANCHOR_CHANGED' using detail = p.proc || ' #' || k || ': ' || hits;
      end if;
      src := replace(src, p.olds[k], p.news[k]);
    end loop;
    execute src;
  end loop;
end $patch$;
