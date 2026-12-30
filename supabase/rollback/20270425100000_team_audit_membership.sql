-- Takes 20270425100000 back. It opens the history of every space to any signed-in person who knows the
-- space's id: use it only if the check itself turns out to refuse an owner or an admin.
--   psql -v ON_ERROR_STOP=1 -f supabase/rollback/20270425100000_team_audit_membership.sql
begin;
set local lock_timeout = '1900ms';

do $membership$
declare
  f constant regprocedure := 'public.list_team_audit_events(uuid,integer,timestamptz)';
  old_guard constant text := 'if caller_role not in (''owner'', ''admin'') then';
  new_guard constant text := 'if caller_role is null or caller_role not in (''owner'', ''admin'') then';
  body text := pg_get_functiondef(f);
begin
  if (length(body) - length(replace(body, new_guard, ''))) <> length(new_guard) then
    raise exception 'TEAM_AUDIT_MEMBERSHIP_PATCH_MISSING in %', f;
  end if;
  execute replace(body, new_guard, old_guard);
end
$membership$;

commit;
