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
-- (`round_catalog_id`) is the round's, and one a computer still works on is left alone: the pass of
-- every five minutes takes it when that work is over. A canceled creation of several videos is the
-- same case, service_cancel_space_catalog_variants closes one set of it: the rest are closed here.
--
-- The sets already left behind are settled by the first pass, below. ROLLBACK.md names the reverse steps.
set local lock_timeout = '950ms';

create or replace function private.settle_ended_creation_sets(p_intent uuid)
returns integer language plpgsql security definer set search_path = '' set lock_timeout = '1s' as $$
declare
  i private.catalog_generation_intents%rowtype;
  v_catalog uuid;
  v_sets uuid[];
  v_outputs uuid[];
  v_output uuid;
  v_bind boolean;
begin
  select * into i from private.catalog_generation_intents where id = p_intent;
  if i.id is null or i.state not in ('registered', 'canceled') then return 0; end if;
  perform 1 from private.space_catalog_variant_sets s
   where s.catalog_intent_id = i.id and s.state = 'preparing' order by s.id for update;
  select coalesce(array_agg(s.id order by s.created_at, s.id), '{}') into v_sets
    from private.space_catalog_variant_sets s
   where s.catalog_intent_id = i.id and s.state = 'preparing' and s.round_catalog_id is null
     and not exists (
       select 1 from private.space_catalog_variants v
         left join public.team_operations o on o.id = v.operation_id
        where v.set_id = s.id
          and (o.state in ('pending', 'running')
               or (v.lease_expires_at > clock_timestamp() and private.space_catalog_variant_state(v) <> 'registered')));
  if cardinality(v_sets) = 0 then return 0; end if;

  -- The catalog this creation made itself (an `existing` one is another creation's), still there and
  -- showing no other set; its own videos (as the link checks); and every variation made, with a
  -- public copy that is not being erased.
  select c.material_id into v_catalog
    from public.team_product_catalogs c
    join public.team_materials m on m.id = c.material_id and m.team_id = c.team_id and m.lifecycle = 'active'
   where c.team_id = i.team_id and i.state = 'registered' and i.result ->> 'outcome' in ('created', 'recreated')
     and c.material_id::text = i.result #>> '{catalog,materialId}'
     and not exists (select 1 from private.space_catalog_variant_sets other where other.catalog_material_id = c.material_id)
     and not exists (
       select 1 from private.space_catalog_variant_sets s
        where s.id = any(v_sets) and s.source_material_id is distinct from c.video_material_id
          and not exists (
            select 1 from jsonb_array_elements(
                case when jsonb_typeof(c.settings_snapshot -> '_catalogCreatives') = 'array'
                     then c.settings_snapshot -> '_catalogCreatives' else '[]'::jsonb end) creative
             where creative ->> 'materialId' = s.source_material_id::text));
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
revoke all on function private.settle_ended_creation_sets(uuid) from public, anon, authenticated, service_role;

create or replace function private.ended_creation_settles_its_sets()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- The creation has ended: an error here, a lock not given in a second included, does not undo it.
  -- The pass below comes back to it.
  begin
    perform private.settle_ended_creation_sets(new.id);
  exception when others then
    perform private.note_settle_row_failure('ended_creation_sets', new.id, sqlstate, sqlerrm);
  end;
  return null;
end;
$$;
revoke all on function private.ended_creation_settles_its_sets() from public, anon, authenticated, service_role;

drop trigger if exists ended_creation_settles_its_sets on private.catalog_generation_intents;
create trigger ended_creation_settles_its_sets
  after update of state on private.catalog_generation_intents
  for each row when (new.state in ('registered', 'canceled') and old.state is distinct from new.state)
  execute function private.ended_creation_settles_its_sets();

-- Every five minutes, what a trigger could not take: a run that was still going, a lock, an error.
create or replace function private.sweep_ended_creation_sets(p_limit integer default 100)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  r record;
  v_settled integer := 0;
begin
  for r in
    select i.id
      from private.catalog_generation_intents i
     where i.state in ('registered', 'canceled')
       and i.id in (select s.catalog_intent_id from private.space_catalog_variant_sets s
                     where s.state = 'preparing' and s.round_catalog_id is null)
       and not private.settle_row_deferred('ended_creation_sets', i.id)
     order by i.updated_at, i.id limit greatest(1, least(coalesce(p_limit, 100), 1000))
  loop
    begin
      v_settled := v_settled + private.settle_ended_creation_sets(r.id);
    exception when others then
      perform private.note_settle_row_failure('ended_creation_sets', r.id, sqlstate, sqlerrm);
    end;
  end loop;
  return v_settled;
end;
$$;
revoke all on function private.sweep_ended_creation_sets(integer) from public, anon, authenticated, service_role;

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('soty-ended-creation-sets', '*/5 * * * *', $cron$select private.sweep_ended_creation_sets()$cron$);
  end if;
end $$;

select private.sweep_ended_creation_sets(1000);
