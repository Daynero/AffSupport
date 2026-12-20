-- 091 (User Story 6): the creation window sends the update choice (refresh, growth, ids, re-stitching,
-- schedule) with the request; the edge writes it into the new catalog's settings snapshot as
-- `updateRequested`, and the trigger below applies it when the catalog row is inserted. Before this,
-- people opened the manager right after creating a catalog and switched growth (197 a week) and the
-- schedule (93 a week) on by hand.
--
-- What changes: `private.seed_catalog_update_profile()` is replaced. A field of `updateRequested`
-- of the right type wins over the space's default, which wins over the old fallback — only when the
-- creator of the catalog may `process` in the space (the manager's own rule for these switches).
-- The limits by kind of catalog stay on top of any choice. `restitch` asked explicitly wins over
-- `default_restitch` and `restitchRequested` (the window is the source of truth). `updateInterval` writes
-- the schedule row (`team_catalog_updater_items`) the way `set_team_catalog_update_interval` does,
-- without touching the space's own `update_interval`.
--
-- What stays: a snapshot without the key (old clients, the detailed launch, every catalog that
-- exists) seeds exactly as before (20261231850000). Nothing the choice says can fail the creation:
-- a value of the wrong type is ignored, and the schedule part runs in its own sub-transaction
-- (a failure there is logged as a warning). A space on a tariff pause gets a schedule item the recovery
-- after the pause restores (a pause item and `tariff_pause_id`).
--
-- Forward-only; ROLLBACK.md names the reverse step (the previous body).
do $$
begin
  if pg_catalog.strpos(pg_catalog.pg_get_functiondef('private.seed_catalog_update_profile()'::regprocedure), '20261231850000') = 0 then
    raise exception 'SEED_PROFILE_ANCHOR_20270123100000: the live trigger body is not the one this migration replaces';
  end if;
end $$;

create or replace function private.seed_catalog_update_profile()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  -- 20270123100000
  kind text := private.catalog_multi_creative_kind(new.material_id);
  space public.team_catalog_updaters%rowtype;
  asked jsonb := '{}'::jsonb;
  v_restitch boolean;
  v_grow boolean;
  v_grow_count smallint;
  v_interval text;
  v_pause uuid;
begin
  select * into space from public.team_catalog_updaters as updater where updater.team_id = new.team_id;

  -- The choice counts only from a creator who may process in the space; otherwise it is as if it
  -- had not been sent.
  begin
    if jsonb_typeof(new.settings_snapshot -> 'updateRequested') = 'object'
       and new.created_by is not null
       and private.can(new.team_id, 'process', new.created_by) then
      asked := new.settings_snapshot -> 'updateRequested';
    end if;
  exception when others then
    raise warning 'catalog creation choice ignored (permission check): % %', sqlstate, sqlerrm;
    asked := '{}'::jsonb;
  end;

  v_restitch := case
    when jsonb_typeof(asked -> 'restitch') = 'boolean' then (asked ->> 'restitch')::boolean
    else coalesce(space.default_restitch, false)
         or coalesce(new.settings_snapshot -> 'restitchRequested' = 'true'::jsonb, false)
  end and kind is distinct from 'image';

  v_grow := case
    when jsonb_typeof(asked -> 'growProducts') = 'boolean' then (asked ->> 'growProducts')::boolean
    else coalesce(space.grow_products, false)
  end;
  if v_grow and kind is not null then
    -- Several creatives grow only in an R2 space with re-stitching on, and only on an explicit
    -- choice (the space default never grew them). The rule is asked of the database as it is now;
    -- if the segments of the catalog are not written yet it says no, which is the stricter side.
    v_grow := false;
    if kind = 'videos' and v_restitch and jsonb_typeof(asked -> 'growProducts') = 'boolean' then
      begin
        v_grow := coalesce(private.catalog_grows_several_creatives(new.material_id, v_restitch), false);
      exception when others then
        raise warning 'catalog creation choice: several-creatives growth refused: % %', sqlstate, sqlerrm;
        v_grow := false;
      end;
    end if;
  end if;

  v_grow_count := case
    when not v_grow then null
    when asked ? 'growCount' and jsonb_typeof(asked -> 'growCount') = 'null' then null
    when jsonb_typeof(asked -> 'growCount') = 'number'
         -- 1–2 500: the CHECK of team_catalog_update_profiles.grow_count (20261229200000); a number
         -- outside it is ignored, so the insert below can never fail on it.
         and (asked ->> 'growCount') ~ '^[0-9]{1,4}$'
         and (asked ->> 'growCount')::integer between 1 and 2500 then (asked ->> 'growCount')::smallint
    else space.grow_count
  end;

  insert into public.team_catalog_update_profiles (
    catalog_material_id, team_id, refresh_images, refresh_texts, grow_products, grow_count, change_ids,
    random_link_variation, restitch
  ) values (
    new.material_id, new.team_id,
    case when jsonb_typeof(asked -> 'refreshImages') = 'boolean' then (asked ->> 'refreshImages')::boolean
         else coalesce(space.refresh_images, true) end and kind is null,
    case when jsonb_typeof(asked -> 'refreshTexts') = 'boolean' then (asked ->> 'refreshTexts')::boolean
         else coalesce(space.refresh_texts, true) end,
    v_grow,
    v_grow_count,
    case when jsonb_typeof(asked -> 'changeIds') = 'boolean' then (asked ->> 'changeIds')::boolean
         else coalesce(space.change_ids, true) end,
    case when jsonb_typeof(asked -> 'randomLinkVariation') = 'boolean' then (asked ->> 'randomLinkVariation')::boolean
         else coalesce(space.random_link_variation,
                       new.settings_snapshot -> 'randomLinkVariation' <> 'false'::jsonb, true) end and kind is null,
    v_restitch
  );

  -- The schedule. Failing to write it never fails the catalog; the person sets it in the manager.
  v_interval := case when jsonb_typeof(asked -> 'updateInterval') = 'string' then asked ->> 'updateInterval' end;
  if v_interval is not null and private.catalog_updater_interval(v_interval) is not null then
    begin
      insert into public.team_catalog_updaters (team_id) values (new.team_id) on conflict (team_id) do nothing;
      select * into space from public.team_catalog_updaters as updater where updater.team_id = new.team_id;
      -- A space the tariff has paused (a captured pause exists) holds the schedule the way the pause
      -- holds the others (20261205110000): a pause item the recovery will find, and the catalog's item
      -- tied to that pause with the interval aside. Not yet captured, or not paused: a live schedule
      -- (apply_tariff_pauses captures it with the rest on its next pass).
      v_pause := null;
      if not private.team_workspace_allowed(new.team_id) then
        select pause.id into v_pause from private.workspace_pauses as pause
         where pause.team_id = new.team_id and pause.state = 'captured';
      end if;
      if v_pause is not null then
        insert into private.workspace_pause_items (
          pause_id, team_id, kind, resource_id, actor_id, config_generation, previous_interval
        ) values (
          v_pause, new.team_id, 'catalog_schedule', new.material_id,
          (select team.owner_id from public.teams as team where team.id = new.team_id), 0, v_interval
        ) on conflict (pause_id, kind, resource_id) do nothing;
        insert into public.team_catalog_updater_items (catalog_material_id, team_id, paused_interval, tariff_pause_id)
        values (new.material_id, new.team_id, v_interval, v_pause)
        on conflict (catalog_material_id) do nothing;
      else
        insert into public.team_catalog_updater_items (catalog_material_id, team_id, update_interval, next_run_at)
        values (new.material_id, new.team_id, v_interval,
                clock_timestamp() + private.catalog_updater_interval(v_interval))
        on conflict (catalog_material_id) do nothing;
      end if;
      perform private.sync_catalog_updater(new.team_id);
    exception when others then
      -- Leaves a trace in the database log and never fails the catalog; the person sets the schedule
      -- in the manager.
      raise warning 'catalog creation schedule skipped for %: % %', new.material_id, sqlstate, sqlerrm;
    end;
  end if;
  return new;
end;
$$;

notify pgrst, 'reload schema';
