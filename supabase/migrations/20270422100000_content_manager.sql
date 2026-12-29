-- The content manager (owner, 2026-12-29): a person of the team who keeps its materials and its shared
-- inserts, and has nothing to do with accounts and launches.
--
-- * The role is an editor with a duty. The sites that are out (1.8.5, 1.8.8) take four roles and refuse
--   the whole list of people for one word they do not know, so `base_role` stays 'editor', what they are
--   answered does not change, and the duty is asked for apart (`space_duties`).
-- * «Edit» is one flag for tasks, launches and accounts alike, so what the duty takes away is refused by
--   triggers, whoever's screen asks. Tasks stay: that is where a designer gets the work.
-- * What another trigger or a cascade writes is not refused: a file a content manager may delete can
--   stand in a launch. Nor is a worker, who has no `auth.uid()`.
--
-- Forward-only: existing rows are not changed. Reverse step in ROLLBACK.md.

set local lock_timeout = '250ms';

-- Every table this file locks, all at once or none, and never waited for (as 20270331100000).
do $locks$
begin
  for attempt in 1..200 loop
    begin
      lock table public.team_invitations, public.team_members in access exclusive mode nowait;
      lock table public.team_accounts, public.team_account_agents, public.team_launches,
        public.team_launch_generations, public.team_launch_buyers, public.team_launch_offers,
        public.team_launch_defaults, public.team_launch_offer_defaults
        in share row exclusive mode nowait;
      return;
    exception when lock_not_available then
      perform pg_sleep(0.05);
    end;
  end loop;
  raise lock_not_available using message = 'canceling statement due to lock timeout';
end
$locks$;
set local transaction_timeout = '2s';

-- 1. The duty -------------------------------------------------------------------------------------

alter table public.team_members add column duty text;
alter table public.team_invitations add column duty text;
-- Every row is null, so the check has nothing to read; it is not left unproven.
alter table public.team_members add constraint team_members_duty_check
  check (duty is null or (duty = 'content' and base_role = 'editor')) not valid;
alter table public.team_invitations add constraint team_invitations_duty_check
  check (duty is null or (duty = 'content' and initial_role = 'editor')) not valid;

create index team_members_duty_idx on public.team_members (team_id, user_id)
  where status = 'active' and duty is not null;

-- The role or the place is changed from an older site too: the duty goes with the role it is on. And
-- people are never in the hands of a content manager, whatever flags were sent.
create function private.member_duty_kept() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.base_role <> 'editor' or new.status <> 'active' then
    new.duty := null;
  else
    new.permission_overrides := new.permission_overrides - 'manage_members';
  end if;
  return new;
end;
$$;
create trigger team_members_duty before update on public.team_members
  for each row when (new.duty is not null) execute function private.member_duty_kept();

create function private.is_content_manager(p_team uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.team_members as m
    where m.team_id = p_team and m.user_id = p_user and m.status = 'active' and m.duty is not null);
$$;

