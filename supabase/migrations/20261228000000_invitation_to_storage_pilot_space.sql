-- 2026-12-05 click test: an invitation into a Soty-storage pilot space, accepted by someone
-- outside the pilot, was refused as SPACE_BLOCKED, which the page reads as «the space is
-- suspended until the owner renews the plan». The space was open and paid for; the person was
-- simply not in the pilot (private.team_workspace_allowed opens a pilot space to pilot users
-- only, 057). The refusal now names that: R2_PILOT_REQUIRED, which the page already words as
-- «spaces on Soty storage are in a closed pilot; ask the administrator for access». The rest of
-- the function is 20261207110000 unchanged.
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
  select invitation.* into invitation_row
  from public.team_invitations invitation
  where invitation.id = p_invitation
  for update;
  if invitation_row.id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if not private.team_invitation_identity_matches(invitation_row, actor, p_plain_token) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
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
  if not coalesce((private.effective_permissions(invitation_row.team_id, invitation_row.inviter_id)->>'manage_members')::boolean,false) then
    raise exception 'EXPIRED' using errcode='22023';
  end if;
  if exists (
    select 1 from public.team_members member
    where member.team_id = invitation_row.team_id
      and member.user_id = actor
      and member.status = 'active'
  ) then
    raise exception 'ALREADY_MEMBER' using errcode = '23505';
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
