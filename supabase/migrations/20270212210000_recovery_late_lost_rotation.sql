-- Production 2026-12-22 (delegation 3afade60, Windows): rotated 22:11:36 UTC, the reply never
-- reached the computer, and it asked again 52 minutes later — the same rotation ID, saved before
-- the first send. Nothing had claimed or probed since that rotation, yet the delegation was
-- revoked, because 20261223270000 forgave a lost reply for 30 minutes only. A computer that
-- slept or was offline for longer lost its background work until somebody opened the space.
--
-- The 30 minutes go. What tells a lost reply from a stolen handle stays, and is not about time:
--  * the same rotation ID (kept with the handle; another ID still revokes the family);
--  * no claim and no probe since that rotation (credentials in use still revoke the family).
-- The delegation's own end (30 days), its revocation and the actor's rights are checked before
-- this branch, as before. The handle it is asked with is worth no more than the current handle
-- the computer held before that rotation, which rotates whatever its age.
do $patch$
declare d text;
 needle text:=$find$   if not (delegation.rotation_id=(p_input->>'rotationId')::uuid
     and delegation.last_rotation_at>clock_timestamp()-interval '30 minutes'
$find$;
begin
 select pg_get_functiondef('private.service_team_recovery_core(text,bytea,jsonb)'::regprocedure) into d;
 if strpos(d,'late_lost_rotation')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then raise exception 'RECOVERY_LATE_LOST_ROTATION_SEAM_CHANGED';end if;
 d:=replace(d,needle,$add$   -- late_lost_rotation: however late, for a computer may sleep for days before it asks again.
   if not (delegation.rotation_id=(p_input->>'rotationId')::uuid
$add$);
 execute d;
end $patch$;
