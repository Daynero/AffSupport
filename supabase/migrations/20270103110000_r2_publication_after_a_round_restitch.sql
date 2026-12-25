-- Vady a78c4de6, production 2026-12-14 (space «DreamTeam (R2)»): a catalog that a round had
-- re-stitched grew while the computer was silent. The round kept the video, so the two new rows
-- waited for the publication lane — and every job of it answered 'blocked' with no reason, for good.
--
-- Why: a re-stitch made by a round (20261231830000) has no creation, so no `initialVideoPlan`.
-- Both R2 publication contexts asked for that plan whenever the catalog had a ready set.
--
-- What changes, for a set made by a round (`round_catalog_id`) only:
-- * the context answers the set's variations with `keepLinked`: the round wrote the rows'
--   addresses itself, so the publication keeps each one and gives the other rows one in turn
--   (catalog-updater/space-publication.ts, deployed before this migration);
-- * in a one-video catalog, a set of another video than the publication's does not speak for it;
-- * the jobs this fault left blocked wait again.
-- A set made by a creation answers exactly as before.
--
-- The functions are changed by exact replacement of anchored fragments, so a definition that moved
-- under this migration fails loudly here. Forward-only.
begin;

create function private.space_round_set_sources(p_team uuid, p_actor uuid, p_set uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r record; v_link jsonb; v_sources jsonb := '[]'::jsonb;
begin
  for r in select v.output_material_id from private.space_catalog_variants v where v.set_id = p_set order by v.ordinal loop
    if r.output_material_id is null then return null; end if;
    v_link := public.service_space_catalog_video_link(p_team, p_actor, r.output_material_id);
    v_sources := v_sources || jsonb_build_array(jsonb_build_object('materialId', r.output_material_id,
      'url', v_link ->> 'url', 'sourceVersion', v_link ->> 'sourceVersion', 'ready', v_link ->> 'state' = 'ready'));
  end loop;
  return nullif(v_sources, '[]'::jsonb);
end;
$$;
revoke all on function private.space_round_set_sources(uuid, uuid, uuid) from public, anon, authenticated, service_role;

create function private.patch_function_70103110000(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text := pg_catalog.pg_get_functiondef(p_function);
begin
  if strpos(d, p_find) = 0 then raise exception 'ROUND_SET_PATCH_MISSING %', p_function; end if;
  execute replace(d, p_find, p_replace);
end;
$$;

select private.patch_function_70103110000(
  'public.service_space_catalog_publication_context(uuid,uuid)'::regprocedure,
  $find$  if s.id is not null then
    select i.checkpoint -> 'initialVideoPlan' into plan$find$,
  $repl$  -- A round's re-stitch of another video than this publication's does not speak for it.
  if s.round_catalog_id is not null and s.source_material_id is distinct from t.source_material_id then
    s := null;
  end if;
  if s.round_catalog_id is not null then
    v_sources := private.space_round_set_sources(j.team_id, j.actor_id, s.id);
    if v_sources is null then return jsonb_build_object('state', 'blocked'); end if;
  elsif s.id is not null then
    select i.checkpoint -> 'initialVideoPlan' into plan$repl$);

select private.patch_function_70103110000(
  'public.service_space_catalog_publication_context(uuid,uuid)'::regprocedure,
  $find$case when s.id is null then '{}'::jsonb else jsonb_build_object($find$,
  $repl$case when s.id is null then '{}'::jsonb
         when s.round_catalog_id is not null then jsonb_build_object('keepLinked', true)
         else jsonb_build_object($repl$);

select private.patch_function_70103110000(
  'private.space_catalog_creatives_publication_context(uuid,uuid,uuid,uuid,uuid,text,integer)'::regprocedure,
  $find$    if s.id is not null then
      -- A re-stitched video:$find$,
  $repl$    if s.round_catalog_id is not null then
      v_sources := private.space_round_set_sources(p_team, p_actor, s.id);
      if v_sources is null then return jsonb_build_object('state', 'blocked'); end if;
      v_segments := v_segments || jsonb_build_array(jsonb_build_object(
        'ordinal', g.ordinal, 'kind', g.kind, 'rowStart', g.row_start, 'rowCount', g.row_count,
        'sources', v_sources, 'keepLinked', true));
    elsif s.id is not null then
      -- A re-stitched video:$repl$);

drop function private.patch_function_70103110000(regprocedure, text, text);

-- The jobs left blocked with no reason: nothing was dispatched, so they simply wait again.
update private.catalog_video_publication_jobs j
   set state = 'waiting', blocked_reason = null, worker_id = null, lease_until = null,
       next_attempt_at = clock_timestamp()
  from private.catalog_video_publication_policies p
 where p.catalog_material_id = j.catalog_material_id and p.team_id = j.team_id and p.revision = j.revision
   and j.state = 'blocked' and j.blocked_reason is null and j.writer_fence is null and j.dispatched_at is null
   and private.space_is_r2(j.team_id)
   and exists (select 1 from private.space_catalog_variant_sets s
                where s.catalog_material_id = j.catalog_material_id and s.team_id = j.team_id
                  and s.round_catalog_id is not null and s.state = 'ready');

commit;
