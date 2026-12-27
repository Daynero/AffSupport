-- The watchdog of row 28 of the recovery core: work for the computer stands, the program is on
-- line, and nothing of the cases above explains it.
--
-- Every 10 minutes (`soty-recovery-watchdog`, between Vady's passes) `private.recovery_watchdog()`
-- looks for a space whose desktop work has not moved for 10 minutes while a program of a member who
-- may process was heard of in the last 30. It then does the little the server can do — the desktop
-- pulls its work, and only the desktop or a page can make a delegation:
--   * drops a pending claim receipt older than 5 minutes (the claim's own rule);
--   * ends the pause of a variation requeued for a silent computer, when that computer is back;
--   * wakes the catalog worker once.
-- A space still standing 10 minutes later is told to Vady, never to the person: C09
-- catalog.agent_work_waiting gains `no_delegation` and `stalled_after_wake`. Its own causes are
-- unchanged; a catalog it already reports is not reported twice. The memory between passes is
-- private.vady_waiting (class 'recovery.watchdog'); no new table.
-- Rollback: ROLLBACK-20270212230000.sql.
begin;
set local lock_timeout = '1950ms';

create index space_catalog_variant_sets_preparing
  on private.space_catalog_variant_sets (created_at) where state = 'preparing';

-- A program of somebody who may work in the space, heard of in the last half hour. A withdrawn
-- delegation keeps its last contact; the agent's journal is the witness when there was none.
create function private.recovery_program_online(p_team uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
      select 1 from private.team_recovery_delegations as d
      where d.team_id = p_team
        and greatest(d.last_claim_at, d.last_probe_at, d.last_rotation_at)
            > pg_catalog.clock_timestamp() - interval '30 minutes'
        and private.recovery_member_allowed(p_team, d.actor_id))
    or exists (
      select 1 from public.team_members as m
      where m.team_id = p_team and m.status = 'active'
        and exists (select 1 from public.agent_journal_records as j
                    where j.user_id = m.user_id
                      and j.recorded_at > pg_catalog.clock_timestamp() - interval '30 minutes')
        and private.recovery_member_allowed(p_team, m.user_id))
$$;

-- Desktop work that has stood for 10 minutes in a space where nothing of it moves: no live lease,
-- no variation touched and no processing run opened in that time.
create function private.recovery_stalled_work()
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

create function private.recovery_watchdog()
returns integer language plpgsql security definer set search_path = '' as $$
declare
  stalled uuid[];
begin
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('soty-recovery-watchdog', 0)) then
    return 0;
  end if;
  perform pg_catalog.set_config('lock_timeout', '2s', true);
  stalled := array(select w.team_id from private.recovery_stalled_work() as w
                   group by w.team_id order by pg_catalog.min(w.since) limit 50);
  -- Remembers since when each space has stood and forgets those that moved.
  perform private.vady_ripe('recovery.watchdog',
    array(select t::text from pg_catalog.unnest(stalled) as t), interval '10 minutes');
  if pg_catalog.cardinality(stalled) = 0 then return 0; end if;

  -- Each step stands alone: a busy row must not keep the others, or the memory above, from happening.
  begin
    delete from private.team_recovery_claim_receipts as r
     using private.team_recovery_delegations as d
     where d.id = r.delegation_id and d.team_id = any (stalled) and d.revoked_at is null
       and r.state = 'pending' and r.created_at < pg_catalog.clock_timestamp() - interval '5 minutes';
  exception when others then
    raise warning 'recovery_watchdog receipts: %', sqlstate;
  end;
  begin
    update private.space_catalog_variants as v
       set silent_retry_at = null
      from private.space_catalog_variant_sets as s
     where s.id = v.set_id and s.team_id = any (stalled) and s.state = 'preparing'
       and v.job_id is null and v.silent_retry_at > pg_catalog.clock_timestamp()
       and private.catalog_executor_last_seen(s.team_id, s.actor_id, null)
           > pg_catalog.clock_timestamp() - interval '5 minutes';
  exception when others then
    raise warning 'recovery_watchdog pause: %', sqlstate;
  end;
  begin
    perform private.invoke_catalog_updater_worker();
  exception when others then
    raise warning 'recovery_watchdog wake: %', sqlstate;
  end;
  return pg_catalog.cardinality(stalled);
end;
$$;

alter function private.vady_check_catalog_agent_work_waiting()
  rename to vady_agent_work_waiting_before_watchdog;

create function private.vady_check_catalog_agent_work_waiting()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  with known as (
    select * from private.vady_agent_work_waiting_before_watchdog()
  ), ripe as (
    select w.key from private.vady_waiting as w
    where w.class = 'recovery.watchdog'
      and w.first_seen_at <= pg_catalog.clock_timestamp() - interval '10 minutes'
  )
  select k.cause_key, k.subject_key, k.team_id, k.evidence, k.since from known as k
  union all
  select case when work.live_delegation then 'stalled_after_wake' else 'no_delegation' end,
         coalesce('catalog:' || work.catalog_material_id::text, 'space:' || work.team_id::text),
         work.team_id,
         pg_catalog.jsonb_build_object('live_delegation', work.live_delegation),
         pg_catalog.min(work.since)
  -- Nothing remembered, nothing looked for.
  from (select s.* from private.recovery_stalled_work() as s where exists (select 1 from ripe)) as work
  where work.team_id::text in (select r.key from ripe as r)
    and not exists (select 1 from known as k
                    where k.subject_key = 'catalog:' || work.catalog_material_id::text)
  group by work.team_id, work.catalog_material_id, work.live_delegation
$$;

revoke all on function private.recovery_program_online(uuid), private.recovery_stalled_work(),
  private.recovery_watchdog(), private.vady_check_catalog_agent_work_waiting(),
  private.vady_agent_work_waiting_before_watchdog()
  from public, anon, authenticated, service_role;

do $cron$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if exists (select 1 from cron.job where jobname = 'soty-recovery-watchdog') then
      perform cron.unschedule('soty-recovery-watchdog');
    end if;
    perform cron.schedule('soty-recovery-watchdog', '5-59/10 * * * *',
      $job$set statement_timeout = '10s'; select private.recovery_watchdog()$job$);
  end if;
end $cron$;

commit;
