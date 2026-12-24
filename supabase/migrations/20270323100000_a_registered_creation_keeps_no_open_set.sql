-- «Swap video» and «Replace inserts» stood at «Re-stitching…» for good (beta, 2026-12-24).
--
-- A creation in an R2 space re-stitches its video first; its set of variations is `preparing` until
-- service_link_space_catalog_feed binds it to the catalog. Two creations registered and left it so:
--   * a quick catalog of several videos did not name its sets to the link until 1.8.2 (462f82f32),
--     so the catalog was made without them: the sets stayed `preparing`, and the public copies of
--     what they made, used by no catalog, were erased half a day later;
--   * a creation that finds the catalog already there (`existing`) links nothing, today as well.
-- Nobody works on such a set again: service_claim_space_catalog_variant hands out nothing of a
-- registered creation, and the creation itself is over. private.catalog_reinsert_targets still
-- counted it as a re-stitch under way.
--
-- So the end of the creation is the end of its sets, whoever forgot them. When it registers, a set
-- still open joins the catalog the creation made, if everything it made can still be shown; if not,
-- it is closed. Its files stay files of the space either way. A set of a round
-- (`round_catalog_id`) is the round's, and one with a run or a lease alive is left alone.
--
-- The sets already left behind are settled the same way, once. ROLLBACK.md names the reverse steps.
create or replace function private.settle_registered_creation_sets(p_intent uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  i private.catalog_generation_intents%rowtype;
  v_catalog uuid;
  v_sets uuid[];
  v_outputs uuid[];
  v_output uuid;
  v_bind boolean;
begin
  select * into i from private.catalog_generation_intents where id = p_intent;
  if i.id is null or i.state <> 'registered' then return 0; end if;
  perform 1 from private.space_catalog_variant_sets s
   where s.catalog_intent_id = i.id and s.state = 'preparing' order by s.id for update;
  select coalesce(array_agg(s.id order by s.created_at, s.id), '{}') into v_sets
    from private.space_catalog_variant_sets s
   where s.catalog_intent_id = i.id and s.state = 'preparing' and s.round_catalog_id is null
     and not exists (
       select 1 from private.space_catalog_variants v
         left join public.team_operations o on o.id = v.operation_id
        where v.set_id = s.id and (v.lease_expires_at > clock_timestamp() or o.state in ('pending', 'running')));
  if cardinality(v_sets) = 0 then return 0; end if;

  -- The catalog this creation made itself (an `existing` one is another creation's), still there and
  -- showing no other set, and every variation made with a public copy that is not being erased.
  select c.material_id into v_catalog
    from public.team_product_catalogs c
    join public.team_materials m on m.id = c.material_id and m.team_id = c.team_id and m.lifecycle = 'active'
   where c.team_id = i.team_id and i.result ->> 'outcome' in ('created', 'recreated')
     and c.material_id::text = i.result #>> '{catalog,materialId}'
     and not exists (select 1 from private.space_catalog_variant_sets other where other.catalog_material_id = c.material_id);
  select coalesce(array_agg(v.output_material_id order by s.created_at, s.id, v.ordinal), '{}') into v_outputs
    from private.space_catalog_variants v
    join private.space_catalog_variant_sets s on s.id = v.set_id
   where v.set_id = any(v_sets) and v.output_material_id is not null;
  v_bind := v_catalog is not null
    and not exists (select 1 from unnest(v_sets) open_set(id)
                     where private.space_catalog_variant_progress(open_set.id) ->> 'state' is distinct from 'ready')
    and not exists (
      select 1 from unnest(v_outputs) made(id)
       where not exists (
         select 1 from public.team_materials m
           join public.space_objects o on o.id = m.space_object_id and o.team_id = m.team_id
           join private.catalog_video_r2_copies copy on copy.team_id = m.team_id and copy.source_version = o.content_id
          where m.id = made.id and m.team_id = i.team_id
            and copy.state in ('planned', 'uploading', 'verifying', 'ready')));

  if v_bind then
    -- What the link does for the sets it is given (20261226320000).
    update private.space_catalog_variant_sets
       set state = 'ready', catalog_material_id = v_catalog, updated_at = clock_timestamp()
     where id = any(v_sets);
    foreach v_output in array v_outputs loop
      perform private.space_catalog_use_copy(v_catalog, i.team_id, v_output, true);
    end loop;
    insert into private.catalog_initial_publication_reverify (intent_id, team_id, exhausted_at)
    values (i.id, i.team_id, clock_timestamp())
    on conflict (intent_id) do update set exhausted_at = coalesce(private.catalog_initial_publication_reverify.exhausted_at, excluded.exhausted_at);
  else
    update private.space_catalog_variant_sets set state = 'canceled', updated_at = clock_timestamp()
     where id = any(v_sets);
  end if;
  foreach v_output in array v_outputs loop
    perform private.space_material_ref_sync(v_output);
  end loop;
  return cardinality(v_sets);
end;
$$;
revoke all on function private.settle_registered_creation_sets(uuid) from public, anon, authenticated, service_role;

create or replace function private.registered_creation_settles_its_sets()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- The catalog is made: nothing here may undo its registration.
  begin
    perform private.settle_registered_creation_sets(new.id);
  exception when others then
    perform private.note_settle_row_failure('registered_creation_sets', new.id, sqlstate, sqlerrm);
  end;
  return null;
end;
$$;
revoke all on function private.registered_creation_settles_its_sets() from public, anon, authenticated, service_role;

drop trigger if exists registered_creation_settles_its_sets on private.catalog_generation_intents;
create trigger registered_creation_settles_its_sets
  after update of state on private.catalog_generation_intents
  for each row when (new.state = 'registered' and old.state is distinct from 'registered')
  execute function private.registered_creation_settles_its_sets();

do $$
declare r record;
begin
  for r in
    select distinct i.id
      from private.space_catalog_variant_sets s
      join private.catalog_generation_intents i on i.id = s.catalog_intent_id
     where s.state = 'preparing' and s.round_catalog_id is null and i.state = 'registered'
     order by i.id
  loop
    begin
      perform private.settle_registered_creation_sets(r.id);
    exception when others then
      perform private.note_settle_row_failure('registered_creation_sets', r.id, sqlstate, sqlerrm);
    end;
  end loop;
end;
$$;
