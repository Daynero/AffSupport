-- Production 2026-12-02..03: «Фонова робота очікує. Увійдіть ще раз, щоб продовжити.» on every
-- page of nine people, 300+ failed automatic setups a day (background_setup_delegate,
-- AUTH_REQUIRED), and catalogs refusing «Оновити зараз» with AGENT_REQUIRED.
--
-- Each of those computers holds a live delegation it can no longer use: its rotation at
-- 2026-12-02 01:03 / 09:15 / 10:03 was carried out on the server while the reply never reached
-- the desktop, so the handle the desktop keeps matches nothing (its probes and rotations are
-- refused and leave no trace on the row; last_rotation_at is the last thing that happened).
-- The desktop then asks the page to set the space up again. A 1.8.0 desktop names the refused
-- delegation (renewalDelegationId, 20261225100000), and that renewal is allowed. A 1.7.2 or
-- older desktop names it only when the handle EXPIRED, never when it was REFUSED — and every
-- other live delegation of this computer refuses automatic setup (AUTH_REQUIRED) until it
-- expires, up to 30 days. Nothing on the desktop or the page clears that; signing out does
-- (it revokes the delegation), which is why the message «Увійдіть ще раз» sometimes "worked".
--
-- A delegation is in the way of automatic setup only while something still uses it. A desktop
-- that holds a working handle rotates it every four minutes (its claim credential lives five)
-- and claims every thirty seconds; one that is blocked probes. A live delegation of THIS
-- computer, person and space on which nothing at all — creation, rotation, claim or probe — has
-- happened for fifteen minutes (three credential lives), while this same computer asks to be
-- set up with its own fresh ticket, is one no process can use any more: the setup replaces it,
-- exactly as a named renewal does (the delegate path revokes the old delegation).
--
-- Deliberately narrow:
--  * only automatic setup (`automatic: true`), only the same actor, space and installation —
--    the ticket comes from that installation's own desktop;
--  * a delegation active in the last fifteen minutes still refuses it, so a setup racing in
--    another tab, or an older process of this computer that is still working, keeps its
--    delegation exactly as before;
--  * explicit setup and every other action are unchanged.
do $patch$
declare d text;
 needle text:=$find$     and (not p_input ? 'renewalDelegationId' or d.id<>(p_input->>'renewalDelegationId')::uuid)
  ) then raise exception 'AUTH_REQUIRED' using errcode='42501'; end if;$find$;
begin
 select pg_get_functiondef('public.service_team_recovery(text,bytea,jsonb)'::regprocedure) into d;
 if strpos(d,'silent_delegation')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then
  raise exception 'RECOVERY_SILENT_DELEGATION_SEAM_CHANGED';
 end if;
 d:=replace(d,needle,$replace$     and (not p_input ? 'renewalDelegationId' or d.id<>(p_input->>'renewalDelegationId')::uuid)
     -- silent_delegation: nothing has used it for fifteen minutes; this computer asks anew.
     and greatest(d.created_at,d.last_rotation_at,d.last_claim_at,d.last_probe_at)
      >clock_timestamp()-interval '15 minutes'
  ) then raise exception 'AUTH_REQUIRED' using errcode='42501'; end if;$replace$);
 execute d;
end $patch$;
