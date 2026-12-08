-- Beta r2 2026-12-08 (and production, same code): a member's Soty finished a space's background
-- job, its settle was carried out on the server, and the reply never reached the computer (a slow
-- server: 11:19:16 the operation succeeded, 11:19:27 the agent waited BACKEND_UNREACHABLE). The
-- agent keeps the job and asks to settle again with the same execute credential (11:21:11). The
-- first settle had expired that credential on the spot (expires_at = now; the minute sweep then
-- deletes it), so the repeat was refused AUTH_REQUIRED. The agent takes AUTH_REQUIRED as a refused
-- delegation: the space's background work stops for an hour and its pages say «потрібне
-- налаштування» — for work that is done. Neither revocation nor rotation is involved.
--
-- What changes: a settle leaves a short replay record of the credential it closed, so the same
-- settle can be asked again for 30 minutes and is answered as the first one was.
--
-- Deliberately narrow:
--  * the credential itself still expires at settle exactly as before; nothing that reads
--    private.team_recovery_credentials (the sweep, observe_workspace_dependencies, the derivative
--    claim) sees it live again;
--  * the record answers only `authorize_execute` (team-recovery asks it first for every execute
--    step, drive-ops for its updater complete) and `settle`; heartbeat, checkpoint, every claim
--    action and anything else on that credential are refused AUTH_REQUIRED as today, and
--    public.service_begin_team_recovery_execution refuses a settled credential before it reads
--    the operation, so a checkpoint is refused with the same AUTH_REQUIRED as today;
--  * only while the credential's operation is finished (succeeded, failed or canceled): a run that
--    is open again is not reachable through it;
--  * every check of a live credential still applies to the record: the same delegation, not
--    revoked, not expired, the same version (a revocation bumps it), the same workspace pause
--    epoch, the same operation and job, the actor still allowed to process;
--  * a repeated settle changes nothing: it does not expire, extend or re-record anything, so a
--    retry with other outcome data cannot change what the first settle stored (the operation is
--    already finished, its lease already released).
--
-- The record lives in private.recovery_settled_credentials (no team_/launch_/catalog_ name, no
-- json, no material key: outside private.task_cleanup_reference_tables(), so attachment cleanup's
-- coverage is unchanged). Each settle deletes up to 100 records past their 30 minutes; a revoked
-- or deleted delegation takes its records with it (version check, on delete cascade).
--
-- Functions are changed by exact replacement of anchored fragments, so a definition that moved
-- under this migration fails loudly here instead of being overwritten. Applying it twice changes
-- nothing. Forward-only; ROLLBACK.md names the reverse steps.
begin;

create table if not exists private.recovery_settled_credentials (
  hash bytea primary key check (octet_length(hash) = 32),
  delegation_id uuid not null references private.team_recovery_delegations(id) on delete cascade,
  version bigint not null,
  operation_id uuid not null,
  job_id uuid not null,
  epoch bigint not null,
  settled_at timestamptz not null default clock_timestamp(),
  replay_until timestamptz not null
);
create index if not exists recovery_settled_credentials_replay_until
  on private.recovery_settled_credentials(replay_until);
create index if not exists recovery_settled_credentials_delegation
  on private.recovery_settled_credentials(delegation_id);
alter table private.recovery_settled_credentials enable row level security;
alter table private.recovery_settled_credentials force row level security;
revoke all on private.recovery_settled_credentials from public, anon, authenticated, service_role;

create function private.patch_function_1231720(p_function regprocedure, p_find text[], p_replace text[])
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  if pg_catalog.strpos(d, '20261231720000') > 0 then return; end if;
  for i in 1 .. pg_catalog.array_length(p_find, 1) loop
    n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find[i], ''))) / pg_catalog.length(p_find[i]);
    if n <> 1 then
      raise exception 'PATCH_1231720_ANCHOR % #% found % times', p_function, i, n;
    end if;
    d := pg_catalog.replace(d, p_find[i], p_replace[i]);
  end loop;
  if pg_catalog.strpos(d, '20261231720000') = 0 then raise exception 'PATCH_1231720_MARKER %', p_function; end if;
  execute d;
end $$;

-- 1. The core: a settled credential answers its settle again ----------------------------------------
select private.patch_function_1231720(
  'private.service_team_recovery_core(text,bytea,jsonb)'::regprocedure,
  array[
$find$ resolved uuid; response jsonb; current_epoch bigint; actor uuid; team uuid; installation uuid;
$find$,
$find$  select * into credential from private.team_recovery_credentials where hash=p_hash;
  select * into delegation from private.team_recovery_delegations where id=credential.delegation_id for update;
$find$,
$find$  elsif p_action='settle' then
   update private.team_recovery_credentials set expires_at=clock_timestamp() where hash=p_hash;
  end if;
$find$],
  array[
$repl$ resolved uuid; response jsonb; current_epoch bigint; actor uuid; team uuid; installation uuid;
 settled_replay boolean:=false;
$repl$,
$repl$  select * into credential from private.team_recovery_credentials where hash=p_hash;
  -- settle_replay (20261231720000): a settle whose reply was lost is asked again with the
  -- credential it closed. Only authorize_execute and settle, only while the operation is finished;
  -- every check below applies to the record as to a live credential.
  if p_action in ('authorize_execute','settle') and (credential.hash is null or credential.expires_at<=clock_timestamp()) then
   select s.hash,s.delegation_id,s.version,'execute'::text,s.replay_until,s.operation_id,s.job_id,s.epoch into credential
    from private.recovery_settled_credentials s join public.team_operations o on o.id=s.operation_id
    where s.hash=p_hash and s.replay_until>clock_timestamp() and o.state in ('succeeded','failed','canceled');
   settled_replay:=credential.hash is not null;
  end if;
  select * into delegation from private.team_recovery_delegations where id=credential.delegation_id for update;
$repl$,
$repl$  elsif p_action='settle' and not settled_replay then
   update private.team_recovery_credentials set expires_at=clock_timestamp() where hash=p_hash;
   -- settle_replay (20261231720000): the same settle may be asked again for 30 minutes; a repeat
   -- changes nothing (it does not reach this branch).
   insert into private.recovery_settled_credentials(hash,delegation_id,version,operation_id,job_id,epoch,replay_until)
    values(p_hash,credential.delegation_id,credential.version,credential.operation_id,credential.job_id,credential.epoch,
      clock_timestamp()+interval '30 minutes')
    on conflict(hash) do nothing;
   delete from private.recovery_settled_credentials where hash in (
    select hash from private.recovery_settled_credentials where replay_until<clock_timestamp()
     order by replay_until limit 100 for update skip locked);
  end if;
$repl$]);

-- 2. A settled credential starts nothing: checkpoint refuses it as before ---------------------------
select private.patch_function_1231720(
  'public.service_begin_team_recovery_execution(bytea,jsonb)'::regprocedure,
  array[
$find$ authority:=private.service_team_recovery_core('authorize_execute',p_hash,p_input);
$find$],
  array[
$repl$ authority:=private.service_team_recovery_core('authorize_execute',p_hash,p_input);
 -- settle_replay (20261231720000): authorized from a settle's replay record, not a live
 -- credential: refused here exactly as the expired credential was before.
 if not exists(select 1 from private.team_recovery_credentials where hash=p_hash and expires_at>clock_timestamp()) then
  raise exception 'AUTH_REQUIRED' using errcode='42501';
 end if;
$repl$]);

drop function private.patch_function_1231720(regprocedure, text[], text[]);

commit;
