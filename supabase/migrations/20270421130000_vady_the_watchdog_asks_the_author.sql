-- The watchdog asks the program that may take the work, not any program of the space.
--
-- Finding 59c0c9aa, production 2026-12-29 21:50 UTC: `stalled_after_wake` for nine catalogs. Their
-- person had quit Soty at 20:51 and asked for the update at 21:19. A variation is handed only to the
-- program of the person who asked for it (`service_space_catalog_variant_run`), and that program was
-- off; `private.recovery_program_online(team)` was answered by something else of the space. A
-- computer that is off is not a failure (20261231996970).
--
-- For variations, "on line" and "has a permission" are now asked of their author. The queue of
-- `catalog_restitch_jobs`, which any member's program may take, is as it was, and so are the half
-- hour and the rest of the rule: the second case of the finding, 2026-12-30 13:40 UTC, where the
-- author's own program had stopped asking, is told as before.
--
-- One new function, one replaced with the same signature, no data touched. Undo: ROLLBACK.md.

set local lock_timeout = '1950ms';

-- As recovery_program_online(uuid), of one member.
create function private.recovery_program_online(p_team uuid, p_actor uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.recovery_member_allowed(p_team, p_actor) and (
    exists (
      select 1 from private.team_recovery_delegations as d
      where d.team_id = p_team and d.actor_id = p_actor
        and greatest(d.last_claim_at, d.last_probe_at, d.last_rotation_at)
            > pg_catalog.clock_timestamp() - interval '30 minutes')
    or exists (
      select 1 from public.agent_journal_records as j
      where j.user_id = p_actor
        and j.recorded_at > pg_catalog.clock_timestamp() - interval '30 minutes'))
$$;
revoke all on function private.recovery_program_online(uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function private.recovery_stalled_work()
returns table(team_id uuid, catalog_material_id uuid, since timestamptz, live_delegation boolean)
language sql stable security definer set search_path = '' as $$
  -- The cheap questions first: the reasons of a job are read only where a program is on line.
  with late as materialized (
    select j.team_id, j.catalog_material_id,
           case when j.state = 'queued' then j.next_attempt_at else j.lease_expires_at end as since
    from private.catalog_restitch_jobs as j
    where (case when j.state = 'queued' then j.next_attempt_at else j.lease_expires_at end)
            <= pg_catalog.clock_timestamp() - interval '10 minutes'
  ), late_sets as materialized (
    select s.id, s.team_id, s.actor_id, s.round_catalog_id, s.created_at
    from private.space_catalog_variant_sets as s
    where s.state = 'preparing' and s.created_at <= pg_catalog.clock_timestamp() - interval '10 minutes'
  ), online as materialized (
    select t.team_id from (select distinct l.team_id from late as l) as t
    where private.recovery_program_online(t.team_id)
  ), authors as materialized (
    -- A variation is handed to its author's program only: another member's is no witness for it.
    select t.team_id, t.actor_id from (select distinct s.team_id, s.actor_id from late_sets as s) as t
    where private.recovery_program_online(t.team_id, t.actor_id)
  ), candidates as materialized (
    select l.team_id, l.catalog_material_id, l.since, null::uuid as actor_id
    from late as l join online as o on o.team_id = l.team_id
  ), work as (
    -- The longest standing first: a space past the limit must not drop out between two passes.
    (select c.team_id, c.catalog_material_id, c.since, c.actor_id
     from candidates as c
       -- A job the server itself holds back for a reason of the person's is not the computer's.
     where not (private.catalog_restitch_job_blockers(c.catalog_material_id)
                && array['updater_stopped', 'restitch_not_requested', 'recovery_blocked',
                         'source_link_unavailable', 'item_missing']::text[])
       and private.vady_catalog_live(c.catalog_material_id, c.team_id)
     order by c.since
     limit 100)
    union all
    (select s.team_id, s.round_catalog_id, s.created_at, s.actor_id
     from late_sets as s join authors as o on o.team_id = s.team_id and o.actor_id = s.actor_id
     where exists (select 1 from private.space_catalog_variants as v
                   where v.set_id = s.id and v.job_id is null
                     and private.space_catalog_variant_state(v) = 'pending')
     order by s.created_at
     limit 100)
  ), spaces as (
    select t.team_id from (select distinct w.team_id from work as w) as t
    where not private.vady_drive_space(t.team_id)
      and private.team_workspace_allowed(t.team_id)
      and not exists (select 1 from private.catalog_restitch_jobs as j
                      where j.team_id = t.team_id and j.lease_expires_at > pg_catalog.clock_timestamp())
      and not exists (select 1 from private.space_catalog_variant_sets as s
                      join private.space_catalog_variants as v on v.set_id = s.id
                      where s.team_id = t.team_id and s.state = 'preparing'
                        and (v.lease_expires_at > pg_catalog.clock_timestamp()
                             or v.updated_at > pg_catalog.clock_timestamp() - interval '10 minutes'))
      and not exists (select 1 from public.team_operations as o
                      where o.team_id = t.team_id and o.kind = 'process'
                        and o.created_at > pg_catalog.clock_timestamp() - interval '10 minutes')
  )
  select w.team_id, w.catalog_material_id, w.since,
         exists (select 1 from private.team_recovery_delegations as d
                 where d.team_id = w.team_id and d.revoked_at is null
                   and (w.actor_id is null or d.actor_id = w.actor_id)
                   and d.expires_at > pg_catalog.clock_timestamp())
  from work as w join spaces as sp on sp.team_id = w.team_id
$$;
