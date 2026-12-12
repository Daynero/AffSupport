-- A pilot R2 space opens to all its members, not only to members who are pilots themselves.
--
-- 057 opened a pilot space to pilot users only («a pilot space opens to pilot users only»), so
-- in «DreamTeam (R2)» (copied for its owner, a pilot, 2026-12-05) only the owner could work; the
-- other four members were refused every permission (private.can → team_workspace_allowed false).
-- Since 20261229410000 every person may own an R2 space, so «pilot» is only the owner's limits
-- override; the space is open while its OWNER is a pilot, for whoever of its members acts.

create or replace function private.team_workspace_allowed(p_team uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to ''
as $function$
  select exists (
    select 1
    from public.teams as team
    where team.id = p_team
      and team.status = 'active'
      and (
        (team.storage_pilot and private.is_storage_r2_pilot_user(team.owner_id))
        or (not team.storage_pilot and (
        exists (select 1 from public.admin_users as owner_admin where owner_admin.user_id = team.owner_id)
        or exists (
          select 1 from public.space_tariffs as tariff
          where tariff.team_id = team.id
            and (tariff.revoked_at is null or tariff.revoked_at > private.tariff_now())
            and private.tariff_now() < private.kyiv_day_end(tariff.ends_on + 3)
        )
        or (private.tariff_legacy_rule_enabled() and private.team_legacy_open(team.id))
        ))
      )
  );
$function$;

-- The catalog sheet editor's table (20261227400000) enabled RLS but did not force it; every
-- other team table forces it (team-workspace test 12). No policy changes.
alter table public.team_catalog_sheet_pins enable row level security;
alter table public.team_catalog_sheet_pins force row level security;
