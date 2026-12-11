-- Review of 20261231910000 (R2 reconciliation), point 3.
--
-- A readback that finds the round's marker in the catalog (`delivered`) settles the round through
-- service_resolve_catalog_reconciliation. Before it completes the round, the legacy resolve checks
-- the round's pictures again: the pool recipe of the round (service_catalog_image_validate_uses_v3
-- → service_catalog_global_validate_rows) and the rows' pictures (validate_rows_v2), and the
-- completion checks the rows once more (the image wrapper of service_complete_catalog_update).
-- Those checks ask whether a picture may be handed out *now*: still `ready` and active, the same
-- epoch and routing revision, content not expired. For a round a day or two old that is often no
-- longer so, and then the check raised (GLOBAL_IMAGE_READINESS_UNKNOWN) on every readback, for
-- ever: the feed or the sheet holds the round's write, and the round could never say so.
--
-- What was written is a fact; whether its pictures could be issued today is not a question about
-- it. On `delivered` a refusal of these picture checks no longer stops the settlement: it is
-- logged as a warning and the round completes from its frozen snapshot. Confirming the pool's use
-- counts (finalize_uses_v3) is tried, and its failure does not stop it either. Only codes of the
-- picture checks are let through (GLOBAL_IMAGE_*, IMAGE_*, CATALOG_IMAGE_*); anything else still
-- raises. `unchanged` and every ordinary (non-readback) completion check as before.
--
-- Additive: three fragments of private.publication_legacy_resolve_catalog_reconciliation, one of
-- private.nonvideo_legacy_complete_catalog_update and one of public.service_complete_catalog_update
-- (its native non-video branch of a video round); signatures and grants unchanged. The flag
-- between them is transaction-local (set_config(..., true)) and names the catalog.
begin;

create function private.patch_function_0296(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_0296_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

select private.patch_function_0296(
  'private.publication_legacy_resolve_catalog_reconciliation(uuid,uuid,text,text)'::regprocedure,
  $f$  if p_outcome='delivered' and attempt is not null then
    perform public.service_catalog_image_validate_uses_v3(team,attempt);
  end if;$f$,
  $r$  -- 20261231942000: a delivered write is settled even when its pictures could not be issued now.
  if p_outcome='delivered' then
    perform pg_catalog.set_config('soty.catalog_readback_delivered', p_item::text, true);
  end if;
  if p_outcome='delivered' and attempt is not null then
    begin
      perform public.service_catalog_image_validate_uses_v3(team,attempt);
    exception when others then
      if sqlerrm !~ '^(GLOBAL_IMAGE|IMAGE|CATALOG_IMAGE)_' then raise; end if;
      raise warning 'catalog readback delivered: % (uses)', sqlerrm;
    end;
  end if;$r$);

select private.patch_function_0296(
  'private.publication_legacy_resolve_catalog_reconciliation(uuid,uuid,text,text)'::regprocedure,
  $f$      perform public.service_catalog_image_validate_rows_v2(team,images);$f$,
  $r$      begin
        perform public.service_catalog_image_validate_rows_v2(team,images);
      exception when others then
        if sqlerrm !~ '^(GLOBAL_IMAGE|IMAGE|CATALOG_IMAGE)_' then raise; end if;
        raise warning 'catalog readback delivered: % (rows)', sqlerrm;
      end;$r$);

select private.patch_function_0296(
  'private.publication_legacy_resolve_catalog_reconciliation(uuid,uuid,text,text)'::regprocedure,
  $f$    perform public.service_catalog_image_finalize_uses_v3(team,attempt,true);$f$,
  $r$    begin
      perform public.service_catalog_image_finalize_uses_v3(team,attempt,true);
    exception when others then
      raise warning 'catalog readback delivered: % (counts)', sqlerrm;
    end;$r$);

select private.patch_function_0296(
  'private.nonvideo_legacy_complete_catalog_update(uuid,text,integer,uuid,integer,jsonb)'::regprocedure,
  $f$  perform public.service_catalog_image_validate_rows_v2(team,images);$f$,
  $r$  -- 20261231942000: a readback of a delivered write completes what is already written.
  if pg_catalog.current_setting('soty.catalog_readback_delivered', true) is distinct from p_item::text then
   perform public.service_catalog_image_validate_rows_v2(team,images);
  end if;$r$);

-- The public completion's own branch for a native non-video write in a video round (20261207177000)
-- checks the rows too.
select private.patch_function_0296(
  'public.service_complete_catalog_update(uuid,text,integer,uuid,integer,jsonb)'::regprocedure,
  $f$ if jsonb_array_length(images)>0 then perform public.service_catalog_image_validate_rows_v2(item.team_id,images);end if;$f$,
  $r$ -- 20261231942000: a readback of a delivered write completes what is already written.
 if jsonb_array_length(images)>0 and pg_catalog.current_setting('soty.catalog_readback_delivered',true) is distinct from p_item::text then perform public.service_catalog_image_validate_rows_v2(item.team_id,images);end if;$r$);

drop function private.patch_function_0296(regprocedure, text, text);

commit;
