-- `private.invoke_catalog_updater_worker` runs every minute (and from the 10-second safety net while a
-- round waits) and asks a dozen «is there work?» questions first. Most answers are «no», and several
-- of them were found by reading everything that ever was. Measured on beta, 2026-12-23:
--
-- * the initial-recovery listing unpacked the checkpoint (~100 kB each) of every catalog registered
--   in the last seven days, and only then dropped the R2 spaces, which it never lists;
-- * the space-completions listing built the whole progress of every preparing set, then looked at
--   whether its creation was due at all;
-- * the space-creations listing read every creation ever made to find the unfinished ones;
-- * the canceled-quick-row probe joined every quick row to every attempt;
-- * the sweep for unused re-stitched copies read every re-stitched video of every space, each minute.
--
-- The answers do not change: same rows, same order, same limits. What changes:
-- 1. Partial indexes over open work, each a few pages. The columns that change every pass
--    (`next_attempt_at` and `state` of a creation) are indexed already; the other states change a
--    couple of times in a row's life.
-- 2. Three bodies ask the cheap questions first. `service_list_space_catalog_creations` and
--    `process_output_cleanup_due` keep their text and get an index.
-- 3. The copy sweep leaves the invoker for its own job, every ten minutes: up to ten of the passes
--    the minutes made, of 25 copies each, ending at the first that finds nothing. The same copies go,
--    up to ten minutes later (they already wait an hour of grace). A sweep that cannot start is now
--    a failed cron run instead of a swallowed exception.
--
-- Each index is built in a transaction of its own, so no table stays locked while another is read;
-- `if not exists` lets the file run again, or after the same indexes were made `concurrently` by hand
-- (check `pg_index.indisvalid` then: a failed concurrent build leaves a name this file would accept).
-- Rollback: ROLLBACK.md.

begin;
set local lock_timeout = '1850ms';
-- service_list_space_catalog_creations: the unfinished creations.
create index if not exists catalog_generation_intents_open_idx
  on private.catalog_generation_intents (next_attempt_at, id)
  where state not in ('registered', 'canceled');
commit;

begin;
set local lock_timeout = '1850ms';
-- service_list_initial_catalog_recovery: catalogs registered in the last seven days.
create index if not exists catalog_generation_intents_registered_recent_idx
  on private.catalog_generation_intents (created_at)
  where state = 'registered';
commit;

begin;
set local lock_timeout = '1850ms';
-- service_list_space_catalog_completions: the sets still waiting for their videos.
create index if not exists space_catalog_variant_sets_preparing_idx
  on private.space_catalog_variant_sets (catalog_intent_id)
  where state = 'preparing';
commit;

begin;
set local lock_timeout = '1850ms';
-- launch_catalog_recovery_due_before_quick_wake: sets whose cancel is not carried out yet.
create index if not exists catalog_video_sets_cancel_requested_idx
  on private.catalog_video_sets (id)
  where state = 'cancel_requested';
commit;

begin;
set local lock_timeout = '1850ms';
-- process_output_cleanup_due: uploads that have not become a published file.
create index if not exists process_upload_ownership_unpublished_idx
  on private.process_upload_ownership (operation_id)
  where upload_state <> 'published';
commit;

begin;
set local lock_timeout = '1850ms';

-- A body somebody changed since is not overwritten: the file stops instead.
do $guard$
declare
  expected record;
  body text;
begin
  for expected in
    select * from (values
      ('public.service_list_initial_catalog_recovery(integer)', 'ead6610466de84b092396a65380c41a1'),
      ('public.service_list_space_catalog_completions(integer)', '8f7bd97477a38b925d2bf8e884cff720'),
      ('private.quick_catalog_cleanup_due()', 'eacaecf59b86838abc05af87933a10d3')
    ) as v(signature, digest)
  loop
    select p.prosrc into strict body from pg_catalog.pg_proc p
     where p.oid = expected.signature::regprocedure;
    if pg_catalog.md5(body) <> expected.digest and pg_catalog.strpos(body, '-- 20270220110000') = 0 then
      raise exception 'CATALOG_TICK_BODY_MOVED: %', expected.signature;
    end if;
  end loop;
end;
$guard$;

