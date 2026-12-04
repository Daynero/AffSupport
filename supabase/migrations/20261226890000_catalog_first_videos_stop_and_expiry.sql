-- A catalog's first videos that no computer will ever make can be stopped, and stop on their own.
--
-- Production 2026-12-04 (DreamTeam, three catalogs, prod 1.7.2 with the 1.8.0 site): a person
-- created catalogs with re-stitch while Soty was not connected to the page. The creation handed
-- each video set to that computer's background work (executor = the installation). In the evening
-- the person signed out and in again: the installation was retired and a new one registered. The
-- three sets stayed `accepted` with a queued variant for a computer that no longer existed, the
-- publication retried every minute, and the manager row said «Готуємо відео для заміни…» with
-- every control locked, for fourteen hours, until the owner was asked to stop them by hand:
--
--   * the manager could stop a round but not the first videos (its stop button was disabled for
--     them), and the page that knew the creation's key had lost it at sign-out;
--   * nothing ever closed a set that no computer took;
--   * the registry said why a waiting set waits only for an update round's set.
--
-- Now:
--
-- 1. public.cancel_team_catalog_initial_video_as_actor — the manager's stop for the first videos
--    of a catalog that already exists (a link scheduled for later). It finds the creation by the
--    catalog and the set the row showed and runs the same cancel the creation dialog runs
--    (public.service_cancel_initial_catalog_video): the set is cancelled, the pending link held.
--    Only the person who created the catalog may: the cancel acts in their name. `false` means
--    there was nothing of that kind to stop (already made, already stopped, or not first videos).
--
-- 2. private.settle_catalog_unclaimed_initial_sets (cron, every five minutes) — a set handed to
--    background work that nothing has started is cancelled the same way:
--      * after one hour when the computer it was handed to has no live background work at all
--        (signed out, replaced, expired) — AGENT_REQUIRED;
--      * after a day when that background work is live but has not asked for work for a day
--        either — AGENT_STALLED. A computer that is only asleep or shut for the night keeps its
--        videos: it makes them when it wakes (a delegation lives thirty days, so this is what
--        ends a computer that never comes back sooner than that).
--    The reason is kept on the cancellation's receipt (`autoCancel`) and the registry reports it
--    as `cancelCode`, so the row can say what happened and offer to run the videos again.
--    Sets with a window's own executor (a foreground authority), sets of a Launch and of a quick
--    catalog are left to their own lanes.
--
-- 3. private.catalog_registry_video_generation says why a set waits (AGENT_REQUIRED, or
--    background work stalled) for the first videos too, not only for an update round's set.
--
-- A later update's videos are published although the stop held the old link: 20261226880000.
--
-- No table or column. One index on private.catalog_initial_video_cancellations.
-- Rollback: see ROLLBACK.md.
begin;

-- 1. The manager's stop --------------------------------------------------------------------------