-- What a content manager has over an editor: deleting, without which a library is not kept in order.
-- Only from somebody who has it to give; the owner can take it back like any other flag.
create function private.content_overrides(p_team uuid, p_actor uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case
    when private.member_authority_covers(p_team, p_actor, 'editor', '{"delete": true}'::jsonb)
      then '{"delete": true}'::jsonb
    else '{}'::jsonb end;
$$;

-- 2. Giving it ------------------------------------------------------------------------------------

-- `create_invitation` for a content manager. The checks, the seat and the letter are its own.
create function public.create_content_invitation(p_team uuid, p_email text, p_token_hash bytea)
returns table (
  id uuid, team_name text, inviter_name text, target_email text, target_user_id uuid, initial_role text,
  state text, delivery_state text, delivery_error_code text, expires_at timestamptz
)
language plpgsql security definer set search_path = '' as $$
declare
  made record;
begin
  select * into made from public.create_invitation(p_team, p_email, 'editor', p_token_hash);
  update public.team_invitations as i set duty = 'content' where i.id = made.id;
  return query select made.id, made.team_name, made.inviter_name, made.target_email,
    made.target_user_id, made.initial_role, made.state, made.delivery_state,
    made.delivery_error_code, made.expires_at;
end;
$$;

-- `accept_invitation` writes the member and then says the invitation is accepted: the duty follows it.
create function private.invitation_duty_given() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.team_members as m
     set duty = new.duty,
         permission_overrides = m.permission_overrides
           || private.content_overrides(new.team_id, new.inviter_id)
   where m.team_id = new.team_id and m.user_id = auth.uid()
     and m.status = 'active' and m.base_role = 'editor';
  return null;
end;
$$;
create trigger team_invitations_duty_given after update of state on public.team_invitations
  for each row when (new.duty is not null and new.state = 'accepted' and old.state = 'pending')
  execute function private.invitation_duty_given();

-- Somebody who is in already. Who may, and over whom, is what `update_membership` says.
create function public.set_member_duty(p_team uuid, p_member uuid, p_duty text) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null or not private.can(p_team, 'manage_members', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_duty is not null and p_duty <> 'content' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if p_duty is null then
    if p_member = auth.uid() then
      raise exception 'PERMISSION_DENIED' using errcode = '42501';
    end if;
    update public.team_members as m set duty = null, updated_at = clock_timestamp()
    where m.team_id = p_team and m.user_id = p_member and m.status = 'active' and m.duty is not null;
    return;
  end if;
  perform public.update_membership(
    p_team, p_member, 'editor', private.content_overrides(p_team, auth.uid()));
  update public.team_members as m set duty = p_duty, updated_at = clock_timestamp()
  where m.team_id = p_team and m.user_id = p_member and m.status = 'active';
end;
$$;

-- Somebody who is added at once, without a letter: in and with the duty, or not in at all.
create function public.service_direct_add_content_manager(p_actor uuid, p_team uuid, p_email text)
returns table (
  membership_id uuid, user_id uuid, display_name text, email text, role text, base_role text,
  permission_overrides jsonb, effective_permissions jsonb, joined_at timestamptz
)
language plpgsql volatile security definer set search_path = '' as $$
declare
  added record;
begin
  select * into strict added
    from public.service_direct_add_registered_member(p_actor, p_team, p_email, 'editor');
  update public.team_members as m
     set duty = 'content',
         permission_overrides = m.permission_overrides || private.content_overrides(p_team, p_actor)
   where m.id = added.membership_id
  returning m.permission_overrides into strict added.permission_overrides;
  return query select added.membership_id, added.user_id, added.display_name, added.email, added.role,
    added.base_role, added.permission_overrides, private.effective_permissions(p_team, added.user_id),
    added.joined_at;
end;
$$;

-- Whose duty is what, for the sites that know of it.
create function public.space_duties(p_team uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'mine', (
      select m.duty from public.team_members m
      where m.team_id = p_team and m.user_id = auth.uid() and m.status = 'active'),
    'members', (
      select coalesce(jsonb_agg(m.user_id order by m.user_id), '[]'::jsonb) from public.team_members m
      where m.team_id = p_team and m.status = 'active' and m.duty = 'content'),
    'invitations', case when private.can(p_team, 'manage_members', auth.uid()) then (
      select coalesce(jsonb_agg(i.id order by i.id), '[]'::jsonb) from public.team_invitations i
      where i.team_id = p_team and i.state = 'pending' and i.duty = 'content')
      else '[]'::jsonb end);
end;
$$;

-- Where the person asking is a content manager, or is asked to be one: spaces and invitations by their id.
-- Their own lists say 'editor', in the words the older sites read.
create function public.my_duties() returns uuid[]
language sql stable security definer set search_path = '' as $$
  select array(
    select m.team_id from public.team_members as m
     where m.user_id = auth.uid() and m.status = 'active' and m.duty is not null
    union all
    select i.id from public.team_invitations as i
     where i.state = 'pending' and i.duty is not null
       and i.target_email = private.team_confirmed_email(auth.uid()));
$$;

-- 3. What it does not reach -----------------------------------------------------------------------

create function private.guard_content_manager() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_team uuid := case when tg_op = 'DELETE' then old.team_id else new.team_id end;
begin
  -- Deeper than this trigger alone, it is a cascade or another trigger that writes.
  if pg_trigger_depth() = 1 and auth.uid() is not null
     and private.is_content_manager(v_team, auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

-- What the assistant writes for a person comes through a worker: a launch says who made it.
create function private.guard_content_manager_launch() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if private.is_content_manager(new.team_id, new.created_by) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  return new;
end;
$$;

do $guards$
declare t text;
begin
  foreach t in array array['team_accounts', 'team_account_agents', 'team_launches', 'team_launch_buyers',
    'team_launch_offers', 'team_launch_defaults', 'team_launch_offer_defaults'] loop
    execute format('create trigger content_manager_guard before insert or update or delete on public.%I
      for each row execute function private.guard_content_manager()', t);
  end loop;
end
$guards$;
-- A generation is moved on by whatever a file of it waits for, so only starting one is refused.
create trigger content_manager_guard before insert on public.team_launch_generations
  for each row execute function private.guard_content_manager();
create trigger content_manager_maker before insert on public.team_launches
  for each row execute function private.guard_content_manager_launch();

-- The keys of the accounts. A list is empty, so an older site still opens its page.
create or replace function pg_temp.edit(p_function regprocedure, p_old text, p_new text) returns void
language plpgsql as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  if (length(body) - length(replace(body, p_old, ''))) <> length(p_old) then
    raise exception 'CONTENT_MANAGER_PATCH_MISSING: % in %', left(p_old, 80), p_function;
  end if;
  execute replace(body, p_old, p_new);
end;
$$;
select pg_temp.edit('public.get_team_account_two_factor_code(uuid,uuid)'::regprocedure,
  $a$not private.can(p_team, 'view', auth.uid()) then$a$,
  $b$not private.can(p_team, 'view', auth.uid())
     or private.is_content_manager(p_team, auth.uid()) then$b$);
select pg_temp.edit('public.get_team_account_two_factor_seed(uuid,uuid)'::regprocedure,
  $a$not private.can(p_team, 'edit', auth.uid()) then$a$,
  $b$not private.can(p_team, 'edit', auth.uid())
     or private.is_content_manager(p_team, auth.uid()) then$b$);
select pg_temp.edit('public.list_team_account_two_factor_seeds(uuid)'::regprocedure,
  $a$if not private.can(p_team, 'edit', auth.uid()) then$a$,
  $b$if not private.can(p_team, 'edit', auth.uid())
     or private.is_content_manager(p_team, auth.uid()) then$b$);

-- 4. Who may call ---------------------------------------------------------------------------------

do $grants$
declare f text;
begin
  foreach f in array array['member_duty_kept()', 'is_content_manager(uuid,uuid)',
    'content_overrides(uuid,uuid)', 'invitation_duty_given()', 'guard_content_manager()',
    'guard_content_manager_launch()'] loop
    execute 'revoke all on function private.' || f || ' from public, anon, authenticated, service_role';
  end loop;
  foreach f in array array['create_content_invitation(uuid,text,bytea)',
    'set_member_duty(uuid,uuid,text)', 'space_duties(uuid)', 'my_duties()'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated, service_role';
    execute 'grant execute on function public.' || f || ' to authenticated';
  end loop;
  revoke all on function public.service_direct_add_content_manager(uuid, uuid, text)
    from public, anon, authenticated, service_role;
  grant execute on function public.service_direct_add_content_manager(uuid, uuid, text) to service_role;
end
$grants$;
