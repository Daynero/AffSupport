-- The re-stitches an R2 catalog no longer uses go to the trash of the space.
--
-- Until now they stayed as ordinary files: 20261231830000 says so where a swap replaces the sets
-- a catalog had («their files stay as files of the space»), and so do 20261231880000 and
-- 20261231981000 where a set in the making is cancelled. A person's round is rare. A scheduled
-- round (20261231981000) replaces every variation again, and nothing takes the old ones away:
-- about 0.7 GB a day for one catalog of the production shape (2026-12-10), until the space is
-- full — and then the next re-stitch fails for the want of room.
--
-- The rule: when a set leaves its catalog (a swap put newer ones in its place) or a set a round
-- asked for is cancelled (the deadline, a variation out of tries, a round that is over), what the
-- set made goes to the trash — by the very change an ordinary deletion makes
-- (`public.service_mutate_space_materials`, action 'trash': `lifecycle = 'trashed'`,
-- `trashed_at`, `placement_state = 'ready'`, then `private.space_content_changed`). Nothing is
-- deleted for good here: the files can be restored from the trash, and the trash empties itself
-- by its own rule (`public.service_expire_space_trash`, 30 days).
--
-- A file stays where it is when anything still uses it:
-- * a set that is not cancelled has it as its output (`private.space_catalog_variant_output`);
-- * a live catalog links its public copy, a publication waits to put it in place, a creation or
--   a set in the making reads it (`private.space_material_in_live_catalog`);
-- * a launch keeps it (`private.launch_output_retained`).
-- The public copy a table still links is a separate object: it retires after its grace window
-- as before (20261231830000), whatever happens to the file in the space.
--
-- A set a round asked for claims a public copy for each video it makes, before the round writes
-- them (`private.catalog_r2_round_output_used`). When such a set is cancelled the round will
-- never write those videos, so the claim is given up first (`private.catalog_video_r2_uses`; a
-- copy nobody uses retires by its own trigger) — unless a swap that is being written lists the
-- video. Until now those claims stayed until the catalog's next successful swap.
--
-- Where it happens: one trigger on `private.space_catalog_variant_sets`, so every path that
-- cancels such a set is covered, the ones written later too. A set a creation made and a person
-- cancelled before it reached a catalog is not touched: that flow has its own cleanup. An output
-- that lands after its set was cancelled (the run was told to stop and finished anyway) is
-- trashed where it lands (`private.space_catalog_variant_finalized`). A failure to trash never
-- fails the change that cancelled the set: it is recorded (`catalog_set_outputs_trash`) and the
-- file stays.
--
-- Not retroactive: the files of sets cancelled before this migration stay where they are.
--
-- Order: after 20261231830000. The one change to `private.space_catalog_variant_finalized` is an
-- exact replacement of an anchored fragment found in the live body. Applying it twice changes
-- nothing. Forward-only; ROLLBACK.md names the reverse steps.
begin;

do $need$
begin
  if to_regprocedure('private.space_catalog_variant_output(uuid)') is null
     or to_regprocedure('private.space_material_in_live_catalog(uuid,uuid)') is null
     or to_regprocedure('private.launch_output_retained(uuid,uuid)') is null
     or to_regprocedure('private.space_content_changed(uuid,uuid,boolean)') is null
     or to_regprocedure('private.space_catalog_variant_finalized(uuid,uuid)') is null
     or to_regprocedure('private.note_settle_row_failure(text,uuid,text,text)') is null then
    raise exception 'MIGRATION_ORDER: 20261231984000 applies after 20261231830000 and 20261231931000';
  end if;
end $need$;

