-- Back to the body of 20261226330000: a catalog that got «add products» stays in the trash again.
begin;
set local lock_timeout = '1900ms';

create or replace function private.space_catalog_publication_removed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_jobs uuid[];
  v_targets uuid[];
begin
  if not private.space_is_r2(old.team_id) then return old; end if;
  select array_agg(id) into v_jobs from private.catalog_video_publication_jobs where catalog_material_id = old.id;
  select array_agg(distinct x.id) into v_targets from (
    select target_id as id from private.catalog_video_publication_jobs where catalog_material_id = old.id
    union select target_id from private.catalog_video_publication_policies where catalog_material_id = old.id
    union select target_id from private.catalog_video_deliveries where catalog_material_id = old.id) x;
  if v_jobs is null and v_targets is null then return old; end if;
  delete from private.catalog_update_reconciliations where catalog_material_id = old.id or publication_job_id = any(v_jobs);
  delete from private.catalog_publication_link_receipts where job_id = any(v_jobs);
  delete from private.catalog_video_deliveries where catalog_material_id = old.id;
  delete from private.catalog_video_publication_jobs where catalog_material_id = old.id;
  delete from private.catalog_video_publication_policies where catalog_material_id = old.id;
  -- The targets nothing else names any more leave, their segments first (no cascade).
  select array_agg(target.id) into v_targets from private.catalog_publication_targets target
   where target.id = any(v_targets)
     and not exists (select 1 from private.catalog_video_publication_policies x where x.target_id = target.id)
     and not exists (select 1 from private.catalog_video_publication_jobs x where x.target_id = target.id)
     and not exists (select 1 from private.catalog_video_deliveries x where x.target_id = target.id)
     and not exists (select 1 from private.catalog_growth_video_recipes x where x.base_target_id = target.id);
  delete from private.catalog_publication_target_segments where target_id = any(v_targets);
  delete from private.catalog_publication_targets where id = any(v_targets);
  return old;
end;
$$;
revoke all on function private.space_catalog_publication_removed() from public, anon, authenticated;

commit;
