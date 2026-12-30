-- Takes 20270422100000 back. Whoever is a content manager becomes a viewer, and so does an invitation
-- that waits: without the guards an editor would reach accounts and launches they were never given.
-- 20270427100000, 20270422110000 and 20270422105000 go back first.
--   psql -v ON_ERROR_STOP=1 -f supabase/rollback/20270422100000_content_manager.sql
begin;
set local lock_timeout = '1900ms';

update public.team_members set base_role = 'viewer', permission_overrides = '{}'::jsonb, duty = null
where duty is not null;
update public.team_invitations set duty = null, initial_role = 'viewer'
where duty is not null and state = 'pending';
-- A table with a check still to be made is not altered.
set constraints all immediate;

do $guards$
declare g record;
begin
  for g in select c.relname, t.tgname from pg_trigger t join pg_class c on c.oid = t.tgrelid
    where t.tgname in ('content_manager_guard', 'content_manager_maker') loop
    execute format('drop trigger %I on public.%I', g.tgname, g.relname);
  end loop;
end
$guards$;
drop trigger team_members_duty on public.team_members;
drop trigger team_invitations_duty_given on public.team_invitations;

do $keys$
declare
  f regprocedure;
  body text;
begin
  foreach f in array array['public.get_team_account_two_factor_code(uuid,uuid)',
    'public.get_team_account_two_factor_seed(uuid,uuid)',
    'public.list_team_account_two_factor_seeds(uuid)']::regprocedure[] loop
    body := regexp_replace(pg_get_functiondef(f),
      '\s+or private\.is_content_manager\(p_team, auth\.uid\(\)\)', '');
    if body like '%is_content_manager%' then
      raise exception 'CONTENT_MANAGER_KEY_LEFT: %', f;
    end if;
    execute body;
  end loop;
end
$keys$;

drop function public.my_duties(), public.space_duties(uuid), public.set_member_duty(uuid, uuid, text),
  public.create_content_invitation(uuid, text, bytea),
  public.service_direct_add_content_manager(uuid, uuid, text), private.invitation_duty_given(),
  private.member_duty_kept(), private.guard_content_manager(), private.guard_content_manager_launch(),
  private.content_overrides(uuid, uuid), private.is_content_manager(uuid, uuid);
-- A body that still asks for the role would fail for everybody from here on: 20270427100000 goes back first.
do $left$
declare f regprocedure;
begin
  select p.oid into f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private') and p.prosrc like '%is_content_manager%' limit 1;
  if f is not null then
    raise exception 'CONTENT_MANAGER_CHECK_LEFT: %', f;
  end if;
end
$left$;
drop index public.team_members_duty_idx;
alter table public.team_members drop column duty;
alter table public.team_invitations drop column duty;
commit;
