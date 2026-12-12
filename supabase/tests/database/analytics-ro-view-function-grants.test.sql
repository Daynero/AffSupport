begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(5);

-- 20261231929000: a function a view calls is checked against the reader. The
-- read-only analytics role needs EXECUTE on every private function its views
-- reach, and a function body that names private must run as its owner, because
-- the role has no USAGE on schema private. tests/analytics-ro-view-function-grants.test.ts
-- checks the same against the migration text.

select ok(not has_schema_privilege('wishly_analytics_ro', 'private', 'usage'),
  'the read-only role has no USAGE on schema private');

-- Every view the role can read, its functions, and the functions their bodies
-- call, down to the first security definer.
select is_empty($$
  with recursive views as (
    select c.oid, c.oid::regclass::text as v from pg_catalog.pg_class c
     where c.relkind in ('v', 'm') and has_table_privilege('wishly_analytics_ro', c.oid, 'select')
  ), walk(v, fn, path) as (
    select distinct v.v, d.refobjid, d.refobjid::regprocedure::text
      from views v
      join pg_catalog.pg_rewrite r on r.ev_class = v.oid
      join pg_catalog.pg_depend d on d.classid = 'pg_catalog.pg_rewrite'::regclass and d.objid = r.oid
       and d.refclassid = 'pg_catalog.pg_proc'::regclass
    union
    select w.v, callee.oid, w.path || ' > ' || callee.oid::regprocedure::text
      from walk w
      join pg_catalog.pg_proc p on p.oid = w.fn
      join pg_catalog.pg_language l on l.oid = p.prolang and l.lanname in ('sql', 'plpgsql')
      cross join lateral regexp_matches(p.prosrc, '(public|private)\.([a-z0-9_]+)\s*\(', 'g') m
      join pg_catalog.pg_proc callee on callee.proname = m[2] and callee.pronamespace = m[1]::regnamespace
     where not p.prosecdef and length(w.path) < 2000
  )
  select w.v, w.path
    from walk w
    join pg_catalog.pg_proc p on p.oid = w.fn
    join pg_catalog.pg_language l on l.oid = p.prolang
   where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace)
     and (not has_function_privilege('wishly_analytics_ro', w.fn, 'execute')
          or (not p.prosecdef and p.prosqlbody is null and l.lanname in ('sql', 'plpgsql')
              and p.prosrc ~ 'private\.'))
$$, 'every function a readable view reaches is executable by the role without USAGE on private');

-- Call the three functions the way the views do, with arguments that reach the
-- nested call, so the check does not depend on rows in this database.
create view public.analytics_ro_probe_20261231929000 as
  select private.space_capacity_bytes('00000000-0000-4000-8000-000000000000'::uuid) as capacity,
         private.catalog_video_r2_size_bucket(1) as size_bucket,
         private.catalog_creative_diagnostics_v1('{"creativeKind":"video","creativeCount":1,
           "productCount":1,"variationCount":0,"customDistribution":false,
           "images":[{"creativeOrdinal":0,"stage":"creative_image.accepted","attemptId":null}]}'::jsonb)
           as creative;
grant select on public.analytics_ro_probe_20261231929000 to wishly_analytics_ro;

-- Read as the role: every column (count(*) would let the planner drop a column
-- and its function), each read on its own so one failure names its view. The
-- role cannot see pgTAP's schema: record under the role, assert after it.
set local role wishly_analytics_ro;
do $$
declare
  v text;
  outcome text := '';
  probe jsonb;
begin
  foreach v in array array['analytics_space_storage', 'analytics_catalog_video_r2_copies',
                           'analytics_catalog_generations'] loop
    begin
      execute format('select count(to_jsonb(r)) from (select * from public.%I limit 1) r', v);
      outcome := outcome || v || ':ok ';
    exception when others then
      outcome := outcome || v || ':' || sqlerrm || ' ';
    end;
  end loop;
  perform set_config('analytics_ro_test.views', rtrim(outcome), true);
  begin
    select to_jsonb(r) into probe from public.analytics_ro_probe_20261231929000 r;
    perform set_config('analytics_ro_test.probe', probe::text, true);
  exception when others then
    perform set_config('analytics_ro_test.probe', jsonb_build_object('error', sqlerrm)::text, true);
  end;
end
$$;
reset role;

select is(current_setting('analytics_ro_test.views'),
  'analytics_space_storage:ok analytics_catalog_video_r2_copies:ok analytics_catalog_generations:ok',
  'the read-only role reads every column of the three views');
select is(current_setting('analytics_ro_test.probe')::jsonb - 'creative',
  '{"capacity": 0, "size_bucket": "lt_16m"}'::jsonb,
  'the role runs the capacity and size-bucket functions the views call');
select is(current_setting('analytics_ro_test.probe')::jsonb -> 'creative' ->> 'creativeCount', '1',
  'the role runs the creative projection through its nested private call');

select * from finish();
rollback;
