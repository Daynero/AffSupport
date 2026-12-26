-- Before 20270331100000 (the team's pool): whose every file is, written beforehand while people work, so
-- that the migration, which locks ten tables, finds it done. The migration does not need this: it finds
-- every row again and writes what differs. Without it the locks are only held longer.
--
-- What it adds: `charged_to` in two tables, empty, without a default and without a check. Nothing reads
-- it before the migration, and nobody in a browser may. No function stays behind.
--
-- Run it as the role that applies migrations, on a connection of its own (not the pooler's transaction
-- mode), outside a transaction: `psql -X -v ON_ERROR_STOP=1 -f`. The columns take their locks only when
-- they are free. Then 500 rows at a time, each time a transaction; a row somebody holds is passed by.
-- A copy whose material somebody holds may stop it (55P03, after 250 ms): run it again.
-- Stop it whenever; run again, it goes on with what is still empty.
--
-- Back: supabase/rollback/20270331100000_team_pool_shares_prefill.sql, while the migration is not there.
set lock_timeout = '250ms';

do $columns$
declare
  target text;
begin
  if to_regclass('private.space_pools') is not null then
    raise exception 'TEAM_POOL_PREFILL_LATE: 20270331100000 is there already' using errcode = '55000';
  end if;
  foreach target in array array['public.space_objects', 'private.catalog_video_r2_copies'] loop
    for attempt in 1..200 loop
      exit when exists (select 1 from pg_attribute as a
        where a.attrelid = target::regclass and a.attname = 'charged_to' and not a.attisdropped);
      begin
        execute format('lock table %s in access exclusive mode nowait', target);
        execute format('alter table %s add column charged_to uuid', target);
      exception when lock_not_available then
        if attempt = 200 then
          raise;
        end if;
        perform pg_sleep(0.05);
      end;
    end loop;
    commit;
  end loop;
end
$columns$;

-- Word for word `private.space_upload_payer` of the migration; gone with this connection.
create or replace function pg_temp.space_upload_payer(p_team uuid, p_actor uuid, p_ingress text, p_key text)
returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  run uuid;
begin
  if p_ingress is distinct from 'agent_output'
     or p_key !~ '^process_output_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return p_actor;
  end if;
  run := substr(p_key, 16)::uuid;
  return coalesce(
    -- The updater's spare, and a variation a round of a catalog asked for: the computer that makes it
    -- may be anybody's.
    (select c.created_by from private.catalog_restitch_operations as o
       join public.team_product_catalogs as c on c.material_id = o.catalog_material_id
      where o.operation_id = run and o.team_id = p_team),
    (select coalesce(c.created_by, s.actor_id) from private.space_catalog_variants as v
       join private.space_catalog_variant_sets as s on s.id = v.set_id
       left join public.team_product_catalogs as c on c.material_id = s.round_catalog_id
      where v.operation_id = run and v.team_id = p_team limit 1),
    (select o.actor_id from public.team_operations as o where o.id = run and o.team_id = p_team),
    p_actor);
end;
$$;

do $files$
declare
  ids uuid[];
  last uuid := '00000000-0000-0000-0000-000000000000';
begin
  loop
    exit when to_regclass('private.space_pools') is not null;
    select array_agg(x.id order by x.id) into ids from (
      select o.id from public.space_objects as o
      where o.kind = 'original' and o.state <> 'purged' and o.charged_to is null and o.id > last
      order by o.id limit 500) as x;
    exit when ids is null;
    last := ids[cardinality(ids)];
    with first as materialized (
      select distinct on (u.object_id) u.object_id, u.team_id, u.actor_id, u.ingress, u.idempotency_key
      from public.space_uploads as u
      left join public.space_object_refs as held on held.object_id = u.object_id and held.owner_kind = 'material'
        and held.counted and held.owner_id = u.result_material_id
      where u.object_id = any (ids) and u.state = 'committed' and u.actor_id is not null
      order by u.object_id, held.object_id is not null desc, u.created_at, u.id),
    free as materialized (
      select o.id from public.space_objects as o where o.id = any (ids) for no key update skip locked)
    update public.space_objects as o
       set charged_to = pg_temp.space_upload_payer(f.team_id, f.actor_id, f.ingress, f.idempotency_key)
      from first as f join free on free.id = f.object_id
     where o.id = f.object_id;
    commit;
    perform pg_sleep(0.02);
  end loop;
end
$files$;

do $copies$
declare
  ids uuid[];
  last uuid := '00000000-0000-0000-0000-000000000000';
begin
  loop
    exit when to_regclass('private.space_pools') is not null;
    select array_agg(x.id order by x.id) into ids from (
      select c.id from private.catalog_video_r2_copies as c
      where c.state not in ('deleted', 'failed') and c.charged_to is null and c.id > last
      order by c.id limit 500) as x;
    exit when ids is null;
    last := ids[cardinality(ids)];
    with free as materialized (
      select c.id from private.catalog_video_r2_copies as c where c.id = any (ids) for no key update skip locked)
    update private.catalog_video_r2_copies as c
       set charged_to = coalesce(
         (select p.created_by from public.team_product_catalogs as p
           where p.material_id = c.requested_by_catalog and p.team_id = c.team_id),
         (select o.charged_to from public.team_materials as m join public.space_objects as o on o.id = m.space_object_id
           where m.id = c.source_material_id and m.team_id = c.team_id))
      from free, public.teams as t
     where c.id = free.id and t.id = c.team_id and t.storage_backend = 'r2';
    commit;
    perform pg_sleep(0.02);
  end loop;
end
$copies$;

reset lock_timeout;
-- What is left for the migration: files and copies that nobody in the space pays for stay empty.
select 'files' as what, count(*) as rows, count(*) filter (where charged_to is null) as empty
  from public.space_objects where kind = 'original' and state <> 'purged'
union all
select 'copies', count(*), count(*) filter (where charged_to is null)
  from private.catalog_video_r2_copies where state not in ('deleted', 'failed');
