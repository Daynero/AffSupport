-- catalog-flow 2.2 (2026-12-10): a catalog creation the server closes itself says why.
--
-- Production to 2026-12-10: eighteen creations stood `interrupted` with no code for 10–40 hours
-- (d0132131, 9a4ed457: an R2 variation out of its three runs), a reservation stood `reserved`
-- since 2026-11-26 (fa54ed68: its launch was canceled), and a quick-catalog row came back every
-- fifteen seconds for fourteen hours (87987331). Nothing closed them and nothing said why.
--
-- This migration is the part the three sweeps that follow share (20261231936000 a video that
-- failed for good, 20261231937000 an abandoned reservation, 20261231939000 videos no computer
-- took). It changes no behaviour by itself.
--
-- * private.creation_closures — one row per creation the server closed: whose it was
--   (standalone, quick, launch), why (video_failed, stale, no_computer) and the code. Read
--   through public.analytics_catalog_creation_closures (analytics_catalog_generations shows a
--   code only for `interrupted`, and from a closed list that has no STITCH_* code).
-- * private.creation_origin — what drives a creation: a launch generation, a quick-catalog row,
--   or nothing but the person's dialog.
-- * private.creation_close_plan — whether a creation may be closed now and how. The sweeps
--   select by it and the closer decides by it again under its locks, so the two cannot drift.
-- * private.close_catalog_creation — closes one creation the way its parent would:
--     standalone — what the person's own Stop does (service_cancel_space_catalog_variants: the
--       set and its open runs are canceled, the reservation and its variant number are freed),
--       then the code is kept on the creation;
--     quick — the same, and the row ends `failed` with the code (also a row the worker already
--       ended with the general PROCESS_FAILED for the same failed variation);
--     launch — the reservation and the sets are never canceled: retry_launch_generation reuses
--       them (20261201159000). Only the wait is stopped: the generation is `interrupted` with the
--       code, not retried by the server, as service_fail_launch_catalog_video leaves it.
--   A creation somebody holds (a live lease), one that already has a catalog (`registered`, or
--   past `planned` with a sheet being made), and one with Drive video sets (20261226890000 owns
--   those) are left alone.
-- * service_read_space_catalog_variants gains `cancelCode` on a canceled answer, so the dialog
--   can say why the creation stopped (an older web ignores the key).
--
-- Additive and idempotent: one table, one view, four functions, one seam (refuses to apply if
-- it moved; applying twice changes nothing). Rollback: ROLLBACK.md.
begin;

