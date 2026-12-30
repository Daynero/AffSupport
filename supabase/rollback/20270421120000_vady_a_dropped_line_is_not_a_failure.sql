-- Takes 20270421120000 back: the check of 20261231925000, then the function only it called.
begin;
set local lock_timeout = '1950ms';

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
       or (c.n14 > 0 and c.n24 >= 10 and c.n24 >= 3 * (c.n14 / 14.0))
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

drop function private.vady_line_drops_are_a_failure(text);
commit;
