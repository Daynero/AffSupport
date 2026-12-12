-- A pool picture whose serving check failed once is checked again in a minute, not fifteen
-- (owner, 2026-12-05: quick catalogs failed with «Картинку ще не підтверджено за публічним
-- посиланням» while eight were made at once).
--
-- One failed probe of one picture set it to `unknown` for fifteen minutes, and every catalog
-- that drew it was refused (GLOBAL_IMAGE_READINESS_UNKNOWN) for that whole time — the URL itself
-- answered 200 (incident 2026-11-30). The probe runs every 30 s, eight pictures a run; a picture
-- that is really broken costs one probe a minute.

create function private.patch_function_0287(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_0287_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

select private.patch_function_0287(
  'public.service_catalog_global_work(text,text,jsonb)'::regprocedure,
  $f$set state='unknown',next_probe_at=clock_timestamp()+interval '15 minutes' where id=i.id$f$,
  $r$set state='unknown',next_probe_at=clock_timestamp()+interval '1 minute' where id=i.id$r$);

-- Pictures waiting out the old fifteen minutes are due now.
update private.catalog_global_images
   set next_probe_at = clock_timestamp()
 where state = 'unknown' and active and next_probe_at > clock_timestamp();

drop function private.patch_function_0287(regprocedure, text, text);
