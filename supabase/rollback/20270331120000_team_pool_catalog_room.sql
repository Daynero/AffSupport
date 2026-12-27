-- The team's pool: takes 20270331120000 back. The shares and who runs them stay (20270331100000,
-- 20270331110000).
-- tests/team-pool-existing-sql.test.ts applies it, runs this file and compares.
--
-- What is lost: nothing that was written. A catalog that will not fit is started again and stops at the
-- video that does not fit, and the CLI answers "not in this database" about pools.
--
-- One transaction: it finishes whole or changes nothing. Run it with ON_ERROR_STOP, as the role that
-- applied the migration. The edge may stay: it only reads numbers a refusal may carry.

begin;
set local lock_timeout = '10s';

create or replace function pg_temp.unedit(p_function regprocedure, variadic p_pairs text[])
returns void
language plpgsql
as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  for i in 1 .. array_length(p_pairs, 1) by 2 loop
    if (length(body) - length(replace(body, p_pairs[i], ''))) <> length(p_pairs[i]) then
      raise exception 'TEAM_POOL_ROLLBACK_REFUSED: % in %', left(p_pairs[i], 80), p_function using errcode = '55000';
    end if;
    body := replace(body, p_pairs[i], p_pairs[i + 1]);
  end loop;
  execute body;
end;
$$;

select pg_temp.unedit('public.service_admit_quick_catalogs(uuid,uuid,uuid,jsonb)'::regprocedure,
  $a$  if exists (select 1 from private.pool_plan(p_team)) then
    -- One start in a space at a time, as service_begin_catalog_intent: the next one sees these rows.
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('catalog_image_mode:' || p_team::text, 0));
    perform private.require_catalog_room(p_team, p_actor,
      (select sum(private.catalog_needs(p_team, request))::bigint from jsonb_array_elements(p_requests) as request), true);
  end if;
$a$, '');

drop trigger catalog_generation_intents_room on private.catalog_generation_intents;
drop view public.analytics_team_pools;
drop function private.team_pool_diagnosis(uuid), private.catalog_intent_room(),
  private.require_catalog_room(uuid, uuid, bigint, boolean), private.catalog_promised(uuid, uuid, boolean),
  private.catalog_needs(uuid, jsonb);

-- Postgres does not follow calls inside a body.
do $callers$
declare
  callers text;
begin
  select string_agg(p.oid::regprocedure::text, ', ') into callers
  from pg_proc as p join pg_namespace as n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private')
    -- A list of names (20270408100000): it calls none of them, and a name without a table does no harm.
    and p.oid is distinct from to_regprocedure('private.task_cleanup_exempt_tables()')
    and p.prosrc ~ '\m(catalog_needs|catalog_promised|require_catalog_room|catalog_intent_room|team_pool_diagnosis)\M';
  if callers is not null then
    raise exception 'TEAM_POOL_ROLLBACK_REFUSED: still in use by %', callers using errcode = '55000';
  end if;
end $callers$;

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20270331120000';
  end if;
end $history$;

commit;
