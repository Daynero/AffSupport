-- 057 beta acceptance 2026-11-28: the background lane that finishes an R2 catalog creation is
-- actually called.
--
-- drive-ops `/launches/recover` runs the R2 lanes (service_list_space_catalog_completions, T107;
-- service_list_space_catalog_creations, 20261226410000), but the only caller on a schedule — the
-- minute's private.invoke_catalog_updater_worker — posts to it only while
-- private.launch_catalog_recovery_due() is true, and that asked neither listing. On a quiet stack an
-- R2 creation whose variations were all made, or a plain one left unfinished, therefore waited for
-- some unrelated Launch or Drive work to come due (on beta: forever).
--
-- The check is now also due while either R2 listing has an entry. Both are bounded reads of R2
-- spaces only (a join from teams with storage_backend = 'r2'), so a stack without R2 spaces pays one
-- empty index probe a minute. Everything it was due for before, it still is.

do $patch$
declare
  d text;
  needle text := $n$or jsonb_array_length(public.service_list_launch_batch_other_recovery(1))>0$n$;
begin
  select pg_get_functiondef('private.launch_catalog_recovery_due()'::regprocedure) into d;
  if strpos(d, 'service_list_space_catalog_creations') = 0 then
    if strpos(d, needle) = 0 or strpos(substr(d, strpos(d, needle) + 1), needle) > 0 then
      raise exception 'SPACE_RECOVERY_DUE_PATCH_MISSING';
    end if;
    d := replace(d, needle, needle
      || ' or jsonb_array_length(public.service_list_space_catalog_completions(1))>0'
      || ' or jsonb_array_length(public.service_list_space_catalog_creations(1))>0');
    execute d;
  end if;
end $patch$;
