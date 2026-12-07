-- The quick catalog receipt names the stage a pending or running row is at (perf/catalog-big
-- for perf-launch-ux, 2026-12-07).
--
-- After «Перезашиваємо N з M» the page could only say «Створюється»: the wait for the videos'
-- public R2 copies and the build/registration of the catalog looked the same. Each pending or
-- running row now carries `stage`:
--   restitching — a re-stitch set of its creation is still being made;
--   copying     — a public R2 copy of one of its videos (the source, or a re-stitched output)
--                 is planned, uploading or verifying;
--   registering — its videos are ready and the catalog is being built and registered.
-- Null when the row's creation has not begun, or is finished. Reads only: the row's intent by
-- its unique (team_id, request_key), the team's copies in flight by (team_id, state), and the
-- creation's re-stitch outputs by catalog_intent_id. The page treats a missing or unknown value
-- as before.
--
-- The receipt is patched in place (the field added beside `state`), not replaced, so another
-- branch's fields in the live body (perf/pickup) stay as they are.

begin;

create function private.quick_catalog_row_stage(p_team uuid, p_actor uuid, p_child_key uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when i.id is null or i.state in ('registered', 'canceled') then null
    when exists (select 1 from private.space_catalog_variant_sets s
                  where s.catalog_intent_id = i.id and s.state = 'preparing') then 'restitching'
    when exists (select 1 from private.catalog_video_r2_copies c
                  where c.team_id = p_team and c.state in ('planned', 'uploading', 'verifying')
                    and (c.source_material_id = i.video_material_id
                         or c.source_material_id in (
                           select v.output_material_id
                             from private.space_catalog_variant_sets s
                             join private.space_catalog_variants v on v.set_id = s.id
                            where s.catalog_intent_id = i.id and v.output_material_id is not null)))
      then 'copying'
    else 'registering'
  end
  from (select 1) as one
  left join private.catalog_generation_intents i
    on i.team_id = p_team and i.actor_id = p_actor and i.request_key = 'product-catalog:' || p_child_key::text
$$;
revoke all on function private.quick_catalog_row_stage(uuid, uuid, uuid) from public, anon, authenticated;

create function private.patch_function_0260(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_0260_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

select private.patch_function_0260(
  'private.quick_catalog_receipt(uuid)'::regprocedure,
  $f$'ordinal', r.ordinal, 'state', r.state,$f$,
  $r$'ordinal', r.ordinal, 'state', r.state,
          'stage', case when r.state in ('pending', 'running')
            then private.quick_catalog_row_stage(r.team_id, a.actor_id, r.child_key) end,$r$);

drop function private.patch_function_0260(regprocedure, text, text);

commit;
