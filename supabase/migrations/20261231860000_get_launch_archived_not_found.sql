-- Production 1.8.2 click test (2026-12-09): a launch deleted with the bin in its dialog still
-- opened by its address with all its content; only a second delete said «Цього вже немає». The
-- delete itself had gone through (archive_launch sets archived_at, and the second attempt is
-- refused NOT_FOUND because of it), but get_launch read the row without looking at archived_at.
--
-- Now get_launch refuses a deleted launch with NOT_FOUND (P0002), with or without p_revision, as
-- save_launch_draft, archive_launch and list_launches already treat it. The page shows
-- «Цього вже немає» for NOT_FOUND already. No caller reads a deleted launch on purpose (web,
-- assistant and drive-ops edges, cancel_launch_generation's readback; checked on release/1.8.2):
-- launch chips in tasks read list_launches, history reads its own function, and there is no
-- restore of a deleted launch.
--
-- The read is in private.get_launch_pre_assignment, the innermost body of the get_launch chain
-- (20261206148000 → 20261207099000 → 20261207400700 and the patches after). It is changed by exact
-- replacement of one anchored fragment (marker `20261231860000`), so a definition that moved under
-- this migration fails loudly here. Applying it twice changes nothing. Writes no rows.
-- Forward-only; ROLLBACK.md names the reverse step.
begin;

create function private.patch_function_1231860(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  -- Applied already: this very replacement is in the body.
  if pg_catalog.strpos(d, p_replace) > 0 then return; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_1231860_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

select private.patch_function_1231860(
  'private.get_launch_pre_assignment(uuid,uuid,uuid)'::regprocedure,
  $find$select * into r from public.team_launches where team_id=p_team and id=p_launch;$find$,
  $repl$select * into r from public.team_launches where team_id=p_team and id=p_launch and archived_at is null; -- 20261231860000: a deleted launch is not found$repl$);

drop function private.patch_function_1231860(regprocedure, text, text);

commit;
