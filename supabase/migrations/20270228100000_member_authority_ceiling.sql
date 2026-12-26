-- Who may give whom what in a space.
--
-- Until now "Manage members" was enough for update_membership on ANY row but the owner's, one's own
-- included: an editor given only that permission made themselves an admin, and an admin took back
-- what the owner had switched off. The same permission invited admins and removed them.
--
-- The rule, in one place (private.member_authority_covers):
--   * nobody changes their own rights;
--   * nobody gives a role or a permission they do not hold — by a change, an invitation, sending an
--     invitation again, or adding a registered person directly;
--   * nobody touches a person of a higher role, or withdraws an invitation to one. Within their
--     own role they may lower and remove anybody, also somebody who holds a permission they lack;
--   * the owner may do all of this to anyone, and nobody may do it to the owner.
-- An invitation is worth what its inviter may still give when it is accepted, so one written
-- before this rule, or by someone lowered since, brings nobody in above that person. The ones
-- already dead for that reason are revoked here, once: they would look alive in the list, hold a
-- seat, and refuse a new invitation to the same address.
--
-- Signatures, grants and error codes are unchanged, but for ALREADY_MEMBER of accept_invitation;
-- the bodies are the current ones with the checks added. Reverse steps are in ROLLBACK.md.
begin;
set local lock_timeout = '950ms';

