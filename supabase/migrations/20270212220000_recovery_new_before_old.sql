-- «The new permission first, then the old one is withdrawn» (rule R4 of the recovery core).
--
-- `delegate` withdrew every live delegation of the person, space and computer before the computer
-- had redeemed its ticket. A setup cut between the two (page closed, network lost, computer asleep)
-- left the person with no permission at all, and their background work stopped.
--
-- The withdrawal moves to `redeem`, in one transaction with the insert of the new delegation: it
-- precedes the insert only because `recovery_one_installation` allows one live row, and a failure
-- of the insert rolls both back. `delegate` still drops the unfinished enrollments of this
-- computer; a redeemed one is kept for its two minutes, so a lost `confirm` reply can be asked again
-- while its delegation is live.
--
-- A person's own revoke must still end everything: between `delegate` and `redeem` there is now a
-- live delegation to revoke and a pending ticket beside it, so `revoke_team_recovery` drops the
-- ticket too (retiring an installation already does). Both functions are patched in place; a body
-- that moved stops the migration. Applying twice changes nothing.
-- Rollback: ROLLBACK-20270212220000.sql.
begin;

do $patch$
declare d text;
 delegate_seam text:=$find$  update private.team_recovery_delegations set revoked_at=clock_timestamp(),version=version+1
   where team_id=team and actor_id=actor and installation_id=installation and revoked_at is null;
  delete from private.team_recovery_enrollments where team_id=team and actor_id=actor and installation_id=installation;
$find$;
 redeem_seam text:=$find$  update private.team_recovery_enrollments set consumed_at=clock_timestamp() where id=challenge.id;
$find$;
begin
 select pg_get_functiondef('private.service_team_recovery_core(text,bytea,jsonb)'::regprocedure) into d;
 if strpos(d,'new_before_old')>0 then return;end if;
 if (length(d)-length(replace(d,delegate_seam,'')))/length(delegate_seam)<>1
  or (length(d)-length(replace(d,redeem_seam,'')))/length(redeem_seam)<>1
 then raise exception 'RECOVERY_NEW_BEFORE_OLD_SEAM_CHANGED';end if;
 d:=replace(d,delegate_seam,$add$  -- new_before_old: the live delegation works on until the new ticket is redeemed.
  delete from private.team_recovery_enrollments
   where team_id=team and actor_id=actor and installation_id=installation and consumed_at is null;
$add$);
 d:=replace(d,redeem_seam,redeem_seam||$add$  -- new_before_old: withdrawn only together with the insert below.
  update private.team_recovery_delegations set revoked_at=clock_timestamp(),version=version+1
   where team_id=challenge.team_id and actor_id=challenge.actor_id
    and installation_id=challenge.installation_id and revoked_at is null;
$add$);
 execute d;
end $patch$;

do $patch$
declare d text;
 needle text:=$find$ for delegation in
  select id from private.team_recovery_delegations
$find$;
begin
 select pg_get_functiondef('public.revoke_team_recovery(uuid,uuid)'::regprocedure) into d;
 if strpos(d,'revoke_drops_pending_ticket')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1
 then raise exception 'RECOVERY_REVOKE_TICKET_SEAM_CHANGED';end if;
 d:=replace(d,needle,$add$ -- revoke_drops_pending_ticket: under the setup lock, so a redeem in flight cannot follow.
 if p_installation is not null then
  perform private.lock_team_recovery_installation(auth.uid(),p_installation);
  delete from private.team_recovery_enrollments
   where team_id=p_team and actor_id=auth.uid() and installation_id=p_installation and consumed_at is null;
 end if;
$add$||needle);
 execute d;
end $patch$;

commit;
