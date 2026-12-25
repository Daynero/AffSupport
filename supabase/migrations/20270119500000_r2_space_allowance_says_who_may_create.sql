-- The create-space step says before «Continue» whether the person may create a space at all.
--
-- Found on the beta 2026-12-19: a student (a viewer in someone's space, no tariff, not a pilot, not an
-- admin) opens «Create a new space», is given the name form, presses «Continue» and only then learns
-- that creation is refused (PERMISSION_DENIED, an HTTP 403 in the console). The allowance the step
-- asks for first (`storage_r2_space_allowance`) knew the limit and the count, not the permit.
--
-- `private.may_create_r2_space(uuid)` answers the permit with the rule `service_create_r2_space` applies
-- (20261229410000): a pilot, an admin of Soty, or the owner of a tariff that no space holds yet (the one
-- the creation would bind, claimed by the confirmed email as `private.claim_space_tariffs` does, and not
-- ended). The allowance adds it as `canCreate`; the creation itself is unchanged and still refuses.
--
-- Forward-only; see ROLLBACK.md.
begin;

create function private.may_create_r2_space(p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_user is not null and (
    private.is_storage_r2_pilot_user(p_user)
    or exists (select 1 from public.admin_users a where a.user_id = p_user)
    or exists (
      select 1 from public.space_tariffs tariff
      where tariff.team_id is null
        and tariff.revoked_at is null
        and tariff.ends_on >= private.kyiv_today()
        and (
          tariff.owner_id = p_user
          or (
            tariff.owner_id is null
            and tariff.claimed_at is null
            and lower(tariff.owner_email::text) = lower(coalesce(private.team_confirmed_email(p_user)::text, ''))
          )
        )
    )
  );
$$;
revoke all on function private.may_create_r2_space(uuid) from public, anon, authenticated;

create or replace function public.storage_r2_space_allowance() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when auth.uid() is not null and private.team_profile_active(auth.uid()) then
    jsonb_build_object('maxSpaces', private.r2_space_limit(auth.uid()),
                       'ownedSpaces', private.r2_spaces_owned(auth.uid()),
                       'canCreate', private.may_create_r2_space(auth.uid())) end;
$$;

commit;
