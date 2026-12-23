-- What an invitation link means to the person who opened it.
--
-- The page could show only a waiting invitation, so every other link ended in an empty card:
-- sent to another address, past its date, already answered. This answers which one it is.
--
-- Somebody it was not sent to learns only that: no space, no address, no inviter. The id is
-- random, and accept_invitation already tells that caller the same. Its own person learns the
-- space with every answer: the page then sees whether a newer invitation to it is waiting.
begin;

create or replace function public.read_linked_invitation(p_invitation uuid)
returns table (state text, team_id uuid, team_name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  invitation_row public.team_invitations%rowtype;
  active_team_name text;
begin
  if not private.team_profile_active(actor) then
    raise exception 'AUTH_REQUIRED' using errcode = '28000';
  end if;
  select invitation.* into invitation_row
  from public.team_invitations as invitation
  where invitation.id = p_invitation;
  if invitation_row.id is null then
    return query select 'closed'::text, null::uuid, null::text;
    return;
  end if;
  if not private.team_invitation_identity_matches(invitation_row, actor, null) then
    return query select 'other_account'::text, null::uuid, null::text;
    return;
  end if;
  select team.name into active_team_name
  from public.teams as team
  where team.id = invitation_row.team_id and team.status = 'active';
  if active_team_name is null then
    return query select 'closed'::text, null::uuid, null::text;
  elsif exists (
    select 1 from public.team_members as member
    where member.team_id = invitation_row.team_id
      and member.user_id = actor
      and member.status = 'active'
  ) then
    return query select 'member'::text, invitation_row.team_id, active_team_name;
  elsif invitation_row.state = 'expired'
     or (invitation_row.state = 'pending' and invitation_row.expires_at <= clock_timestamp()) then
    return query select 'expired'::text, invitation_row.team_id, active_team_name;
  elsif invitation_row.state = 'pending'
    -- Accepting asks the same of the inviter. A suspended space has no rights to ask about, and
    -- accepting says so itself.
    and (
      not private.team_workspace_allowed(invitation_row.team_id)
      or private.member_authority_covers(
        invitation_row.team_id, invitation_row.inviter_id, invitation_row.initial_role
      )
    ) then
    return query select 'pending'::text, invitation_row.team_id, active_team_name;
  else
    return query select 'closed'::text, invitation_row.team_id, active_team_name;
  end if;
end;
$$;

revoke all on function public.read_linked_invitation(uuid)
from public, anon, authenticated, service_role;
grant execute on function public.read_linked_invitation(uuid) to authenticated;

commit;
