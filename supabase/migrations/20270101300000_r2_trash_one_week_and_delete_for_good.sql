-- The trash of an R2 space keeps things for seven days, not thirty; and a deletion may skip it.
--
-- Owner, 2026-12-12: the trash of R2 spaces holds at most a week, and every «Видалити» dialog
-- offers «Видалити назавжди, без кошика».
--
-- 1. The clock. `public.service_expire_space_trash` (20261226380000) deletes the trash roots of
--    R2 spaces that lay there for thirty days; `private.space_storage_sweeper_has_work` wakes the
--    sweeper for the same rule. Both now say seven days. What lay there longer than that goes at
--    the next passes of the sweeper (the function takes up to 200 roots a pass). Drive spaces are
--    not touched: both look only at spaces with storage_backend = 'r2'. A set a re-stitch replaced
--    has no rule of its own; it lies in the trash like the rest (20261231993000).
--
-- 2. Past the trash. `public.service_delete_space_materials_for_good` is the 'trash' action of
--    `service_mutate_space_materials` followed, in the same transaction, by the body the sweeper
--    and «Очистити кошик» use (`private.space_trash_delete`, reason trash_emptied): the rows go,
--    their objects are queued for the sweeper, a folder takes what it holds. Same actor check
--    ('delete'), same revision check, same fences: what a task, a catalog or a launch still
--    refers to stays in the trash, as «Очистити кошик» leaves it. R2 spaces only.
--
-- Applying it twice changes nothing. Forward-only; ROLLBACK.md names the reverse steps.
begin;

do $need$
begin
  if to_regprocedure('public.service_expire_space_trash(integer)') is null
     or to_regprocedure('private.space_storage_sweeper_has_work()') is null
     or to_regprocedure('private.space_trash_delete(uuid,uuid[],text)') is null
     or to_regprocedure('public.service_mutate_space_materials(uuid,uuid,jsonb)') is null then
    raise exception 'MIGRATION_ORDER: 20270101300000 applies after 20261226380000';
  end if;
end $need$;

create function private.patch_trash_days_1300000(p_function regprocedure) returns void
language plpgsql set search_path = '' as $$
declare d text;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  if pg_catalog.strpos(d, 'material.trashed_at < now() - interval ''30 days''') = 0 then
    -- Applied already (or the body says something else): then it must say seven days.
    if pg_catalog.strpos(d, 'material.trashed_at < now() - interval ''7 days''') = 0 then
      raise exception 'PATCH_1300000_ANCHOR: %', p_function;
    end if;
    return;
  end if;
  execute pg_catalog.replace(d, 'material.trashed_at < now() - interval ''30 days''',
    'material.trashed_at < now() - interval ''7 days''');
end $$;

select private.patch_trash_days_1300000('public.service_expire_space_trash(integer)'::regprocedure);
select private.patch_trash_days_1300000('private.space_storage_sweeper_has_work()'::regprocedure);
drop function private.patch_trash_days_1300000(regprocedure);

create function public.service_delete_space_materials_for_good(p_actor uuid, p_team uuid, p_input jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_result jsonb;
  v_ids uuid[];
  v_deleted integer;
  v_revision bigint;
begin
  if p_input is null or p_input ->> 'action' is distinct from 'trash' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if not private.space_is_r2(p_team) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- The ordinary deletion first: the actor check, the revisions, the lock on the space.
  v_result := public.service_mutate_space_materials(p_actor, p_team, p_input);
  if v_result ->> 'kind' is distinct from 'ok' then
    return v_result;
  end if;
  select coalesce(array_agg(value::uuid), array[]::uuid[]) into v_ids
  from jsonb_array_elements_text(coalesce(p_input -> 'materialIds', '[]'::jsonb));
  v_deleted := private.space_trash_delete(p_team, v_ids, 'trash_emptied');
  if v_deleted > 0 then
    v_revision := private.space_content_changed(p_team, null, true);
    v_result := v_result || jsonb_build_object('contentRevision', v_revision::text);
  end if;
  return v_result || jsonb_build_object('deleted', v_deleted);
end;
$$;
revoke all on function public.service_delete_space_materials_for_good(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.service_delete_space_materials_for_good(uuid, uuid, jsonb) to service_role;

commit;
