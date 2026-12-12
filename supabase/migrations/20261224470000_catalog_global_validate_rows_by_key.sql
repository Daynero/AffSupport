-- Production 2026-11-30 20:03–20:26 UTC: one catalog (243 products, space 2febab06) failed every
-- update with «Google Drive не відповідає», three tries per round, while the other catalogs of
-- the same space updated on schedule.
--
-- The failure was not Drive. Before it writes the sheet, the updater checks the outgoing pool
-- images twice, side by side: service_catalog_global_validate_rows for the rows and
-- service_catalog_image_validate_uses_v3 for the round's recipe, which calls the same function.
-- Both hit the 8-second statement timeout of the API role; the worker names an error it does not
-- know DRIVE_UNAVAILABLE.
--
-- The check found each assignment by `a.id::text = image->>'assignmentId'`. A cast column cannot
-- use the primary key, so the planner walked every open pool catalog of the space and every
-- assignment in it, and stopped at the first match. The space has 134 open pool catalogs and
-- 32 575 assignments: about 21 ms per image, 244 images, twice at once. A catalog whose
-- assignments sit early in that walk passed in time; this one sits late and never did. Every
-- new catalog in a space makes the walk longer for all of them.
--
-- The assignment is now looked up by its key. The id must be the canonical lowercase text of a
-- uuid — the only form the old text comparison ever matched, and the form
-- private.catalog_global_image_json writes — otherwise the image is refused exactly as before.
-- Every other condition is unchanged, and so is the function's signature and grant.
begin;

create or replace function public.service_catalog_global_validate_rows(p_team uuid, p_images jsonb)
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare image jsonb;cfg private.catalog_global_policy%rowtype;v_assignment uuid;
begin
 select * into cfg from private.catalog_global_policy where singleton;
 if not private.catalog_global_is_active(p_team) or jsonb_typeof(p_images) is distinct from 'array' or jsonb_array_length(p_images) not between 1 and 400 then raise exception 'GLOBAL_IMAGE_POLICY_CONFLICT';end if;
 if cfg.serving_revision is distinct from cfg.routing_revision or cfg.serving_verified_at is null or cfg.serving_verified_at<=clock_timestamp()-interval '120 seconds' then raise exception 'GLOBAL_IMAGE_READINESS_UNKNOWN';end if;
 for image in select value from jsonb_array_elements(p_images) loop
  v_assignment := case when image->>'assignmentId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   then (image->>'assignmentId')::uuid end;
  if v_assignment is null or not exists(select 1 from private.catalog_global_assignments a join private.catalog_global_identities c on c.id=a.catalog_id
   join private.catalog_global_images i on i.id=a.image_id join private.catalog_global_aliases u on u.id=a.alias_id
   where a.id=v_assignment and c.team_id=p_team and not c.closed and image=private.catalog_global_image_json(a.id,private.catalog_global_epoch(p_team))
   and i.state='ready' and i.active and i.content_expires_at>clock_timestamp() and i.content_proof_revision=cfg.routing_revision
   and u.state='ready' and u.key_version=any(cfg.accepted_key_versions)) then raise exception 'GLOBAL_IMAGE_READINESS_UNKNOWN';end if;
 end loop;
end $function$;

revoke all on function public.service_catalog_global_validate_rows(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.service_catalog_global_validate_rows(uuid, jsonb) to service_role;

commit;
