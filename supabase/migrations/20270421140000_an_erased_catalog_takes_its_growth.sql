-- A catalog of an R2 space that ever got «add products» could not be erased from the trash: its rows in
-- private.catalog_growth_video_recipes name the catalog with no cascade, and the trigger that lets the
-- catalog's publication go did not know them (23503, the row was told as held; Vady 59c0c9aa, 2026-12-30).
-- private.catalog_variant_round_snapshots held a catalog the same way.
--
-- Laid, it erases nothing: the trigger runs only when a catalog is erased, by a person or by its term.
-- Drive spaces leave the trigger on its first line, as before.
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
    union select target_id from private.catalog_video_deliveries where catalog_material_id = old.id
    union select base_target_id from private.catalog_growth_video_recipes where catalog_material_id = old.id) x;
  -- What «add products» and a round of variations wrote down for this catalog names the catalog and its
  -- attempts with no cascade.
  delete from private.catalog_growth_video_recipes where catalog_material_id = old.id;
  delete from private.catalog_variant_round_snapshots where catalog_material_id = old.id;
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
