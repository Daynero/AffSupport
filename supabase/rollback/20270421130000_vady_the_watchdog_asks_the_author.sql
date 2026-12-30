-- Takes 20270421130000 back: the rule of 20270212230000, then the function only the new one called.
begin;
set local lock_timeout = '1950ms';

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
    select s.id, s.team_id, s.round_catalog_id, s.created_at
    from private.space_catalog_variant_sets as s
    where s.state = 'preparing' and s.created_at <= pg_catalog.clock_timestamp() - interval '10 minutes'
  ), online as materialized (
    select t.team_id from (select l.team_id from late as l union select s.team_id from late_sets as s) as t
    where private.recovery_program_online(t.team_id)
  ), candidates as materialized (
    select l.team_id, l.catalog_material_id, l.since
    from late as l join online as o on o.team_id = l.team_id
  ), work as (
    -- The longest standing first: a space past the limit must not drop out between two passes.
    (select c.team_id, c.catalog_material_id, c.since
     from candidates as c
       -- A job the server itself holds back for a reason of the person's is not the computer's.
     where not (private.catalog_restitch_job_blockers(c.catalog_material_id)
                && array['updater_stopped', 'restitch_not_requested', 'recovery_blocked',
                         'source_link_unavailable', 'item_missing']::text[])
       and private.vady_catalog_live(c.catalog_material_id, c.team_id)
     order by c.since
     limit 100)
    union all
    (select s.team_id, s.round_catalog_id, s.created_at
     from late_sets as s join online as o on o.team_id = s.team_id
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
                   and d.expires_at > pg_catalog.clock_timestamp())
  from work as w join spaces as sp on sp.team_id = w.team_id
$$;

drop function private.recovery_program_online(uuid, uuid);

commit;
