-- «Налаштувати заново» / «вимкнути фонову роботу» closes the delegation's open work at once.
--
-- Prod 2026-12-21: a member's background work was revoked at 15:30:34 UTC
-- (`public.revoke_team_recovery`, called by the `team-recovery` edge function). The member's agent 1.8.1 did
-- not answer. Its operation 26bcd190 stayed `running`, and variation 0 of the catalog stood busy
-- until 15:30:42, when the agent's `disconnect` reached `private.retire_team_recovery_delegation`
-- and canceled it. Had the agent never said `disconnect`, the run would have stayed open until its
-- lease lapsed and a claim or the sweep failed it, spending an attempt. revoke only set `revoked_at` and `version + 1`: the credentials stopped working, the
-- operations they were handed stayed open.
--
-- What changes: revoke retires each delegation it would have revoked through
-- `private.retire_team_recovery_delegation`, the one cleanup path the agent's disconnect and
-- `public.retire_team_recovery_installation` already use. Same rows, same `revoked_at` and
-- `version + 1`, and in the same transaction the delegation's open `process` operations
-- (pending/running, named by its credentials or claim receipts) are canceled the way retire
-- cancels them: state/stage `canceled`, no error code, not retryable, reservation released, transfer
-- grants revoked, `operation.canceled` audited. A delegation already revoked is not touched again,
-- so a second revoke changes nothing. Same signature, same grants, same answer (`true`).
--
-- If the operations stay locked for 2 s the delegation is still revoked, the old way, and the
-- runs close as they did before.
--
-- Replaces the whole function; refuses to apply if its body moved from 20261206100000. Applying
-- twice changes nothing. Rollback: ROLLBACK.md.
begin;

do $seam$
declare d text;
begin
 if to_regprocedure('private.retire_team_recovery_delegation(uuid)') is null then
  raise exception 'RETIRE_TEAM_RECOVERY_DELEGATION_MISSING';
 end if;
 select pg_get_functiondef('public.revoke_team_recovery(uuid,uuid)'::regprocedure) into d;
 if strpos(d, 'recovery_revoke_closes_operations') = 0
  and strpos(d, 'update private.team_recovery_delegations set revoked_at=clock_timestamp(),version=version+1
  where team_id=p_team and installation_id=p_installation and actor_id=auth.uid() and revoked_at is null;') = 0 then
  raise exception 'REVOKE_TEAM_RECOVERY_SEAM_CHANGED';
 end if;
end $seam$;

create or replace function public.revoke_team_recovery(p_team uuid,p_installation uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare delegation record;
begin
 if auth.uid() is null then raise exception 'PERMISSION_DENIED' using errcode='42501'; end if;
 -- recovery_revoke_closes_operations: the canonical retirement, so the delegation's open
 -- operations close now and do not wait for an agent that may never answer.
 for delegation in
  select id from private.team_recovery_delegations
  where team_id=p_team and installation_id=p_installation and actor_id=auth.uid() and revoked_at is null
  order by id for update
 loop
  -- A person's revoke never waits on a busy run nor fails with it (review 21.12): an operation
  -- locked for more than 2 s leaves this delegation revoked the old way, and its runs are closed
  -- by the agent's disconnect or the lease's end, as before this migration.
  perform pg_catalog.set_config('lock_timeout', '2s', true);
  begin
   perform private.retire_team_recovery_delegation(delegation.id);
  exception when lock_not_available then
   update private.team_recovery_delegations set revoked_at=clock_timestamp(),version=version+1
    where id=delegation.id and revoked_at is null;
  end;
 end loop;
 return true;
end $$;
revoke all on function public.revoke_team_recovery(uuid,uuid) from public,anon;
grant execute on function public.revoke_team_recovery(uuid,uuid) to authenticated;

commit;
