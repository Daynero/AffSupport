-- Production 2026-12-03 (owner, 2026-12-04: «відео зашилося набагато швидше, ніж висів етап
-- каталога»). Generation 14d1c158: its video set became ready at 17:21:02 while a recovery
-- pass still held the generation. The ready trigger (20261207399910) leaves a held generation
-- alone, by design; the pass then parked it with `next_attempt_at = now + 15 s` although every
-- video was in, and nothing woke it: the trigger had already fired, and the next pass was the
-- per-minute cron at 17:22:05. About a minute of the launch was spent waiting for the clock.
--
-- Two seams close it:
-- 1. Parking for video (service_wait_launch_catalog_video) that finds every set ready, the last
--    of them made ready within the last 30 s, does not park: the generation is due at once and
--    the recovery route is woken now. Only a fresh set: the pass parks on its own reading of
--    the plan, the wait counts the sets it can see, and if the two ever disagreed an immediate
--    wake would call the pass again at once, forever (review b0; cf. 2026-11-17, the 40001
--    loop). Past the 30 s the old 15 s park stands, so such a loop could not outlive the set.
-- 2. A set becoming ready wakes the recovery route for an idle generation that is already due,
--    too — before, only one waiting on a later `next_attempt_at` was woken, and a due one waited
--    for the next minute. And it is any set of the launch, once none is still to be made
--    (accepted or preparing; the agent takes them one at a time): the
--    trigger knew only a launch's first set, so with several creatives (2f684203, three sets) the
--    last one to finish woke nothing and the catalog waited for the cron.
--
-- The dispatch is the one 20261207399910 and 20261224350000 make, now in one place. It is
-- best-effort: a missing secret or a pg_net error never blocks the caller, and the per-minute
-- pass remains the fallback.
--
-- Additive: the wait is patched at two seams and refuses to apply if either has moved; the
-- trigger function is replaced whole (one definition, 20261207399910).
-- Rollback: see ROLLBACK.md.
begin;

create or replace function private.wake_launch_recovery() returns void
language plpgsql security definer set search_path = '' as $$
declare endpoint text; worker_secret text; recovery_endpoint text;
begin
  select private.catalog_updater_endpoint(secret.decrypted_secret) into endpoint
  from vault.decrypted_secrets as secret where secret.name = 'wishly_catalog_sync_url'
  order by secret.created_at desc limit 1;
  select secret.decrypted_secret into worker_secret
  from vault.decrypted_secrets as secret where secret.name = 'wishly_catalog_sync_secret'
  order by secret.created_at desc limit 1;
  if endpoint is null or worker_secret is null or char_length(worker_secret) < 32 then return; end if;
  recovery_endpoint := regexp_replace(endpoint, '/catalog-updater$', '/drive-ops/launches/recover');
  if recovery_endpoint = endpoint then return; end if;
  perform net.http_post(
    url := recovery_endpoint,
    headers := pg_catalog.jsonb_build_object('content-type', 'application/json', 'x-catalog-sync-secret', worker_secret),
    body := '{}'::jsonb, timeout_milliseconds := 60000
  );
exception when others then
  -- The per-minute pass takes the generation up; a failed dispatch never undoes the caller.
  null;
end $$;
revoke all on function private.wake_launch_recovery() from public, anon, authenticated, service_role;

-- Every set of the launch is ready and the last became so just now (`updated_at` is written on
-- that transition). The wait goes on at once only then; see 1. above.
create or replace function private.launch_video_ready_just_now(p_team uuid, p_generation uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(bool_and(s.state = 'ready') and max(s.updated_at) > clock_timestamp() - interval '30 seconds', false)
    from private.launch_generation_video_sets(p_team, p_generation) x
    join private.catalog_video_sets s on s.id = x.video_set_id and s.team_id = p_team;
$$;
revoke all on function private.launch_video_ready_just_now(uuid, uuid) from public, anon, authenticated, service_role;

do $patch$
declare
  d text;
  park text := $find$next_attempt_at=clock_timestamp()+interval '15 seconds',state_version=state_version+1$find$;
  signal text := $find$perform private.launch_signal(p_team,g.launch_id,(select aggregate_version from public.team_launches where id=g.launch_id));$find$;
begin
  select pg_get_functiondef('public.service_wait_launch_catalog_video(uuid,uuid,uuid,text,text)'::regprocedure) into d;
  if strpos(d, 'launch_ready_video_resumes_at_once') > 0 then return; end if;
  if (length(d) - length(replace(d, park, ''))) / length(park) <> 1
     or (length(d) - length(replace(d, signal, ''))) / length(signal) <> 1 then
    raise exception 'LAUNCH_VIDEO_WAIT_SEAM_CHANGED';
  end if;
  d := replace(d, park, $add$next_attempt_at=clock_timestamp()+case when agg='ready' and private.launch_video_ready_just_now(p_team,g.id) then interval '0 seconds' else interval '15 seconds' end,state_version=state_version+1$add$);
  d := replace(d, signal, signal || $add$
 -- launch_ready_video_resumes_at_once: every video is in, so the catalog goes on now.
 if agg='ready' and private.launch_video_ready_just_now(p_team,g.id) then perform private.wake_launch_recovery(); end if;$add$);
  execute d;
end $patch$;

create or replace function private.catalog_ready_set_wakes_launch() returns trigger
language plpgsql security definer set search_path = '' as $$
declare woke integer;
begin
  if new.state = 'ready' and old.state is distinct from 'ready' then
    -- Any of the launch's sets, not only its first: with several creatives (062) the last set
    -- to finish is the one the catalog waits for. Woken once none is still to be made.
    -- A generation another worker holds is left to it: that worker reads the ready set itself.
    update public.team_launch_generations g
       set next_attempt_at = least(g.next_attempt_at, clock_timestamp()), updated_at = clock_timestamp()
     where g.team_id = new.team_id
       and g.id in (
         select c.generation_id from private.launch_catalog_video_contexts c
          where c.video_set_id = new.id and c.team_id = new.team_id
         union
         select seg.generation_id from private.launch_catalog_video_segments seg
          where seg.video_set_id = new.id and seg.team_id = new.team_id)
       and g.state in ('accepted', 'running', 'interrupted')
       and (g.lease_expires_at is null or g.lease_expires_at <= clock_timestamp())
       and not exists (
         select 1 from private.launch_generation_video_sets(g.team_id, g.id) x
           join private.catalog_video_sets s on s.id = x.video_set_id
          where s.state in ('accepted', 'preparing'));
    get diagnostics woke = row_count;
    if woke > 0 then perform private.wake_launch_recovery(); end if;
  end if;
  return null;
end $$;
revoke all on function private.catalog_ready_set_wakes_launch() from public, anon, authenticated, service_role;

commit;
