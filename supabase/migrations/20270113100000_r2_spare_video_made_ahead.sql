-- The next video of an R2 catalog with a publication is made before its round, not during it.
--
-- Production 2026-12-17 (casper, R2, twelve catalogs on a 3 h schedule; Vady 8c289605): most
-- scheduled rounds ended «partial» with no reason. Every catalog of the space has a publication
-- policy. `private.catalog_restitch_job_blockers` (20261208110000) answers `job_leased` for such a
-- catalog whenever no round of it is running — a Drive rule, where a publication writes the video.
-- So the spare job sat `queued` and the member's computer could take it only in the two minutes a
-- round was open; the round had already gone by then.
--
-- In R2 a round of a one-video catalog writes a ready spare over a settled publication
-- (20261230900000, 20261231990000: «keeps its spare, made ahead of the round»). The refusal is
-- lifted exactly there: R2 space, video count 1 (checked in the same condition), one creative, no
-- ready set of several variations, publication not held and no publication job under way.
-- Drive, several creatives, several variations and a held or pending publication are unchanged.
--
-- Forward-only; ROLLBACK.md names the reverse steps. Applying it twice changes nothing.
begin;

create or replace function private.catalog_r2_spare_made_ahead(p_catalog uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.team_product_catalogs as record
    where record.material_id = p_catalog
      and private.space_is_r2(record.team_id)
      and private.catalog_multi_creative_kind(p_catalog) is null
      and not exists (
        select 1 from private.space_catalog_variant_sets as variant_set
        where variant_set.catalog_material_id = p_catalog and variant_set.state = 'ready'
          and variant_set.variant_count > 1)
      and not exists (
        select 1 from private.catalog_video_publication_policies as policy
        where policy.catalog_material_id = p_catalog and policy.mode = 'held')
      and not exists (
        select 1 from private.catalog_video_publication_jobs as job
        where job.catalog_material_id = p_catalog and job.state not in ('published', 'superseded'))
  );
$$;

revoke all on function private.catalog_r2_spare_made_ahead(uuid) from public, anon, authenticated, service_role;

do $patch$
declare
  target constant regprocedure := 'private.catalog_restitch_job_blockers(uuid)'::regprocedure;
  find constant text :=
    'or exists(select 1 from private.catalog_video_publication_policies pol where pol.catalog_material_id=p_catalog))))then ''job_leased''end';
  repl constant text :=
    'or(exists(select 1 from private.catalog_video_publication_policies pol where pol.catalog_material_id=p_catalog) and not private.catalog_r2_spare_made_ahead(p_catalog)))))then ''job_leased''end';
  body text := pg_catalog.pg_get_functiondef(target);
  found integer;
begin
  if pg_catalog.strpos(body, repl) > 0 then return; end if;
  found := (pg_catalog.length(body) - pg_catalog.length(pg_catalog.replace(body, find, '')))
           / pg_catalog.length(find);
  if found <> 1 then
    raise exception 'PATCH_13100000_ANCHOR: % (% found, 1 expected)', target, found;
  end if;
  execute pg_catalog.replace(body, find, repl);
end
$patch$;

commit;