-- May this person act on somebody of that role at all.
create or replace function private.member_role_within(p_team uuid, p_actor uuid, p_role text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  ranks constant jsonb := '{"viewer":1,"editor":2,"admin":3}'::jsonb;
  actor_role text := private.team_role(p_team, p_actor);
begin
  if actor_role is null or ranks ->> p_role is null then return false; end if;
  if actor_role = 'owner' then return true; end if;
  return coalesce(
      (private.effective_permissions(p_team, p_actor) ->> 'manage_members')::boolean, false
    )
    -- The role itself opens things no permission names (history, cleaning up after others).
    and (ranks ->> p_role)::integer <= (ranks ->> actor_role)::integer;
end;
$$;

revoke all on function private.member_role_within(uuid, uuid, text)
from public, anon, authenticated, service_role;

-- May this person give that role with those permissions.
create or replace function private.member_authority_covers(
  p_team uuid,
  p_actor uuid,
  p_role text,
  p_overrides jsonb default '{}'::jsonb
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  held jsonb;
begin
  if not private.member_role_within(p_team, p_actor, p_role) then return false; end if;
  if private.team_role(p_team, p_actor) = 'owner' then return true; end if;
  held := private.effective_permissions(p_team, p_actor);
  return not exists (
    select 1
    from public.team_permissions as flag
    left join public.role_permissions as preset
      on preset.role = p_role and preset.permission = flag.permission
    where coalesce((p_overrides ->> flag.permission)::boolean, preset.allowed, false)
      and not coalesce((held ->> flag.permission)::boolean, false)
  );
end;
$$;

revoke all on function private.member_authority_covers(uuid, uuid, text, jsonb)
from public, anon, authenticated, service_role;

-- Does the change only take away. Taking away needs no more than the role: an admin without
-- "Process" may still lower an editor who has it. To add anything the whole result must be theirs
-- to give, or two people who each lack something would complete each other.
create or replace function private.membership_only_lowers(
  p_team uuid,
  p_member uuid,
  p_role text,
  p_overrides jsonb
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  ranks constant jsonb := '{"viewer":1,"editor":2,"admin":3}'::jsonb;
  held jsonb := private.effective_permissions(p_team, p_member);
  current_role_name text := private.team_role(p_team, p_member);
begin
  if held is null or ranks ->> p_role is null or ranks ->> current_role_name is null then
    return false;
  end if;
  return (ranks ->> p_role)::integer <= (ranks ->> current_role_name)::integer
    and not exists (
      select 1
      from public.team_permissions as flag
      left join public.role_permissions as preset
        on preset.role = p_role and preset.permission = flag.permission
      where coalesce((p_overrides ->> flag.permission)::boolean, preset.allowed, false)
        and not coalesce((held ->> flag.permission)::boolean, false)
    );
end;
$$;

revoke all on function private.membership_only_lowers(uuid, uuid, text, jsonb)
from public, anon, authenticated, service_role;

create or replace function public.update_membership(
  p_team uuid,
  p_member uuid,
  p_base_role text default null,
  p_overrides jsonb default null
)
returns table (
  membership_id uuid,
  user_id uuid,
  display_name text,
  email text,
  role text,
  base_role text,
  permission_overrides jsonb,
  effective_permissions jsonb,
  joined_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  canonical_owner uuid;
  resolved_role text;
  resolved_overrides jsonb;
  current_role_name text;
begin
  if not private.can(p_team, 'manage_members', actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;

  select team.owner_id
    into canonical_owner
  from public.teams as team
  where team.id = p_team and team.status = 'active'
  for update;
  if canonical_owner is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if p_member = canonical_owner or p_member = actor then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;

  select coalesce(p_base_role, member.base_role),
         coalesce(p_overrides, member.permission_overrides),
         member.base_role
    into resolved_role, resolved_overrides, current_role_name
  from public.team_members as member
  where member.team_id = p_team
    and member.user_id = p_member
    and member.status = 'active'
  for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;

  if resolved_role not in ('admin', 'editor', 'viewer')
     or jsonb_typeof(resolved_overrides) <> 'object'
     or exists (
       select 1
       from jsonb_each(resolved_overrides) as override_entry(key, value)
       where jsonb_typeof(override_entry.value) <> 'boolean'
          or not exists (
            select 1
            from public.team_permissions as permission
            where permission.permission = override_entry.key
          )
     ) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- Read after the locks above, so a lowering that was in flight has already landed.
  if not private.member_role_within(p_team, actor, current_role_name)
     or not (
       private.member_authority_covers(p_team, actor, resolved_role, resolved_overrides)
       or private.membership_only_lowers(p_team, p_member, resolved_role, resolved_overrides)
     ) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;

  update public.team_members as member
  set base_role = resolved_role,
      permission_overrides = resolved_overrides,
      updated_at = clock_timestamp()
  where member.team_id = p_team
    and member.user_id = p_member
    and member.status = 'active';

  perform private.record_team_audit(
    p_team,
    actor,
    'membership.updated',
    jsonb_build_object('member_id', p_member, 'role', resolved_role),
    'succeeded',
    null
  );

  return query
  select member.id,
         member.user_id,
         profile.display_name,
         case
           when users.email_confirmed_at is not null then lower(btrim(users.email))
           else null
         end,
         resolved_role,
         member.base_role,
         member.permission_overrides,
         private.effective_permissions(p_team, p_member),
         member.joined_at
  from public.team_members as member
  join public.profiles as profile on profile.id = member.user_id
  join auth.users as users on users.id = member.user_id
  where member.team_id = p_team
    and member.user_id = p_member
    and member.status = 'active';
end;
$$;

create or replace function public.remove_member(p_team uuid, p_member uuid)
returns table (ok boolean, warning_code text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  canonical_owner uuid;
  current_role_name text;
begin
  if not private.can(p_team, 'manage_members', actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;

  select team.owner_id
    into canonical_owner
  from public.teams as team
  where team.id = p_team and team.status = 'active'
  for update;
  if canonical_owner is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if p_member = canonical_owner then
    raise exception 'OWNER_TRANSFER_REQUIRED' using errcode = '42501';
  end if;

  select member.base_role
    into current_role_name
  from public.team_members as member
  where member.team_id = p_team
    and member.user_id = p_member
    and member.status = 'active'
  for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if p_member is distinct from actor
     and not private.member_role_within(p_team, actor, current_role_name) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;

  update public.team_members as member
  set status = 'removed',
      removed_at = clock_timestamp(),
      updated_at = clock_timestamp()
  where member.team_id = p_team
    and member.user_id = p_member
    and member.status = 'active';

  perform private.revoke_team_transfer_grants(p_team, p_member);
  perform private.record_team_audit(
    p_team,
    actor,
    'membership.removed',
    jsonb_build_object(
      'member_id', p_member,
      'warning_code', 'EXTERNAL_DRIVE_ACCESS_REMAINS'
    ),
    'succeeded',
    null
  );

  return query select true, 'EXTERNAL_DRIVE_ACCESS_REMAINS'::text;
end;
$$;

create or replace function public.create_invitation(
  p_team uuid,
  p_email text,
  p_initial_role text,
  p_token_hash bytea
)
returns table (
  id uuid,
  team_name text,
  inviter_name text,
  target_email text,
  target_user_id uuid,
  initial_role text,
  state text,
  delivery_state text,
  delivery_error_code text,
  expires_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  canonical_email extensions.citext := lower(btrim(p_email))::extensions.citext;
  target_id uuid;
  invitation_id uuid;
  expiry timestamptz := clock_timestamp() + interval '14 days';
  resolved_team_name text;
  resolved_inviter_name text;
begin
  if not private.can(p_team, 'manage_members', actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if canonical_email is null
     or canonical_email::text !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
     or char_length(canonical_email::text) > 320
     or p_initial_role not in ('admin', 'editor', 'viewer')
     or octet_length(p_token_hash) <> 32 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;

  perform 1 from public.teams as team
  where team.id = p_team and team.status = 'active'
  for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if not private.member_authority_covers(p_team, actor, p_initial_role) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  perform private.team_expire_invitations(p_team);

  select users.id into target_id
  from auth.users as users
  join public.profiles as profile on profile.id = users.id
  where users.email_confirmed_at is not null
    and profile.account_status = 'active'
    and lower(btrim(users.email)) = canonical_email::text
  limit 1;

  if target_id is not null and exists (
    select 1 from public.team_members as member
    where member.team_id = p_team
      and member.user_id = target_id
      and member.status = 'active'
  ) then
    raise exception 'ALREADY_MEMBER' using errcode = '23505';
  end if;
  if exists (
    select 1 from public.team_invitations as invitation
    where invitation.team_id = p_team
      and invitation.target_email = canonical_email
      and invitation.state = 'pending'
  ) then
    raise exception 'ALREADY_INVITED' using errcode = '23505';
  end if;
  perform private.assert_team_seat_free(p_team, true);

  insert into public.team_invitations (
    team_id, target_email, target_user_id, initial_role, inviter_id,
    accept_token_hash, expires_at
  ) values (
    p_team, canonical_email, target_id, p_initial_role, actor,
    p_token_hash, expiry
  ) returning team_invitations.id into invitation_id;

  select team.name into resolved_team_name
  from public.teams as team where team.id = p_team;
  select coalesce(profile.display_name, 'Wishly member') into resolved_inviter_name
  from public.profiles as profile where profile.id = actor;

  perform private.record_team_audit(
    p_team,
    actor,
    'invitation.created',
    jsonb_build_object('invitation_id', invitation_id, 'role', p_initial_role),
    'succeeded',
    null
  );

  return query
  select invitation_id,
         resolved_team_name,
         resolved_inviter_name,
         canonical_email::text,
         target_id,
         p_initial_role,
         'pending'::text,
         'pending'::text,
         null::text,
         expiry;
end;
$$;

create or replace function public.resend_invitation(
  p_invitation uuid,
  p_token_hash bytea
)
returns table (
  id uuid,
  team_name text,
  inviter_name text,
  target_email text,
  initial_role text,
  state text,
  delivery_state text,
  delivery_error_code text,
  expires_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  invitation_row public.team_invitations%rowtype;
  resolved_team_name text;
  resolved_inviter_name text;
  expiry timestamptz := clock_timestamp() + interval '14 days';
begin
  if octet_length(p_token_hash) <> 32 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- The space first, as in accept_invitation: a lowering in flight has then landed or waits.
  perform 1 from public.teams as team
  where team.id = (
    select invitation.team_id from public.team_invitations as invitation
    where invitation.id = p_invitation
  )
  for update;
  select invitation.* into invitation_row
  from public.team_invitations as invitation
  where invitation.id = p_invitation
  for update;
  if invitation_row.id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if not private.can(invitation_row.team_id, 'manage_members', actor)
     or not private.member_authority_covers(
       invitation_row.team_id, actor, invitation_row.initial_role
     ) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if invitation_row.state <> 'pending' then
    raise exception 'WRONG_STATE' using errcode = '22023';
  end if;
  if invitation_row.expires_at <= now() then
    perform private.assert_team_seat_free(invitation_row.team_id, true, invitation_row.id);
  end if;

  update public.team_invitations
  set accept_token_hash = p_token_hash,
      expires_at = expiry,
      inviter_id = actor,
      delivery_state = 'pending',
      delivery_error_code = null,
      last_sent_at = clock_timestamp()
  where team_invitations.id = invitation_row.id;
  select team.name into resolved_team_name
  from public.teams as team where team.id = invitation_row.team_id;
  select coalesce(profile.display_name, 'Wishly member') into resolved_inviter_name
  from public.profiles as profile where profile.id = actor;
  perform private.record_team_audit(
    invitation_row.team_id, actor, 'invitation.resent',
    jsonb_build_object('invitation_id', invitation_row.id), 'succeeded', null
  );
  return query
  select invitation_row.id,
         resolved_team_name,
         resolved_inviter_name,
         invitation_row.target_email::text,
         invitation_row.initial_role,
         'pending'::text,
         'pending'::text,
         null::text,
         expiry;
end;
$$;

create or replace function public.accept_invitation(
  p_invitation uuid,
  p_plain_token text default null
)
returns table (
  id uuid,
  name text,
  role text,
  permissions jsonb,
  connection_state text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  invitation_row public.team_invitations%rowtype;
  resolved_name text;
  resolved_connection_state text;
begin
  -- The space before the invitation, as a change of rights locks them; the other way round the
  -- two could stop each other.
  perform 1 from public.teams team
  where team.id = (
    select invitation.team_id from public.team_invitations invitation
    where invitation.id = p_invitation
  )
  for update;
  select invitation.* into invitation_row
  from public.team_invitations invitation
  where invitation.id = p_invitation
  for update;
  if invitation_row.id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if not private.team_invitation_identity_matches(invitation_row, actor, p_plain_token) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  -- Before the state: whoever is in already, by this very invitation when its answer was lost,
  -- hears that and not that it has expired. Not 23505: a page reads that one as a taken name.
  if exists (
    select 1
    from public.team_members member
    join public.teams team on team.id = member.team_id and team.status = 'active'
    where member.team_id = invitation_row.team_id
      and member.user_id = actor
      and member.status = 'active'
  ) then
    raise exception 'ALREADY_MEMBER' using errcode = '22023';
  end if;
  if invitation_row.state <> 'pending' or invitation_row.expires_at <= clock_timestamp() then
    if invitation_row.state = 'pending' then
      update public.team_invitations set state = 'expired', responded_at = clock_timestamp()
      where team_invitations.id = invitation_row.id;
    end if;
    raise exception 'EXPIRED' using errcode = '22023';
  end if;

  perform 1 from public.teams team
  where team.id = invitation_row.team_id and team.status = 'active'
  for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if not private.team_workspace_allowed(invitation_row.team_id) then
    if exists (
      select 1 from public.teams team
      where team.id = invitation_row.team_id and team.storage_pilot
    ) and not private.is_storage_r2_pilot_user(actor) then
      raise exception 'R2_PILOT_REQUIRED' using errcode = '42501';
    end if;
    raise exception 'SPACE_BLOCKED' using errcode = '42501';
  end if;
  if not private.member_authority_covers(
    invitation_row.team_id, invitation_row.inviter_id, invitation_row.initial_role
  ) then
    raise exception 'EXPIRED' using errcode='22023';
  end if;
  -- The accepted invitation already held its seat; only members are counted. Admins take none.
  if not exists (select 1 from public.admin_users as admin where admin.user_id = actor) then
    perform private.assert_team_seat_free(invitation_row.team_id, false);
  end if;

  insert into public.team_members (team_id, user_id, base_role)
  values (invitation_row.team_id, actor, invitation_row.initial_role);
  update public.team_invitations
  set state = 'accepted', responded_at = clock_timestamp()
  where team_invitations.id = invitation_row.id;
  perform private.record_team_audit(
    invitation_row.team_id,
    actor,
    'invitation.accepted',
    jsonb_build_object('invitation_id', invitation_row.id, 'role', invitation_row.initial_role),
    'succeeded',
    null
  );

  select team.name into resolved_name
  from public.teams team where team.id = invitation_row.team_id;
  select coalesce(connection.state, 'none') into resolved_connection_state
  from (select 1) singleton
  left join lateral (
    select drive.state
    from public.team_drive_connections drive
    where drive.team_id = invitation_row.team_id and drive.state <> 'detached'
    order by drive.created_at desc limit 1
  ) connection on true;
  return query
  select invitation_row.team_id,
         resolved_name,
         invitation_row.initial_role,
         private.effective_permissions(invitation_row.team_id, actor),
         resolved_connection_state;
end;
$$;

create or replace function public.service_direct_add_registered_member(
  p_actor uuid,
  p_team uuid,
  p_email text,
  p_base_role text
)
returns table (
  membership_id uuid,
  user_id uuid,
  display_name text,
  email text,
  role text,
  base_role text,
  permission_overrides jsonb,
  effective_permissions jsonb,
  joined_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  canonical_email extensions.citext := lower(btrim(p_email))::extensions.citext;
  target_user uuid;
begin
  if p_actor is null
     or p_team is null
     or canonical_email is null
     or char_length(canonical_email::text) not between 3 and 320
     or position('@' in canonical_email::text) <= 1
     or p_base_role not in ('admin', 'editor', 'viewer') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;

  perform 1
  from public.teams as team
  where team.id = p_team
    and team.status = 'active'
  for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;

  if not private.can(p_team, 'manage_members', p_actor)
     or not private.member_authority_covers(p_team, p_actor, p_base_role) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;

  select users.id
    into target_user
  from auth.users as users
  join public.profiles as profile on profile.id = users.id
  where users.email_confirmed_at is not null
    and profile.account_status = 'active'
    and lower(btrim(users.email)) = canonical_email::text
  limit 1;
  if target_user is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;

  if exists (
    select 1
    from public.team_members as member
    where member.team_id = p_team
      and member.user_id = target_user
      and member.status = 'active'
  ) then
    raise exception 'ALREADY_MEMBER' using errcode = '23505';
  end if;

  -- The target's own pending invitations are revoked below, so their seat moves to the member.
  if not exists (select 1 from public.admin_users as admin where admin.user_id = target_user) then
    perform private.assert_team_seat_free(p_team, true, null, canonical_email::text);
  end if;

  insert into public.team_members (team_id, user_id, base_role)
  values (p_team, target_user, p_base_role);

  update public.team_invitations as invitation
  set state = 'revoked',
      responded_at = clock_timestamp(),
      updated_at = clock_timestamp()
  where invitation.team_id = p_team
    and invitation.state = 'pending'
    and (
      invitation.target_user_id = target_user
      or invitation.target_email = canonical_email
    );

  perform private.record_team_audit(
    p_team,
    p_actor,
    'membership.direct_added',
    jsonb_build_object('member_id', target_user, 'role', p_base_role),
    'succeeded',
    null
  );

  return query
  select member.id,
         member.user_id,
         profile.display_name,
         lower(btrim(users.email)),
         member.base_role,
         member.base_role,
         member.permission_overrides,
         private.effective_permissions(p_team, target_user),
         member.joined_at
  from public.team_members as member
  join public.profiles as profile on profile.id = member.user_id
  join auth.users as users on users.id = member.user_id
  where member.team_id = p_team
    and member.user_id = target_user
    and member.status = 'active';
end;
$$;

-- An account without a confirmed address answered NULL here, which "if not" reads as a match.
create or replace function private.team_invitation_identity_matches(
  p_invitation public.team_invitations,
  p_actor uuid,
  p_plain_token text
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    private.team_profile_active(p_actor)
    and (
      p_invitation.target_user_id = p_actor
      or p_invitation.target_email = private.team_confirmed_email(p_actor)
    )
    and (
      p_plain_token is null
      or p_invitation.accept_token_hash = extensions.digest(
        convert_to(p_plain_token, 'UTF8'), 'sha256'
      )
    ),
    false
  );
$$;

create or replace function public.revoke_invitation(p_invitation uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  invitation_team uuid;
  invitation_role text;
begin
  -- The space first here too, or withdrawing and accepting at one moment stop each other.
  perform 1 from public.teams as team
  where team.id = (
    select invitation.team_id from public.team_invitations as invitation
    where invitation.id = p_invitation
  )
  for update;
  select invitation.team_id, invitation.initial_role into invitation_team, invitation_role
  from public.team_invitations as invitation
  where invitation.id = p_invitation
  for update;
  if invitation_team is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if not private.can(invitation_team, 'manage_members', actor)
     or not private.member_role_within(invitation_team, actor, invitation_role) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  update public.team_invitations
  set state = 'revoked',
      responded_at = clock_timestamp(),
      accept_token_hash = extensions.digest(gen_random_uuid()::text, 'sha256')
  where team_invitations.id = p_invitation
    and state = 'pending';
  if not found then raise exception 'WRONG_STATE' using errcode = '22023'; end if;
  perform private.record_team_audit(
    invitation_team, actor, 'invitation.revoked',
    jsonb_build_object('invitation_id', p_invitation), 'succeeded', null
  );
  return true;
end;
$$;

create or replace function public.decline_invitation(
  p_invitation uuid,
  p_plain_token text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  invitation_row public.team_invitations%rowtype;
begin
  -- The space first here too, or declining and accepting in two tabs stop each other.
  perform 1 from public.teams as team
  where team.id = (
    select invitation.team_id from public.team_invitations as invitation
    where invitation.id = p_invitation
  )
  for update;
  select invitation.* into invitation_row
  from public.team_invitations as invitation
  where invitation.id = p_invitation
  for update;
  if invitation_row.id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if not private.team_invitation_identity_matches(invitation_row, actor, p_plain_token) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if invitation_row.state <> 'pending' or invitation_row.expires_at <= clock_timestamp() then
    raise exception 'EXPIRED' using errcode = '22023';
  end if;
  update public.team_invitations
  set state = 'declined', responded_at = clock_timestamp()
  where team_invitations.id = invitation_row.id;
  perform private.record_team_audit(
    invitation_row.team_id,
    actor,
    'invitation.declined',
    jsonb_build_object('invitation_id', invitation_row.id),
    'succeeded',
    null
  );
  return true;
end;
$$;

-- Lowering a person also revokes the invitations they could no longer write.

create or replace function private.revoke_departed_inviter_links() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 update public.team_invitations as invitation set state='revoked',responded_at=clock_timestamp()
 where invitation.team_id=old.team_id and invitation.inviter_id=old.user_id and invitation.state='pending'
   and (tg_op='DELETE'
     or not private.member_authority_covers(old.team_id,old.user_id,invitation.initial_role));
 return null;
end;
$$;

-- So does handing the space over: the former owner's rights end with the space, after their own
-- row was already written, so the trigger above still saw an owner.
create or replace function private.revoke_former_owner_links() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 update public.team_invitations as invitation set state='revoked',responded_at=clock_timestamp()
 where invitation.team_id=new.id and invitation.inviter_id=old.owner_id and invitation.state='pending'
   and not private.member_authority_covers(new.id,old.owner_id,invitation.initial_role);
 return null;
end;
$$;
revoke all on function private.revoke_former_owner_links() from public,anon,authenticated,service_role;
drop trigger if exists revoke_former_owner_links on public.teams;
create trigger revoke_former_owner_links after update of owner_id on public.teams
for each row when (old.owner_id is distinct from new.owner_id)
execute function private.revoke_former_owner_links();

-- The invitations written before the rule that their inviter could not write now. A suspended
-- space or a blocked account has no rights for the time being, so theirs are left as they are.
update public.team_invitations as invitation
set state = 'revoked', responded_at = clock_timestamp()
from public.teams as team
where team.id = invitation.team_id
  and team.status = 'active'
  and invitation.state = 'pending'
  and invitation.expires_at > clock_timestamp()
  and private.team_workspace_allowed(team.id)
  and private.team_profile_active(invitation.inviter_id)
  and not private.member_authority_covers(team.id, invitation.inviter_id, invitation.initial_role);

commit;
