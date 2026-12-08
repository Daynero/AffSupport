-- «Перезаписати оригінал» in an R2 space leaves a catalog's video alone (owner, 2026-12-08).
--
-- A catalog of an R2 space links a public copy of its video's content (050, `source_version` =
-- content id). Overwriting that video gives it a new content id; the catalog's next round then
-- finds no ready copy of it and, before 20261231500000, released the copy its feed still links.
-- Until a catalog can take a new content of its video on its own, a video a live catalog needs is
-- not overwritten: the compression is kept beside it as a copy, as «Зберегти поруч» would.
--
-- «A live catalog needs it» (private.space_material_in_live_catalog):
-- * an active catalog is made from it (team_product_catalogs.video_material_id);
-- * an active catalog links a public copy of it (catalog_video_r2_uses);
-- * an active catalog's publication still has to link it (a publication target or one of its
--   segments, 20261226300000 / 20261226330000);
-- * a catalog being made right now names it (catalog_generation_intents not yet registered, or a
--   set of re-stitched variations still preparing, 20261226250000).
--
-- Where it is decided:
-- 1. At start, by the space-storage function (service_space_material_in_live_catalog): the run
--    is opened as a copy beside the source, with no overwrite intent at all.
-- 2. At the commit, for a catalog that appeared while the run was compressing: the output is
--    inserted beside the source under a free name instead of being swapped in; the admit of known
--    content does the same, and the quota no longer counts on the original's bytes.
-- 3. The finalize of an overwrite run whose output was kept beside finalizes it as the copy it
--    became (processed_from), instead of refusing it.
--
-- The three bodies of 20261231100000 are changed by exact replacement of one anchored fragment
-- each (every later patch they carry stays). No new table and no new column: no cleanup fence.

-- 1. The question -------------------------------------------------------------------------------

create function private.space_material_in_live_catalog(p_team uuid, p_material uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
      select 1 from public.team_product_catalogs catalog
      join public.team_materials record on record.id = catalog.material_id and record.team_id = catalog.team_id
      where catalog.team_id = p_team and catalog.video_material_id = p_material
        and record.lifecycle = 'active')
    or exists (
      select 1 from private.catalog_video_r2_uses use
      join public.team_materials record on record.id = use.catalog_material_id
      where use.team_id = p_team and use.source_material_id = p_material
        and record.lifecycle = 'active')
    or exists (
      select 1 from private.catalog_video_publication_policies policy
      join public.team_materials record on record.id = policy.catalog_material_id and record.team_id = policy.team_id
      join private.catalog_publication_targets target on target.id = policy.target_id and target.team_id = policy.team_id
      where policy.team_id = p_team and record.lifecycle = 'active'
        and (target.source_material_id = p_material
             or exists (
               select 1 from private.catalog_publication_target_segments segment
               where segment.target_id = target.id and segment.source_material_id = p_material)))
    or exists (
      select 1 from private.catalog_generation_intents intent
      where intent.team_id = p_team and intent.video_material_id = p_material
        and intent.state not in ('registered', 'canceled', 'cleanup_pending'))
    or exists (
      select 1 from private.space_catalog_variant_sets variant_set
      where variant_set.team_id = p_team and variant_set.source_material_id = p_material
        and variant_set.state = 'preparing');
$$;

-- What space-storage asks before it opens an overwrite run.
create function public.service_space_material_in_live_catalog(p_team uuid, p_material uuid, p_actor uuid)
returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_space_actor(p_team, p_actor, 'process');
  return private.space_material_in_live_catalog(p_team, p_material);
end;
$$;

