-- Production 2026-12-04 (RARA, «MA 140_v1_catalog»): the catalog was put in the bin at 11:18
-- with a publication scheduled for 22:00. Its job stayed 'waiting', and every 30 seconds the
-- worker claimed it, asked for its cells and was refused SOURCE_CHANGED (the sheet is not active
-- any more) — about 1 300 refusals until the publication time, after which the ten-minute bound
-- (20261224420000) would end it. A job that is not due starts no clock, by design.
--
-- A catalog that is not active has nothing to prepare: the claim now leaves its job alone. The
-- job is not closed — a catalog brought back from the bin finds its publication waiting as it
-- was, and a catalog deleted for good takes its jobs with it through the cleanup that already
-- exists.
--
-- Additive: the claim is patched at one seam and refuses to apply if the seam has moved.
-- Rollback: replace the added condition with nothing (the body before this migration).
begin;

do $patch$
declare
  d text;
  needle text := $find$and not exists(select 1 from private.catalog_publication_cell_writes prepared where prepared.job_id=j.id) order by$find$;
begin
  select pg_get_functiondef('public.service_claim_catalog_publication_preparations(uuid,integer)'::regprocedure) into d;
  if strpos(d, 'publication_skips_gone_catalog') > 0 then return; end if;
  if (length(d) - length(replace(d, needle, ''))) / length(needle) <> 1 then
    raise exception 'PUBLICATION_PREPARATION_CLAIM_SEAM_CHANGED';
  end if;
  d := replace(d, needle, $add$and not exists(select 1 from private.catalog_publication_cell_writes prepared where prepared.job_id=j.id)
   -- publication_skips_gone_catalog: a catalog in the bin or gone from Drive has nothing to prepare.
   and exists(select 1 from public.team_materials sheet where sheet.id=j.catalog_material_id and sheet.lifecycle='active') order by$add$);
  execute d;
end $patch$;

commit;