create function private.patch_function_1231984(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  -- Applied already: this very replacement is in the body.
  if pg_catalog.strpos(d, p_replace) > 0 then return; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_1231984_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

-- What a cancelled set made, and nothing uses any more, goes to the trash. Returns how many.
create or replace function private.trash_catalog_variant_set_outputs(p_set uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare v_team uuid; v_round uuid; made record; n integer := 0;
begin
  select variant_set.team_id, variant_set.round_catalog_id into v_team, v_round
    from private.space_catalog_variant_sets as variant_set
   where variant_set.id = p_set and variant_set.state = 'canceled';
  if v_team is null then return 0; end if;
  -- The round's claim on the public copies of what the set made: it will never write them.
  if v_round is not null then
    delete from private.catalog_video_r2_uses as use
     using private.space_catalog_variants as variant
     where variant.set_id = p_set and variant.output_material_id is not null
       and use.catalog_material_id = v_round and use.source_material_id = variant.output_material_id
       and not exists (
         select 1 from private.catalog_r2_slot_swaps as swap
         cross join lateral jsonb_array_elements(swap.segments) as segment
         cross join lateral jsonb_array_elements_text(segment.value -> 'outputs') as listed
         where swap.catalog_material_id = v_round and swap.state = 'writing'
           and listed.value = variant.output_material_id::text);
  end if;
  for made in
    select material.id
    from private.space_catalog_variants as variant
    join public.team_materials as material
      on material.id = variant.output_material_id and material.team_id = v_team
    where variant.set_id = p_set
      and material.connection_id is null and material.kind = 'file' and material.lifecycle = 'active'
      and not private.space_catalog_variant_output(material.id)
      and not private.space_material_in_live_catalog(v_team, material.id)
      and not private.launch_output_retained(v_team, material.id)
    for update of material
  loop
    -- The change an ordinary deletion makes (public.service_mutate_space_materials, 'trash').
    update public.team_materials
       set lifecycle = 'trashed', trashed_at = now(), placement_state = 'ready'
     where id = made.id and lifecycle = 'active';
    n := n + 1;
  end loop;
  if n > 0 then perform private.space_content_changed(v_team, null, true); end if;
  return n;
end;
$$;
revoke all on function private.trash_catalog_variant_set_outputs(uuid) from public, anon, authenticated, service_role;

-- The same, never failing its caller: the set is cancelled and the output is registered
-- whatever happens to the files.
create or replace function private.try_trash_catalog_variant_set_outputs(p_set uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.trash_catalog_variant_set_outputs(p_set);
exception when others then
  begin
    perform private.note_settle_row_failure('catalog_set_outputs_trash', p_set, sqlstate, sqlerrm);
  exception when others then null;
  end;
end;
$$;
revoke all on function private.try_trash_catalog_variant_set_outputs(uuid) from public, anon, authenticated, service_role;

create or replace function private.space_catalog_variant_set_left()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform private.try_trash_catalog_variant_set_outputs(new.id);
  return null;
end;
$$;
revoke all on function private.space_catalog_variant_set_left() from public, anon, authenticated, service_role;

-- A set a round asked for, or a set that was a catalog's, is cancelled.
create or replace trigger space_catalog_variant_sets_left_trash
after update of state on private.space_catalog_variant_sets
for each row
when (new.state = 'canceled' and old.state is distinct from 'canceled'
      and (new.round_catalog_id is not null or old.catalog_material_id is not null))
execute function private.space_catalog_variant_set_left();

-- An output that lands after its set was cancelled.
select private.patch_function_1231984(
  'private.space_catalog_variant_finalized(uuid,uuid)'::regprocedure,
  $find$    perform private.space_material_ref_sync(p_material);$find$,
  $repl$    perform private.space_material_ref_sync(p_material);
    -- 20261231984000: the set was cancelled meanwhile; what it made goes to the trash.
    perform private.try_trash_catalog_variant_set_outputs(variant_set.id)
       from private.space_catalog_variants as variant
       join private.space_catalog_variant_sets as variant_set on variant_set.id = variant.set_id
      where variant.operation_id = p_operation and variant_set.state = 'canceled'
        and variant_set.round_catalog_id is not null;$repl$);

drop function private.patch_function_1231984(regprocedure, text, text);

commit;
