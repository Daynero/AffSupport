-- The history of a space is for its owner and admins. `private.team_role` answers null for a person who is
-- not in the space, and `null not in (…)` is null, so the refusal in public.list_team_audit_events was
-- never reached by a stranger or by somebody who had been removed. The role is now asked for by name.
--
-- Only that condition changes: the rest of the live body, the grants and the comment stay as they are.
-- Forward-only: no row is changed. Reverse: supabase/rollback/20270425100000_team_audit_membership.sql.

set local lock_timeout = '250ms';

do $membership$
declare
  f constant regprocedure := 'public.list_team_audit_events(uuid,integer,timestamptz)';
  old_guard constant text := 'if caller_role not in (''owner'', ''admin'') then';
  new_guard constant text := 'if caller_role is null or caller_role not in (''owner'', ''admin'') then';
  body text := pg_get_functiondef(f);
begin
  if (length(body) - length(replace(body, old_guard, ''))) <> length(old_guard) then
    raise exception 'TEAM_AUDIT_MEMBERSHIP_PATCH_MISSING in %', f;
  end if;
  execute replace(body, old_guard, new_guard);
end
$membership$;
