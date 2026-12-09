-- Production 2026-12-08 (space «КАТАЛОГИ», R2): a person's update of a catalog of three creatives
-- (300 rows, 100 per creative) with re-stitching on and three video variations never replaced its
-- video. In an R2 space the updater's re-stitch is one spare of the catalog's companion video
-- (20261227200000), which only a catalog of one video and one variation takes (20261230900000);
-- 20261231760000 stopped ordering that spare for the others and let their rounds go at once,
-- keeping the video. Now such a round re-stitches every creative.
--
-- A segment is a video creative of the catalog: element k of `settings_snapshot._catalogCreatives`,
-- its rows the rows tagged k in `_catalogRowCreatives` (a catalog without creatives: one segment,
-- its video, every row). The round's variation count (its frozen profile, else the profile) is
-- spread over the segments as a Launch spreads it (`distributeVariations`: one each, then one more
-- each in turn, never more than a segment has rows).
--
-- 1. The re-stitches are the space's own variation sets (20261226250000): one set per segment,
--    `round_catalog_id`/`round_segment` naming the catalog and segment it is made for, no creation
--    intent. `private.queue_restitch_jobs` (sync, claim) admits them for a person's round
--    (`private.catalog_r2_round_sets_wanted`) with the member's re-stitch settings, frozen; the
--    member is the one who asked for the round when their computer works in the background (a
--    recovery delegation), else the member whose computer did most recently.
--    `public.service_claim_space_catalog_variant` hands their variations to that computer after
--    the variations of catalogs being created; each output gets its public R2 copy at finalize
--    (`private.space_catalog_variant_finalized`) and is used by the catalog from then on, so the
--    copy is not retired as unused.
-- 2. The person's round waits until every copy is ready (`claim_catalog_updater_items`), at most an
--    hour after it was asked for; then the publication gate lets it write the video column
--    (`service_catalog_publication_allows_legacy_write`, as 20261230900000 does for one spare).
-- 3. The round's worker asks `public.service_catalog_r2_slot_swap` for each segment's new
--    addresses (all or none) and writes them over the segment's rows; the swap id goes where a
--    spare's material id goes (`p_swapped_copy`). `service_begin_catalog_update_write` takes it as
--    an ordinary write, `service_complete_catalog_update` completes the round as an ordinary one,
--    then confirms the swap: the catalog uses the new copies alone (the old ones retire after the
--    usual grace), the new sets belong to the catalog, the sets they replace leave it (their files
--    stay as files of the space), the catalog's current video becomes the first segment's first new
--    address, and the attempt ends «success» (settled at commit by
--    `private.track_catalog_update_result`) with `videoReplaced`, `videoSegmentsReplaced` and
--    `videoSlotsReplaced`.
-- 4. `private.catalog_video_r2_reconcile` leaves a catalog whose video a swap took over alone (it
--    would republish the creatives' old videos), and the manager shows the sets' progress
--    (`list_team_catalog_update_profiles`: 'preparing', then 'ready').
-- Drive spaces, scheduled rounds, rounds that add products and a catalog of one video and one
-- variation keep their paths.
--
-- Each function is changed by exact replacement of one anchored fragment (marker
-- `20261231830000`), so a definition that moved under this migration fails loudly here. Applying
-- it twice changes nothing. Numbered after 20261231810000 (applied to production 2026-12-09) so it
-- applies in order after release 1.8.2. Forward-only; ROLLBACK.md names the reverse steps.
begin;

create function private.patch_function_1231830(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  -- Applied already: this very replacement is in the body (one function takes several).
  if pg_catalog.strpos(d, p_replace) > 0 then return; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_1231830_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

-- 1. Tables ----------------------------------------------------------------------------------------

alter table private.space_catalog_variant_sets
  add column if not exists round_catalog_id uuid references public.team_materials(id) on delete cascade,
  add column if not exists round_segment integer;
do $$ begin
  alter table private.space_catalog_variant_sets add constraint space_catalog_variant_sets_round_check
    check ((round_catalog_id is null) = (round_segment is null) and coalesce(round_segment, 0) between 0 and 399);
exception when duplicate_object then null; end $$;
-- One set in the making per catalog segment; once it belongs to the catalog the next one may start.
create unique index if not exists space_catalog_variant_sets_round_live
  on private.space_catalog_variant_sets (round_catalog_id, round_segment)
  where round_catalog_id is not null and catalog_material_id is null and state = 'preparing';

create table if not exists private.catalog_r2_slot_swaps (
  id uuid primary key,
  catalog_material_id uuid not null references public.team_materials(id) on delete cascade,
  team_id uuid not null references public.teams(id) on delete cascade,
  state text not null default 'offered' check (state in ('offered', 'writing', 'confirmed')),
  -- [{segment, materialId, setId, urls[], outputs[], copies[]}] in segment order, as offered.
  segments jsonb not null check (jsonb_typeof(segments) = 'array'),
  created_at timestamptz not null default clock_timestamp(),
  confirmed_at timestamptz
);
create unique index if not exists catalog_r2_slot_swaps_live
  on private.catalog_r2_slot_swaps (catalog_material_id) where state <> 'confirmed';
alter table private.catalog_r2_slot_swaps enable row level security;
alter table private.catalog_r2_slot_swaps force row level security;
revoke all on private.catalog_r2_slot_swaps from public, anon, authenticated, service_role;
-- jsonb and an FK to team_materials: part of the shared cleanup admission fence.
drop trigger if exists task_cleanup_reference_fence on private.catalog_r2_slot_swaps;
create trigger task_cleanup_reference_fence before insert or update on private.catalog_r2_slot_swaps
for each row execute function private.guard_task_cleanup_reference();

-- 2. What a round re-stitches -----------------------------------------------------------------------

-- The catalog's video segments and how many re-stitches each takes in its next round.
create or replace function private.catalog_r2_round_segments(p_catalog uuid)
returns table(segment integer, material_id uuid, row_count integer, variant_count integer)
language plpgsql stable security definer set search_path = '' as $$
declare
  c public.team_product_catalogs%rowtype;
  wanted integer;
  materials uuid[];
  counts integer[];
  variants integer[];
  k integer;
  remaining integer;
  moved boolean;
  i integer;
begin
  select * into c from public.team_product_catalogs as catalog where catalog.material_id = p_catalog;
  if c.material_id is null then return; end if;
  select coalesce((attempt.profile_snapshot ->> 'videoVariantCount')::integer, profile.video_variant_count)
    into wanted
  from public.team_catalog_update_profiles as profile
  left join public.team_catalog_updater_items as item on item.catalog_material_id = profile.catalog_material_id
  left join public.team_catalog_update_attempts as attempt
    on attempt.catalog_material_id = profile.catalog_material_id and attempt.round_due_at = item.round_due_at
  where profile.catalog_material_id = p_catalog;
  wanted := greatest(coalesce(wanted, 1), 1);

  if jsonb_typeof(c.settings_snapshot -> '_catalogCreatives') = 'array'
     and jsonb_array_length(c.settings_snapshot -> '_catalogCreatives') > 0 then
    if coalesce(c.settings_snapshot ->> '_catalogCreativeKind', 'video') <> 'video'
       or exists (select 1 from jsonb_array_elements(c.settings_snapshot -> '_catalogCreatives') e
                  where coalesce(e.value ->> 'kind', 'video') <> 'video'
                     or coalesce(e.value ->> 'materialId', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
      return;
    end if;
    select array_agg((e.value ->> 'materialId')::uuid order by e.ordinality) into materials
    from jsonb_array_elements(c.settings_snapshot -> '_catalogCreatives') with ordinality e;
    k := cardinality(materials);
    if k = 1 then
      counts := array[c.product_count::integer];
    elsif jsonb_typeof(c.settings_snapshot -> '_catalogRowCreatives') = 'array' then
      select array_agg((select count(*)::integer from jsonb_array_elements_text(c.settings_snapshot -> '_catalogRowCreatives') r
                        where r.value = (g.n - 1)::text) order by g.n)
        into counts from generate_series(1, k) g(n);
    else
      return;
    end if;
  else
    if c.video_material_id is null then return; end if;
    materials := array[c.video_material_id];
    counts := array[c.product_count::integer];
    k := 1;
  end if;
  if exists (select 1 from unnest(counts) n where n < 1) then return; end if;

  -- distributeVariations: one each, then one more each in turn, capped by the segment's rows.
  variants := array_fill(1, array[k]);
  remaining := least(greatest(wanted, k), (select sum(n)::integer from unnest(counts) n)) - k;
  while remaining > 0 loop
    moved := false;
    for i in 1 .. k loop
      exit when remaining = 0;
      if variants[i] < counts[i] then
        variants[i] := variants[i] + 1;
        remaining := remaining - 1;
        moved := true;
      end if;
    end loop;
    exit when not moved;
  end loop;

  for i in 1 .. k loop
    segment := i - 1; material_id := materials[i]; row_count := counts[i]; variant_count := variants[i];
    return next;
  end loop;
end;
$$;

-- The member whose computer makes the round's re-stitches: who asked for the round, when their
-- computer works in the background; otherwise the member whose computer did most recently.
create or replace function private.catalog_r2_round_actor(p_catalog uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select delegation.actor_id
  from public.team_product_catalogs as catalog
  join private.team_recovery_delegations as delegation on delegation.team_id = catalog.team_id
  left join public.team_catalog_updater_items as item on item.catalog_material_id = catalog.material_id
  left join public.team_catalog_update_attempts as attempt
    on attempt.catalog_material_id = catalog.material_id and attempt.round_due_at = item.round_due_at
  where catalog.material_id = p_catalog
    and delegation.revoked_at is null
    and (delegation.expires_at is null or delegation.expires_at > clock_timestamp())
    and delegation.agent_block_reason is null
    and private.can(catalog.team_id, 'process', delegation.actor_id)
  order by (delegation.actor_id = attempt.requested_by) desc nulls last,
           delegation.last_claim_at desc nulls last, delegation.created_at desc
  limit 1;
$$;

-- A person's round of an R2 catalog no single spare serves, with re-stitching on, and someone's
-- computer to make the re-stitches.
create or replace function private.catalog_r2_round_sets_wanted(p_catalog uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.catalog_r2_spare_unserved(p_catalog)
    and exists (
      select 1
      from public.team_catalog_updater_items as item
      join public.team_catalog_update_profiles as profile on profile.catalog_material_id = item.catalog_material_id
      join public.team_catalog_update_attempts as attempt
        on attempt.catalog_material_id = item.catalog_material_id and attempt.round_due_at = item.round_due_at
      where item.catalog_material_id = p_catalog
        and attempt.trigger_kind in ('manual', 'retry')
        and attempt.result in ('running', 'unknown')
        and coalesce((attempt.profile_snapshot ->> 'restitch')::boolean, profile.restitch)
        -- A round that adds products keeps its lane: its new rows come from the growth recipe
        -- (20261231810000), and the round's worker swaps no video into a catalog that grows.
        and not coalesce((attempt.profile_snapshot ->> 'growProducts')::boolean, profile.grow_products, false))
    and exists (select 1 from private.catalog_r2_round_segments(p_catalog))
    and private.catalog_r2_round_actor(p_catalog) is not null;
$$;

-- Every segment has its set in the making with every variation made and its public copy ready.
create or replace function private.catalog_r2_round_sets_ready(p_catalog uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.catalog_r2_round_segments(p_catalog))
    and not exists (
      select 1 from private.catalog_r2_round_segments(p_catalog) as segment
      where not exists (
        select 1 from private.space_catalog_variant_sets as variant_set
        where variant_set.round_catalog_id = p_catalog and variant_set.round_segment = segment.segment
          and variant_set.catalog_material_id is null and variant_set.state = 'preparing'
          and variant_set.source_material_id = segment.material_id
          and variant_set.variant_count = segment.variant_count
          and not exists (
            select 1 from private.space_catalog_variants as variant
            where variant.set_id = variant_set.id
              and not (private.space_catalog_variant_state(variant) = 'registered'
                       and exists (
                         select 1 from private.catalog_video_r2_uses as use
                         join private.catalog_video_r2_copies as copy on copy.id = use.copy_id
                         where use.catalog_material_id = p_catalog
                           and use.source_material_id = variant.output_material_id
                           and copy.state = 'ready')))));
$$;

-- The round may write the video column: the 20261230900000 conditions, with the sets for the spare.
create or replace function private.catalog_r2_round_sets_take_video(p_catalog uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.catalog_r2_round_sets_wanted(p_catalog)
    and not exists (
      select 1 from private.catalog_video_publication_policies as policy
      where policy.catalog_material_id = p_catalog and policy.mode = 'held')
    and not exists (
      select 1 from private.catalog_video_publication_jobs as job
      where job.catalog_material_id = p_catalog and job.state not in ('published', 'superseded'))
    and private.catalog_r2_round_sets_ready(p_catalog);
$$;

-- What the manager shows for such a catalog: 'ready', 'preparing', or nothing to say.
create or replace function private.catalog_r2_round_sets_status(p_catalog uuid)
returns text language sql stable security definer set search_path = '' as $$
  select case
    when not exists (
      select 1 from private.space_catalog_variant_sets as variant_set
      where variant_set.round_catalog_id = p_catalog and variant_set.catalog_material_id is null
        and variant_set.state = 'preparing') then null
    when private.catalog_r2_round_sets_ready(p_catalog) then 'ready'
    else 'preparing' end;
$$;

-- 3. The sets are asked for ---------------------------------------------------------------------------

create or replace function private.queue_catalog_r2_round_sets(p_catalog uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  stale record;
  segment record;
  v_team uuid;
  v_actor uuid;
  v_defaults jsonb;
  v_digest text;
  v_content text;
  v_set uuid;
  v_output record;
begin
  select team_id into v_team from public.team_product_catalogs where material_id = p_catalog;
  if v_team is null or not private.space_is_r2(v_team) then return; end if;

  -- A set in the making that no round of this catalog would take any more (re-stitching off, the
  -- segment's creative or count changed) stops; what it made stays as files of the space. A set
  -- whose round went without it (an hour passed) waits for the next person's round.
  for stale in
    select variant_set.id
    from private.space_catalog_variant_sets as variant_set
    where variant_set.round_catalog_id = p_catalog and variant_set.catalog_material_id is null
      and variant_set.state = 'preparing'
      and (not coalesce((
             select coalesce((attempt.profile_snapshot ->> 'restitch')::boolean, profile.restitch)
             from public.team_catalog_update_profiles as profile
             left join public.team_catalog_updater_items as item on item.catalog_material_id = profile.catalog_material_id
             left join public.team_catalog_update_attempts as attempt
               on attempt.catalog_material_id = profile.catalog_material_id and attempt.round_due_at = item.round_due_at
             where profile.catalog_material_id = p_catalog), false)
           or not exists (
             select 1 from private.catalog_r2_round_segments(p_catalog) as wanted
             where wanted.segment = variant_set.round_segment
               and wanted.material_id = variant_set.source_material_id
               and wanted.variant_count = variant_set.variant_count))
    for update of variant_set
  loop
    update private.space_catalog_variant_sets set state = 'canceled', updated_at = clock_timestamp()
     where id = stale.id;
    perform private.space_material_ref_sync(variant.output_material_id)
       from private.space_catalog_variants as variant
      where variant.set_id = stale.id and variant.output_material_id is not null;
  end loop;

  -- An output whose public copy could not be planned at finalize is planned again.
  for v_output in
    select variant.output_material_id, variant_set.actor_id
    from private.space_catalog_variant_sets as variant_set
    join private.space_catalog_variants as variant on variant.set_id = variant_set.id
    where variant_set.round_catalog_id = p_catalog and variant_set.catalog_material_id is null
      and variant_set.state = 'preparing' and private.space_catalog_variant_state(variant) = 'registered'
      and not exists (
        select 1 from private.catalog_video_r2_uses as use
        join private.catalog_video_r2_copies as copy on copy.id = use.copy_id
        where use.catalog_material_id = p_catalog and use.source_material_id = variant.output_material_id
          and copy.state in ('planned', 'uploading', 'verifying', 'ready'))
  loop
    perform private.catalog_r2_round_output_used(p_catalog, v_team, v_output.actor_id, v_output.output_material_id);
  end loop;

  if not private.catalog_r2_round_sets_wanted(p_catalog) then return; end if;
  v_actor := private.catalog_r2_round_actor(p_catalog);
  v_defaults := private.effective_restitch_defaults_json(v_team, v_actor);
  if v_defaults is null or coalesce((v_defaults ->> 'configured')::boolean, false) is not true then return; end if;
  v_digest := encode(sha256(convert_to(v_defaults::text, 'UTF8')), 'hex');

  for segment in select * from private.catalog_r2_round_segments(p_catalog) loop
    if exists (
      select 1 from private.space_catalog_variant_sets as variant_set
      where variant_set.round_catalog_id = p_catalog and variant_set.round_segment = segment.segment
        and variant_set.catalog_material_id is null and variant_set.state = 'preparing') then
      continue;
    end if;
    select object.content_id into v_content
    from public.team_materials as material
    join public.space_objects as object on object.id = material.space_object_id and object.team_id = material.team_id
    where material.id = segment.material_id and material.team_id = v_team and material.connection_id is null
      and material.kind = 'file' and material.category = 'video' and material.lifecycle = 'active'
      and object.kind = 'original' and object.state = 'committed';
    if v_content is null then continue; end if;
    v_set := null;
    insert into private.space_catalog_variant_sets (
      id, team_id, actor_id, catalog_intent_id, source_material_id, source_content_id,
      settings, settings_digest, variant_count, round_catalog_id, round_segment)
    values (gen_random_uuid(), v_team, v_actor, null, segment.material_id, v_content,
      v_defaults, v_digest, segment.variant_count, p_catalog, segment.segment)
    on conflict (round_catalog_id, round_segment)
      where round_catalog_id is not null and catalog_material_id is null and state = 'preparing'
      do nothing
    returning id into v_set;
    if v_set is null then continue; end if;
    insert into private.space_catalog_variants (set_id, ordinal, request_id, team_id)
    select v_set, n - 1, gen_random_uuid(), v_team from generate_series(1, segment.variant_count) n;
  end loop;
end;
$$;

-- The public copy of a round's re-stitch, used by its catalog from the first byte.
create or replace function private.catalog_r2_round_output_used(p_catalog uuid, p_team uuid, p_actor uuid, p_material uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_address jsonb;
begin
  begin
    v_address := public.service_space_catalog_video_link(p_team, p_actor, p_material);
  exception when others then
    return; -- planned again by the next sync
  end;
  if v_address ->> 'copyId' is null then return; end if;
  insert into private.catalog_video_r2_uses (catalog_material_id, source_material_id, copy_id, team_id)
  values (p_catalog, p_material, (v_address ->> 'copyId')::uuid, p_team)
  on conflict (catalog_material_id, source_material_id)
    do update set copy_id = excluded.copy_id, confirmed_at = clock_timestamp();
end;
$$;

-- 4. The swap the round's worker writes ---------------------------------------------------------------

create or replace function public.service_catalog_r2_slot_swap(p_catalog uuid, p_worker text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  item public.team_catalog_updater_items%rowtype;
  swap private.catalog_r2_slot_swaps%rowtype;
  cfg private.catalog_video_r2_config%rowtype;
  offered jsonb;
begin
  if p_catalog is null or p_worker is null then raise exception 'INVALID_INPUT' using errcode = '22023'; end if;
  select * into item from public.team_catalog_updater_items where catalog_material_id = p_catalog;
  if item.catalog_material_id is null or item.lease_owner is distinct from p_worker
     or item.lease_expires_at is null or item.lease_expires_at <= clock_timestamp() then
    return null;
  end if;
  perform 1 from public.team_materials where id = p_catalog for update;
  select * into swap from private.catalog_r2_slot_swaps
   where catalog_material_id = p_catalog and state <> 'confirmed' for update;
  -- A swap being written is answered as it was offered (the feed may hold it already).
  if swap.id is not null and swap.state = 'writing' then
    return jsonb_build_object('swapId', swap.id, 'segments', (
      select jsonb_agg(jsonb_build_object('segment', s.value -> 'segment', 'materialId', s.value -> 'materialId',
                                          'urls', s.value -> 'urls') order by s.ordinality)
      from jsonb_array_elements(swap.segments) with ordinality s));
  end if;
  if not private.catalog_r2_round_sets_take_video(p_catalog) then
    if swap.id is not null then delete from private.catalog_r2_slot_swaps where id = swap.id; end if;
    return null;
  end if;
  select * into cfg from private.catalog_video_r2_config where singleton;
  if cfg.public_origin is null then return null; end if;

  select jsonb_agg(jsonb_build_object(
           'segment', segment.segment,
           'materialId', segment.material_id,
           'setId', variant_set.id,
           'urls', (select jsonb_agg(cfg.public_origin || '/' || copy.object_key order by variant.ordinal)
                      from private.space_catalog_variants as variant
                      join private.catalog_video_r2_uses as use
                        on use.catalog_material_id = p_catalog and use.source_material_id = variant.output_material_id
                      join private.catalog_video_r2_copies as copy on copy.id = use.copy_id
                     where variant.set_id = variant_set.id),
           'outputs', (select jsonb_agg(variant.output_material_id order by variant.ordinal)
                         from private.space_catalog_variants as variant where variant.set_id = variant_set.id),
           'copies', (select jsonb_agg(use.copy_id order by variant.ordinal)
                        from private.space_catalog_variants as variant
                        join private.catalog_video_r2_uses as use
                          on use.catalog_material_id = p_catalog and use.source_material_id = variant.output_material_id
                       where variant.set_id = variant_set.id)) order by segment.segment)
    into offered
  from private.catalog_r2_round_segments(p_catalog) as segment
  join private.space_catalog_variant_sets as variant_set
    on variant_set.round_catalog_id = p_catalog and variant_set.round_segment = segment.segment
   and variant_set.catalog_material_id is null and variant_set.state = 'preparing';

  if swap.id is null or swap.segments is distinct from offered then
    if swap.id is not null then delete from private.catalog_r2_slot_swaps where id = swap.id; end if;
    insert into private.catalog_r2_slot_swaps (id, catalog_material_id, team_id, segments)
    values (gen_random_uuid(), p_catalog, item.team_id, offered)
    returning * into swap;
  end if;
  return jsonb_build_object('swapId', swap.id, 'segments', (
    select jsonb_agg(jsonb_build_object('segment', s.value -> 'segment', 'materialId', s.value -> 'materialId',
                                        'urls', s.value -> 'urls') order by s.ordinality)
    from jsonb_array_elements(swap.segments) with ordinality s));
end;
$$;

-- The round that wrote the swap completed: the catalog takes the new videos.
create or replace function private.confirm_catalog_r2_slot_swap(p_catalog uuid, p_swap uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  swap private.catalog_r2_slot_swaps%rowtype;
  cfg private.catalog_video_r2_config%rowtype;
  fresh uuid[];
  sets uuid[];
  previous uuid[];
  freed uuid;
  v_copy private.catalog_video_r2_copies%rowtype;
  old_set record;
begin
  select * into swap from private.catalog_r2_slot_swaps
   where id = p_swap and catalog_material_id = p_catalog for update;
  if swap.id is null or swap.state = 'confirmed' then return; end if;
  perform pg_advisory_xact_lock(hashtextextended('catalog-video-r2:' || swap.team_id::text, 0));
  select * into cfg from private.catalog_video_r2_config where singleton;
  select coalesce(array_agg(o.value::uuid), '{}') into fresh
    from jsonb_array_elements(swap.segments) s, jsonb_array_elements_text(s.value -> 'outputs') o;
  select coalesce(array_agg((s.value ->> 'setId')::uuid), '{}') into sets
    from jsonb_array_elements(swap.segments) s;

  -- The catalog uses the new copies alone; a copy no other catalog uses retires after the grace.
  select coalesce(array_agg(distinct use.copy_id), '{}') into previous
    from private.catalog_video_r2_uses as use
   where use.catalog_material_id = p_catalog and not (use.source_material_id = any(fresh));
  update private.catalog_video_r2_copies set retire_reason = 'replaced'
   where id = any(previous) and state = 'ready'
     and not exists (select 1 from private.catalog_video_r2_uses as other
                     where other.copy_id = catalog_video_r2_copies.id and other.catalog_material_id <> p_catalog);
  delete from private.catalog_video_r2_uses
   where catalog_material_id = p_catalog and not (source_material_id = any(fresh));
  for freed in select unnest(previous) loop
    if not exists (select 1 from private.catalog_video_r2_uses where copy_id = freed) then
      select * into v_copy from private.catalog_video_r2_copies where id = freed and state = 'ready' for update;
      if found then
        update private.catalog_video_r2_copies
           set state = 'retiring', retire_after = clock_timestamp() + cfg.grace_interval,
               retire_reason = coalesce(v_copy.retire_reason, 'replaced'), fence = fence + 1
         where id = v_copy.id;
        perform private.catalog_video_r2_journal_write(v_copy.team_id, v_copy.id, p_catalog, v_copy.source_material_id,
          null, 'retiring', null, null, null, v_copy.size_bytes);
      end if;
    end if;
  end loop;

  -- The sets the catalog had leave it (their files stay as files of the space); the new ones join.
  for old_set in
    select variant_set.id from private.space_catalog_variant_sets as variant_set
    where variant_set.catalog_material_id = p_catalog and not (variant_set.id = any(sets))
    for update of variant_set
  loop
    update private.space_catalog_variant_sets
       set catalog_material_id = null, state = 'canceled', updated_at = clock_timestamp()
     where id = old_set.id;
    perform private.space_material_ref_sync(variant.output_material_id)
       from private.space_catalog_variants as variant
      where variant.set_id = old_set.id and variant.output_material_id is not null;
  end loop;
  update private.space_catalog_variant_sets
     set catalog_material_id = p_catalog, state = 'ready', updated_at = clock_timestamp()
   where id = any(sets);

  -- The catalog's current video is its first creative's first new one: the round's result,
  -- settled when its write is (private.track_catalog_update_result), sees the video replaced.
  update public.team_product_catalogs
     set current_video_link = swap.segments -> 0 -> 'urls' ->> 0
   where material_id = p_catalog;
  -- The attempt says what the round did. The write that just ended the round left it «cancelled»
  -- (private.track_catalog_update_round); its result is settled at commit, from the link above
  -- (private.track_catalog_update_result), which keeps these keys.
  update public.team_catalog_update_attempts
     set result = case when result = 'partial' then 'success' else result end,
         actual_changes = coalesce(actual_changes, '{}'::jsonb) || jsonb_build_object(
           'videoReplaced', true,
           'videoSegmentsReplaced', jsonb_array_length(swap.segments),
           'videoSlotsReplaced', cardinality(fresh))
   where attempt_id = (
     select recent.attempt_id from public.team_catalog_update_attempts as recent
     where recent.catalog_material_id = p_catalog order by recent.started_at desc limit 1)
     and result in ('running', 'unknown', 'cancelled', 'partial', 'success');

  update private.catalog_r2_slot_swaps set state = 'confirmed', confirmed_at = clock_timestamp() where id = swap.id;
  delete from private.catalog_r2_slot_swaps
   where catalog_material_id = p_catalog and state = 'confirmed' and id <> swap.id;
  perform private.catalog_video_r2_journal_write(swap.team_id, null, p_catalog, null, null, 'confirmed', null, 'r2');
end;
$$;

revoke all on function private.catalog_r2_round_segments(uuid) from public, anon, authenticated;
revoke all on function private.catalog_r2_round_actor(uuid) from public, anon, authenticated;
revoke all on function private.catalog_r2_round_sets_wanted(uuid) from public, anon, authenticated;
revoke all on function private.catalog_r2_round_sets_ready(uuid) from public, anon, authenticated;
revoke all on function private.catalog_r2_round_sets_take_video(uuid) from public, anon, authenticated;
revoke all on function private.catalog_r2_round_sets_status(uuid) from public, anon, authenticated;
revoke all on function private.queue_catalog_r2_round_sets(uuid) from public, anon, authenticated;
revoke all on function private.catalog_r2_round_output_used(uuid, uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function private.confirm_catalog_r2_slot_swap(uuid, uuid) from public, anon, authenticated;
revoke all on function public.service_catalog_r2_slot_swap(uuid, text) from public, anon, authenticated;
grant execute on function public.service_catalog_r2_slot_swap(uuid, text) to service_role;

-- 5. Patched bodies ------------------------------------------------------------------------------------

-- 5.1 The sets are asked for wherever the spares are.
select private.patch_function_1231830(
  'private.queue_restitch_jobs(uuid)'::regprocedure,
  $find$  on conflict (catalog_material_id) do nothing;$find$,
  $repl$  on conflict (catalog_material_id) do nothing;
  -- 20261231830000: a person's round of an R2 catalog no spare serves re-stitches each creative.
  if private.space_is_r2(p_team) then
    perform private.queue_catalog_r2_round_sets(item.catalog_material_id)
       from public.team_catalog_updater_items as item where item.team_id = p_team;
  end if;$repl$);

-- 5.2 The member's computer is handed their variations after a creation's.
select private.patch_function_1231830(
  'public.service_claim_space_catalog_variant(uuid,uuid,bytea,integer)'::regprocedure,
  $find$         join private.catalog_generation_intents i3 on i3.id = s3.catalog_intent_id$find$,
  $repl$         left join private.catalog_generation_intents i3 on i3.id = s3.catalog_intent_id -- 20261231830000$repl$);
select private.patch_function_1231830(
  'public.service_claim_space_catalog_variant(uuid,uuid,bytea,integer)'::regprocedure,
  $find$and s3.state = 'preparing' and i3.state not in ('canceled', 'registered')$find$,
  $repl$and s3.state = 'preparing' and (i3.state not in ('canceled', 'registered') or s3.round_catalog_id is not null) -- 20261231830000$repl$);
select private.patch_function_1231830(
  'public.service_claim_space_catalog_variant(uuid,uuid,bytea,integer)'::regprocedure,
  $find$  join private.catalog_generation_intents i on i.id = s2.catalog_intent_id$find$,
  $repl$  left join private.catalog_generation_intents i on i.id = s2.catalog_intent_id -- 20261231830000: a round's set has none$repl$);
select private.patch_function_1231830(
  'public.service_claim_space_catalog_variant(uuid,uuid,bytea,integer)'::regprocedure,
  $find$    and i.state not in ('canceled', 'registered')$find$,
  $repl$    and (i.state not in ('canceled', 'registered') or s2.round_catalog_id is not null) -- 20261231830000$repl$);
select private.patch_function_1231830(
  'public.service_claim_space_catalog_variant(uuid,uuid,bytea,integer)'::regprocedure,
  $find$  order by s2.created_at, s2.id, v2.ordinal$find$,
  $repl$  order by s2.round_catalog_id is not null, s2.created_at, s2.id, v2.ordinal -- 20261231830000: creations first$repl$);

-- 5.3 A round's output is used by its catalog from the first byte.
select private.patch_function_1231830(
  'private.space_catalog_variant_finalized(uuid,uuid)'::regprocedure,
  $find$    perform private.space_material_ref_sync(p_material);$find$,
  $repl$    perform private.space_material_ref_sync(p_material);
    -- 20261231830000: a round's re-stitch gets its public copy now.
    perform private.catalog_r2_round_output_used(variant_set.round_catalog_id, variant_set.team_id,
              variant_set.actor_id, p_material)
       from private.space_catalog_variants as variant
       join private.space_catalog_variant_sets as variant_set on variant_set.id = variant.set_id
      where variant.operation_id = p_operation and variant_set.round_catalog_id is not null
        and variant_set.catalog_material_id is null and variant_set.state = 'preparing';$repl$);

-- 5.4 A person's round waits for them, at most an hour after it was asked for.
select private.patch_function_1231830(
  'private.claim_catalog_updater_items(text,integer,integer)'::regprocedure,
  $find$        or private.catalog_r2_spare_unserved(item.catalog_material_id) -- 20261231760000: no spare would serve it$find$,
  $repl$        or (private.catalog_r2_spare_unserved(item.catalog_material_id) -- 20261231760000: no spare would serve it
            -- 20261231830000: unless the round re-stitches each creative and those are not ready yet.
            and (not private.catalog_r2_round_sets_wanted(item.catalog_material_id)
                 or private.catalog_r2_round_sets_ready(item.catalog_material_id)
                 or item.round_due_at <= clock_timestamp() - interval '1 hour'))$repl$);

-- 5.5 The publication gate lets such a round write the video column.
select private.patch_function_1231830(
  'public.service_catalog_publication_allows_legacy_write(uuid)'::regprocedure,
  $find$  or private.catalog_r2_spare_takes_video(p_catalog);$find$,
  $repl$  or private.catalog_r2_spare_takes_video(p_catalog)
  -- 20261231830000: a person's round of an R2 catalog with each creative re-stitched.
  or private.catalog_r2_round_sets_take_video(p_catalog);$repl$);

-- 5.6 Its write is an ordinary one; the swap is marked as being written.
select private.patch_function_1231830(
  'public.service_begin_catalog_update_write(uuid,text,uuid,text,integer,uuid,integer,jsonb)'::regprocedure,
  $find$           and private.catalog_r2_spare_takes_video(p_item)) then return false;end if;$find$,
  $repl$           and private.catalog_r2_spare_takes_video(p_item))
  -- 20261231830000: the round that writes each creative's re-stitches (or keeps the cells).
  and not (private.catalog_r2_round_sets_take_video(p_item)
           and (p_swapped_copy is null or exists (
             select 1 from private.catalog_r2_slot_swaps as swap
             where swap.id = p_swapped_copy and swap.catalog_material_id = p_item
               and swap.state in ('offered', 'writing')))) then return false;end if;
 if p_swapped_copy is not null and exists (
   select 1 from private.catalog_r2_slot_swaps as swap
   where swap.id = p_swapped_copy and swap.catalog_material_id = p_item) then
  if not private.publication_legacy_begin_catalog_update_write(p_item,p_worker,p_marker,p_baseline_version,p_expected_count,null,p_product_count,p_settings_snapshot) then return false;end if;
  update private.catalog_r2_slot_swaps set state = 'writing' where id = p_swapped_copy and state = 'offered';
  return true;
 end if;$repl$);

-- 5.7 It completes as an ordinary round; then the swap is confirmed.
select private.patch_function_1231830(
  'public.service_complete_catalog_update(uuid,text,integer,uuid,integer,jsonb)'::regprocedure,
  $find$ native:=exists(select 1 from private.catalog_update_reconciliations where catalog_material_id=p_item and settings_snapshot->>'_nativeNonVideoWrite'='1');$find$,
  $repl$ -- 20261231830000: a slot swap is no spare.
 if p_swapped_copy is not null and exists (
   select 1 from private.catalog_r2_slot_swaps as swap
   where swap.id = p_swapped_copy and swap.catalog_material_id = p_item) then
  done:=public.service_complete_catalog_update(p_item,p_worker,p_update_count,null,p_product_count,p_settings_snapshot);
  if done then perform private.confirm_catalog_r2_slot_swap(p_item, p_swapped_copy);end if;
  return done;
 end if;
 native:=exists(select 1 from private.catalog_update_reconciliations where catalog_material_id=p_item and settings_snapshot->>'_nativeNonVideoWrite'='1');$repl$);

-- 5.8 The reconciliation leaves a catalog whose video a swap took over alone.
select private.patch_function_1231830(
  'private.catalog_video_r2_reconcile(uuid,boolean)'::regprocedure,
  $find$ if private.catalog_r2_spare_owns_video(p_catalog) then return 'none'; end if;$find$,
  $repl$ if private.catalog_r2_spare_owns_video(p_catalog) then return 'none'; end if;
 -- 20261231830000: so has a round that re-stitched each creative.
 if exists(select 1 from private.catalog_r2_slot_swaps w where w.catalog_material_id=p_catalog and w.state='confirmed') then return 'none'; end if;$repl$);

-- 5.9 The manager shows the sets' progress.
select private.patch_function_1231830(
  'public.list_team_catalog_update_profiles(uuid)'::regprocedure,
  $find$           case when spare.status is not null then spare.status$find$,
  $repl$           case when spare.status is not null then spare.status
           -- 20261231830000: each creative's re-stitches of an R2 catalog.
           when private.catalog_r2_round_sets_status(profile.catalog_material_id) is not null
             then private.catalog_r2_round_sets_status(profile.catalog_material_id)$repl$);

drop function private.patch_function_1231830(regprocedure, text, text);

commit;
