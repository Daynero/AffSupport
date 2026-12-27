-- A computer at work in one space is not silent in the others of the same person.
--
-- One Soty serves every space of its person, one heavy job at a time. While it re-stitches for
-- space X it asks nothing about space Y, and with more than a dozen spaces each is asked about
-- only every two to five minutes (twelve requests a minute for one computer). Presence was read
-- from Y alone, so after three minutes a round of Y was told COMPUTER_SILENT: its videos were
-- cancelled and the person read «open Soty on your computer» beside a Soty that was open.
--
-- `private.catalog_executor_last_seen` now also counts what the same computer of the same person
-- did in their other spaces: a claim, a probe or a rotation; a beat of a Drive variant it makes;
-- a beat of an R2 variation, which does not name its computer and so counts only for a person
-- with one computer in use within the last day.
--
-- A space borrows this only for a permission that works in it: not withdrawn, not expired, no
-- reported obstacle, and itself used within the last day. A permission the computer no longer
-- holds would otherwise look alive for as long as the computer does, and its rounds would wait
-- for videos nobody makes.
--
-- Same signature and grants; idempotent; nothing stored changes. Undo: ROLLBACK.md.

begin;

create or replace function private.catalog_executor_last_seen(
  p_team uuid, p_actor uuid, p_installation uuid
) returns timestamptz
language sql stable security definer set search_path = '' as $$
  with computer as (
    select d.installation_id
      from private.team_recovery_delegations as d
     where d.team_id = p_team and d.actor_id = p_actor and d.revoked_at is null
       and d.expires_at > clock_timestamp() and d.agent_block_code is null
       and (p_installation is null or d.installation_id = p_installation)
       and greatest(d.last_claim_at, d.last_probe_at, d.last_rotation_at, d.created_at)
           > clock_timestamp() - interval '1 day'
  ), elsewhere as (
    select d.team_id, d.installation_id,
           greatest(d.last_claim_at, d.last_probe_at, d.last_rotation_at) as seen
      from computer
      join private.team_recovery_delegations as d
        on d.actor_id = p_actor and d.installation_id = computer.installation_id
     where d.team_id <> p_team and d.revoked_at is null
  )
  select greatest(
    (select max(greatest(coalesce(d.last_claim_at, '-infinity'), coalesce(d.last_probe_at, '-infinity'),
                         coalesce(d.last_rotation_at, '-infinity'), d.created_at))
       from private.team_recovery_delegations as d
      where d.team_id = p_team and d.actor_id = p_actor and d.revoked_at is null
        and (p_installation is null or d.installation_id = p_installation)),
    (select max(v.heartbeat_at)
       from private.catalog_video_sets as s
       join private.catalog_video_variants as v on v.video_set_id = s.id and v.state = 'working'
      where s.team_id = p_team and s.actor_id = p_actor
        and s.state in ('accepted', 'preparing', 'unknown')
        and (p_installation is null or s.executor_id = p_installation)),
    (select max(elsewhere.seen) from elsewhere),
    (select max(v.heartbeat_at)
       from elsewhere
       join private.catalog_video_sets as s
         on s.team_id = elsewhere.team_id and s.executor_id = elsewhere.installation_id
       join private.catalog_video_variants as v on v.video_set_id = s.id and v.state = 'working'
      where s.actor_id = p_actor and s.state in ('accepted', 'preparing', 'unknown')),
    (select max(v.updated_at)
       from elsewhere
       join private.space_catalog_variant_sets as s
         on s.team_id = elsewhere.team_id and s.actor_id = p_actor and s.state = 'preparing'
       join private.space_catalog_variants as v on v.set_id = s.id and v.job_id is not null
      where not exists (
        select 1 from private.team_recovery_delegations as other
         where other.actor_id = p_actor and other.installation_id <> elsewhere.installation_id
           and other.revoked_at is null and other.expires_at > clock_timestamp()
           and greatest(other.last_claim_at, other.last_probe_at, other.last_rotation_at,
                        other.created_at) > clock_timestamp() - interval '1 day')))
$$;
revoke all on function private.catalog_executor_last_seen(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

commit;