-- A name no active file of the folder has (case-insensitively): the name itself, or
-- «stem (n).ext» with the lowest free n, as the page's conflict plan names a kept copy.
create function private.space_free_material_name(p_team uuid, p_parent uuid, p_name text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  v_ext text := coalesce(substring(p_name from '(\.[^./]{1,32})$'), '');
  v_stem text;
  v_try text := p_name;
  n integer := 1;
begin
  if v_ext <> '' and char_length(v_ext) = char_length(p_name) then v_ext := ''; end if;
  v_stem := left(p_name, char_length(p_name) - char_length(v_ext));
  while exists (
    select 1 from public.team_materials material
    where material.team_id = p_team and material.connection_id is null
      and material.parent_folder_id = p_parent::text and material.lifecycle = 'active'
      and lower(material.name) = lower(v_try)) loop
    n := n + 1;
    if n > 1000 then raise exception 'NAME_CONFLICT' using errcode = '55000'; end if;
    v_try := v_stem || ' (' || n::text || ')' || v_ext;
  end loop;
  return v_try;
end;
$$;

-- 2. One anchored replacement in a function's own definition -----------------------------------

create function private.patch_function_1231a(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_1231A_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

-- 3. The commit keeps the output beside a catalog's video --------------------------------------

select private.patch_function_1231a(
  'public.service_complete_space_upload(uuid,uuid,uuid,jsonb)'::regprocedure,
  $find$      return jsonb_build_object('kind', 'rejected', 'code', v_refusal);
    end if;
  end if;
$find$,
  $repl$      return jsonb_build_object('kind', 'rejected', 'code', v_refusal);
    end if;
  end if;

  -- r2_overwrite_catalog (20261231400000): a source a live catalog needs keeps its bytes; the
  -- output lands beside it, under a free name, as a copy.
  if v_replace.material_id is not null
     and private.space_material_in_live_catalog(p_team, v_replace.material_id) then
    select null::uuid as material_id, null::text as expected_content_id into v_replace;
    u.name := private.space_free_material_name(p_team, v_parent, u.name);
  end if;
$repl$);

-- 4. So does the admit of known content, and the quota counts no credit for it -----------------

select private.patch_function_1231a(
  'public.service_admit_space_upload(uuid,jsonb)'::regprocedure,
  $find$  if found and v_object.byte_size = v_bytes then
    if v_replace.material_id is not null then
$find$,
  $repl$  if found and v_object.byte_size = v_bytes then
    -- r2_overwrite_catalog (20261231400000): kept beside a source a live catalog needs.
    if v_replace.material_id is not null
       and private.space_material_in_live_catalog(v_team, v_replace.material_id) then
      select null::uuid as material_id, null::text as expected_content_id into v_replace;
      v_name := private.space_free_material_name(v_team, v_parent, v_name);
    end if;
    if v_replace.material_id is not null then
$repl$);

select private.patch_function_1231a(
  'public.service_admit_space_upload(uuid,jsonb)'::regprocedure,
  $find$    + case when v_replace.material_id is null then 0
$find$,
  $repl$    + case when v_replace.material_id is null
                or private.space_material_in_live_catalog(v_team, v_replace.material_id) then 0
$repl$);

-- 5. The finalize takes an overwrite kept beside as the copy it became -------------------------

select private.patch_function_1231a(
  'public.service_finalize_space_process_output(uuid,uuid,uuid)'::regprocedure,
  $find$  if i.version_of_material_id is not null then
    if u.result_material_id <> i.version_of_material_id then
      raise exception 'WRONG_STATE' using errcode = '55000';
    end if;
$find$,
  $repl$  -- r2_overwrite_catalog (20261231400000): an overwrite whose output was kept beside its
  -- source (a live catalog needs the source) finalizes below, as the copy it became.
  if i.version_of_material_id is not null and u.result_material_id = i.version_of_material_id then
$repl$);

drop function private.patch_function_1231a(regprocedure, text, text);

revoke all on function private.space_material_in_live_catalog(uuid, uuid),
  private.space_free_material_name(uuid, uuid, text)
  from public, anon, authenticated, service_role;
revoke all on function public.service_space_material_in_live_catalog(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.service_space_material_in_live_catalog(uuid, uuid, uuid) to service_role;
