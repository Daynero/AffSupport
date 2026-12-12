-- A recovery claim that was cut half-way holds its space's background work for five minutes
-- instead of fifteen.
--
-- Seen on the beta, 2026-12-03: the API gateway was cut for a minute while team-recovery was
-- handing a job out. The claim's 'pending' receipt stayed; every later claim of that delegation
-- answered {pending:true}; the agent parked the space as checkpoint_unavailable and came back
-- after 1, 2, 3, 5, 9 and 17 minutes. Only the last of those got through: the receipt is dropped
-- once it is fifteen minutes old (20261207197000). The space stood for seventeen minutes.
--
-- Why five is exactly as safe as fifteen. A pending receipt can only be confirmed by
-- register_claim, and every call of this function first requires the claim credential it is
-- made with to be unexpired. That credential is issued by the rotate that precedes the claim
-- and lives five minutes; nothing extends it (only an execute credential is extended, by a
-- heartbeat). So no confirmation can arrive later than five minutes after the receipt was
-- created — the database itself refuses it (AUTH_REQUIRED), whatever the Edge invocation's
-- lifetime. Dropping the receipt at five minutes removes nothing that could still be confirmed.
-- A late register_claim for a dropped receipt already answers NOT_FOUND (20261207197000).
--
-- The other reason 20261207197000 gave for fifteen — a job the lost claim leased is free again
-- by then — is not a condition of safety: a job still leased to the lost claim is passed over
-- by the next claim, which takes other work or none; its lease ends on its own schedule.
--
-- Why not lower: below the credential's life a slow but living invocation could still confirm,
-- and the agent's replay (the same request id, answered from the confirmed receipt) would be cut.
--
-- The two numbers are one fact. This migration refuses to apply if the claim credential's life
-- in the function is not five minutes, and tests/recovery-stale-pending-claim-sql.test.ts fails
-- if they ever part.
--
-- Additive: one interval in one function, patched in place at its seam.
begin;
do $pending$
declare d text;
 life text := $find$'claim',clock_timestamp()+interval '5 minutes'$find$;
 note text := $find$-- team_recovery_abandoned_pending: a lost claim cannot be confirmed after 15 minutes.$find$;
 needle text := $find$delete from private.team_recovery_claim_receipts where delegation_id=delegation.id and state='pending' and created_at<clock_timestamp()-interval '15 minutes';$find$;
begin
 select pg_get_functiondef('private.service_team_recovery_core(text,bytea,jsonb)'::regprocedure) into d;
 if strpos(d,'pending_claim_credential_life')>0 then return;end if;
 if (length(d)-length(replace(d,life,'')))/length(life)<>1 then raise exception 'RECOVERY_CLAIM_CREDENTIAL_LIFE_CHANGED';end if;
 if (length(d)-length(replace(d,note,'')))/length(note)<>1
   or (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then raise exception 'RECOVERY_PENDING_CLAIM_SEAM_CHANGED';end if;
 d:=replace(d,note,$add$-- team_recovery_abandoned_pending, pending_claim_credential_life: a lost claim cannot be
  -- confirmed once its claim credential has expired — five minutes after the rotate before it.$add$);
 d:=replace(d,needle,$add$delete from private.team_recovery_claim_receipts where delegation_id=delegation.id and state='pending' and created_at<clock_timestamp()-interval '5 minutes';$add$);
 execute d;
end $pending$;
commit;
