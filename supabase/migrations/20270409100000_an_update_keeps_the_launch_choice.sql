-- An update of a catalog re-stitches with the video choices its creation was given.
--
-- The window, a quick catalog and a Launch let a person pick the length of the closing part and,
-- in an R2 space, what it is made of. That choice was laid only over the settings of the first
-- videos. Every later re-stitch of the catalog (by hand, by its schedule, and the spare made ahead)
-- read the settings of the member or of the space, so 30–40 minutes became 40–50 with the first
-- update, and a video end became a picture.
--
-- The choice is read where it was written once and is never rewritten: the request of the creation
-- (private.catalog_generation_intents.request_payload: restitchDuration, restitchTail). The
-- catalog's settings_snapshot cannot hold it, the updater writes that whole on every round. So:
--
-- * no table, column or row changes, nothing is backfilled, nothing a person writes gets dearer;
-- * catalogs made before this migration are covered the same way, in R2 and on Drive;
-- * a catalog whose request holds no choice, and one without a request, keep the settings they had.
--
-- A Launch names its end only when it is a video, and its page reads none as the picture. For such
-- a request the end is the one its first videos were made with: private.space_catalog_variant_sets
-- by catalog_intent_id (catalog_material_id leaves a set with the first update). In the window no
-- end means the person's own, and it stays so.
--
-- private.catalog_restitch_choice    what the creation chose: {"end", "duration"}, a key per choice
-- private.catalog_restitch_settings  the member's effective settings under that choice
-- public.service_draw_catalog_restitch_screens  the pictures of a spare, for the catalog's own end
--
-- private.catalog_restitch_basis reads the same settings: a catalog that was re-stitched with
-- another length is re-stitched once more by its schedule. For every other catalog the settings,
-- and so the basis, are the same to the byte.
--
-- service_claim_restitch_job answers one more key, `catalogSettings`; functions of an earlier build
-- ignore it. Order: this migration first, drive-ops and space-storage after it; both read a claim
-- without the key as before.
--
-- AFTER both functions are out, once:  select private.set_aside_other_choice_restitches();
-- A video made ahead by the build before this one has the settings' length. An R2 round of the
-- schedule would take it and write down the catalog's own choice as what it was made from; every
-- later round would then find nothing changed. Not called here: until the functions are out the
-- next spare would be made the old way again.
-- Function bodies only. Applying it twice changes nothing. ROLLBACK.md names the reverse steps.
begin;

