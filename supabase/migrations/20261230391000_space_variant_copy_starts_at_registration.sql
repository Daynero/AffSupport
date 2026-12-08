-- R2: a re-stitched variation's public copy starts the moment the variation is registered, not
-- when the last variation of its creation is (perf/r2-copy-early, 2026-12-08).
--
-- What was slow. In an R2 space a catalog of re-stitched variations links each variation by its
-- public R2 copy, and an immediate creation waits for every copy to be ready before it writes
-- those addresses (15ab6522, catalog-space-variants.ts): a feed naming a copy that serves no bytes
-- yet would give Facebook products without video for hours. The creation's `prepare` plans the
-- copies only once every variation is registered (service_space_catalog_variant_outputs answers
-- only then), so the agent and the copies ran one after the other. Beta launch (three variations,
-- a4b7da5c): agent 16-29 s, then copies 42-55 s, then publication ~1 s; the copies were 55-66 % of
-- the launch.
--
-- What this adds: when a variation of a live creation in an R2 space is registered
-- (private.space_catalog_variant_finalized sets output_material_id), its public copy is planned
-- there and then, the way `prepare` plans it (public.service_space_catalog_video_link, as the
-- updater's spare is, 20261227200000), and the copy worker is kicked. The copies of the first
-- variations run while the agent makes the next ones.
-- - Publication is unchanged: `prepare` still writes the addresses only once every variation is
--   registered and every copy is ready, and the link still makes the catalog the copies' user.
-- - The same copies, only sooner: `prepare` asks service_space_catalog_video_link for the same
--   outputs and gets the copy planned here (one live copy per space and content,
--   catalog_video_r2_live_copy). A variation registered twice plans one copy.
-- - A variation canceled or made again after its copy started: the catalog links the outputs it
--   reads when every one is there, so the old copy is used by nothing and leaves as every unused
--   copy does (the claim cancels an unfinished one an hour after it was planned,
--   catalog_video_r2_unwanted; a ready one retires after the grace window,
--   service_catalog_video_r2_retire_orphans). A canceled set or creation plans nothing more.
-- - Drive spaces have their own sets (catalog_video_sets, catalog_video_variants): nothing here
--   reaches them, and a Drive team is refused before anything is read.
-- - A failure never fails the finalize that set it off (said in the log); `prepare` then plans the
--   copy as before.
--
-- Additive: one trigger and its function. Rollback: ROLLBACK.md.
begin;

create function private.space_variant_registered_plans_copy()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  variant_set private.space_catalog_variant_sets%rowtype;
  intent_state text;
  address jsonb;
begin
  begin
    if not private.space_is_r2(new.team_id) then
      return null;
    end if;
    select * into variant_set from private.space_catalog_variant_sets where id = new.set_id;
    if variant_set.id is null or variant_set.state = 'canceled'
       or variant_set.catalog_intent_id is null then
      return null;
    end if;
    -- A creation already made links what it has; a canceled one links nothing.
    select i.state into intent_state from private.catalog_generation_intents i
     where i.id = variant_set.catalog_intent_id;
    if intent_state is null or intent_state in ('registered', 'canceled') then
      return null;
    end if;
    address := public.service_space_catalog_video_link(
      new.team_id, variant_set.actor_id, new.output_material_id);
    if address ->> 'state' is distinct from 'ready' then
      perform public.service_catalog_video_r2_kick('claim');
    end if;
  exception when others then
    -- `prepare` plans the copy when every variation is there, as before this trigger.
    raise warning 'space_variant_registered_plans_copy: % %', sqlstate, sqlerrm;
  end;
  return null;
end;
$$;
revoke all on function private.space_variant_registered_plans_copy()
  from public, anon, authenticated, service_role;

create trigger space_variant_registered_plans_copy
  after update of output_material_id on private.space_catalog_variants
  for each row
  when (new.output_material_id is not null
        and old.output_material_id is distinct from new.output_material_id)
  execute function private.space_variant_registered_plans_copy();

commit;