create function public.cancel_team_catalog_initial_video_as_actor(
  p_team uuid, p_catalog uuid, p_expected_set uuid, p_request uuid, p_expected_actor uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  i private.catalog_generation_intents%rowtype;
  s private.catalog_video_sets%rowtype;
begin
  if auth.uid() is null or p_expected_actor is distinct from auth.uid() then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_team is null or p_catalog is null or p_expected_set is null or p_request is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if private.can(p_team, 'process', auth.uid()) is not true then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  select * into s from private.catalog_video_sets
   where id = p_expected_set and team_id = p_team and catalog_intent_id is not null;
  if s.id is null or s.state not in ('accepted', 'preparing', 'unknown') then return false; end if;
  select * into i from private.catalog_generation_intents
   where id = s.catalog_intent_id and team_id = p_team;
  if i.id is null or i.state <> 'registered'
     or i.checkpoint ->> 'materialId' is distinct from p_catalog::text then
    return false;
  end if;
  -- A Launch stops its own catalog's videos (its generation has a cancel of its own).
  if exists (select 1 from private.launch_catalog_video_contexts l where l.catalog_intent_id = i.id) then
    return false;
  end if;
  -- The cancel acts in the creator's name (it saves the held publication as them).
  if i.actor_id is distinct from auth.uid() then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  perform public.service_cancel_initial_catalog_video(p_team, i.actor_id, i.request_key, p_request);
  return true;
end $$;
revoke all on function public.cancel_team_catalog_initial_video_as_actor(uuid, uuid, uuid, uuid, uuid)
  from public, anon, service_role;
grant execute on function public.cancel_team_catalog_initial_video_as_actor(uuid, uuid, uuid, uuid, uuid)
  to authenticated;

-- 2. A set nothing will start stops on its own ----------------------------------------------------

create index catalog_initial_video_cancellations_key
  on private.catalog_initial_video_cancellations (team_id, request_key);

create function private.settle_catalog_unclaimed_initial_sets(p_limit integer default 20)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r record;
  v_request uuid;
  v_canceled integer := 0;
begin
  if p_limit is null or p_limit not between 1 and 100 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  for r in
    select s.id, s.team_id, i.actor_id, i.request_key,
           case when live.id is null then 'AGENT_REQUIRED' else 'AGENT_STALLED' end as code
    from private.catalog_video_sets s
    join private.catalog_generation_intents i
      on i.id = s.catalog_intent_id and i.team_id = s.team_id
    left join lateral (
      select d.id, d.last_claim_at
      from private.team_recovery_delegations d
      where d.team_id = s.team_id and d.actor_id = s.actor_id and d.installation_id = s.executor_id
        and d.revoked_at is null and d.expires_at > clock_timestamp()
      order by d.created_at desc limit 1) live on true
    where s.state = 'accepted'
      and s.update_attempt_id is null
      and s.native_instance_id is null
      and s.executor_id is not null
      -- Nothing of it has ever started on a computer.
      and not exists (
        select 1 from private.catalog_video_variants v
        where v.video_set_id = s.id
          and (v.state <> 'queued' or v.dispatch_native_instance_id is not null or v.operation_id is not null))
      -- Handed to background work, not to an open window.
      and not exists (
        select 1 from private.catalog_video_foreground_authorities f
        where f.video_set_id = s.id or f.planned_set_id = s.id)
      -- A Launch and a quick catalog close their own.
      and not exists (select 1 from private.launch_catalog_video_contexts l where l.catalog_intent_id = i.id)
      and not exists (select 1 from private.launch_catalog_video_segments g where g.video_set_id = s.id)
      and not exists (
        select 1 from private.quick_catalog_rows q
        join private.quick_catalog_attempts a on a.id = q.attempt_id
        where a.team_id = i.team_id and a.actor_id = i.actor_id
          and i.request_key = 'product-catalog:' || q.child_key)
      and (
        (live.id is null and s.created_at < clock_timestamp() - interval '1 hour')
        or (live.id is not null
            and s.created_at < clock_timestamp() - interval '24 hours'
            -- A laptop shut for the night is silent for hours and still comes back (review
            -- 2026-12-04): only a day without a single claim reads as gone.
            and coalesce(live.last_claim_at, '-infinity'::timestamptz) < clock_timestamp() - interval '24 hours'
            and not exists (
              select 1 from private.catalog_video_sets busy
              where busy.team_id = s.team_id and busy.executor_id = s.executor_id
                and busy.id <> s.id and busy.state = 'preparing')))
      and not private.settle_row_deferred('catalog_initial_set_unclaimed', s.id)
    order by s.created_at
    limit p_limit
  loop
    begin
      v_request := gen_random_uuid();
      perform public.service_cancel_initial_catalog_video(r.team_id, r.actor_id, r.request_key, v_request);
      update private.catalog_initial_video_cancellations
         set receipt = receipt || jsonb_build_object('autoCancel', r.code)
       where request_id = v_request;
      v_canceled := v_canceled + 1;
      perform private.clear_settle_row_failure('catalog_initial_set_unclaimed', r.id);
    exception when others then
      perform private.note_settle_row_failure('catalog_initial_set_unclaimed', r.id, sqlstate, sqlerrm);
    end;
  end loop;
  return jsonb_build_object('canceled', v_canceled);
end $$;
revoke all on function private.settle_catalog_unclaimed_initial_sets(integer)
  from public, anon, authenticated, service_role;

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('soty-catalog-unclaimed-first-videos', '*/5 * * * *',
      $cron$select private.settle_catalog_unclaimed_initial_sets()$cron$);
  end if;
end $$;

-- 3. What the manager row reads -------------------------------------------------------------------

-- Why a cancelled set of first videos was cancelled, when nobody pressed stop.
create function private.catalog_initial_video_auto_cancel_code(p_team uuid, p_set uuid)
returns text language sql stable security definer set search_path = '' as $$
  select c.receipt ->> 'autoCancel'
  from private.catalog_video_sets s
  join private.catalog_generation_intents i on i.id = s.catalog_intent_id and i.team_id = s.team_id
  join private.catalog_initial_video_cancellations c
    on c.team_id = i.team_id and c.request_key = i.request_key and c.actor_id = i.actor_id
  where s.id = p_set and s.team_id = p_team and s.state = 'canceled'
    and c.receipt ->> 'autoCancel' ~ '^[A-Z][A-Z0-9_]{1,63}$'
  limit 1;
$$;
revoke all on function private.catalog_initial_video_auto_cancel_code(uuid, uuid)
  from public, anon, authenticated, service_role;

create function private.patch_function_089s(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_089S_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

-- The wait reason is said for any set handed to background work, not only an update round's.
-- First videos an open window makes (a foreground authority) wait for that window, in its queue.
select private.patch_function_089s(
  'private.catalog_registry_video_generation(uuid,uuid)'::regprocedure,
  $find$s.update_attempt_id is not null and s.native_instance_id is null$find$,
  $repl$s.native_instance_id is null and (s.update_attempt_id is not null or not exists(select 1 from private.catalog_video_foreground_authorities f where f.video_set_id=s.id or f.planned_set_id=s.id))$repl$);

-- A set cancelled by the sweep says so.
select private.patch_function_089s(
  'private.catalog_registry_video_generation(uuid,uuid)'::regprocedure,
  $find$'backgroundStalled',case when stalled then true end)$find$,
  $repl$'backgroundStalled',case when stalled then true end,'cancelCode',case when st='canceled' then private.catalog_initial_video_auto_cancel_code(p_team,sid) end)$repl$);

drop function private.patch_function_089s(regprocedure, text, text);
commit;
