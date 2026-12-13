-- Google-space synchronisation is switched off (release 1.8.5).
--
-- Spaces on `teams.storage_backend = 'drive'` are no longer read from Google. Four doors close:
--   1. `public.service_claim_catalog_sync_work` hands the catalog-sync worker nothing, so the cron
--      `wishly-catalog-sync` (30 s) reaches the worker, which finds no work: no listChildren /
--      listChanges, no `service_upsert_catalog_page` / `service_tombstone_catalog_files`.
--   2. `public.wake_team_catalog_sync` returns false for a Google space.
--   3. `public.request_team_catalog_resync(uuid,text)` and `public.request_team_folder_resync(uuid,text,text)`
--      queue nothing for a Google space and return one neutral row (random ids, outcome 'noop', state
--      'scanning') so a tab with the old client shows no failure; `get_team_folder_resync_status` reports
--      such a space's jobs as 'succeeded'.
--   5. `private.invoke_catalog_sync_worker` does not count a Google space's due jobs, so the cron stops
--      calling the edge worker every 30 s for nothing.
--   4. Opening and downloading materials, `drive-connect` credential refresh, `catalog-updater` and
--      publication do not call any of these and are untouched.
-- Rows already in `private.catalog_sync_jobs` are not deleted, leased or failed; they wait.
-- The bodies are the production bodies read on 2026-12-12 with the marked lines added (the claim
-- function's body is only a `return` ahead of the old query). The cron and the worker invoker keep
-- their names and bodies.
--
-- The switch is `private.drive_catalog_sync_off`: off unless the session setting
-- `soty.drive_catalog_sync` is 'on', which only the test databases set (production never does).

begin;

create or replace function private.drive_catalog_sync_off()
returns boolean language sql stable set search_path = '' as $$
  select coalesce(pg_catalog.current_setting('soty.drive_catalog_sync', true), '') <> 'on'
$$;

create or replace function private.drive_catalog_sync_off(p_team uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.drive_catalog_sync_off()
     and exists (select 1 from public.teams as t where t.id = p_team and t.storage_backend = 'drive')
$$;

revoke all on function private.drive_catalog_sync_off(), private.drive_catalog_sync_off(uuid)
  from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.service_claim_catalog_sync_work(p_worker text, p_limit integer DEFAULT 1, p_lease_seconds integer DEFAULT 180)
 RETURNS TABLE(job_id uuid, connection_id uuid, phase text, cursor jsonb, folder_queue jsonb, attempts integer, team_id uuid, credential_id uuid, root_folder_id text, root_resource_key text, drive_id text, drive_kind text, job_kind text, lease_epoch bigint, bootstrap_required boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  -- 20270101200000: catalog-sync reads Google spaces only (space_storage_drive_only), and they are
  -- no longer read. Nothing is leased and nothing is touched, so the queue keeps its rows as they are.
  if private.drive_catalog_sync_off() then return; end if;
  return query
  select j.id, j.connection_id, j.phase, j.cursor, j.folder_queue, j.attempts,
    c.team_id, c.credential_id, c.root_folder_id, c.root_resource_key, c.drive_id, c.drive_kind,
    j.job_kind, j.lease_epoch, a.bootstrap_required
  from private.claim_catalog_sync_jobs(p_worker, p_limit, p_lease_seconds) j
  join public.team_drive_connections c on c.id = j.connection_id
  join private.catalog_sync_authority a on a.connection_id = j.connection_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.wake_team_catalog_sync(p_team uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor uuid := auth.uid(); woke integer;
begin
  if actor is null or private.team_role(p_team, actor) is null then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if not private.team_workspace_allowed(p_team) then return false; end if;
  -- 20270101200000: a Google space is no longer read; there is nothing to wake.
  if private.drive_catalog_sync_off(p_team) then return false; end if;
  update private.catalog_sync_jobs as j
  set next_attempt_at = pg_catalog.clock_timestamp(), idle_polls = 0
  from public.team_drive_connections as c
  where c.id = j.connection_id and c.team_id = p_team and c.state = 'connected'
    and j.job_kind = 'incremental' and j.state = 'pending'
    and j.idle_polls > 0 and j.next_attempt_at > pg_catalog.clock_timestamp();
  get diagnostics woke = row_count;
  return woke > 0;
end $function$;

CREATE OR REPLACE FUNCTION public.request_team_catalog_resync(p_team uuid, p_request_key text)
 RETURNS TABLE(sync_job_id uuid, request_id uuid, outcome text, initial_sync_state text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor uuid := auth.uid(); resolved_connection uuid; queued_job uuid; started timestamptz := now();
  known private.catalog_sync_requests;
begin
  if actor is null or not coalesce(private.team_role(p_team, actor) in ('owner', 'admin'), false) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if char_length(coalesce(p_request_key, '')) not between 8 and 128 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- 20270101200000: a Google space is no longer read; nothing is queued. An already rolled-out
  -- client wants one row in the old shape, so it gets a neutral one (a job id nobody holds).
  if private.drive_catalog_sync_off(p_team) then
    return query select pg_catalog.gen_random_uuid(), pg_catalog.gen_random_uuid(), 'noop'::text, 'scanning'::text;
    return;
  end if;
  select r.* into known from private.catalog_sync_requests r
    where r.team_id = p_team and r.request_key = p_request_key;
  if found then
    return query select known.job_id, known.id, known.outcome, 'scanning'::text;
    return;
  end if;
  select c.id into resolved_connection from public.team_drive_connections c
  where c.team_id = p_team and c.state = 'connected' for update;
  if resolved_connection is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  select j.id into queued_job from private.catalog_sync_jobs j
  where j.connection_id = resolved_connection
    and j.job_kind in ('initial', 'reconcile')
    and j.requested_folder_id is null
    and j.phase = 'initial_scan'
    and not j.scan_initialized
    and j.state in ('pending', 'leased', 'retry')
  order by j.created_at desc limit 1;
  if queued_job is null then
    queued_job := public.service_enqueue_catalog_reconciliation(resolved_connection);
  end if;
  perform private.nudge_catalog_sync_feed(resolved_connection);
  update public.team_drive_connections
  set initial_sync_state = 'scanning', last_synced_at = null, last_error_code = null
  where id = resolved_connection;
  perform private.record_team_audit(p_team, actor, 'drive.resynced',
    jsonb_build_object('connection_id', resolved_connection, 'state', 'scanning'),
    'succeeded', null);
  insert into public.team_catalog_events(team_id, material_id, event_kind)
  values (p_team, null, 'sync_state');
  return query select queued_job, r.request_id, r.outcome, 'scanning'::text
    from private.record_catalog_sync_request(p_team, resolved_connection, queued_job, actor, null, p_request_key, started) r;
end;
$function$;

CREATE OR REPLACE FUNCTION public.request_team_folder_resync(p_team uuid, p_folder text, p_request_key text)
 RETURNS TABLE(sync_job_id uuid, request_id uuid, outcome text, initial_sync_state text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor uuid := auth.uid(); connected uuid; parent text; joined uuid; started timestamptz := now();
  known private.catalog_sync_requests;
begin
  if actor is null or coalesce(private.team_role(p_team, actor), '') not in ('owner', 'admin') then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if nullif(p_folder, '') is null or char_length(coalesce(p_request_key, '')) not between 8 and 128 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- 20270101200000: as in request_team_catalog_resync: one neutral row in the old shape, nothing queued.
  if private.drive_catalog_sync_off(p_team) then
    return query select pg_catalog.gen_random_uuid(), pg_catalog.gen_random_uuid(), 'noop'::text, 'scanning'::text;
    return;
  end if;
  -- The same key is the same click: a lost answer never becomes a twin.
  select r.* into known from private.catalog_sync_requests r
    where r.team_id = p_team and r.request_key = p_request_key;
  if found then
    return query select known.job_id, known.id, known.outcome, 'scanning'::text;
    return;
  end if;
  select c.id, m.parent_folder_id into connected, parent
    from public.team_drive_connections c join public.team_materials m
      on m.connection_id = c.id and m.team_id = c.team_id
      and m.drive_file_id = p_folder and m.kind = 'folder' and m.lifecycle = 'active'
    where c.team_id = p_team and c.state = 'connected';
  if connected is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  joined := private.join_catalog_subtree(connected, p_folder, parent, 'user_subtree');
  perform private.nudge_catalog_sync_feed(connected);
  return query select joined, r.request_id, r.outcome, 'scanning'::text
    from private.record_catalog_sync_request(p_team, connected, joined, actor, p_folder, p_request_key, started) r;
end;
$function$;

CREATE OR REPLACE FUNCTION public.get_team_folder_resync_status(p_team uuid, p_job uuid)
 RETURNS TABLE(status text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if auth.uid() is null or not coalesce(private.can(p_team, 'view', auth.uid()), false) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  -- 20270101200000: the job a Google space's old client got back is a neutral one; it reads as done.
  if private.drive_catalog_sync_off(p_team) then return query select 'succeeded'::text; return; end if;
  return query select case
    when c.state = 'detached' or j.state in ('failed', 'canceled') then 'failed'
    when j.state = 'succeeded' then 'succeeded'
    else 'running'
  end
  from private.catalog_sync_jobs j
  join public.team_drive_connections c on c.id = j.connection_id
  where j.id = p_job and c.team_id = p_team
    and (j.requested_folder_id is not null or j.job_kind in ('initial', 'reconcile'));
end;
$function$;

CREATE OR REPLACE FUNCTION private.invoke_catalog_sync_worker()
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  endpoint text;
  worker_secret text;
  request_id bigint;
begin
  if not exists (
    select 1
    from private.catalog_sync_jobs as job
    join public.team_drive_connections as connection on connection.id = job.connection_id
    where connection.state <> 'detached'
      and private.team_workspace_allowed(connection.team_id) -- 034
      and not private.drive_catalog_sync_off(connection.team_id) -- 20270101200000: Google spaces are not read
      and job.attempts < 1000
      and job.replay_after is null
      and job.next_attempt_at <= pg_catalog.clock_timestamp()
      and (
        job.state in ('pending', 'retry')
        or (job.state = 'leased' and job.lease_expires_at <= pg_catalog.clock_timestamp())
      )
  ) then
    return null;
  end if;

  if (
    select count(*)
    from private.catalog_sync_jobs
    where state = 'leased' and lease_expires_at > pg_catalog.clock_timestamp()
  ) >= 3 then
    return null;
  end if;

  select secret.decrypted_secret into endpoint
  from vault.decrypted_secrets as secret
  where secret.name = 'wishly_catalog_sync_url'
  order by secret.created_at desc
  limit 1;

  select secret.decrypted_secret into worker_secret
  from vault.decrypted_secrets as secret
  where secret.name = 'wishly_catalog_sync_secret'
  order by secret.created_at desc
  limit 1;

  if endpoint is null or endpoint !~ '^https?://' then
    raise exception 'CATALOG_SYNC_CONFIG_INVALID: wishly_catalog_sync_url is missing or invalid'
      using errcode = 'P0001';
  end if;
  if worker_secret is null or char_length(worker_secret) < 32 then
    raise exception 'CATALOG_SYNC_CONFIG_INVALID: wishly_catalog_sync_secret is missing or too short'
      using errcode = 'P0001';
  end if;

  select net.http_post(
    url := endpoint,
    headers := pg_catalog.jsonb_build_object(
      'content-type', 'application/json',
      'x-catalog-sync-secret', worker_secret
    ),
    body := '{"scheduled":true}'::jsonb,
    timeout_milliseconds := 60000
  ) into request_id;
  return request_id;
end;
$function$;

commit;
