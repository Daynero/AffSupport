-- 1.8.2 feedback: in a team the catalog name template was one for all, and everyone wanted their
-- own. A member may now send their own catalog template with a launch, a bulk launch or a quick
-- catalog batch. The space's template stays the shared standard: it is used whenever none is sent.
-- The own template is checked by the same validator as the space's, and it is frozen with the
-- request exactly where the space's was frozen before, so recovery and replays name the catalog
-- the same way.

-- The own catalog template, or null when none was sent; anything else is refused.
create function private.personal_catalog_name_template(p_value jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_value is null then
    return null;
  end if;
  if pg_catalog.jsonb_typeof(p_value) is distinct from 'array'
     or pg_catalog.octet_length(p_value::text) > 8192
     or not private.launch_name_template_valid(p_value, array[
       'creative', 'creativeCount', 'variant', 'ordinal', 'date', 'offer', 'buyer'
     ]) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  return p_value;
end;
$$;
revoke all on function private.personal_catalog_name_template(jsonb) from public, anon, authenticated;

-- Launches: the own template rides in the preview (`catalogNameTemplate`) and replaces the space's
-- catalog template in the generation's snapshot. The snapshot is what the catalog step and the
-- frozen catalog name read (service_launch_name_template_context with a generation). A space with
-- no saved templates gets a snapshot too when an own template is sent; its campaign stays null
-- (the standing campaign name), and its version 1 is only a label: nothing compares it.
create or replace function public.service_accept_launch_generation_before_video(
  p_team uuid, p_launch uuid, p_actor uuid, p_expected_version text, p_key text,
  p_digest text, p_config jsonb, p_sources jsonb, p_preview jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  accepted jsonb;
  templates private.launch_name_templates%rowtype;
  personal jsonb;
  snapshot boolean := false;
begin
  if p_actor is null or not private.can(p_team, 'edit', p_actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_key is null or p_key !~ '^[A-Za-z0-9_-]{8,200}$' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- 20261231960000: the member's own catalog template, validated before anything is admitted.
  personal := private.personal_catalog_name_template(p_preview->'catalogNameTemplate');

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_team::text || p_key, 0));
  if exists (
    select 1 from private.launch_canceled_requests where team_id = p_team and request_key = p_key
  ) then
    raise exception 'PROCESS_CANCELED' using errcode = '55000';
  end if;

  if p_preview ? 'nameTemplateVersion' and not exists (
    select 1 from public.team_launch_generations where team_id = p_team and request_key = p_key
  ) then
    -- This read is the settings decision point. Copy the row now so a later save
    -- does not change the accepted payload or add a lock to the batch's child ordering.
    select * into templates from private.launch_name_templates where team_id = p_team;
    if p_preview->'nameTemplateVersion' is distinct from
       coalesce(to_jsonb(templates.version::text), 'null'::jsonb) then
      raise exception 'LAUNCH_VERSION_CONFLICT' using errcode = 'PT409';
    end if;
    snapshot := templates.version is not null or personal is not null;
  end if;

  accepted := public.service_accept_launch_generation_unfenced(
    p_team, p_launch, p_actor, p_expected_version, p_key, p_digest, p_config, p_sources, p_preview
  );

  if snapshot and accepted->>'replayed' = 'false' then
    insert into private.launch_name_template_snapshots(
      generation_id, team_id, template_version, campaign, catalog
    ) values (
      (accepted->>'id')::uuid, p_team, coalesce(templates.version, 1), templates.campaign,
      coalesce(personal, templates.catalog)
    );
  end if;
  return accepted;
end;
$$;

-- Quick catalog batches: each request may carry `catalogNameTemplate`. It is checked like the
-- space's, frozen into the row's `nameSnapshot` in place of the space's template, and not kept in
-- the stored request (the worker reads only the snapshot).
create function private.patch_function_0231196(
  p_target regprocedure, p_find text, p_replace text, p_expected integer
) returns void language plpgsql set search_path to '' as $$
declare
  body text := pg_catalog.pg_get_functiondef(p_target);
  found integer := (pg_catalog.length(body) - pg_catalog.length(pg_catalog.replace(body, p_find, '')))
                   / pg_catalog.length(p_find);
begin
  if found <> p_expected then
    raise exception 'PERSONAL_TEMPLATE_ANCHOR % in %: % found, % expected', p_find, p_target, found, p_expected;
  end if;
  execute pg_catalog.replace(body, p_find, p_replace);
end $$;

select private.patch_function_0231196(
  'public.service_admit_quick_catalogs(uuid,uuid,uuid,jsonb)'::regprocedure,
  $f$       or request ?| array['idempotencyKey', 'replacesMaterialId', 'restitchOperationId', 'nameSnapshot']$f$,
  $r$       or request ?| array['idempotencyKey', 'replacesMaterialId', 'restitchOperationId', 'nameSnapshot']
       -- 20261231960000: a member's own catalog template is checked like the space's.
       or (request ? 'catalogNameTemplate'
           and private.personal_catalog_name_template(request->'catalogNameTemplate') is null)$r$,
  1);
select private.patch_function_0231196(
  'public.service_admit_quick_catalogs(uuid,uuid,uuid,jsonb)'::regprocedure,
  $f$      private.catalog_request_capped(request, private.catalog_product_cap(p_team)) || jsonb_build_object('nameSnapshot', jsonb_build_object($f$,
  $r$      (private.catalog_request_capped(request, private.catalog_product_cap(p_team)) - 'catalogNameTemplate') || jsonb_build_object('nameSnapshot', jsonb_build_object($r$,
  1);
select private.patch_function_0231196(
  'public.service_admit_quick_catalogs(uuid,uuid,uuid,jsonb)'::regprocedure,
  $f$'catalog', t.catalog,$f$,
  $r$'catalog', coalesce(private.personal_catalog_name_template(request->'catalogNameTemplate'), t.catalog),$r$,
  1);

drop function private.patch_function_0231196(regprocedure, text, text, integer);
