-- Review of 20261231942000. A delivered readback now settles its round even when the round's
-- pictures could not be checked again (the pool's or the rows' readiness, the pool's use counts);
-- the refusal was only a database warning, which nobody reads. The round's attempt now carries it:
-- `_picturesUnverified: true` in actual_changes. A key with `_` is what
-- service_record_catalog_update_changes keeps, and what analytics reads from the attempt.
--
-- Additive: five fragments of private.publication_legacy_resolve_catalog_reconciliation (the
-- body 20261231942000 left); signature and grants unchanged.
begin;

create function private.patch_function_0297(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_0297_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

select private.patch_function_0297(
  'private.publication_legacy_resolve_catalog_reconciliation(uuid,uuid,text,text)'::regprocedure,
  $f$declare team uuid; attempt uuid; resolved boolean; snapshot jsonb; images jsonb;$f$,
  $r$declare team uuid; attempt uuid; resolved boolean; snapshot jsonb; images jsonb;
  unverified boolean := false; -- 20261231942100$r$);

select private.patch_function_0297(
  'private.publication_legacy_resolve_catalog_reconciliation(uuid,uuid,text,text)'::regprocedure,
  $f$raise warning 'catalog readback delivered: % (uses)', sqlerrm;$f$,
  $r$raise warning 'catalog readback delivered: % (uses)', sqlerrm;
      unverified := true;$r$);

select private.patch_function_0297(
  'private.publication_legacy_resolve_catalog_reconciliation(uuid,uuid,text,text)'::regprocedure,
  $f$raise warning 'catalog readback delivered: % (rows)', sqlerrm;$f$,
  $r$raise warning 'catalog readback delivered: % (rows)', sqlerrm;
        unverified := true;$r$);

select private.patch_function_0297(
  'private.publication_legacy_resolve_catalog_reconciliation(uuid,uuid,text,text)'::regprocedure,
  $f$raise warning 'catalog readback delivered: % (counts)', sqlerrm;$f$,
  $r$raise warning 'catalog readback delivered: % (counts)', sqlerrm;
      unverified := true;$r$);

select private.patch_function_0297(
  'private.publication_legacy_resolve_catalog_reconciliation(uuid,uuid,text,text)'::regprocedure,
  $f$  return resolved;
end$f$,
  $r$  -- 20261231942100: the attempt says its pictures were not checked again.
  if resolved and unverified and attempt is not null then
    update public.team_catalog_update_attempts
       set actual_changes = coalesce(actual_changes, '{}'::jsonb)
                            || jsonb_build_object('_picturesUnverified', true)
     where attempt_id = attempt;
  end if;
  return resolved;
end$r$);

drop function private.patch_function_0297(regprocedure, text, text);

commit;
