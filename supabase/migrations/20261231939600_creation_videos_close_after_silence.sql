-- catalog-flow 2.2, owner's decision of 2026-12-10 on 20261231939500: the videos of a launch and
-- of a quick catalog in an R2 space are closed after thirty minutes without a word from the
-- computer that makes them — counted from its LAST movement, never from the start. Work that goes
-- on, however long, is never closed; thirty minutes of silence ends honestly («не вдалося —
-- комп'ютер не відповідає») and «Повторити» takes it up where it stopped.
--
-- This replaces 20261231939500 (the hour/day rule on these sets): the rule of 20261231939000 is
-- for a standalone creation alone again.
--
-- What counts as the computer's movement (private.creation_videos_quiet_since):
-- * its background work asking for work or probing — every 30–60 s while Soty is awake
--   (team_recovery_delegations.last_claim_at / last_probe_at);
-- * a variation it holds under a live lease — the background job's heartbeat renews it every
--   30 s for the whole stitch (service_heartbeat_space_catalog_variant_job, lease 120 s);
-- * a run handed over by an open page — its opening, every hand-out, the start of its upload
--   (private.space_catalog_variant_run_life). Such a run has NO heartbeat while it renders: with
--   no background work on that computer, one video rendering for more than thirty minutes cannot
--   be told from a dead one;
-- * a variation it finished.
-- all read through private.space_sets_computer (20261230630000), which the screen's «Чекає ваш
-- комп'ютер» already reads. The wait starts no earlier than the sets themselves and, after
-- «Повторити», no earlier than the retry.
--
-- private.close_silent_creation_videos (every five minutes):
-- * a launch — its generation is stopped (`interrupted`, AGENT_REQUIRED), as
--   private.close_catalog_creation does: its sets and reservation stay, the computer goes on with
--   them when it wakes, and the launch's own Retry finishes it;
-- * a quick catalog — its row ends `failed` with AGENT_REQUIRED; its creation and sets stay as
--   well, and public.retry_quick_catalog_row puts the row back in the queue («Повторити», the
--   receipt row says `retry`). A row nobody retried for a week is released like any abandoned
--   reservation.
--
-- The week of silence (20261230670000) stays for what this does not cover (Drive spaces).
--
-- Additive and idempotent: one column, new functions, two seams (each refuses to apply if moved),
-- one cron job. Rollback: ROLLBACK.md.
begin;

alter table private.creation_closures add column if not exists reopened_at timestamptz;

create or replace function private.unclaimed_creation_video_origins()
returns text[]
language sql
stable
set search_path = ''
as $$ select array['standalone']::text[] $$;

create or replace function private.creation_videos_silence()
returns interval
language sql
immutable
set search_path = ''
as $$ select interval '30 minutes' $$;
revoke all on function private.creation_videos_silence() from public, anon, authenticated, service_role;

create or replace function private.creation_retry_keep()
returns interval
language sql
immutable
set search_path = ''
as $$ select interval '7 days' $$;
revoke all on function private.creation_retry_keep() from public, anon, authenticated, service_role;

-- Since when nothing has come from the computer that makes this creation's videos; null when
-- none of them waits for one.
create or replace function private.creation_videos_quiet_since(p_intent uuid)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  with mine as (
    select s.id, s.team_id from private.space_catalog_variant_sets s
    join private.catalog_generation_intents i on i.id = s.catalog_intent_id and i.team_id = s.team_id
    where i.id = p_intent
  ), computer as (
    select private.space_sets_computer((select team_id from mine limit 1), array(select id from mine)) as word
  )
  select case when c.word is not null then greatest(
      (c.word ->> 'waitingSince')::timestamptz,
      (c.word ->> 'seenAt')::timestamptz,
      -- A variation it finished.
      (select max(v.updated_at) from private.space_catalog_variants v
        where v.set_id in (select id from mine) and v.output_material_id is not null),
      -- «Повторити»: the wait starts anew.
      (select x.reopened_at from private.creation_closures x where x.intent_id = p_intent)) end
  from computer c
$$;
revoke all on function private.creation_videos_quiet_since(uuid) from public, anon, authenticated, service_role;

-- A quick catalog's row stops waiting for a silent computer: the row alone ends, its creation
-- and what was made stay for the retry.
create or replace function private.stop_quick_creation_wait(p_intent uuid, p_code text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  i private.catalog_generation_intents%rowtype;
  v_attempt private.quick_catalog_attempts%rowtype;
  v_row private.quick_catalog_rows%rowtype;
  v_quiet timestamptz;
  v_code text := case when p_code ~ '^[A-Z][A-Z0-9_]{1,63}$' then p_code else 'PROCESS_FAILED' end;
begin
  select * into i from private.catalog_generation_intents where id = p_intent;
  if i.id is null or private.creation_origin(i.team_id, i.actor_id, i.request_key) <> 'quick' then
    return 'skipped';
  end if;
  -- Attempt, row, then the creation: the order of service_settle_quick_catalog_row; the attempt
  -- shared, as private.close_catalog_creation takes it (20261231935000).
  select a.* into v_attempt from private.quick_catalog_attempts a
   where a.team_id = i.team_id and a.actor_id = i.actor_id
     and a.id = (select q.attempt_id from private.quick_catalog_rows q
                  where q.child_key = substring(i.request_key from 17)::uuid)
   for share;
  select * into v_row from private.quick_catalog_rows
   where attempt_id = v_attempt.id and child_key = substring(i.request_key from 17)::uuid for update;
  select * into i from private.catalog_generation_intents where id = p_intent for update;
  if v_row.attempt_id is null or i.state in ('registered', 'canceled', 'cleanup_pending')
     or v_row.state not in ('pending', 'running')
     or v_row.canceled_at is not null or v_attempt.canceled_at is not null then
    return 'skipped';
  end if;
  -- A worker holds the row or the creation right now: the next pass.
  if v_row.lease_until > clock_timestamp() or i.lease_expires_at > clock_timestamp() then
    return 'busy';
  end if;
  -- Still silent, now that the row is held.
  v_quiet := private.creation_videos_quiet_since(p_intent);
  if v_quiet is null or v_quiet >= clock_timestamp() - private.creation_videos_silence() then
    return 'skipped';
  end if;
  update private.quick_catalog_rows
     set state = 'failed', error_code = v_code, lease_owner = null, lease_until = null,
         updated_at = clock_timestamp()
   where attempt_id = v_row.attempt_id and ordinal = v_row.ordinal;
  insert into private.creation_closures as c (intent_id, team_id, origin, reason, code)
  values (i.id, i.team_id, 'quick', 'no_computer', v_code)
  on conflict (intent_id) do update
    set origin = excluded.origin, reason = excluded.reason, code = excluded.code,
        closed_at = clock_timestamp(), reopened_at = null;
  return 'closed';
end;
$$;
revoke all on function private.stop_quick_creation_wait(uuid, text) from public, anon, authenticated, service_role;

create or replace function private.close_silent_creation_videos(p_limit integer default 20)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  v_done text;
  v_closed integer := 0;
  v_released integer := 0;
begin
  if p_limit is null or p_limit not between 1 and 100 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- A stopped launch somebody took up again (Retry): its wait starts anew, from this pass.
  update private.creation_closures c
     set reopened_at = clock_timestamp()
   where c.origin = 'launch' and c.reason = 'no_computer' and c.reopened_at is null
     and exists (
       select 1 from private.catalog_generation_intents i
       join public.team_launch_generations g
         on g.id = substring(i.request_key from 8 for 36)::uuid and g.team_id = i.team_id
       where i.id = c.intent_id
         and i.request_key ~ '^launch:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:catalog$'
         and g.state in ('accepted', 'running', 'waiting_dependency'));

  for r in
    with waiting as materialized (
      select distinct on (i.id) i.id as intent_id, i.team_id, i.actor_id, i.request_key, s.created_at
      from private.space_catalog_variant_sets s
      join private.catalog_generation_intents i on i.id = s.catalog_intent_id and i.team_id = s.team_id
      where s.state = 'preparing' and s.round_catalog_id is null
        and s.created_at < clock_timestamp() - private.creation_videos_silence()
        and i.state not in ('registered', 'canceled', 'cleanup_pending')
      order by i.id, s.created_at
    )
    select w.intent_id, o.origin
    from waiting w
    cross join lateral (select private.creation_origin(w.team_id, w.actor_id, w.request_key) as origin) o
    where o.origin in ('launch', 'quick')
      and private.creation_videos_quiet_since(w.intent_id) < clock_timestamp() - private.creation_videos_silence()
      and case o.origin
            when 'launch' then private.creation_close_plan(w.intent_id, 'no_computer') = 'launch_stop'
            else exists (
              select 1 from private.quick_catalog_rows q
              join private.quick_catalog_attempts a on a.id = q.attempt_id
              where q.child_key = substring(w.request_key from 17)::uuid
                and a.team_id = w.team_id and a.actor_id = w.actor_id
                and q.state in ('pending', 'running') and q.canceled_at is null and a.canceled_at is null)
          end
      and not private.settle_row_deferred('catalog_creation_silent', w.intent_id)
    order by w.created_at
    limit p_limit
  loop
    begin
      if r.origin = 'launch' then
        v_done := private.close_catalog_creation(r.intent_id, 'no_computer', 'AGENT_REQUIRED');
        if v_done = 'closed' then
          update private.creation_closures set reopened_at = null where intent_id = r.intent_id;
        end if;
      else
        v_done := private.stop_quick_creation_wait(r.intent_id, 'AGENT_REQUIRED');
      end if;
      if v_done = 'closed' then v_closed := v_closed + 1; end if;
      perform private.clear_settle_row_failure('catalog_creation_silent', r.intent_id);
    exception when others then
      perform private.note_settle_row_failure('catalog_creation_silent', r.intent_id, sqlstate, sqlerrm);
    end;
  end loop;

  -- A quick catalog's row stopped a week ago and never retried: its creation is released, as an
  -- abandoned reservation is (20261231937000).
  for r in
    select c.intent_id, c.code
    from private.creation_closures c
    join private.catalog_generation_intents i on i.id = c.intent_id
    where c.origin = 'quick' and c.reason = 'no_computer'
      and c.closed_at < clock_timestamp() - private.creation_retry_keep()
      and i.state not in ('registered', 'canceled', 'cleanup_pending')
      and not private.settle_row_deferred('catalog_creation_silent_release', c.intent_id)
    order by c.closed_at
    limit p_limit
  loop
    begin
      if private.close_catalog_creation(r.intent_id, 'stale', r.code) = 'closed' then
        v_released := v_released + 1;
      else
        -- Not its turn (taken up again, or being finished): looked at again in a week.
        update private.creation_closures set closed_at = clock_timestamp() where intent_id = r.intent_id;
      end if;
      perform private.clear_settle_row_failure('catalog_creation_silent_release', r.intent_id);
    exception when others then
      perform private.note_settle_row_failure('catalog_creation_silent_release', r.intent_id, sqlstate, sqlerrm);
    end;
  end loop;
  return jsonb_build_object('closed', v_closed, 'released', v_released);
end;
$$;
revoke all on function private.close_silent_creation_videos(integer) from public, anon, authenticated, service_role;

-- A row stopped for a silent computer keeps its creation for the retry: the abandoned-reservation
-- rule (20261231937000) leaves it alone meanwhile.
do $plan$
declare
  d text;
  needle text := $find$      if v_row_state in ('pending', 'running') and not v_row_canceled then return null; end if;$find$;
begin
  select pg_get_functiondef('private.creation_close_plan(uuid,text)'::regprocedure) into d;
  if strpos(d, 'creation_retry_keep') > 0 then return; end if;
  if (length(d) - length(replace(d, needle, ''))) / length(needle) <> 1 then
    raise exception 'CREATION_CLOSE_PLAN_SEAM_CHANGED';
  end if;
  d := replace(d, needle, needle || $add$
      -- Stopped for a silent computer and not retried yet (20261231939600): kept for a week.
      if v_row_state = 'failed' and exists (
           select 1 from private.creation_closures c
            where c.intent_id = i.id and c.reason = 'no_computer'
              and c.closed_at >= clock_timestamp() - private.creation_retry_keep()) then
        return null;
      end if;$add$);
  execute d;
end $plan$;

-- «Повторити» on a quick catalog's row the server stopped for a silent computer.
create or replace function public.retry_quick_catalog_row(
  p_team uuid,
  p_attempt_key uuid,
  p_ordinal integer,
  p_expected_actor uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  attempt private.quick_catalog_attempts%rowtype;
  target private.quick_catalog_rows%rowtype;
  v_intent uuid;
begin
  perform private.launch_access(p_team, 'upload');
  if actor is distinct from p_expected_actor then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_attempt_key is null or p_ordinal is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_team::text || actor::text || p_attempt_key::text || 'quick-catalog', 0)
  );
  select * into attempt from private.quick_catalog_attempts
    where team_id = p_team and actor_id = actor and attempt_key = p_attempt_key;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  select * into target from private.quick_catalog_rows
    where attempt_id = attempt.id and ordinal = p_ordinal for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if attempt.canceled_at is not null or target.canceled_at is not null then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;
  -- Asked twice: it is already back in the queue.
  if target.state in ('pending', 'running') then
    return private.quick_catalog_receipt(attempt.id);
  end if;

  select i.id into v_intent
    from private.catalog_generation_intents i
    join private.creation_closures c on c.intent_id = i.id
   where i.team_id = attempt.team_id and i.actor_id = attempt.actor_id
     and i.request_key = 'product-catalog:' || target.child_key
     and c.reason = 'no_computer'
     and i.state not in ('registered', 'canceled', 'cleanup_pending')
   for update of i;
  if target.state <> 'failed' or v_intent is null then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;

  update private.quick_catalog_rows
     set state = 'pending', error_code = null, claims = 0, yields = 0, idle_since = null,
         next_attempt_at = clock_timestamp(), lease_owner = null, lease_until = null,
         updated_at = clock_timestamp()
   where attempt_id = attempt.id and ordinal = p_ordinal;
  update private.creation_closures set reopened_at = clock_timestamp() where intent_id = v_intent;
  -- Never let a wake fail the retry that asked for it; the minute's drain takes the row anyway.
  begin
    perform private.wake_quick_catalog_drain();
  exception when others then null;
  end;
  return private.quick_catalog_receipt(attempt.id);
end;
$$;
revoke all on function public.retry_quick_catalog_row(uuid, uuid, integer, uuid) from public, anon;
grant execute on function public.retry_quick_catalog_row(uuid, uuid, integer, uuid) to authenticated, service_role;

-- The receipt row says when «Повторити» will take it up.
do $receipt$
declare
  d text;
  needle text := $find$'stoppedFor', (select jsonb_build_object('code', x.code, 'silentDays', 7, 'at', x.stopped_at)$find$;
begin
  select pg_get_functiondef('private.quick_catalog_receipt(uuid)'::regprocedure) into d;
  if strpos(d, 'creation_closures') > 0 then return; end if;
  if (length(d) - length(replace(d, needle, ''))) / length(needle) <> 1 then
    raise exception 'QUICK_CATALOG_RETRY_SEAM_CHANGED';
  end if;
  d := replace(d, needle, $add$'retry', r.state = 'failed' and exists (
            select 1 from private.catalog_generation_intents ri
              join private.creation_closures rc on rc.intent_id = ri.id
             where ri.team_id = r.team_id and ri.actor_id = a.actor_id
               and ri.request_key = 'product-catalog:' || r.child_key
               and rc.reason = 'no_computer'
               and ri.state not in ('registered', 'canceled', 'cleanup_pending')),
          $add$ || needle);
  execute d;
end $receipt$;

do $cron$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if exists (select 1 from cron.job where jobname = 'soty-creation-videos-silent') then
      perform cron.unschedule('soty-creation-videos-silent');
    end if;
    perform cron.schedule('soty-creation-videos-silent', '*/5 * * * *',
      $job$select private.close_silent_creation_videos()$job$);
  end if;
end $cron$;

commit;
