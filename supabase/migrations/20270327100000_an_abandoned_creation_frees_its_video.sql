-- «Swap video» and «Replace inserts» stood at «Being created» for good (beta, 2026-12-24): three
-- creations of 2026-12-08 and 2026-12-19, every variation of their videos made long ago.
--
-- Why they stay unfinished. What drove each of them had ended: two rows of a quick catalog `failed`,
-- a launch `interrupted`. The person may still press «Try again», which takes the creation up where
-- it stopped, so nothing closes it: private.creation_close_plan leaves a launch that can be retried
-- and a creation that has begun its sheet (`operation_id`), and the pass over stale ones takes no
-- `interrupted` one. That is right: closing it would throw away what «Try again» uses.
--
-- Why they held the video. 20270214100000 counts a creation nobody has touched for a day as given
-- up, except while a set of its videos is `preparing`, meant for a set that waits for a computer.
-- But a set is `preparing` until its catalog is linked, however long ago its videos were made, so a
-- creation given up after its videos were ready was never given up. The same set was counted a
-- second time, as a re-stitch under way.
--
-- The rule, in one place: a creation that has not ended is abandoned when none of this is true.
--   * somebody holds it (a live lease), or its next try is set for a time to come;
--   * it moved within a day;
--   * its row or its launch is still being worked, and moved within eight days;
--   * a variation of its videos moved within a day (the last one was just made, and the creation is
--     about to go on), or is still to be made and moved within eight days: a computer may be off for
--     a week (20261230670000), and then the videos are stopped by their own rules.
-- An abandoned creation holds neither its video nor the other videos of its catalog. Nothing of it
-- is closed or erased; taken up again it moves, and holds its videos as any other.
--
-- Redefines private.catalog_reinsert_targets of 20270214100000 (the first two conditions only). Can
-- be applied twice. Reverse steps in ROLLBACK.md.
create or replace function private.catalog_creation_abandoned(p_intent uuid)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
  i private.catalog_generation_intents%rowtype;
  v_now timestamptz := clock_timestamp();
  v_day timestamptz := v_now - interval '24 hours';
  v_wait timestamptz := v_now - interval '8 days';
  v_origin text;
begin
  select * into i from private.catalog_generation_intents where id = p_intent;
  if i.id is null or i.state in ('registered', 'canceled', 'cleanup_pending') then return false; end if;
  if i.updated_at > v_day or i.lease_expires_at > v_now
     -- `infinity` is a creation parked until somebody asks for it.
     or (i.next_attempt_at > v_now and i.next_attempt_at < 'infinity') then
    return false;
  end if;

  v_origin := private.creation_origin(i.team_id, i.actor_id, i.request_key);
  if v_origin = 'launch' and exists (
       select 1 from public.team_launch_generations g
        where g.id = substring(i.request_key from 8 for 36)::uuid and g.team_id = i.team_id
          and g.state in ('accepted', 'running', 'waiting_dependency') and g.updated_at > v_wait) then
    return false;
  end if;
  if v_origin = 'quick' and exists (
       select 1 from private.quick_catalog_rows q
         join private.quick_catalog_attempts a on a.id = q.attempt_id
        where q.child_key = substring(i.request_key from 17)::uuid
          and a.team_id = i.team_id and a.actor_id = i.actor_id
          and q.state in ('pending', 'running') and q.canceled_at is null and a.canceled_at is null
          and q.updated_at > v_wait) then
    return false;
  end if;

  return not exists (
    select 1 from private.space_catalog_variant_sets s
      left join private.space_catalog_variants v on v.set_id = s.id
      cross join lateral (select greatest(s.created_at, v.updated_at, v.lease_expires_at, v.silent_retry_at,
        private.space_catalog_variant_run_life(v.operation_id)) as at) moved
     where s.catalog_intent_id = i.id and s.state = 'preparing'
       and (moved.at > v_day
            or moved.at > v_wait
               and (v.set_id is null or private.space_catalog_variant_state(v) in ('pending', 'working'))));
end;
$$;
revoke all on function private.catalog_creation_abandoned(uuid) from public, anon, authenticated, service_role;

create or replace function private.catalog_reinsert_targets(p_team uuid, p_video uuid)
returns table(catalog_material_id uuid, lane text, blocker text)
language plpgsql stable security definer set search_path = '' as $$
declare r record;
begin
  if exists (select 1 from private.catalog_generation_intents intent
             where intent.team_id = p_team and intent.video_material_id = p_video
               and intent.state not in ('registered', 'canceled', 'cleanup_pending')
               and not private.catalog_creation_abandoned(intent.id)) then
    catalog_material_id := null; lane := null; blocker := 'creating'; return next;
  end if;
  if exists (select 1 from private.space_catalog_variant_sets variant_set
             where variant_set.team_id = p_team and variant_set.source_material_id = p_video
               and variant_set.state = 'preparing'
               and (variant_set.round_catalog_id is not null or variant_set.catalog_intent_id is null
                    or not private.catalog_creation_abandoned(variant_set.catalog_intent_id))) then
    catalog_material_id := null; lane := null; blocker := 'restitch'; return next;
  end if;
  for r in
    select distinct shown.id from (
      select catalog.material_id as id from public.team_product_catalogs catalog
       where catalog.team_id = p_team and catalog.video_material_id = p_video
      union
      select use.catalog_material_id from private.catalog_video_r2_uses use
       where use.team_id = p_team and use.source_material_id = p_video
         and not exists (
           select 1 from private.catalog_video_swaps swap
             join public.team_product_catalogs moved on moved.material_id = swap.catalog_material_id
            where swap.catalog_material_id = use.catalog_material_id and swap.from_material_id = p_video
              and swap.state <> 'accepted' and moved.video_material_id is distinct from p_video
              and not exists (select 1 from private.catalog_video_swaps going
                               where going.catalog_material_id = swap.catalog_material_id
                                 and going.from_material_id = p_video and going.state = 'accepted'))
      union
      select policy.catalog_material_id from private.catalog_video_publication_policies policy
        join private.catalog_publication_targets target on target.id = policy.target_id
       where policy.team_id = p_team and target.source_material_id = p_video
      union
      select policy.catalog_material_id from private.catalog_video_publication_policies policy
        join private.catalog_publication_target_segments segment on segment.target_id = policy.target_id
       where policy.team_id = p_team and segment.source_material_id = p_video
      union
      select catalog.material_id from public.team_product_catalogs catalog
       where catalog.team_id = p_team and jsonb_typeof(catalog.settings_snapshot -> '_catalogCreatives') = 'array'
         and catalog.settings_snapshot -> '_catalogCreatives' @> jsonb_build_array(jsonb_build_object('materialId', p_video::text))
    ) shown
    join public.team_materials record on record.id = shown.id and record.team_id = p_team
    where record.lifecycle = 'active' and record.connection_id is null
    order by shown.id
  loop
    catalog_material_id := r.id;
    lane := case when exists (select 1 from private.catalog_video_publication_policies policy
                              where policy.catalog_material_id = r.id) then 'publication' else 'round' end;
    blocker := private.catalog_reinsert_catalog_blocker(p_team, r.id, p_video);
    return next;
  end loop;
end;
$$;
