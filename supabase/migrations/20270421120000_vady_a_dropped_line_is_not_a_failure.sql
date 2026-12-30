-- Vady: the task board's read that lost the line is weighed by people, not by events.
--
-- Finding a7d873ae, production 2026-12-30 10:20-10:40 UTC: `tasks:task_list:TEAM_TRANSPORT_UNAVAILABLE`
-- was told as growing. It was 19 dropped connections of six computers over a day, never two computers within
-- ten minutes, after a quiet holiday week; no finished read of the list took over 1.4 s. From 1.8.6 the
-- board asks again by itself, twice, and every try is an event: one drop counts three times, and the
-- same rule would call for a day on end.
--
-- For this fingerprint alone "growing" now means what a drop of one person's line cannot be:
--   * three people within ten minutes: the server or the way to it;
--   * one person in six different hours of the day: their board does not load;
--   * ten people in a day, three times the usual number.
-- On the recorded events of 17-30 December that is no alarm at all; a server gone for four people and a
-- board broken for one person for eight hours, both unseen by the old rule, are told.
-- "New" (nothing in the 14 days before) and every other fingerprint are as they were.
--
-- One function, same signature, no data touched. Reverse steps in ROLLBACK.md.

set local lock_timeout = '1950ms';

create function private.vady_line_drops_are_a_failure(p_fingerprint text)
returns boolean language sql stable security definer set search_path = '' as $$
  with recent as materialized (
    select e.user_id, e.created_at
    from public.analytics_events as e
    where e.error_fingerprint is not null and e.error_fingerprint = p_fingerprint
      and e.created_at > pg_catalog.clock_timestamp() - interval '24 hours'
  )
  select
    -- Ten-minute windows beginning at every minute, so that a boundary splits nobody off.
    exists (
      select 1 from recent as r cross join pg_catalog.generate_series(0, 540, 60) as shift(s)
      group by shift.s, pg_catalog.floor((extract(epoch from r.created_at) + shift.s) / 600)
      having count(distinct r.user_id) >= 3)
    or exists (
      select 1 from recent as r where r.user_id is not null
      group by r.user_id
      having count(distinct pg_catalog.date_trunc('hour', r.created_at)) >= 6)
    or (select count(distinct r.user_id) from recent as r) >= greatest(10, 3 * (
      select count(distinct (b.user_id, pg_catalog.date_trunc('day', b.occurred_at)))
      from public.analytics_events as b
      where b.error_fingerprint = p_fingerprint
        and b.occurred_at >= pg_catalog.clock_timestamp() - interval '15 days'
        and b.occurred_at < pg_catalog.clock_timestamp() - interval '24 hours') / 14.0)
$$;
revoke all on function private.vady_line_drops_are_a_failure(text)
  from public, anon, authenticated, service_role;

create or replace function private.vady_check_catalog_new_error_fingerprint()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  with recent as (
    select e.error_fingerprint as fp, max(e.error_code) as code, max(e.tool) as tool,
           max(e.error_stage) as stage, count(*) as n24, count(distinct e.user_id) as users24
    from public.analytics_events as e
    where e.error_fingerprint is not null
      and e.created_at > pg_catalog.clock_timestamp() - interval '24 hours'
    group by e.error_fingerprint
  ), candidates as (
    select r.*, (
      select count(*) from public.analytics_events as b
      where b.error_fingerprint = r.fp
        and b.occurred_at >= pg_catalog.clock_timestamp() - interval '15 days'
        and b.occurred_at < pg_catalog.clock_timestamp() - interval '24 hours') as n14
    from recent as r
    where r.n24 >= 3 or r.users24 >= 2
    order by r.n24 desc
    limit 50
  ), flagged as (
    select c.*, case when c.n14 = 0 then 'new' else 'growing' end as kind
    from candidates as c
    where (c.n14 = 0 and (c.n24 >= 3 or c.users24 >= 2))
       or (c.n14 > 0 and case when c.fp = 'tasks:task_list:TEAM_TRANSPORT_UNAVAILABLE'
             then private.vady_line_drops_are_a_failure(c.fp)
             else c.n24 >= 10 and c.n24 >= 3 * (c.n14 / 14.0) end)
  )
  select private.vady_fingerprint_key(f.fp),
         'user:' || coalesce(e.user_id::text, 'anonymous'),
         null::uuid,
         jsonb_build_object('fingerprint', private.vady_fingerprint_key(f.fp),
                            'code', private.vady_key(f.code), 'tool', private.vady_key(f.tool),
                            'stage', private.vady_key(f.stage), 'kind', f.kind),
         min(e.created_at)
  from flagged as f
  join public.analytics_events as e
    on e.error_fingerprint = f.fp and e.created_at > pg_catalog.clock_timestamp() - interval '24 hours'
  group by f.fp, f.code, f.tool, f.stage, f.kind, e.user_id
$$;
