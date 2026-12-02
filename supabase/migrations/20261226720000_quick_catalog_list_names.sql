-- 079 US1.9, beta 2026-12-03: the launch list showed every past batch as «Швидкі каталоги · 1»,
-- seven alike, so none could be told from the others without opening it. Each entry now
-- carries the names of its first ready catalogs (three at most), the way a person remembers it.
create or replace function public.list_quick_catalog_attempts(
  p_team uuid, p_limit integer default 10, p_before timestamptz default null, p_before_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  page jsonb;
  more boolean;
begin
  perform private.launch_access(p_team, 'view');
  if p_limit is null or p_limit not between 1 and 50
     or (p_before is null) <> (p_before_id is null) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  with listed as (
    select a.id, a.attempt_key, a.created_at,
      count(*) filter (where r.state <> 'canceled') as total,
      count(*) filter (where r.state = 'ready') as ready,
      count(*) filter (where r.state = 'failed') as failed,
      count(*) filter (where r.state in ('pending', 'running')) as active
    from private.quick_catalog_attempts a
    join private.quick_catalog_rows r on r.attempt_id = a.id and r.team_id = a.team_id
    where a.team_id = p_team and a.actor_id = actor and a.canceled_at is null
      and (p_before is null or (a.created_at, a.id) < (p_before, p_before_id))
    group by a.id
    having count(*) filter (where r.state <> 'canceled') > 0
    order by a.created_at desc, a.id desc
    limit p_limit + 1
  ), numbered as (
    select listed.*, row_number() over (order by created_at desc, id desc) as n,
      coalesce((
        select jsonb_agg(named.name order by named.ordinal)
        from (
          select r.ordinal, m.name
          from private.quick_catalog_rows r
          join public.team_product_catalogs c on c.team_id = r.team_id and c.material_id = r.catalog_id
          join public.team_materials m on m.team_id = r.team_id and m.id = c.material_id
            and m.lifecycle = 'active'
          where r.attempt_id = listed.id and r.team_id = p_team and r.state = 'ready'
          order by r.ordinal
          limit 3
        ) named
      ), '[]'::jsonb) as names
    from listed
  )
  select
    coalesce(jsonb_agg(jsonb_build_object(
      'id', id, 'attemptKey', attempt_key, 'createdAt', created_at,
      'total', total, 'ready', ready, 'failed', failed, 'active', active, 'names', names
    ) order by n) filter (where n <= p_limit), '[]'::jsonb),
    count(*) > p_limit
  into page, more
  from numbered;
  if not more then
    return jsonb_build_object('items', page, 'next', null);
  end if;
  return jsonb_build_object('items', page, 'next', jsonb_build_object(
    'createdAt', page->(jsonb_array_length(page) - 1)->>'createdAt',
    'id', page->(jsonb_array_length(page) - 1)->>'id'));
end;
$$;

revoke all on function public.list_quick_catalog_attempts(uuid, integer, timestamptz, uuid) from public, anon;
grant execute on function public.list_quick_catalog_attempts(uuid, integer, timestamptz, uuid) to authenticated;
