-- A cancelled catalog round, or a cancelled creation of the catalog's first videos, no longer
-- holds every later round's videos.
--
-- Production 2026-11-30 (catalog 01dc1956, prod 1.7.2): a round with new videos was cancelled on
-- 27.11. private.hold_catalog_updater_variant_publication saved the catalog's publication policy as
-- 'held' so the cancelled set would not be published. A new round copies the policy's mode into its
-- request, so every later round was 'held' too: its videos were made and the ordinary rows written,
-- but nothing published the video cells, no delivery was recorded, and
-- service_settle_catalog_variant_deliveries never closed the round. The row stayed on
-- «Зберігаємо завершене оновлення…»; cancelling it held the policy again.
--
-- Production 2026-12-04 (DreamTeam, three catalogs): the same trap from the other door. The
-- creation of a catalog's first videos was cancelled (service_cancel_initial_catalog_video holds
-- the original pending publication); the person ran an update, its videos were made, and the round
-- hung on finalizing because it had copied 'held'.
--
-- Now a round takes 'immediate' instead of 'held' when the policy was held by a cancellation, not
-- by a person: its current job's command is the publication request or cancel of a cancelled
-- round of this catalog, or the cancellation of the catalog's first videos. A hold the person
-- chose in the publication dialog has its own command and stays.
--
-- (This file was written on 2026-11-30 as 20261224420000 on a branch that was never merged; the
-- 079 line took that number for another migration, so it lands here.)
--
-- No table or column changes; two functions are patched in place at one anchor each.
-- Rollback: patch the two anchors back to coalesce(<mode>,'immediate') and drop
-- private.catalog_round_publication_mode(uuid,text).
begin;

create function private.catalog_round_publication_mode(p_catalog uuid, p_mode text)
returns text language sql stable security definer set search_path = '' as $$
  select case
    when p_mode = 'held' and exists (
      select 1
      from private.catalog_video_publication_policies p
      join private.catalog_video_publication_jobs j
        on j.catalog_material_id = p.catalog_material_id and j.revision = p.revision
      where p.catalog_material_id = p_catalog and p.mode = 'held'
        and (
          exists (
            select 1 from private.catalog_updater_variant_requests v
            where v.catalog_material_id = p.catalog_material_id
              and v.canceled_at is not null
              and j.command_id in (v.publication_cancel_id, v.publication_request_id))
          or exists (
            select 1 from private.catalog_initial_video_cancellations c
            where c.request_id = j.command_id and c.team_id = p.team_id))
    ) then 'immediate'
    else coalesce(p_mode, 'immediate')
  end;
$$;
revoke all on function private.catalog_round_publication_mode(uuid, text) from public, anon, authenticated, service_role;

create function private.patch_function_042h(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_042H_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

-- A manual round (the run button with a variant count).
select private.patch_function_042h(
  'public.service_accept_catalog_updater_variants(uuid,uuid,uuid,uuid,integer,bigint,uuid)'::regprocedure,
  $find$publication_mode=coalesce(policy_snapshot.mode,'immediate')$find$,
  $repl$publication_mode=private.catalog_round_publication_mode(p_catalog,policy_snapshot.mode)$repl$);

-- A scheduled or manager round adopted by the computer.
select private.patch_function_042h(
  'public.service_adopt_catalog_variant_round(uuid,uuid,uuid,uuid,uuid)'::regprocedure,
  $find$coalesce(policy.mode,'immediate'),policy.due_at$find$,
  $repl$private.catalog_round_publication_mode(p_catalog,policy.mode),policy.due_at$repl$);

drop function private.patch_function_042h(regprocedure, text, text);
commit;
