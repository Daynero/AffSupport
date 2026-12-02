-- Production 2026-11-26..12-03: 39 background-work delegations were withdrawn from 19 people,
-- in bursts within one second for different people (2026-12-02 11:30:53 x3, 13:17:53 x2,
-- 22:01:21 x2), every one 60 to 255 seconds after its last rotation. Others were not withdrawn
-- and stopped just the same: their handle was replaced by one no computer ever received.
--
-- What happens: a rotation request stays on its way to the database for a minute (the edge
-- logs show sibling requests taking 69 s). The computer waits ten seconds, asks again, and
-- that second request rotates normally. The first one is carried out afterwards — past the
-- 60 s in which a repeat is answered from the cached reply — and presents the previous handle
-- with the same rotation ID. If the computer has claimed since, it is taken for a stolen
-- handle and the delegation is revoked; if it has not, it "rotates again from the handle
-- still held" and the handle the computer actually holds stops existing.
--
-- A rotation carried out long after the server received it has nobody waiting for its answer.
-- The edge function now says when a request arrived (`receivedAt`, its own clock, never the
-- body's); a previous-handle rotation older than 20 seconds is refused before it revokes or
-- re-rotates anything. A computer that really lost a reply asks again with a fresh request,
-- and that one is handled exactly as before.
--
-- Deliberately narrow:
--  * no stamp (the edge function not deployed yet, or any other caller) — nothing changes;
--  * a rotation presenting the current handle — nothing changes, whatever its age: only the
--    two branches that destroy a working delegation are guarded;
--  * a stamp that is not a timestamp (or is shaped like one and names no real moment), lies
--    in the future, or is older than ten minutes says the two clocks disagree, not that a
--    request waited — it is ignored, and can never fail the request by itself.
do $patch$
declare d text;
 needle text:=$find$   end if;
   -- The same rotation, retried after its reply was lost and its cached reply expired: the
$find$;
begin
 select pg_get_functiondef('private.service_team_recovery_core(text,bytea,jsonb)'::regprocedure) into d;
 if strpos(d,'abandoned_rotation')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then raise exception 'RECOVERY_ABANDONED_ROTATION_SEAM_CHANGED';end if;
 d:=replace(d,needle,$add$   end if;
   -- abandoned_rotation: carried out long after the server received it, so the computer
   -- that sent it has stopped waiting (it asks again after ten seconds). Refused before it
   -- can revoke or replace what that computer now holds; nothing is changed.
   declare abandoned boolean:=false;
   begin
    begin
     abandoned:=coalesce((p_input->>'receivedAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?Z$'
       and (p_input->>'receivedAt')::timestamptz<clock_timestamp()-interval '20 seconds'
       and (p_input->>'receivedAt')::timestamptz>clock_timestamp()-interval '10 minutes',false);
    exception when data_exception then
     -- Shaped like a timestamp and not one (30 February, hour 25): a stamp that cannot be
     -- read is ignored like any other, never an error of its own.
     abandoned:=false;
    end;
    -- The same text the function's other rate limits raise; the edge function maps by it.
    if abandoned then raise exception 'RATE_LIMITED';end if;
   end;
   -- The same rotation, retried after its reply was lost and its cached reply expired: the
$add$);
 execute d;
end $patch$;
