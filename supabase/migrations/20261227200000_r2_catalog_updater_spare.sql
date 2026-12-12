-- The catalog updater's spare video in an R2 space (owner, 2026-12-05: «я ставлю автооновлення,
-- в мене вже має піти прогрес по кнопці зашивки відео і потім вона має стати зеленою, коли відео
-- перезашиється завчасно»).
--
-- What was wrong. A catalog with auto-update and re-stitch on gets a job in
-- `private.catalog_restitch_jobs`: «make the next video before the round is due». In a Drive
-- space the member's Soty takes it through team-recovery → drive-ops/updater/claim. In an R2
-- space team-recovery asks space-storage instead (057 T107), and space-storage only ever leased
-- the variations of a catalog being created. Nothing claimed the updater's job: it sat `queued`
-- with no attempt, the button said «Відео ще не підготовлене» for ever, and every round kept the
-- video it had.
--
-- What this adds, for an R2 space only:
--
-- 1. The claim (`service_claim_space_restitch_job`). The same job, the same lease and the same
--    blockers as on Drive (`service_claim_restitch_job` is called as it is); before it, the runs
--    a lapsed lease left open are failed, as the variations' claim does, because an open run
--    blocks every later claim of its catalog. The caller is team-recovery acting for a member it
--    has already authorized by the computer's credential, so the claim is made as that member's
--    background owner.
-- 2. The output. `service_finalize_space_process_output` registers a variation's output with its
--    catalog; it now registers the updater's copy too (`space_catalog_spare_finalized`): the copy
--    is given its public address — the R2 copy every catalog video of the space is linked by —
--    and recorded by the Drive function unchanged (`service_record_restitch_output`), with that
--    address as the link the sheet will carry. The catalog becomes a user of the public copy at
--    once: a copy nobody uses is retired after the grace period, and a spare waits for its round
--    much longer than that.
-- 3. When a spare counts. The public copy is planned in the same transaction and filled within
--    seconds by its worker. The copy is the catalog's spare from the moment it is recorded (the
--    button turns green, no second job is queued), and a round takes it only once the public copy
--    is ready — a round that came in between keeps the video it has, as a round without a spare
--    always did. A spare whose public copy failed or is gone is no spare: it is retired and made
--    again, as a Drive spare whose file was removed.
-- 4. Old copies. A retired copy of a Drive space is deleted from Drive by the updater's worker;
--    the claim of those reads the Drive connection, so an R2 copy was never handed out.
--    `service_retire_space_restitch_copies` removes an R2 one where it lives: the file leaves the
--    space (its bytes and its public copy follow by the space's own rules), under the same two
--    holds as on Drive (the space's tariff, a launch that still needs the output).
--
-- A Drive space takes every path it took before: its spare is judged by the same two facts
-- (active file, a link), the round's read adds a condition only an R2 file can fail, and the new
-- functions refuse or skip a Drive space. Functions shared with other work in flight are changed
-- by exact replacement of one anchored fragment each, so a definition that moved under this
-- migration fails loudly here instead of being overwritten.
--
-- Forward-only; reverse steps in ROLLBACK.md.

-- ---------------------------------------------------------------------------------------------
-- 0. One anchored replacement in a function's own definition
-- ---------------------------------------------------------------------------------------------

create function private.patch_function_0272s(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_0272S_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

-- ---------------------------------------------------------------------------------------------
-- 1. When a spare counts
-- ---------------------------------------------------------------------------------------------

-- The public copy of an R2 file, as a spare needs it: 'ready' (a round may link it), 'pending'
-- (planned or being filled) or 'gone'. A Drive file is linked by its own Drive link: 'ready'.
create function private.catalog_spare_public_state(p_material uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when material.connection_id is not null then 'ready'
    else coalesce((
      select case when copy.state = 'ready' then 'ready' else 'pending' end
      from private.catalog_video_r2_copies as copy
      join public.space_objects as object
        on object.id = material.space_object_id and object.team_id = material.team_id
      where copy.team_id = material.team_id
        and copy.source_material_id = material.id
        and copy.source_version = object.content_id
        and copy.state in ('planned', 'uploading', 'verifying', 'ready')
      limit 1
    ), 'gone')
  end
  from public.team_materials as material
  where material.id = p_material;
$$;

revoke all on function private.catalog_spare_public_state(uuid) from public, anon, authenticated;

-- A spare is the catalog's as long as it can still be linked: on Drive exactly as before.
select private.patch_function_0272s(
  'private.catalog_has_usable_spare(uuid)'::regprocedure,
  $find$and material.lifecycle = 'active' and nullif(copy.shared_link, '') is not null$find$,
  $repl$and material.lifecycle = 'active' and nullif(copy.shared_link, '') is not null
      -- 20261227200000: an R2 spare lives by its public copy (being made counts; failed does not).
      and (material.connection_id is not null
           or private.catalog_spare_public_state(material.id) <> 'gone')$repl$);

-- A round links a spare only when its address already answers.
select private.patch_function_0272s(
  'public.service_claim_catalog_updater_items(text,integer,integer)'::regprocedure,
  $find$and copy.role = 'spare' and file.lifecycle = 'active'$find$,
  $repl$and copy.role = 'spare' and file.lifecycle = 'active'
      -- 20261227200000: an R2 spare is taken once its public copy is ready.
      and (file.connection_id is not null
           or private.catalog_spare_public_state(file.id) = 'ready')$repl$);

-- The public copy became ready: the manager's row and a round waiting for its video learn it.
-- (The worker itself is woken by `catalog_video_r2_ready_wakes_waiters`.)
create function private.space_catalog_spare_copy_ready()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    insert into public.team_catalog_events (team_id, material_id, event_kind)
    select spare.team_id, spare.catalog_material_id, 'upserted'
    from public.team_catalog_restitch_copies as spare
    where spare.material_id = new.source_material_id and spare.team_id = new.team_id
      and spare.role = 'spare' and spare.catalog_material_id is not null;
  exception when others then
    -- Never let a notice fail the copy that caused it.
    null;
  end;
  return null;
end;
$$;

revoke all on function private.space_catalog_spare_copy_ready() from public, anon, authenticated;

create trigger space_catalog_spare_copy_ready
  after update of state on private.catalog_video_r2_copies
  for each row when (new.state = 'ready' and old.state is distinct from new.state)
  execute function private.space_catalog_spare_copy_ready();

-- ---------------------------------------------------------------------------------------------
-- 2. The claim
-- ---------------------------------------------------------------------------------------------

create function public.service_claim_space_restitch_job(
  p_team uuid,
  p_actor uuid,
  p_lease_token_hash bytea,
  p_lease_seconds integer default 120
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  lapsed record;
  delegation uuid;
begin
  if p_team is null or p_actor is null or p_lease_token_hash is null
     or octet_length(p_lease_token_hash) <> 32 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if not private.space_is_r2(p_team) then
    raise exception 'STORAGE_BACKEND_MISMATCH' using errcode = '55000';
  end if;
  perform private.require_space_actor(p_team, p_actor, 'process');
  perform private.require_space_actor(p_team, p_actor, 'upload');

  -- A lease that lapsed leaves its run behind, and an open run blocks every later claim of its
  -- catalog (`previous_operation_open`). Nobody holds it any more: fail it, as the variations'
  -- claim does. A run whose job is still leased under it is somebody's work and stays.
  for lapsed in
    select operation.id
    from private.catalog_restitch_operations as history
    join public.team_operations as operation on operation.id = history.operation_id
    where history.team_id = p_team and operation.team_id = p_team
      and operation.state in ('pending', 'running')
      and not exists (
        select 1 from private.catalog_restitch_jobs as job
        where job.catalog_material_id = history.catalog_material_id
          and job.operation_id = operation.id and job.state = 'leased'
          and job.lease_expires_at > clock_timestamp()
      )
    order by history.created_at
    limit 20
    for update of operation skip locked
  loop
    perform public.service_transition_team_operation(
      lapsed.id, 'failed', 'failed', 100, null, 'PROCESS_FAILED', true);
  end loop;

  -- team-recovery reached this claim by the computer's credential for this member and space
  -- (`service_team_recovery('claim')`), so the member's background work is the claimant: without
  -- this the job would be refused as `native_owner`, the browser's share of the same rule.
  select d.id into delegation
  from private.team_recovery_delegations as d
  where d.team_id = p_team and d.actor_id = p_actor
    and d.revoked_at is null and d.expires_at > clock_timestamp()
  order by d.created_at desc
  limit 1;
  if delegation is not null then
    perform pg_catalog.set_config('soty.background_recovery', delegation::text, true);
  end if;

  return public.service_claim_restitch_job(p_team, p_actor, p_lease_token_hash, p_lease_seconds);
end;
$$;

revoke all on function public.service_claim_space_restitch_job(uuid, uuid, bytea, integer)
  from public, anon, authenticated;
grant execute on function public.service_claim_space_restitch_job(uuid, uuid, bytea, integer)
  to service_role;

-- Whose step this is: the updater's job is named by its catalog, a variation's by a lease id.
create function public.service_space_job_is_updater_spare(p_job uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.team_product_catalogs as record
    where record.material_id = p_job and private.space_is_r2(record.team_id)
  );
$$;

revoke all on function public.service_space_job_is_updater_spare(uuid)
  from public, anon, authenticated;
grant execute on function public.service_space_job_is_updater_spare(uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 3. The output
-- ---------------------------------------------------------------------------------------------

create function private.space_catalog_spare_finalized(p_operation uuid, p_actor uuid, p_material uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  started private.catalog_restitch_operations;
  address jsonb;
  link text;
  outcome text;
begin
  select * into started from private.catalog_restitch_operations as candidate
  where candidate.operation_id = p_operation;
  if started.operation_id is null or not private.space_is_r2(started.team_id) then return; end if;

  -- The address the sheet will carry: the public copy of this very file, planned here and filled
  -- by its worker. Without one the copy is recorded as unwanted and the job is tried again,
  -- as a Drive copy that could not be shared.
  begin
    address := public.service_space_catalog_video_link(started.team_id, p_actor, p_material);
    link := nullif(address ->> 'url', '');
  exception when others then
    address := null;
    link := null;
  end;

  outcome := public.service_record_restitch_output(
    p_operation, p_material, 'space:' || p_material::text, link);

  -- A spare waits for its round longer than an unused public copy is kept: the catalog uses it
  -- from now on. The round that links it confirms this use; the one it replaces is released there.
  if outcome = 'spare' and address ->> 'copyId' is not null then
    insert into private.catalog_video_r2_uses (catalog_material_id, source_material_id, copy_id, team_id)
    values (started.catalog_material_id, p_material, (address ->> 'copyId')::uuid, started.team_id)
    on conflict (catalog_material_id, source_material_id)
      do update set copy_id = excluded.copy_id, confirmed_at = clock_timestamp();
  end if;
end;
$$;

revoke all on function private.space_catalog_spare_finalized(uuid, uuid, uuid)
  from public, anon, authenticated;

select private.patch_function_0272s(
  'public.service_finalize_space_process_output(uuid,uuid,uuid)'::regprocedure,
  $find$perform private.space_catalog_variant_finalized(o.id, u.result_material_id);$find$,
  $repl$perform private.space_catalog_variant_finalized(o.id, u.result_material_id);
  -- 20261227200000: the catalog updater's spare copy belongs to its catalog too.
  perform private.space_catalog_spare_finalized(o.id, p_actor, u.result_material_id);$repl$);

-- ---------------------------------------------------------------------------------------------
-- 4. Old copies
-- ---------------------------------------------------------------------------------------------

create function public.service_retire_space_restitch_copies(p_limit integer default 10)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  due record;
  removed integer := 0;
  previous text := coalesce(pg_catalog.current_setting('soty.space_purge_reason', true), '');
begin
  for due in
    select copy.material_id, copy.team_id
    from public.team_catalog_restitch_copies as copy
    join public.team_materials as file on file.id = copy.material_id
    where copy.role = 'retired' and copy.next_delete_at <= clock_timestamp()
      and file.connection_id is null and private.space_is_r2(copy.team_id)
      and private.team_workspace_allowed(copy.team_id)
      and not private.launch_output_retained(copy.team_id, copy.material_id)
    order by copy.next_delete_at
    limit least(greatest(coalesce(p_limit, 10), 1), 50)
    for update of copy skip locked
  loop
    begin
      -- The bytes go now, as the outputs of a deleted catalog do.
      perform pg_catalog.set_config('soty.space_purge_reason', 'catalog_deleted', true);
      delete from public.team_material_links
       where team_id = due.team_id and derivative_material_id = due.material_id
         and relation = 'processed_from';
      -- The copy's row leaves with its file (foreign key).
      delete from public.team_materials
       where id = due.material_id and team_id = due.team_id and connection_id is null;
      insert into public.team_catalog_events (team_id, material_id, event_kind)
      values (due.team_id, due.material_id, 'tombstoned');
      removed := removed + 1;
    exception when others then
      -- Something still names the file: look again later, give up counting like Drive does.
      update public.team_catalog_restitch_copies as copy
         set next_delete_at = clock_timestamp() + interval '5 minutes',
             delete_attempts = copy.delete_attempts + 1
       where copy.material_id = due.material_id;
    end;
    perform pg_catalog.set_config('soty.space_purge_reason', previous, true);
  end loop;
  return removed;
end;
$$;

revoke all on function public.service_retire_space_restitch_copies(integer)
  from public, anon, authenticated;
grant execute on function public.service_retire_space_restitch_copies(integer) to service_role;

drop function private.patch_function_0272s(regprocedure, text, text);