create or replace function public.service_list_initial_catalog_recovery(p_limit integer default 3)
returns jsonb
language plpgsql
stable security definer
set search_path = ''
as $function$
begin
  if p_limit is null or p_limit not between 1 and 3 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  return coalesce((
    -- 20270220110000: three ways to be a candidate, no intent in two of them, each on its own
    -- index. Only key columns are read here.
    with possible as materialized (
      select i.id
        from private.catalog_generation_intents i
       where i.state in ('interrupted', 'create_started', 'created', 'finalized')
         and i.next_attempt_at <= statement_timestamp()
         and (i.lease_expires_at is null or i.lease_expires_at <= statement_timestamp())
      union all
      select i.id
        from private.catalog_generation_intents i
       where i.state = 'registered'
         and i.id in (
           select ic.intent_id
             from private.catalog_initial_publication_checks ic
             join private.catalog_video_publication_jobs j on j.id = ic.job_id
            where ic.state = 'reading'
              and j.state = 'blocked' and j.blocked_reason = 'legacy_adoption_required')
      union all
      select i.id
        from private.catalog_generation_intents i
       where i.state = 'registered'
         and i.created_at > statement_timestamp() - interval '7 days'
         and not exists (
           select 1 from private.catalog_initial_publication_checks ic where ic.intent_id = i.id)
    ),
    candidates as materialized (
      -- Cheap columns first. An intent's checkpoint averages ~100 kB compressed, and every
      -- read of it is a detoast, so only the few intents that can still owe a check read it.
      select i.id, i.team_id, i.actor_id, i.request_key, i.next_attempt_at, i.state, i.created_at,
             i.request_payload->>'restitchEnabled' as restitch,
             i.request_payload#>>'{videoPublication,mode}' as publication_mode
        from possible
        join private.catalog_generation_intents i on i.id = possible.id
       where i.request_payload->>'catalogVideoProtocolVersion' = '1'
         and i.request_key ~ '^product-catalog:[0-9a-f-]{36}$'
         -- A space on R2 is never listed here (service_list_space_catalog_* are its listings).
         and not exists (
           select 1 from public.teams t where t.id = i.team_id and t.storage_backend = 'r2')
         and (
           i.state <> 'registered'
           or not exists (
             select 1 from private.catalog_initial_publication_reverify r
              where r.intent_id = i.id
                and (r.exhausted_at is not null or r.retry_after > statement_timestamp()))
         )
    ),
    owed as materialized (
      select c.*
        from candidates c
        join private.catalog_generation_intents i on i.id = c.id
        left join lateral (
          select jsonb_typeof(i.checkpoint->'initialVideoPlan') as plan_type,
                 case when i.checkpoint->>'materialId'
                           ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                      then (i.checkpoint->>'materialId')::uuid end as material_id
           where c.state = 'registered'
        ) ck on true
       where c.state <> 'registered'
          or (
            -- private.initial_publication_reverify_owed (20261207280000), by column; the
            -- pacing and the parts without the checkpoint were already asked above.
            ck.plan_type = 'object'
            and ck.material_id is not null
            and exists (
              select 1 from public.team_materials m
               where m.id = ck.material_id and m.team_id = c.team_id and m.lifecycle = 'active')
            and (
              exists (
                select 1
                  from private.catalog_initial_publication_checks ic
                  join private.catalog_video_publication_jobs j on j.id = ic.job_id
                 where ic.intent_id = c.id and ic.state = 'reading'
                   and j.state = 'blocked' and j.blocked_reason = 'legacy_adoption_required')
              or (
                c.created_at > statement_timestamp() - interval '7 days'
                and not exists (
                  select 1 from private.catalog_initial_publication_checks ic where ic.intent_id = c.id)
                and not exists (
                  select 1 from private.catalog_video_publication_policies p
                   where p.catalog_material_id = ck.material_id)
              )
            )
          )
    ),
    listed as (
      select o.team_id, o.actor_id, o.request_key, o.next_attempt_at, o.id,
             (o.state = 'registered') as reverify
        from owed o
       where private.can(o.team_id, 'view', o.actor_id)
         and private.can(o.team_id, 'upload', o.actor_id)
         and (o.restitch = 'false' or private.can(o.team_id, 'process', o.actor_id))
         and (
           o.restitch = 'false'
           or o.publication_mode = 'scheduled'
           or exists (
             select 1 from private.catalog_video_sets s
              where s.catalog_intent_id = o.id and s.team_id = o.team_id
                and s.actor_id = o.actor_id and s.state = 'ready')
         )
       order by (o.state = 'registered'), o.next_attempt_at, o.id
       limit p_limit
    )
    select jsonb_agg(
             jsonb_build_object('teamId', x.team_id, 'actorId', x.actor_id, 'idempotencyKey', x.request_key)
             order by x.reverify, x.next_attempt_at, x.id)
      from listed x
  ), '[]'::jsonb);
end;
$function$;
revoke all on function public.service_list_initial_catalog_recovery(integer)
  from public, anon, authenticated;
grant execute on function public.service_list_initial_catalog_recovery(integer) to service_role;