create or replace function private.catalog_restitch_choice(p_team uuid, p_catalog uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_material text := p_catalog::text;
  intent record;
  asked jsonb;
  mode text;
  chosen jsonb := '{}'::jsonb;
  v_end text;
begin
  -- Spelled for catalog_generation_intents_checkpoint_material_idx and _result_material_idx.
  select i.id, i.request_key, i.request_payload into intent
    from private.catalog_generation_intents as i
   where i.team_id = p_team
     and i.state <> 'canceled'
     and (i.checkpoint ->> 'materialId' = v_material
          or (i.checkpoint ->> 'materialId' is null and i.result #>> '{catalog,materialId}' = v_material))
   order by i.created_at desc, i.id desc
   limit 1;
  if intent.id is null or intent.request_payload -> 'restitchEnabled' is distinct from 'true'::jsonb then
    return chosen;
  end if;

  asked := intent.request_payload -> 'restitchDuration';
  mode := asked ->> 'finalDurationMode';
  if jsonb_typeof(asked) = 'object' and mode is not null then
    chosen := jsonb_build_object('duration', jsonb_strip_nulls(jsonb_build_object(
      'finalDurationMode', mode,
      -- The seconds mean something only where the mode reads them; elsewhere they are a filler.
      'customFinalDurationSeconds', case when mode in ('custom', 'random-centered')
        then asked -> 'customFinalDurationSeconds' end,
      'finalDurationRangeSeconds', case when mode = 'random-centered'
        then asked -> 'finalDurationRangeSeconds' end)));
  end if;

  if private.space_is_r2(p_team) then
    v_end := intent.request_payload ->> 'restitchTail';
    if v_end is null and intent.request_key like 'launch:%' then
      select case when variant_set.settings ->> 'endKind' = 'video' then 'video' else 'image' end into v_end
        from private.space_catalog_variant_sets as variant_set
       where variant_set.catalog_intent_id = intent.id
       order by variant_set.created_at, variant_set.id
       limit 1;
      v_end := coalesce(v_end, 'image');
    end if;
    if v_end in ('image', 'video') then
      chosen := chosen || jsonb_build_object('end', v_end);
    end if;
  end if;
  return chosen;
end
$$;
revoke all on function private.catalog_restitch_choice(uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function private.catalog_restitch_settings(p_team uuid, p_actor uuid, p_catalog uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  chosen jsonb := private.catalog_restitch_choice(p_team, p_catalog);
  -- The end decides which pool counts, so the settings are counted for it, not patched after.
  base jsonb := private.effective_restitch_defaults_json(p_team, p_actor, chosen ->> 'end');
begin
  if base is null or base ->> 'operation' = 'unstitch' or not (chosen ? 'duration') then
    return base;
  end if;
  return (base - 'finalDurationRangeSeconds') || (chosen -> 'duration');
end
$$;
revoke all on function private.catalog_restitch_settings(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

-- A spare is made ahead of any person's round: from the space's pool, by its owner's settings, as
-- service_draw_restitch_screens draws, but for the end this catalog was given.
create or replace function public.service_draw_catalog_restitch_screens(
  p_team uuid, p_catalog uuid, p_exclude uuid[] default '{}'
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid;
begin
  select team.owner_id into v_owner
    from public.teams as team
    join public.team_product_catalogs as catalog on catalog.team_id = team.id and catalog.material_id = p_catalog
   where team.id = p_team;
  if v_owner is null then
    raise exception 'RESTITCH_INVALID' using errcode = '22023';
  end if;
  return private.draw_restitch_screens_for(
    p_team, null, private.catalog_restitch_settings(p_team, v_owner, p_catalog), p_exclude);
end
$$;
revoke all on function public.service_draw_catalog_restitch_screens(uuid, uuid, uuid[])
  from public, anon, authenticated;
grant execute on function public.service_draw_catalog_restitch_screens(uuid, uuid, uuid[]) to service_role;

-- Every place an update takes its settings from.
do $callers$
declare
  seam record;
  d text;
begin
  for seam in select * from (values
    -- R2: a round's sets, by hand and by the schedule; and what the schedule compares.
    ('private.queue_catalog_r2_round_sets(uuid)',
     $a$private.effective_restitch_defaults_json(v_team, v_actor)$a$,
     $a$private.catalog_restitch_settings(v_team, v_actor, p_catalog)$a$),
    ('private.catalog_restitch_basis(uuid)',
     $a$private.effective_restitch_defaults_json(
        catalog.team_id, coalesce(private.catalog_r2_round_actor(p_catalog), team.owner_id))$a$,
     $a$private.catalog_restitch_settings(
        catalog.team_id, coalesce(private.catalog_r2_round_actor(p_catalog), team.owner_id), p_catalog)$a$),
    -- Drive: the round's snapshot, its adoption, and the two second looks at the settings.
    ('private.capture_catalog_round_video_snapshot()',
     $a$private.effective_restitch_defaults_json(new.team_id,actor)$a$,
     $a$private.catalog_restitch_settings(new.team_id,actor,new.catalog_material_id)$a$),
    ('public.service_adopt_catalog_variant_round(uuid,uuid,uuid,uuid,uuid)',
     $a$private.effective_restitch_defaults_json(p_team,p_actor)$a$,
     $a$private.catalog_restitch_settings(p_team,p_actor,p_catalog)$a$),
    ('private.settle_unconfigured_catalog_variant_request(private.catalog_updater_variant_requests)',
     $a$private.effective_restitch_defaults_json(r.team_id,r.actor_id)$a$,
     $a$private.catalog_restitch_settings(r.team_id,r.actor_id,r.catalog_material_id)$a$),
    ('public.service_fail_catalog_updater_variant_admission(uuid,uuid,uuid,text)',
     $a$private.effective_restitch_defaults_json(p_team,p_actor)$a$,
     $a$private.catalog_restitch_settings(p_team,p_actor,r.catalog_material_id)$a$),
    -- Drive, by hand: the context it reads is that of a new catalog's first videos.
    ('public.service_accept_catalog_updater_variants(uuid,uuid,uuid,uuid,integer,bigint,uuid)',
     $a$ if ctx#>>'{defaults,configured}' is distinct from 'true' then$a$,
     $a$ ctx:=ctx||jsonb_build_object('defaults',private.catalog_restitch_settings(p_team,p_actor,p_catalog));
 if ctx#>>'{defaults,configured}' is distinct from 'true' then$a$),
    -- The spare made ahead, in both kinds of space.
    ('public.service_claim_restitch_job(uuid,uuid,bytea,integer)',
     $a$    'defaults', ($a$,
     $a$    'catalogSettings', (
      select private.catalog_restitch_settings(claimed.team_id, team.owner_id, claimed.catalog_material_id)
      from public.teams as team where team.id = claimed.team_id
    ),
    'defaults', ($a$)
  ) as listed(fn, find, put)
  loop
    d := pg_get_functiondef(seam.fn::regprocedure);
    if strpos(d, 'private.catalog_restitch_settings(') > 0 then continue; end if;
    if strpos(d, seam.find) = 0
       or strpos(substr(d, strpos(d, seam.find) + length(seam.find)), seam.find) > 0 then
      raise exception 'CATALOG_RESTITCH_SETTINGS_SEAM_MISSING: %', seam.fn;
    end if;
    execute replace(d, seam.find, seam.put);
  end loop;
end
$callers$;

-- What was made ahead by other choices than the catalog's own is put aside, and made again. Answers
-- how many catalogs were gone through and how many were passed over because a round is open or the
-- row is held: run it again until `busy` is 0. A run costs a catalog one re-stitch at the most.
create or replace function private.set_aside_other_choice_restitches()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  c record;
  item public.team_catalog_updater_items;
  stale record;
  v_basis text;
  v_done integer := 0;
  v_busy integer := 0;
  v_teams uuid[] := '{}';
  t uuid;
begin
  for c in
    select catalog.material_id, catalog.team_id
    from public.team_product_catalogs as catalog
    join public.teams as team on team.id = catalog.team_id
    where private.catalog_restitch_choice(catalog.team_id, catalog.material_id) <> '{}'::jsonb
      and private.catalog_restitch_settings(catalog.team_id, team.owner_id, catalog.material_id)
          is distinct from private.effective_restitch_defaults_json(catalog.team_id, team.owner_id)
    order by catalog.team_id, catalog.material_id
  loop
    select * into item from public.team_catalog_updater_items as i
     where i.catalog_material_id = c.material_id for update skip locked;
    if not found and exists (
         select 1 from public.team_catalog_updater_items as i where i.catalog_material_id = c.material_id)
       or item.round_due_at is not null or item.lease_expires_at > clock_timestamp() then
      v_busy := v_busy + 1;
      continue;
    end if;

    update public.team_catalog_restitch_copies
       set role = 'retired', retired_at = clock_timestamp(), next_delete_at = clock_timestamp()
     where catalog_material_id = c.material_id and role = 'spare';
    -- One in the making: without its job the output is recorded as nobody's and deleted.
    delete from private.catalog_restitch_jobs where catalog_material_id = c.material_id;

    for stale in
      select variant_set.id
      from private.space_catalog_variant_sets as variant_set
      cross join lateral (select private.catalog_restitch_settings(
        c.team_id, variant_set.actor_id, c.material_id) as own) as wanted
      where variant_set.round_catalog_id = c.material_id and variant_set.catalog_material_id is null
        and variant_set.state = 'preparing'
        and exists (
          select 1 from unnest(array['endKind', 'finalDurationMode', 'customFinalDurationSeconds',
                                     'finalDurationRangeSeconds']) as k
          where variant_set.settings -> k is distinct from wanted.own -> k)
      for update of variant_set
    loop
      update private.space_catalog_variant_sets set state = 'canceled', updated_at = clock_timestamp()
       where id = stale.id;
      perform private.space_material_ref_sync(variant.output_material_id)
         from private.space_catalog_variants as variant
        where variant.set_id = stale.id and variant.output_material_id is not null;
    end loop;

    -- A round that has already taken such a video said it was made by the catalog's own choice.
    if private.space_is_r2(c.team_id) then
      v_basis := private.catalog_restitch_basis(c.material_id);
      update public.team_catalog_update_attempts
         set actual_changes = actual_changes - '_restitchBasis'
       where catalog_material_id = c.material_id and result <> 'running'
         and actual_changes ->> '_restitchBasis' = v_basis;
    end if;
    v_done := v_done + 1;
    if not c.team_id = any (v_teams) then v_teams := v_teams || c.team_id; end if;
  end loop;

  foreach t in array v_teams loop
    perform private.queue_restitch_jobs(t);
  end loop;
  return jsonb_build_object('done', v_done, 'busy', v_busy);
end
$$;
revoke all on function private.set_aside_other_choice_restitches()
  from public, anon, authenticated, service_role;

commit;
