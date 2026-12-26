-- Vady bf7d77e6 (catalog.creation_failed, 2026-12-26): an R2 space without room for the
-- re-stitched video refuses its upload with STORAGE_QUOTA_EXCEEDED. The page then cancels the run
-- without a code, so after three runs the catalog said «could not process» (PROCESS_FAILED): the
-- person was not told to free up room, and Vady counted a full space as Soty's failure.
--
-- 1. private.space_variant_run_out_of_room(operation): the space refused this run's file for room.
--    Read from what is already kept, nothing new is written: the run's declared size, the journal's
--    refusal of exactly that many bytes in this space since the run began, and no upload of the
--    run's own (an upload means a later try was let in, so room is not what ended it).
-- 2. private.close_failed_space_creation_videos: closes with the variation's own failure_code, then
--    «no room», then the run's code as before.
-- 3. A quick-catalog row the worker ends PROCESS_FAILED says «no room» at once, not a minute later
--    when (2) comes by; an interrupted creation parks with the same code.
-- 4. private.vady_user_failure_codes: a full space is the person's to fix. The view Vady reads
--    creations from, public.analytics_catalog_generations, names the code instead of UNKNOWN.
--
-- A launch still reads PROCESS_FAILED: its contract does not carry this code
-- (private.launch_creation_stop_code); its closure keeps the true one.
-- No table or row is changed. Applying it twice changes nothing. ROLLBACK.md names the reverse steps.
begin;
-- Two waits (the rows' trigger, the view), both under 2 s together.
set local lock_timeout = '900ms';

create or replace function private.space_variant_run_out_of_room(p_operation uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.team_operations o
    join private.team_operation_intents i on i.operation_id = o.id
    join private.space_storage_journal j
      on j.team_id = o.team_id and j.occurred_at >= o.created_at and j.bytes = i.expected_size
    where o.id = p_operation
      and o.state in ('failed', 'canceled')
      and j.stage = 'admit' and j.ingress = 'agent_output' and j.code = 'STORAGE_QUOTA_EXCEEDED'
      and not exists (
        select 1 from public.space_uploads u
        where u.team_id = o.team_id and u.actor_id = o.actor_id
          and u.idempotency_key = 'process_output_' || o.id::text))
$$;

-- Whether the first variation of this creation that is out of runs ended for want of room: the
-- same variation, in the same order, that close_failed_space_creation_videos names.
create or replace function private.space_creation_out_of_room(p_intent uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((
    select v.failure_code is null and private.space_variant_run_out_of_room(v.operation_id)
    from private.space_catalog_variant_sets s
    join private.space_catalog_variants v on v.set_id = s.id
    where s.catalog_intent_id = p_intent and v.attempt >= 3
      and private.space_catalog_variant_state(v) = 'failed'
    order by s.created_at, v.ordinal
    limit 1), false)
$$;

create or replace function private.close_failed_space_creation_videos(p_limit integer default 20)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r record;
  v_closed integer := 0;
begin
  if p_limit is null or p_limit not between 1 and 100 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  for r in
    with failed as materialized (
      select distinct on (s.catalog_intent_id)
             s.catalog_intent_id as intent_id, s.created_at, v.operation_id,
             v.failure_code, o.error_code
      from private.space_catalog_variant_sets s
      join private.space_catalog_variants v on v.set_id = s.id
      left join public.team_operations o on o.id = v.operation_id
      where s.state = 'preparing' and s.catalog_intent_id is not null and s.round_catalog_id is null
        and v.attempt >= 3
        and private.space_catalog_variant_state(v) = 'failed'
      order by s.catalog_intent_id, s.created_at, v.ordinal
    )
    select f.intent_id, coalesce(f.failure_code,
             case when private.space_variant_run_out_of_room(f.operation_id) then 'STORAGE_QUOTA_EXCEEDED' end,
             f.error_code) as code
    from failed f
    where private.creation_close_plan(f.intent_id, 'video_failed') in ('launch_stop', 'cancel_space')
      and not private.settle_row_deferred('catalog_creation_video_failed', f.intent_id)
    order by f.created_at
    limit p_limit
  loop
    begin
      if private.close_catalog_creation(r.intent_id, 'video_failed', r.code) = 'closed' then
        v_closed := v_closed + 1;
      end if;
      perform private.clear_settle_row_failure('catalog_creation_video_failed', r.intent_id);
    exception when others then
      perform private.note_settle_row_failure('catalog_creation_video_failed', r.intent_id, sqlstate, sqlerrm);
    end;
  end loop;
  return jsonb_build_object('closed', v_closed);
end;
$$;

create or replace function private.quick_catalog_row_out_of_room() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (
    select 1 from private.quick_catalog_attempts a
    join private.catalog_generation_intents i on i.team_id = a.team_id and i.actor_id = a.actor_id
      and i.request_key = 'product-catalog:' || new.child_key
    where a.id = new.attempt_id and private.space_creation_out_of_room(i.id)) then
    new.error_code := 'STORAGE_QUOTA_EXCEEDED';
  end if;
  return new;
exception when others then
  -- The better word is never worth the row's end.
  return new;
end $$;
drop trigger if exists quick_catalog_row_out_of_room on private.quick_catalog_rows;
create trigger quick_catalog_row_out_of_room
  before update on private.quick_catalog_rows
  for each row when (new.state = 'failed' and new.error_code = 'PROCESS_FAILED'
    and old.state is distinct from 'failed')
  execute function private.quick_catalog_row_out_of_room();

-- PROCESS_FAILED parks as before. «No room» parks only while the failed variation itself says so: a
-- checkpoint keeps `variantsFailed` from an earlier try, and another step may be short of room too.
create or replace function private.catalog_intent_variants_failed_park() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_no_room boolean := false;
begin
  if new.state='interrupted' and new.checkpoint->>'variantsFailed'='true'
     and new.checkpoint->>'safeErrorCode' in ('PROCESS_FAILED','STORAGE_QUOTA_EXCEEDED') then
    begin
      v_no_room := private.space_creation_out_of_room(new.id);
    exception when others then
      v_no_room := false;
    end;
    if v_no_room then
      new.checkpoint:=jsonb_set(new.checkpoint,'{safeErrorCode}','"STORAGE_QUOTA_EXCEEDED"');
    end if;
    if v_no_room or new.checkpoint->>'safeErrorCode'='PROCESS_FAILED' then
      new.next_attempt_at:='infinity';
    end if;
  end if;
  return new;
end $$;

-- The view names only the codes of its list and calls the rest UNKNOWN, which Vady would report.
-- Its live body is edited in place; its columns and grants stay.
do $view$
declare
  v_body text := pg_catalog.pg_get_viewdef('public.analytics_catalog_generations'::regclass);
  v_anchor constant text := '''MULTI_CREATIVE_UNSUPPORTED''::text])) THEN failure.code';
begin
  if strpos(v_body, 'STORAGE_QUOTA_EXCEEDED') > 0 then return; end if;
  if (length(v_body) - length(replace(v_body, v_anchor, ''))) <> length(v_anchor) then
    raise exception 'analytics_catalog_generations: the list of codes moved';
  end if;
  execute 'create or replace view public.analytics_catalog_generations as '
    || replace(v_body, v_anchor, '''MULTI_CREATIVE_UNSUPPORTED''::text, ''STORAGE_QUOTA_EXCEEDED''::text])) THEN failure.code');
end $view$;

create or replace function private.vady_user_failure_codes() returns text[]
language sql immutable set search_path = '' as $$
  select array['SOURCE_CHANGED', 'NEEDS_REAUTH', 'PERMISSION_DENIED', 'STORAGE_QUOTA_EXCEEDED']::text[]
$$;

revoke all on function private.space_variant_run_out_of_room(uuid), private.space_creation_out_of_room(uuid),
  private.quick_catalog_row_out_of_room() from public, anon, authenticated;
commit;