create or replace function public.service_list_space_catalog_completions(p_limit integer default 3)
returns jsonb
language plpgsql
stable security definer
set search_path = ''
as $function$
begin
  if p_limit is null or p_limit not between 1 and 3 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  return coalesce((
    -- 20270220110000: the creations that could be taken now come first; permissions and the progress
    -- of a set (all its variants, their operations and jobs) are asked only of those.
    with due as materialized (
      select s.id as set_id, i.id, i.team_id, i.actor_id, i.request_key,
             coalesce(i.next_attempt_at, '-infinity') as next_attempt_at
        from private.space_catalog_variant_sets s
        join private.catalog_generation_intents i on i.id = s.catalog_intent_id
       where s.state = 'preparing'
         and i.team_id = s.team_id and i.actor_id = s.actor_id
         and i.request_key ~ '^product-catalog:[0-9a-f-]{36}$'
         and i.request_payload ->> 'catalogVideoProtocolVersion' = '1'
         and i.state in ('interrupted', 'create_started', 'created', 'finalized')
         and coalesce(i.next_attempt_at, '-infinity') <= statement_timestamp()
         and (i.lease_expires_at is null or i.lease_expires_at <= statement_timestamp())
         and exists (
           select 1 from public.teams t where t.id = i.team_id and t.storage_backend = 'r2')
    )
    select jsonb_agg(jsonb_build_object('teamId', x.team_id, 'actorId', x.actor_id, 'idempotencyKey', x.request_key)
             order by x.next_attempt_at, x.id)
    from (
      select d.id, d.team_id, d.actor_id, d.request_key, d.next_attempt_at
      from due d
      where private.can(d.team_id, 'view', d.actor_id)
        and private.can(d.team_id, 'upload', d.actor_id)
        and private.can(d.team_id, 'process', d.actor_id)
        and private.space_catalog_variant_progress(d.set_id) ->> 'state' = 'ready'
      order by d.next_attempt_at, d.id
      limit p_limit
    ) x
  ), '[]'::jsonb);
end;
$function$;
revoke all on function public.service_list_space_catalog_completions(integer)
  from public, anon, authenticated;
grant execute on function public.service_list_space_catalog_completions(integer) to service_role;

create or replace function private.quick_catalog_cleanup_due()
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  -- 20270220110000: the canceled rows come from the two partial indexes of canceled work
  -- (quick_catalog_attempts_canceled, quick_catalog_rows_canceled), not from every row there is.
  with canceled as (
    select r.team_id, a.actor_id, r.child_key
      from private.quick_catalog_attempts a
      join private.quick_catalog_rows r on r.attempt_id = a.id and r.team_id = a.team_id
     where a.canceled_at is not null
    union all
    select r.team_id, a.actor_id, r.child_key
      from private.quick_catalog_rows r
      join private.quick_catalog_attempts a on a.id = r.attempt_id and a.team_id = r.team_id
     where r.canceled_at is not null and a.canceled_at is null
  )
  select exists (
    select 1
    from canceled q
    join private.catalog_generation_intents i on i.team_id = q.team_id and i.actor_id = q.actor_id
      and i.request_key = 'product-catalog:' || q.child_key and i.state = 'registered'
    join public.team_product_catalogs c on c.team_id = i.team_id
      and c.material_id = case
        when i.result#>>'{catalog,materialId}' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then (i.result#>>'{catalog,materialId}')::uuid
      end
    join public.team_materials m on m.id = c.material_id and m.team_id = c.team_id
    join public.teams t on t.id = m.team_id and t.storage_backend = 'r2'
    where m.connection_id is null and m.lifecycle = 'active'
  )
$function$;
revoke all on function private.quick_catalog_cleanup_due() from public, anon, authenticated, service_role;

-- The sweep for unused re-stitched copies: out of the invoker, into its own job.
do $patch$
declare
  body text;
  seam constant text := $seam$  begin
    perform private.retire_unused_restitch_copies();
  exception when others then
    -- Housekeeping must not prevent dispatch of accepted work.
    null;
  end;

$seam$;
begin
  select pg_catalog.pg_get_functiondef('private.invoke_catalog_updater_worker()'::regprocedure) into body;
  if pg_catalog.strpos(body, '-- 20270220110000') = 0 then
    if pg_catalog.strpos(body, seam) = 0
       or pg_catalog.strpos(pg_catalog.replace(body, seam, ''), 'retire_unused_restitch_copies') > 0 then
      raise exception 'CATALOG_INVOKER_COPY_SWEEP_SEAM_MOVED';
    end if;
    execute pg_catalog.replace(body, seam,
      E'  -- 20270220110000: unused re-stitched copies are swept by the job soty-restitch-copies-retirement.\n\n');
  end if;
end;
$patch$;

-- Passes of 25, not one of 250: a file a launch still holds takes a place in a pass and is skipped
-- by its trigger, so a larger pass would reach copies the minute's sweep never did.
create or replace function private.sweep_unused_restitch_copies()
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  swept integer := 0;
  found integer;
begin
  for pass in 1..10 loop
    begin
      found := private.retire_unused_restitch_copies();
    exception when others then
      -- What the earlier passes retired stays; the next run begins with this pass and fails aloud.
      if swept = 0 then raise; end if;
      raise warning 'restitch copy sweep stopped at pass %: %', pass, sqlerrm;
      exit;
    end;
    exit when found = 0;
    swept := swept + found;
  end loop;
  return swept;
end;
$function$;
revoke all on function private.sweep_unused_restitch_copies()
  from public, anon, authenticated, service_role;

do $cron$
begin
  if exists (select 1 from pg_catalog.pg_namespace where nspname = 'cron') then
    perform cron.schedule('soty-restitch-copies-retirement', '6-56/10 * * * *',
      'select private.sweep_unused_restitch_copies()');
  end if;
end;
$cron$;

commit;
