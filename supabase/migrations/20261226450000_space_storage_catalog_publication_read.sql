-- 057 beta acceptance 2026-11-28: the publication read of a catalog of an R2 space.
--
-- A catalog without a publication policy (its link published at creation) is read by
-- service_read_catalog_publication with the version of its video, from
-- private.catalog_publication_source_version: the Drive file id and Drive version or checksum. A
-- file of an R2 space has neither, so the read answered SOURCE_CHANGED and a created R2 catalog
-- said «the publication of its links is not confirmed» for good (the manager's publication note
-- too).
--
-- For a file of an R2 space the version is now its space version — `space-v1:<content id>` of its
-- committed original (private.space_catalog_publication_source_version, 20261226300000), which
-- private.catalog_publication_source_matches already compares. Anything else of an R2 space (a
-- folder, an unknown row) is SOURCE_CHANGED as before. A Drive material takes exactly the path it
-- took: the new branch is reached only for a row without a Drive connection in an R2 space.

do $patch$
declare
  d text;
  needle text := $n$ if m.id is null or (m.drive_file_id !~ '^[A-Za-z0-9_-]+$' or length(m.drive_file_id)>256) then raise exception 'SOURCE_CHANGED' using errcode='55000';end if;$n$;
begin
  select pg_get_functiondef('private.catalog_publication_source_version(uuid,uuid,boolean)'::regprocedure) into d;
  if strpos(d, 'space_catalog_publication_source_version') = 0 then
    if strpos(d, needle) = 0 then raise exception 'SPACE_PUBLICATION_VERSION_PATCH_MISSING'; end if;
    d := replace(d, needle, $r$ if m.id is not null and m.connection_id is null and private.space_is_r2(p_team) then
  canonical := private.space_catalog_publication_source_version(m.id, p_team);
  if canonical is null then raise exception 'SOURCE_CHANGED' using errcode='55000';end if;
  return canonical;
 end if;
$r$ || needle);
    execute d;
  end if;
end $patch$;