create table if not exists private.creation_closures (
  intent_id uuid primary key references private.catalog_generation_intents(id) on delete cascade,
  team_id uuid not null,
  origin text not null check (origin in ('standalone', 'quick', 'launch')),
  reason text not null check (reason in ('video_failed', 'stale', 'no_computer')),
  code text not null check (code ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  closed_at timestamptz not null default clock_timestamp()
);
revoke all on private.creation_closures from public, anon, authenticated;

create or replace function private.creation_origin(p_team uuid, p_actor uuid, p_key text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_key ~ '^launch:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:catalog$' then
    return 'launch';
  end if;
  if p_key ~ '^product-catalog:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     and exists (
       select 1 from private.quick_catalog_rows q
       join private.quick_catalog_attempts a on a.id = q.attempt_id
       where q.child_key = substring(p_key from 17)::uuid and a.team_id = p_team and a.actor_id = p_actor) then
    return 'quick';
  end if;
  return 'standalone';
end;
$$;

-- What a launch may be told. Its page reads a generation's code through a closed list
-- (LAUNCH_ANALYTICS_CODES, packages/shared/src/team/launches/lifecycle.ts) and shows anything
-- else as «UNKNOWN», which it treats as still recovering. Every stitch code is on that list;
-- AGENT_STALLED and the storage codes are not, so they are told in the list's own words.
create or replace function private.launch_creation_stop_code(p_code text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_code ~ '^(STITCH|BODY|SCREEN)_[A-Z0-9_]+$' then p_code
    when p_code in (
      'RESTITCH_SCREEN_UNAVAILABLE', 'RESTITCH_SCREEN_FETCH_FAILED', 'RESTITCH_SCREEN_UNSUPPORTED',
      'MEDIA_TOOL_UNAVAILABLE', 'SILENCE_BANK_FAILED', 'RESTITCH_INVALID', 'RESTITCH_NO_SCREENS',
      'RESTITCH_POOL_EMPTY', 'RESTITCH_SOURCE_FORBIDDEN', 'RESTITCH_SOURCES_INVALID',
      'RESTITCH_CLIENT_OUTDATED', 'AGENT_REQUIRED', 'AGENT_UPDATE_REQUIRED', 'SOURCE_CHANGED',
      'PERMISSION_DENIED', 'NOT_FOUND', 'PROCESS_FAILED', 'PROCESS_CANCELED') then p_code
    when p_code = 'AGENT_STALLED' then 'AGENT_REQUIRED'
    else 'PROCESS_FAILED' end
$$;

create or replace function private.creation_close_plan(p_intent uuid, p_reason text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  i private.catalog_generation_intents%rowtype;
  g public.team_launch_generations%rowtype;
  v_origin text;
  v_row_state text;
  v_row_canceled boolean;
begin
  select * into i from private.catalog_generation_intents where id = p_intent;
  if i.id is null or i.state in ('registered', 'canceled', 'cleanup_pending') then return null; end if;
  -- Somebody is working on it right now.
  if i.lease_expires_at > clock_timestamp() then return 'busy'; end if;
  v_origin := private.creation_origin(i.team_id, i.actor_id, i.request_key);

  if v_origin = 'launch' then
    select * into g from public.team_launch_generations
     where id = substring(i.request_key from 8 for 36)::uuid and team_id = i.team_id;
    if g.id is not null and g.state <> 'canceled' then
      -- A launch that can still be retried owns its reservation: only its wait is stopped.
      if p_reason = 'stale' then return null; end if;
      if g.lease_expires_at > clock_timestamp() then return 'busy'; end if;
      if g.state in ('accepted', 'running', 'waiting_dependency')
         or (g.state = 'interrupted' and g.safe_error_code = 'PROCESS_RESULT_UNCERTAIN') then
        return 'launch_stop';
      end if;
      return null;
    end if;
    -- Its launch is gone or canceled for good: only a reservation nobody will use is released.
    if p_reason <> 'stale' then return null; end if;
  elsif v_origin = 'quick' then
    select q.state, q.canceled_at is not null or a.canceled_at is not null
      into v_row_state, v_row_canceled
      from private.quick_catalog_rows q
      join private.quick_catalog_attempts a on a.id = q.attempt_id
     where q.child_key = substring(i.request_key from 17)::uuid
       and a.team_id = i.team_id and a.actor_id = i.actor_id;
    if v_row_state = 'ready' then return null; end if;
    if p_reason = 'stale' then
      -- A row still being worked drives its own creation.
      if v_row_state in ('pending', 'running') and not v_row_canceled then return null; end if;
    elsif v_row_canceled then
      -- The person stopped it: the row's own cancel ends it.
      return null;
    end if;
  end if;

  -- A sheet is being made or already exists: the creation finishes or cleans up on its own lane.
  if i.operation_id is not null then return null; end if;
  -- A Drive space's first videos are closed by their own rule (20261226890000).
  if exists (select 1 from private.catalog_video_sets s
              where s.catalog_intent_id = i.id and s.team_id = i.team_id) then
    return null;
  end if;
  if exists (select 1 from private.space_catalog_variant_sets s where s.catalog_intent_id = i.id) then
    return case when i.state in ('reserved', 'planning', 'planned', 'interrupted') then 'cancel_space' end;
  end if;
  return case when i.state in ('reserved', 'planning', 'planned') then 'cancel_plain' end;
end;
$$;

create or replace function private.close_catalog_creation(p_intent uuid, p_reason text, p_code text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  i private.catalog_generation_intents%rowtype;
  g public.team_launch_generations%rowtype;
  v_launch public.team_launches%rowtype;
  v_attempt private.quick_catalog_attempts%rowtype;
  v_row private.quick_catalog_rows%rowtype;
  v_origin text;
  v_plan text;
  v_code text := case when p_code ~ '^[A-Z][A-Z0-9_]{1,63}$' then p_code else 'PROCESS_FAILED' end;
begin
  if p_reason is null or p_reason not in ('video_failed', 'stale', 'no_computer') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select * into i from private.catalog_generation_intents where id = p_intent;
  if i.id is null then return 'skipped'; end if;
  v_origin := private.creation_origin(i.team_id, i.actor_id, i.request_key);

  -- The parent is locked before the creation, in the order its own functions take them
  -- (service_fail_launch_catalog_video: launch, generation; service_settle_quick_catalog_row:
  -- attempt, row, then the creation).
  if v_origin = 'launch' then
    select * into v_launch from public.team_launches
     where id = (select launch_id from public.team_launch_generations
                  where id = substring(i.request_key from 8 for 36)::uuid and team_id = i.team_id)
     for update;
    select * into g from public.team_launch_generations
     where id = substring(i.request_key from 8 for 36)::uuid and team_id = i.team_id for update;
  elsif v_origin = 'quick' then
    select a.* into v_attempt from private.quick_catalog_attempts a
     where a.team_id = i.team_id and a.actor_id = i.actor_id
       and a.id = (select q.attempt_id from private.quick_catalog_rows q
                    where q.child_key = substring(i.request_key from 17)::uuid)
     -- Shared, as private.guard_quick_catalog_intent takes it from under the creation's own
     -- lock: an exclusive lock here could wait on that trigger while it waits on this function.
     for share;
    select * into v_row from private.quick_catalog_rows
     where attempt_id = v_attempt.id and child_key = substring(i.request_key from 17)::uuid for update;
  end if;
  select * into i from private.catalog_generation_intents where id = p_intent for update;

  v_plan := private.creation_close_plan(p_intent, p_reason);
  if v_plan is null then return 'skipped'; end if;
  if v_plan = 'busy' then return 'busy'; end if;

  if v_plan = 'launch_stop' then
    update public.team_launch_generations
       set state = 'interrupted', safe_error_code = private.launch_creation_stop_code(v_code), retryable = false,
           lease_owner = null, lease_expires_at = clock_timestamp(), next_attempt_at = null,
           state_version = state_version + 1, updated_at = clock_timestamp()
     where id = g.id;
    perform private.launch_signal(i.team_id, v_launch.id, v_launch.aggregate_version);
  elsif v_plan = 'cancel_space' then
    -- Exactly the person's own Stop.
    perform public.service_cancel_space_catalog_variants(i.team_id, i.actor_id, i.request_key);
  elsif v_plan = 'cancel_plain' then
    update private.catalog_generation_intents
       set state = 'canceled', lease_owner = null, lease_expires_at = null, next_attempt_at = null,
           updated_at = clock_timestamp()
     where id = i.id;
  else
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;

  if v_plan <> 'launch_stop' then
    update private.catalog_generation_intents set safe_error_code = v_code where id = i.id;
    if v_row.attempt_id is not null then
      update private.quick_catalog_rows
         set state = 'failed', error_code = v_code, lease_owner = null, lease_until = null,
             updated_at = clock_timestamp()
       where attempt_id = v_row.attempt_id and ordinal = v_row.ordinal
         and ((state in ('pending', 'running') and canceled_at is null and v_attempt.canceled_at is null)
           -- The worker met the failed variation first and could only say «could not process».
           or (state = 'failed' and error_code = 'PROCESS_FAILED' and p_reason = 'video_failed'));
    end if;
  end if;

  insert into private.creation_closures as c (intent_id, team_id, origin, reason, code)
  values (i.id, i.team_id, v_origin, p_reason, v_code)
  on conflict (intent_id) do update
    set origin = excluded.origin, reason = excluded.reason, code = excluded.code, closed_at = clock_timestamp();
  return 'closed';
end;
$$;

revoke all on function private.creation_origin(uuid, uuid, text),
  private.launch_creation_stop_code(text),
  private.creation_close_plan(uuid, text),
  private.close_catalog_creation(uuid, text, text)
  from public, anon, authenticated;

create or replace view public.analytics_catalog_creation_closures with (security_barrier = true) as
select c.intent_id, c.team_id, c.origin, c.reason, c.code, c.closed_at,
       i.state as intent_state, i.created_at as intent_created_at
from private.creation_closures c
join private.catalog_generation_intents i on i.id = c.intent_id;

revoke all on public.analytics_catalog_creation_closures from public, anon, authenticated, service_role;
do $$
begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'wishly_analytics_ro') then
    grant select on public.analytics_catalog_creation_closures to wishly_analytics_ro;
  end if;
end;
$$;

-- The dialog's read of a canceled R2 creation says why the server stopped it.
create or replace function private.creation_closure_answer(p_intent uuid, p_canceled boolean)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select jsonb_build_object('cancelCode', c.code)
    from private.creation_closures c
    where p_canceled and c.intent_id = p_intent), '{}'::jsonb)
$$;
revoke all on function private.creation_closure_answer(uuid, boolean) from public, anon, authenticated;

do $$
declare
  d text := pg_catalog.pg_get_functiondef('public.service_read_space_catalog_variants(uuid,uuid,text)'::regprocedure);
  anchor constant text := 'else ''{}''::jsonb end;';
  n integer;
begin
  if strpos(d, 'creation_closure_answer') > 0 then return; end if;
  n := (length(d) - length(replace(d, anchor, ''))) / length(anchor);
  if n <> 1 then
    raise exception 'service_read_space_catalog_variants moved: % anchors', n;
  end if;
  execute replace(d, anchor,
    'else ''{}''::jsonb end' || E'\n'
    || '    -- catalog-flow 2.2: why the server stopped it (private.close_catalog_creation).' || E'\n'
    || '    || private.creation_closure_answer(i.id, i.state = ''canceled'' or s.state = ''canceled'');');
end;
$$;

commit;
