-- Vady: «статус бреше» — the space says everything works while its background work has stopped.
--
-- Soty on the desktop runs a space's background work (restitching, rounds that need the computer)
-- through a recovery delegation. When the desktop's credential is refused it parks the delegation
-- as blocked, reason needs_agent_setup, code AUTH_REQUIRED — often after a claim was left
-- uncertain (checkpoint_unavailable) — and reports that with its probe; the delegation keeps it in
-- agent_block_reason / agent_block_code / agent_block_at (20261224190000). Nothing the space's
-- header reads looks there: «Усе працює» (apps/web/src/team/workspace/useSpaceHealth.ts) is the
-- storage, the agent link, live updates, the updater's failing rounds and the session's own work.
-- The schedules go on, the rounds that need the computer wait, and the space reads «Усе працює».
--
-- space.background_status_mismatch reports an R2 space when
-- * a delegation of it has reported needs_agent_setup or AUTH_REQUIRED for more than 30 minutes,
--   and the computer is still there saying so (a probe or a claim in the last 3 hours);
-- * no other delegation of the space works (unblocked, claimed in the last 15 minutes);
-- * the space may work (team_workspace_allowed) and has at least one live catalog on a schedule.
-- One finding per reported reason and code, a subject per space. No healer: setting the
-- delegation up again is the person's step on the computer. No index (small tables).
-- Rollback: ROLLBACK.md.
begin;

create function private.vady_check_space_background_status_mismatch()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  with blocked as (
    select d.team_id, d.id, d.agent_block_reason, d.agent_block_code, d.agent_block_at
    from private.team_recovery_delegations as d
    join public.teams as team on team.id = d.team_id
    where team.storage_backend = 'r2'
      and d.revoked_at is null
      and (d.agent_block_reason = 'needs_agent_setup' or d.agent_block_code = 'AUTH_REQUIRED')
      and d.agent_block_at < pg_catalog.clock_timestamp() - interval '30 minutes'
      and greatest(d.last_probe_at, d.last_claim_at) > pg_catalog.clock_timestamp() - interval '3 hours'
  ), spaces as (
    select b.team_id,
           private.vady_key(min(b.agent_block_reason)) || ':' || private.vady_key(min(b.agent_block_code)) as cause,
           (pg_catalog.array_agg(b.id order by b.id))[1:10] as delegation_ids,
           min(b.agent_block_at) as blocked_since
    from blocked as b
    group by b.team_id
  ), scheduled as (
    select s.*,
           (select count(*) from public.team_catalog_updater_items as item
            where item.team_id = s.team_id and item.update_interval is not null
              and private.vady_catalog_live(item.catalog_material_id, item.team_id)) as schedules,
           (select count(*) from public.team_catalog_updater_items as item
            join public.team_catalog_update_profiles as profile
              on profile.catalog_material_id = item.catalog_material_id
            where item.team_id = s.team_id and item.update_interval is not null and profile.restitch
              and private.vady_catalog_live(item.catalog_material_id, item.team_id)) as restitch_schedules
    from spaces as s
    where private.team_workspace_allowed(s.team_id)
      and not exists (
        select 1 from private.team_recovery_delegations as ok
        where ok.team_id = s.team_id and ok.revoked_at is null
          and ok.expires_at > pg_catalog.clock_timestamp()
          and ok.agent_block_code is null
          and ok.last_claim_at > pg_catalog.clock_timestamp() - interval '15 minutes')
  )
  select sc.cause,
         'space:' || sc.team_id::text,
         sc.team_id,
         jsonb_build_object(
           'delegation_ids', sc.delegation_ids,
           'schedules_band', case when sc.schedules >= 10 then '10+' when sc.schedules >= 2 then '2+' else '1' end,
           'restitch_schedules', sc.restitch_schedules > 0),
         sc.blocked_since
  from scheduled as sc
  where sc.schedules > 0
$$;
revoke all on function private.vady_check_space_background_status_mismatch()
  from public, anon, authenticated, service_role;

insert into private.vady_classes (class, area, title_uk, check_fn, severity) values
  ('space.background_status_mismatch', 'agent',
   'Простір показує «Усе працює», а фонова робота стоїть: Soty на комп''ютері просить налаштування',
   'vady_check_space_background_status_mismatch', 2);

commit;
