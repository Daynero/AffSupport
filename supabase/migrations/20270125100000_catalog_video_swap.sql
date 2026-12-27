-- A catalog of an R2 space takes another video of the space (088, for the catalog actions of 091).
--
-- «Replace inserts» (20270120200000) changes the content of a catalog's video and keeps the file:
-- every catalog of that video changes with it. This is the other change: one catalog is pointed
-- at another file. The catalog C showed the video X; a person picks a file Y of the space; from
-- then on C shows Y. X and Y are not touched, and the other catalogs of X stay on X.
--
-- A catalog's video is written down in more than one place, and each is read by something else:
--   * `team_materials.companion_of` of the catalog's own row — the manager's row, «a live
--     catalog», the source of a re-stitch, the schedule's holds, the page's trash and rename of a
--     video with its catalogs;
--   * `team_product_catalogs.video_material_id` — the round's choice of the video (after a copy in
--     use), `private.catalog_reinsert_targets`, the guard of a live catalog's video, the next
--     number of a variation;
--   * `video_link` and `current_video_link` — the round's fallback and its «copy in use»;
--   * `settings_snapshot._catalogCreatives[0]` — the round's segments (a catalog made with one
--     creative has one entry);
--   * `private.catalog_video_r2_uses` — which public copies stay alive;
--   * the publication target — the publication lane and its reconcile.
-- The swap moves all of them in one transaction, or leaves them to the round that rewrites the
-- feed: `service_catalog_video_r2_confirm_use` replaces the catalog's uses as a set, so the use of
-- X goes when a round (or the settle, for the publication lane) confirms Y.
--
-- What stays: the catalog's name and folder (as the Drive replacement of 20261208110000 leaves
-- them unless asked to move), the alias of its creative — it is the prefix of the products' ids
-- in the feed, and an id that changed is a new product to the shop — and the history of how the
-- catalog was made. The number of the variation stays unless a catalog of Y has it already; then
-- the catalog takes Y's next one, so a later rename of Y cannot give two catalogs one name.
--
-- A catalog a Launch made stops matching its intent by the video
-- (`private.launch_output_is_referenced`, the intent branch), as it does after the Drive
-- replacement: the guard of a Launch's historical output no longer covers it.
--
-- The rest is 088's own: the same blockers and words, the same two lanes, the same settle by the
-- minute that opens a round for the person who accepted and gives up after a day.
--
-- Until a round has rewritten the feed, its rows still link the copy of X. So the file of X is
-- held (`hold_material_id`, a plain reference: «delete for good» is refused, and the trash's
-- sweeper leaves such a file where it is) for as long as the catalog still uses that copy —
-- before the swap the catalog itself, a companion of X, held it.
--
-- One thing of 088 changes for both: the settle asked for a round once, and a round that failed or
-- confirmed nothing left the catalog as it was until its schedule, if it had one. Now it asks
-- again, each time after a longer wait (`private.catalog_reinsert_round_due`).
--
-- Changes three functions of 088 (`private.catalog_reinsert_targets`,
-- `public.service_read_catalog_reinserts`, `private.catalog_reinsert_settle`); no neighbour's
-- function is changed; adds one trigger on `public.teams` (a deleted space lets its held files
-- go). Applying it twice fails on `create table`. Reverse steps in ROLLBACK.md.

-- 1. Swaps ---------------------------------------------------------------------------------------
set local lock_timeout = '950ms';

create table private.catalog_video_swaps (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  -- Who accepted it: the settle opens a round for them. No FK, as the candidates'.
  actor_id uuid not null,
  catalog_material_id uuid not null references public.team_materials(id) on delete cascade,
  -- X, the video the catalog showed. Kept while its file is: «back to X» is the same swap.
  from_material_id uuid references public.team_materials(id) on delete set null,
  -- Y, the video it shows from the accept on.
  to_material_id uuid not null references public.team_materials(id) on delete cascade,
  -- X again, while the catalog still uses X's public copy (the feed links it until a round):
  -- the file cannot be deleted for good meanwhile. Cleared by the cron once that use is gone,
  -- or once the catalog shows X again.
  hold_material_id uuid references public.team_materials(id),
  -- Y's content at the accept: the copy the catalog must end up on.
  to_content_id text not null check (char_length(to_content_id) between 1 and 256),
  state text not null default 'accepted' check (state in ('accepted', 'applied', 'lapsed')),
  -- {catalogId, lane, requestId, sourceVersion, copyId, sets[]} as accepted, then `confirmedAt`,
  -- or `roundAskedAt` and `roundAsks`, as the settle goes.
  target jsonb not null check (jsonb_typeof(target) = 'object'),
  accepted_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  applied_at timestamptz,
  closed_at timestamptz,
  check (from_material_id is distinct from to_material_id)
);
-- One swap under way per catalog.
create unique index catalog_video_swaps_live
  on private.catalog_video_swaps (catalog_material_id) where state = 'accepted';
create index catalog_video_swaps_settle_order
  on private.catalog_video_swaps (updated_at) where state = 'accepted';
create index catalog_video_swaps_catalog
  on private.catalog_video_swaps (catalog_material_id, accepted_at desc);
create index catalog_video_swaps_to on private.catalog_video_swaps (to_material_id);
create index catalog_video_swaps_from on private.catalog_video_swaps (from_material_id);
create index catalog_video_swaps_hold on private.catalog_video_swaps (hold_material_id) where hold_material_id is not null;
alter table private.catalog_video_swaps enable row level security;
alter table private.catalog_video_swaps force row level security;
revoke all on private.catalog_video_swaps from public, anon, authenticated, service_role;
-- jsonb and FKs to team_materials: part of the shared cleanup admission fence.
create trigger task_cleanup_reference_fence before insert or update on private.catalog_video_swaps
for each row execute function private.guard_task_cleanup_reference();

-- 2. What stops a change of one catalog ------------------------------------------------------------

-- The reasons of one catalog, as `private.catalog_reinsert_targets` (20270120300000) had them
-- inline, and one more: a swap of the catalog under way is `updating`. `p_video` is the video the
-- catalog is asked about — the one its publication must name.
create function private.catalog_reinsert_catalog_blocker(p_team uuid, p_catalog uuid, p_video uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  p private.catalog_video_publication_policies%rowtype;
  t private.catalog_publication_targets%rowtype;
begin
  select * into p from private.catalog_video_publication_policies policy where policy.catalog_material_id = p_catalog;
  select * into t from private.catalog_publication_targets target where target.id = p.target_id;
  return case
    when exists (select 1 from private.catalog_rename_requests rename
                 where rename.team_id = p_team and rename.material_id = p_catalog and rename.state = 'pending')
      then 'renaming'
    when private.catalog_multi_creative_kind(p_catalog) is not null
      then 'several_creatives'
    when exists (select 1 from public.team_catalog_updater_items item where item.catalog_material_id = p_catalog
                 and (item.round_due_at is not null or item.reconciliation_required or item.lease_expires_at > clock_timestamp()))
      or exists (select 1 from private.catalog_update_reconciliations reconciliation where reconciliation.catalog_material_id = p_catalog)
      or exists (select 1 from public.team_operations operation where operation.team_id = p_team
                 and operation.source_material_id = p_catalog and operation.state in ('pending', 'running'))
      or exists (select 1 from private.catalog_r2_slot_swaps swap where swap.catalog_material_id = p_catalog and swap.state <> 'confirmed')
      or exists (select 1 from private.catalog_video_replacements replacement
                 where replacement.team_id = p_team and replacement.catalog_material_id = p_catalog and replacement.state <> 'confirmed')
      or exists (select 1 from private.catalog_video_swaps swap where swap.catalog_material_id = p_catalog and swap.state = 'accepted')
      then 'updating'
    -- A lease that lapsed records its output as retired (`service_record_restitch_output`), never as a spare.
    when exists (select 1 from private.catalog_restitch_jobs job where job.catalog_material_id = p_catalog
                 and job.state = 'leased' and job.lease_expires_at > clock_timestamp())
      or exists (select 1 from private.catalog_restitch_operations held join public.team_operations operation on operation.id = held.operation_id
                 where held.catalog_material_id = p_catalog and operation.state in ('pending', 'running'))
      or exists (select 1 from private.space_catalog_variant_sets variant_set
                 where variant_set.round_catalog_id = p_catalog and variant_set.state = 'preparing')
      then 'restitch'
    when p.catalog_material_id is not null and (
           p.mode = 'held' or t.kind is distinct from 'source' or t.source_material_id is distinct from p_video
           or exists (select 1 from private.catalog_video_publication_jobs job
                      where job.catalog_material_id = p_catalog and job.state not in ('published', 'superseded')))
      then 'publication'
    else null end;
end;
$$;
revoke all on function private.catalog_reinsert_catalog_blocker(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- When the settle may ask for a round-lane catalog's round: never asked, or the last asking is
-- old enough — 5 minutes after the first, twice as long after each next one, four askings in all
-- (the last 35 minutes after the first). A round that failed, or that kept the feed's cells, is
-- asked for again; a catalog whose rounds cannot run at all is left to lapse.
create function private.catalog_reinsert_round_due(p_target jsonb) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((p_target ->> 'roundAsks')::integer, case when p_target ? 'roundAskedAt' then 1 else 0 end) < 4
     and (not (p_target ? 'roundAskedAt')
          or (p_target ->> 'roundAskedAt')::timestamptz
               + interval '5 minutes' * power(2, greatest(coalesce((p_target ->> 'roundAsks')::integer, 1), 1) - 1)
             <= clock_timestamp());
$$;
revoke all on function private.catalog_reinsert_round_due(jsonb) from public, anon, authenticated, service_role;

-- A person stopped a round of this catalog since p_since (the history keeps a round whose mark
-- was cleared while it ran as `cancelled`): the settle does not open another against their word.
create function private.catalog_reinsert_round_stopped(p_catalog uuid, p_since timestamptz) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.team_catalog_update_attempts attempt
                  where attempt.catalog_material_id = p_catalog and attempt.started_at >= p_since
                    and attempt.result = 'cancelled');
$$;
revoke all on function private.catalog_reinsert_round_stopped(uuid, timestamptz) from public, anon, authenticated, service_role;

-- Nothing else is writing the space's updater or this catalog's row of it this instant, and they
-- are this transaction's from here: the settle, which holds the catalog's file, may open a round
-- without waiting for someone who holds one of the two and waits for the file. Busy: next pass.
create function private.catalog_reinsert_round_free(p_team uuid, p_catalog uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.team_catalog_updaters updater where updater.team_id = p_team for update skip locked;
  if not found and exists (select 1 from public.team_catalog_updaters updater where updater.team_id = p_team) then
    return false;
  end if;
  perform 1 from public.team_catalog_updater_items item where item.catalog_material_id = p_catalog for update skip locked;
  if not found and exists (select 1 from public.team_catalog_updater_items item where item.catalog_material_id = p_catalog) then
    return false;
  end if;
  return true;
end;
$$;
revoke all on function private.catalog_reinsert_round_free(uuid, uuid) from public, anon, authenticated, service_role;

-- As 20270120300000, the reasons of a catalog read from the function above. A catalog whose swap
-- is under way still has the use of the video it left, so it is listed under both videos until
-- the round: under both it is `updating`, and nothing else is started on it. Once its swaps
-- from a video are closed (done, or given up) and it shows another, a use of that video no round
-- has dropped yet no longer lists it there: it is another video's catalog, and a change of the
-- old one's content is not its to take.
create or replace function private.catalog_reinsert_targets(p_team uuid, p_video uuid)
returns table(catalog_material_id uuid, lane text, blocker text)
language plpgsql stable security definer set search_path = '' as $$
declare r record;
begin
  if exists (select 1 from private.catalog_generation_intents intent
             where intent.team_id = p_team and intent.video_material_id = p_video
               and intent.state not in ('registered', 'canceled', 'cleanup_pending')) then
    catalog_material_id := null; lane := null; blocker := 'creating'; return next;
  end if;
  if exists (select 1 from private.space_catalog_variant_sets variant_set
             where variant_set.team_id = p_team and variant_set.source_material_id = p_video
               and variant_set.state = 'preparing') then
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

-- 3. The swap --------------------------------------------------------------------------------------

-- The catalog `p_catalog`, which shows `p_expected_video`, shows `p_video` from now on.
--
-- Locks, in this order: the two videos by id; the catalog's file; its record; its row of the
-- updater; its swap; then the space (`space_content_changed`) before the copies' own lock
-- (`service_catalog_video_r2_resolve`). Videos before catalogs and the space before the copies,
-- as the accept of 20270120300000 takes them; the file before the updater's row, as a round's
-- writes take them (`service_begin_catalog_update_write`). A round's claim and «Update now» take
-- them the other way (they change the row, and a guard of that change —
-- `video_replacement_updater_fence`, 20261208110000 — locks the file), so the row is never
-- waited for: one that somebody holds this instant is a catalog being worked on, `updating`.
-- That closes the door on a round: it either holds its lease or its row already — and the swap
-- is refused — or it waits for the file and reads the catalog as the swap left it. A catalog
-- with no row yet (a row is forgotten when an unscheduled catalog's round ends) is covered by the
-- same guard: writing the row waits for the file.
--
-- Answers `{state: 'accepted', lane}`, or `{state: 'blocked', blocker}` with nothing changed. The
-- same request while its swap is under way is answered as accepted again.
create function public.service_swap_catalog_video(
  p_team uuid, p_actor uuid, p_catalog uuid, p_video uuid, p_expected_video uuid
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  c public.team_product_catalogs%rowtype;
  sheet public.team_materials%rowtype;
  y public.team_materials%rowtype;
  live private.catalog_video_swaps%rowtype;
  p private.catalog_video_publication_policies%rowtype;
  cfg private.catalog_video_r2_config%rowtype;
  v_copy private.catalog_video_r2_copies%rowtype;
  v_content text;
  v_bytes bigint;
  v_blocker text;
  v_lane text;
  v_link text;
  v_variant integer;
  v_snapshot jsonb;
  v_sets uuid[];
  v_request uuid;
  v_version text;
  v_job text;
  v_held boolean;
  decision jsonb;
begin
  if p_team is null or p_actor is null or p_catalog is null or p_video is null or p_expected_video is null
     or p_video = p_expected_video or p_catalog in (p_video, p_expected_video) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.require_space_actor(p_team, p_actor, 'process');
  perform private.require_space_actor(p_team, p_actor, 'edit');
  perform 1 from public.team_materials
   where id in (p_video, p_expected_video) and team_id = p_team order by id for update;
  select * into sheet from public.team_materials
   where id = p_catalog and team_id = p_team and connection_id is null and lifecycle = 'active'
     and companion_kind = 'product_catalog'
   for update;
  if sheet.id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  -- The record without waiting: a save of the table holds it and then asks for the file this
  -- transaction holds. A record that is held is a catalog being written — `updating`.
  select * into c from public.team_product_catalogs
   where material_id = p_catalog and team_id = p_team for update skip locked;
  if c.material_id is null then
    if exists (select 1 from public.team_product_catalogs where material_id = p_catalog and team_id = p_team) then
      return jsonb_build_object('state', 'blocked', 'blocker', 'updating');
    end if;
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  perform 1 from public.team_catalog_updater_items item
   where item.catalog_material_id = p_catalog and item.team_id = p_team for update skip locked;
  v_held := not found and exists (select 1 from public.team_catalog_updater_items item
                                   where item.catalog_material_id = p_catalog and item.team_id = p_team);
  select * into live from private.catalog_video_swaps
   where catalog_material_id = p_catalog and state = 'accepted' for update;
  -- Asked already (a retried request): the same answer.
  if live.id is not null and live.to_material_id = p_video and live.from_material_id = p_expected_video then
    return jsonb_build_object('state', 'accepted', 'lane', live.target ->> 'lane');
  end if;
  if c.video_material_id is distinct from p_expected_video or sheet.companion_of is distinct from p_expected_video then
    raise exception 'SOURCE_CHANGED' using errcode = '55000';
  end if;

  select * into y from public.team_materials
   where id = p_video and team_id = p_team and connection_id is null and kind = 'file'
     and lifecycle = 'active' and category = 'video' and mime_type = 'video/mp4';
  if y.id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  select object.content_id, object.byte_size into v_content, v_bytes from public.space_objects object
   where object.id = y.space_object_id and object.team_id = p_team and object.kind = 'original'
     and object.state = 'committed' and object.content_type = 'video/mp4';
  if v_content is null then raise exception 'WRONG_STATE' using errcode = '55000'; end if;
  -- Not a file the catalogs make for themselves: a re-stitch of some catalog (whatever its role —
  -- a set-aside one is deleted by its clean-up, which a catalog standing on it would stop for
  -- good) or an output of a set of variations (the set's end sends it to the trash).
  if exists (select 1 from public.team_catalog_restitch_copies made where made.material_id = y.id)
     or private.space_catalog_variant_output(y.id) then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;
  -- The space's one public copy of this content belongs to another file (the same bytes under
  -- two names, the catalog's own video among them): the rounds confirm a copy by its source, so
  -- the catalog could never take it for Y.
  if exists (select 1 from private.catalog_video_r2_copies copy
             where copy.team_id = p_team and copy.source_version = v_content and copy.state not in ('deleted', 'failed')
               and copy.source_material_id <> y.id) then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;

  v_blocker := private.catalog_reinsert_catalog_blocker(p_team, p_catalog, p_expected_video);
  -- Somebody is writing the catalog's row of the updater this instant (a round being claimed).
  if v_blocker is null and v_held then v_blocker := 'updating'; end if;
  -- A set of variations of this catalog being made (the page's own run, which no round holds).
  if v_blocker is null and exists (
       select 1 from private.space_catalog_variant_sets variant_set
        where variant_set.team_id = p_team and variant_set.catalog_material_id = p_catalog
          and variant_set.state = 'preparing') then
    v_blocker := 'restitch';
  end if;
  -- «Replace inserts» accepted for either video and not written yet: its catalogs are being
  -- rewritten, this one (under X) among them.
  if v_blocker is null and exists (
       select 1 from private.catalog_reinsert_candidates candidate
        where candidate.team_id = p_team and candidate.state = 'accepted'
          and candidate.video_material_id in (p_video, p_expected_video)) then
    v_blocker := 'updating';
  end if;
  -- Y's public copy is being deleted this minute (it had no use left): a catalog that asks for it
  -- now would be given an object on its way out. A fresh copy can be asked for when it is gone.
  if v_blocker is null and exists (
       select 1 from private.catalog_video_r2_copies copy
        where copy.team_id = p_team and copy.source_version = v_content and copy.state = 'retiring'
          and copy.lease_until > clock_timestamp()) then
    v_blocker := 'updating';
  end if;
  if v_blocker is not null then
    return jsonb_build_object('state', 'blocked', 'blocker', v_blocker);
  end if;
  -- The first write, and before the copies' lock: the order the accept of 20270120300000 keeps.
  -- The catalog moves from one video's companions to the other's, so its folder's list is stale.
  perform private.space_content_changed(p_team,
    case when sheet.parent_folder_id is null then null else sheet.parent_folder_id::uuid end, true);

  select * into p from private.catalog_video_publication_policies where catalog_material_id = p_catalog;
  v_lane := case when p.catalog_material_id is null then 'round' else 'publication' end;

  -- What was made of X for this catalog is of no use to it now, as after the accept of
  -- 20270120300000: its sets of variations leave the catalog and its round (the feed still links
  -- their outputs, and the round that rewrites it drops their uses); its spare made ahead is set
  -- aside for the usual clean-up. A queued re-stitch stays: it reads the catalog's video when it
  -- is leased, Y by then.
  select coalesce(array_agg(variant_set.id order by variant_set.id), '{}') into v_sets
    from private.space_catalog_variant_sets variant_set
   where variant_set.catalog_material_id = p_catalog and variant_set.team_id = p_team and variant_set.state <> 'canceled';
  if cardinality(v_sets) > 0 then
    update private.space_catalog_variant_sets
       set catalog_material_id = null, round_catalog_id = null, round_segment = null,
           state = 'canceled', updated_at = clock_timestamp()
     where id = any(v_sets);
    perform private.space_material_ref_sync(variant.output_material_id)
       from private.space_catalog_variants variant
      where variant.set_id = any(v_sets) and variant.output_material_id is not null;
  end if;
  update public.team_catalog_restitch_copies as copy
     set role = 'retired', retired_at = clock_timestamp(), next_delete_at = clock_timestamp()
   where copy.catalog_material_id = p_catalog and copy.team_id = p_team and copy.role = 'spare';

  -- Y's public copy, and the catalog's use of it at once: a copy nothing uses is an orphan to
  -- the hourly sweep.
  decision := public.service_catalog_video_r2_resolve(p_catalog, y.id, v_content, v_bytes, 'video/mp4', null);
  if decision ->> 'copyId' is null then
    raise exception using
      message = case when coalesce((decision ->> 'enabled')::boolean, false) is false then 'VIDEO_R2_DISABLED'
                     else coalesce(nullif(decision ->> 'reason', ''), 'VIDEO_R2_SOURCE_UNAVAILABLE') end,
      errcode = '55000';
  end if;
  select * into v_copy from private.catalog_video_r2_copies where id = (decision ->> 'copyId')::uuid;
  if v_copy.id is null or v_copy.state in ('retiring', 'deleted', 'failed') then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;
  insert into private.catalog_video_r2_uses (catalog_material_id, source_material_id, copy_id, team_id)
  values (p_catalog, y.id, v_copy.id, p_team)
  on conflict (catalog_material_id, source_material_id) do nothing;
  select * into cfg from private.catalog_video_r2_config where singleton;
  v_link := cfg.public_origin || '/' || v_copy.object_key;

  -- The catalog's own records of its video.
  -- The number of the variation, under the lock every allocation of a number for Y takes
  -- (20261227800000). A number at or above Y's next one is free for certain — catalogs, live
  -- intents and reservations all lie below it — and stays; a lower one may be taken, and the
  -- catalog takes Y's next.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_team::text || 'catalog-variant' || y.id::text, 0));
  v_variant := private.next_catalog_variant(p_team, y.id);
  if coalesce(c.variant, 1) >= v_variant then v_variant := c.variant; end if;
  v_snapshot := c.settings_snapshot;
  -- One creative written down (a catalog made with the creatives' layout): it is Y now. Its alias
  -- stays, for it is the prefix of the products' ids.
  if jsonb_typeof(v_snapshot -> '_catalogCreatives') = 'array'
     and jsonb_array_length(v_snapshot -> '_catalogCreatives') = 1
     and jsonb_typeof(v_snapshot -> '_catalogCreatives' -> 0) = 'object' then
    v_snapshot := jsonb_set(v_snapshot, '{_catalogCreatives,0}',
      (v_snapshot -> '_catalogCreatives' -> 0)
        || jsonb_build_object('materialId', y.id::text, 'link', v_link, 'linkKind', 'r2'));
  end if;
  -- `current_video_link` is the round lane's (its «copy in use» and its fallback), as the accept
  -- of 20270120300000 writes it. A catalog with a publication takes its video from the target;
  -- there the link is cleared, as the Drive replacement clears it, so a re-stitch of X that was
  -- in use no longer passes for the catalog's video.
  update public.team_product_catalogs
     set video_material_id = y.id, video_link = v_link,
         current_video_link = case when v_lane = 'round' then v_link else null end,
         variant = v_variant, settings_snapshot = v_snapshot
   where material_id = p_catalog and team_id = p_team;
  update public.team_materials
     set companion_of = y.id, updated_at = clock_timestamp()
   where id = p_catalog and team_id = p_team;

  v_request := null;
  v_version := null;
  if v_lane = 'publication' then
    v_request := gen_random_uuid();
    v_version := private.space_catalog_publication_source_version(y.id, p_team);
    perform public.service_save_catalog_publication(p_team, p_actor, v_request, p_catalog, p.revision,
      'immediate', null, null, jsonb_build_object('kind', 'source', 'materialId', y.id, 'sourceVersion', v_version));
    select job.state into v_job from private.catalog_video_publication_jobs job
     where job.catalog_material_id = p_catalog and job.command_id = v_request;
    if v_job is distinct from 'waiting' then raise exception 'WRONG_STATE' using errcode = '55000'; end if;
  end if;

  insert into private.catalog_video_swaps (team_id, actor_id, catalog_material_id, from_material_id, hold_material_id,
                                           to_material_id, to_content_id, target)
  values (p_team, p_actor, p_catalog, p_expected_video,
    -- Held while the catalog still uses X's copy; a catalog that never used one holds nothing.
    case when exists (select 1 from private.catalog_video_r2_uses use
                       where use.catalog_material_id = p_catalog and use.source_material_id = p_expected_video)
         then p_expected_video end,
    y.id, v_content, jsonb_build_object(
    'catalogId', p_catalog, 'lane', v_lane, 'requestId', v_request, 'sourceVersion', v_version,
    'copyId', v_copy.id, 'sets', to_jsonb(v_sets)));
  insert into public.team_catalog_events (team_id, material_id, event_kind) values (p_team, p_catalog, 'upserted');
  -- Best effort: the copy cron takes the copy within 30 s anyway.
  begin
    perform public.service_catalog_video_r2_kick('claim');
  exception when others then null;
  end;
  return jsonb_build_object('state', 'accepted', 'lane', v_lane);
end;
$$;

-- 4. Settle ----------------------------------------------------------------------------------------

-- One swap under way, by the rule of `private.catalog_reinsert_settle` for one catalog. Done when
-- a round (or this function, for the publication lane) wrote the catalog after the accept: every
-- use it has, a spare made ahead aside, was confirmed after `accepted_at`, the use of the video it
-- left is gone, and its use of Y, if a round kept one, names Y's content of the accept. A
-- publication target a person pointed elsewhere since has nothing left to finish. A round-lane
-- catalog whose copy is ready and that has no round has one opened for the person who accepted,
-- and opened again if that round changed nothing (`private.catalog_reinsert_round_due`).
--
-- A catalog that is gone, or that shows another video again, is not this swap's any more: the
-- swap is closed as given up (`lapsed`), not as done. So is one whose round a person stopped:
-- the next round is theirs to start, and the catalog is free for it, and for a swap back.
--
-- Locks: the catalog's file, then the swap — the order of the swap itself. A round is opened
-- only when nobody else is at the space's updater or the catalog's row of it
-- (`private.catalog_reinsert_round_free`).
create function private.catalog_video_swap_settle(p_swap uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  s private.catalog_video_swaps%rowtype;
  t jsonb;
  v_catalog uuid;
  v_job private.catalog_video_publication_jobs%rowtype;
  v_copy private.catalog_video_r2_copies%rowtype;
  v_done boolean := true;
  -- The publication was pointed elsewhere since: the uses are no longer this swap's to wait for.
  v_left boolean := false;
  v_set text;
begin
  select swap.catalog_material_id into v_catalog from private.catalog_video_swaps swap
   where swap.id = p_swap and swap.state = 'accepted';
  if v_catalog is null then return false; end if;
  perform 1 from public.team_materials where id = v_catalog for update;
  select * into s from private.catalog_video_swaps where id = p_swap and state = 'accepted' for update;
  if s.id is null then return false; end if;
  t := s.target;
  if not exists (select 1 from public.team_materials m
                  join public.team_product_catalogs c on c.material_id = m.id
                 where m.id = s.catalog_material_id and m.lifecycle = 'active' and c.video_material_id = s.to_material_id) then
    for v_set in select jsonb_array_elements_text(coalesce(t -> 'sets', '[]'::jsonb)) loop
      perform private.try_trash_catalog_variant_set_outputs(v_set::uuid);
    end loop;
    update private.catalog_video_swaps
       set state = 'lapsed', closed_at = clock_timestamp(), updated_at = clock_timestamp()
     where id = s.id;
    return false;
  end if;
  select * into v_copy from private.catalog_video_r2_copies copy
   where copy.team_id = s.team_id and copy.source_version = s.to_content_id and copy.state = 'ready'
   limit 1;
  if t ->> 'lane' = 'publication' and not (t ? 'confirmedAt') then
    -- The latest job that publishes Y at the content of the accept: the accept's, or a later
    -- save of the same target by a person.
    v_job := null;
    select job.* into v_job from private.catalog_video_publication_jobs job
      join private.catalog_publication_targets target on target.id = job.target_id
     where job.catalog_material_id = s.catalog_material_id and job.state <> 'superseded'
       and target.kind = 'source' and target.source_material_id = s.to_material_id
       and target.source_version = t ->> 'sourceVersion'
     order by job.revision desc limit 1;
    if v_job.id is null then
      v_left := true;
    elsif v_job.state <> 'published' or v_copy.id is null then
      v_done := false;
    else
      perform public.service_catalog_video_r2_confirm_use(s.catalog_material_id, 'r2',
        jsonb_build_array(jsonb_build_object('sourceMaterialId', s.to_material_id, 'copyId', v_copy.id)), null);
      t := t || jsonb_build_object('confirmedAt', clock_timestamp());
    end if;
  end if;
  if v_done and not v_left and (
       exists (select 1 from private.catalog_video_r2_uses use where use.catalog_material_id = s.catalog_material_id
                 and use.confirmed_at <= s.accepted_at
                 and not private.catalog_spare_source(s.catalog_material_id, use.source_material_id))
       or exists (select 1 from private.catalog_video_r2_uses use
                   where use.catalog_material_id = s.catalog_material_id and use.source_material_id = s.from_material_id)
       or exists (select 1 from private.catalog_video_r2_uses use
                    join private.catalog_video_r2_copies copy on copy.id = use.copy_id
                   where use.catalog_material_id = s.catalog_material_id and use.source_material_id = s.to_material_id
                     and copy.source_version is distinct from s.to_content_id)) then
    v_done := false;
    -- A person stopped the catalog's round: the next one is theirs to start, and the swap does
    -- not hold the catalog for a day waiting for it. It closes as a swap that ran out of time
    -- does: the catalog is on its new video, and its next round writes it.
    if t ->> 'lane' = 'round' and private.catalog_reinsert_round_stopped(s.catalog_material_id, s.accepted_at) then
      for v_set in select jsonb_array_elements_text(coalesce(t -> 'sets', '[]'::jsonb)) loop
        perform private.try_trash_catalog_variant_set_outputs(v_set::uuid);
      end loop;
      update private.catalog_video_swaps
         set state = 'lapsed', closed_at = clock_timestamp(), updated_at = clock_timestamp()
       where id = s.id;
      return false;
    end if;
    -- The same «a round is open» as the blocker `updating`: one open now takes the copy itself.
    if t ->> 'lane' = 'round' and v_copy.id is not null and private.catalog_reinsert_round_due(t)
       and not exists (select 1 from public.team_catalog_updater_items item where item.catalog_material_id = s.catalog_material_id
                       and (item.round_due_at is not null or item.reconciliation_required
                            or item.lease_expires_at > clock_timestamp()))
       and not exists (select 1 from private.catalog_update_reconciliations reconciliation
                       where reconciliation.catalog_material_id = s.catalog_material_id)
       and private.catalog_reinsert_round_free(s.team_id, s.catalog_material_id)
       and private.catalog_reinsert_open_round(s.team_id, s.actor_id, s.catalog_material_id) then
      t := t || jsonb_build_object('roundAskedAt', clock_timestamp(),
        'roundAsks', coalesce((t ->> 'roundAsks')::integer, case when t ? 'roundAskedAt' then 1 else 0 end) + 1);
    end if;
  end if;
  if not v_done then
    update private.catalog_video_swaps set target = t, updated_at = clock_timestamp() where id = s.id;
    return false;
  end if;
  for v_set in select jsonb_array_elements_text(coalesce(t -> 'sets', '[]'::jsonb)) loop
    perform private.try_trash_catalog_variant_set_outputs(v_set::uuid);
  end loop;
  update private.catalog_video_swaps
     set state = 'applied', target = t, applied_at = clock_timestamp(), updated_at = clock_timestamp()
   where id = s.id;
  return true;
end;
$$;
revoke all on function private.catalog_video_swap_settle(uuid) from public, anon, authenticated, service_role;

-- The copy a catalog with a publication shows now, when that is not the held video's: its latest
-- publication is out, is of one video, that video is another one, and its copy is ready. Null
-- while a swap of the catalog is under way (its own settle confirms the use), while the
-- publication is not out, or when the catalog publishes several videos or a set.
create function private.catalog_video_swap_published_copy(p_team uuid, p_catalog uuid, p_held uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select copy.id
    from (select latest.* from private.catalog_video_publication_jobs latest
           where latest.catalog_material_id = p_catalog and latest.state <> 'superseded'
           order by latest.revision desc limit 1) job
    join private.catalog_publication_targets target on target.id = job.target_id
    join private.catalog_video_r2_copies copy
      on copy.team_id = p_team and copy.source_material_id = target.source_material_id
     -- A target names its video's content as `space-v1:<content>`; a copy by the content alone.
     and 'space-v1:' || copy.source_version = target.source_version and copy.state = 'ready'
   where job.state = 'published' and target.kind = 'source'
     and target.source_material_id is distinct from p_held
     and not exists (select 1 from private.catalog_video_swaps swap
                      where swap.catalog_material_id = p_catalog and swap.state = 'accepted')
   limit 1;
$$;
revoke all on function private.catalog_video_swap_published_copy(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- The use of the held video's copy is dropped — that one use and no other: the catalog's other
-- uses (a set's outputs, the video a swap accepted this moment brought) are not this step's to
-- touch, which a confirm of the whole set would. Under the lock every writer of uses takes, and
-- with the publication read again under it. The use of the copy the table shows is made first
-- if the publisher did not leave one; the copy that lost its last use retires by the trigger.
create function private.catalog_video_swap_drop_held_use(p_team uuid, p_catalog uuid, p_held uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_copy private.catalog_video_r2_copies%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('catalog-video-r2:' || p_team::text, 0));
  select copy.* into v_copy from private.catalog_video_r2_copies copy
   where copy.id = private.catalog_video_swap_published_copy(p_team, p_catalog, p_held) and copy.state = 'ready'
   for update;
  if v_copy.id is null then return false; end if;
  insert into private.catalog_video_r2_uses (catalog_material_id, source_material_id, copy_id, team_id)
  values (p_catalog, v_copy.source_material_id, v_copy.id, p_team)
  on conflict (catalog_material_id, source_material_id) do nothing;
  -- The reason before the delete, so the use trigger retires the copy with it.
  update private.catalog_video_r2_copies copy set retire_reason = 'replaced'
   where copy.state = 'ready'
     and copy.id in (select use.copy_id from private.catalog_video_r2_uses use
                      where use.catalog_material_id = p_catalog and use.source_material_id = p_held)
     and not exists (select 1 from private.catalog_video_r2_uses other
                      where other.copy_id = copy.id
                        and (other.catalog_material_id, other.source_material_id) is distinct from (p_catalog, p_held));
  delete from private.catalog_video_r2_uses use
   where use.catalog_material_id = p_catalog and use.source_material_id = p_held;
  return found;
end;
$$;
revoke all on function private.catalog_video_swap_drop_held_use(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- The cron's entry, as `public.service_settle_catalog_reinserts`. A swap older than a day lapses
-- (it no longer holds the catalog; the sets it took off go to the trash when nothing links them;
-- the catalog stays on its new video, and its next round writes it). Then each swap, the one
-- looked at longest ago first, in its own subtransaction. Last, the files held are let go.
--
-- A swap, open or closed, holds the video the catalog left only while the catalog still uses that
-- video's copy. A round drops that use; a catalog with a publication has no round that does, so
-- for a closed swap of one this function drops it: once the catalog's latest publication is out
-- and is of another video, the use of the held video's copy goes, and that use alone
-- (`private.catalog_video_swap_drop_held_use`). Only rows this pass can act on count against the
-- limit, and one that fails waits its turn as a failing swap does. The rows are taken without
-- waiting (a swap being asked again holds its row and the catalog's file), so a busy one is let
-- go on a later pass.
create function public.service_settle_catalog_video_swaps(p_limit integer default 50) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  c_lapse_after constant interval := interval '24 hours';
  v uuid;
  n integer := 0;
  lapsed record;
  held record;
  v_set text;
begin
  if p_limit is null or p_limit not between 1 and 200 then raise exception 'INVALID_INPUT' using errcode = '22023'; end if;
  for lapsed in
    update private.catalog_video_swaps
       set state = 'lapsed', closed_at = clock_timestamp(), updated_at = clock_timestamp()
     where id in (select swap.id from private.catalog_video_swaps swap
                   where swap.state = 'accepted' and swap.accepted_at < clock_timestamp() - c_lapse_after
                   for update skip locked)
    returning target
  loop
    for v_set in select jsonb_array_elements_text(coalesce(lapsed.target -> 'sets', '[]'::jsonb)) loop
      perform private.try_trash_catalog_variant_set_outputs(v_set::uuid);
    end loop;
  end loop;
  for v in
    select swap.id from private.catalog_video_swaps swap
     where swap.state = 'accepted' and not private.settle_row_deferred('catalog_video_swap', swap.id)
     order by swap.updated_at, swap.id limit p_limit
  loop
    begin
      if private.catalog_video_swap_settle(v) then n := n + 1; end if;
      perform private.clear_settle_row_failure('catalog_video_swap', v);
    exception when others then
      perform private.note_settle_row_failure('catalog_video_swap', v, sqlstate, sqlerrm);
    end;
  end loop;
  for held in
    select swap.id, swap.team_id, swap.catalog_material_id, swap.hold_material_id
      from private.catalog_video_swaps swap
     where swap.hold_material_id is not null and swap.state <> 'accepted'
       and not private.settle_row_deferred('catalog_video_swap_hold', swap.id)
       and exists (select 1 from private.catalog_video_r2_uses use
                    where use.catalog_material_id = swap.catalog_material_id
                      and use.source_material_id = swap.hold_material_id)
       and private.catalog_video_swap_published_copy(swap.team_id, swap.catalog_material_id, swap.hold_material_id) is not null
     order by swap.updated_at, swap.id limit p_limit
  loop
    begin
      perform private.catalog_video_swap_drop_held_use(held.team_id, held.catalog_material_id, held.hold_material_id);
      perform private.clear_settle_row_failure('catalog_video_swap_hold', held.id);
    exception when others then
      perform private.note_settle_row_failure('catalog_video_swap_hold', held.id, sqlstate, sqlerrm);
    end;
  end loop;
  -- Let go: no row of the table points at the held video's copy any more — or the catalog shows
  -- that video again (it was swapped back), and a catalog's own video needs no hold of a swap.
  update private.catalog_video_swaps
     set hold_material_id = null
   where id in (select swap.id from private.catalog_video_swaps swap
                 where swap.hold_material_id is not null
                   and (not exists (select 1 from private.catalog_video_r2_uses use
                                     where use.catalog_material_id = swap.catalog_material_id
                                       and use.source_material_id = swap.hold_material_id)
                        or exists (select 1 from public.team_product_catalogs catalog
                                    where catalog.material_id = swap.catalog_material_id
                                      and catalog.video_material_id = swap.hold_material_id))
                 for update skip locked);
  return n;
end;
$$;

-- A space that is deleted takes its files and its swaps with it; the files go first, and a file
-- still held would stop them. The holds are of that space alone and have nothing left to guard.
create function private.catalog_video_swaps_release_team() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update private.catalog_video_swaps set hold_material_id = null
   where team_id = old.id and hold_material_id is not null;
  return old;
end;
$$;
revoke all on function private.catalog_video_swaps_release_team() from public, anon, authenticated, service_role;
create trigger catalog_video_swaps_release_team before delete on public.teams
  for each row execute function private.catalog_video_swaps_release_team();

-- The settle of «Replace inserts», as 20270120300000 has it, with one change: a round-lane
-- catalog's round is asked for again when the one asked for changed nothing
-- (`private.catalog_reinsert_round_due`), where it was asked for once — unless a person stopped
-- a round of the catalog since the accept (`private.catalog_reinsert_round_stopped`): that
-- catalog is marked `stoppedAt` and the candidate no longer waits for it.
create or replace function private.catalog_reinsert_settle(p_candidate uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  c private.catalog_reinsert_candidates%rowtype;
  t jsonb;
  v_targets jsonb := '[]'::jsonb;
  v_catalog uuid;
  v_job private.catalog_video_publication_jobs%rowtype;
  v_copy private.catalog_video_r2_copies%rowtype;
  v_done boolean := true;
  v_set text;
begin
  select * into c from private.catalog_reinsert_candidates where id = p_candidate and state = 'accepted' for update;
  if c.id is null then return false; end if;
  select * into v_copy from private.catalog_video_r2_copies copy
   where copy.team_id = c.team_id and copy.source_version = c.accepted_content_id and copy.state = 'ready'
   limit 1;
  for t in select value from jsonb_array_elements(c.targets) loop
    v_catalog := (t ->> 'catalogId')::uuid;
    if not exists (select 1 from public.team_materials m where m.id = v_catalog and m.lifecycle = 'active') then
      v_targets := v_targets || jsonb_build_array(t);
      continue;
    end if;
    if t ->> 'lane' = 'publication' and not (t ? 'confirmedAt') then
      -- The latest job that publishes the video at the new content: the accept's, or a later
      -- save of the same target by a person (held, then published again).
      v_job := null;
      select job.* into v_job from private.catalog_video_publication_jobs job
        join private.catalog_publication_targets target on target.id = job.target_id
       where job.catalog_material_id = v_catalog and job.state <> 'superseded'
         and target.kind = 'source' and target.source_material_id = c.video_material_id
         and target.source_version = t ->> 'sourceVersion'
       order by job.revision desc limit 1;
      if v_job.id is null then
        v_targets := v_targets || jsonb_build_array(t);
        continue;
      end if;
      if v_job.state <> 'published' or v_copy.id is null then
        v_done := false;
        v_targets := v_targets || jsonb_build_array(t);
        continue;
      end if;
      perform public.service_catalog_video_r2_confirm_use(v_catalog, 'r2',
        jsonb_build_array(jsonb_build_object('sourceMaterialId', c.video_material_id, 'copyId', v_copy.id)), null);
      t := t || jsonb_build_object('confirmedAt', clock_timestamp());
    end if;
    if exists (select 1 from private.catalog_video_r2_uses use where use.catalog_material_id = v_catalog
                 and use.confirmed_at <= c.accepted_at
                 and not private.catalog_spare_source(v_catalog, use.source_material_id))
       or exists (select 1 from private.catalog_video_r2_uses use
                    join private.catalog_video_r2_copies copy on copy.id = use.copy_id
                   where use.catalog_material_id = v_catalog and use.source_material_id = c.video_material_id
                     and copy.source_version is distinct from c.accepted_content_id) then
      if t ->> 'lane' = 'round'
         and (t ? 'stoppedAt' or private.catalog_reinsert_round_stopped(v_catalog, c.accepted_at)) then
        -- A person stopped this catalog's round: its next one is theirs to start. The candidate
        -- does not wait for it, or one stopped catalog would hold the video's others for a day.
        if not (t ? 'stoppedAt') then t := t || jsonb_build_object('stoppedAt', clock_timestamp()); end if;
      else
        v_done := false;
        -- The same «a round is open» as the blocker `updating`: one open now takes the copy itself.
        if t ->> 'lane' = 'round' and v_copy.id is not null and private.catalog_reinsert_round_due(t)
           and not exists (select 1 from public.team_catalog_updater_items item where item.catalog_material_id = v_catalog
                           and (item.round_due_at is not null or item.reconciliation_required
                                or item.lease_expires_at > clock_timestamp()))
           and not exists (select 1 from private.catalog_update_reconciliations reconciliation
                           where reconciliation.catalog_material_id = v_catalog)
           and private.catalog_reinsert_open_round(c.team_id, c.accepted_by, v_catalog) then
          t := t || jsonb_build_object('roundAskedAt', clock_timestamp(),
            'roundAsks', coalesce((t ->> 'roundAsks')::integer, case when t ? 'roundAskedAt' then 1 else 0 end) + 1);
        end if;
      end if;
    end if;
    v_targets := v_targets || jsonb_build_array(t);
  end loop;
  if not v_done then
    update private.catalog_reinsert_candidates
       set targets = v_targets, updated_at = clock_timestamp()
     where id = c.id;
    return false;
  end if;
  for t in select value from jsonb_array_elements(v_targets) loop
    for v_set in select jsonb_array_elements_text(coalesce(t -> 'sets', '[]'::jsonb)) loop
      perform private.try_trash_catalog_variant_set_outputs(v_set::uuid);
    end loop;
  end loop;
  update private.catalog_reinsert_candidates
     set state = 'applied', targets = v_targets, applied_at = clock_timestamp(), updated_at = clock_timestamp()
   where id = c.id;
  return true;
end;
$$;

-- 5. Read ------------------------------------------------------------------------------------------

-- As 20270120300000, and: `swap: true` says this server knows the swap; a catalog listed under
-- the video its latest swap brought it to carries that swap — under way, done, or given up after
-- a day (the catalog is on its new video all the same): what the row says while it is replaced,
-- and the video it showed before, with its name while its file is still there. Listed under the
-- video it is leaving, it carries none.
create or replace function public.service_read_catalog_reinserts(p_team uuid, p_actor uuid, p_videos uuid[]) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v uuid;
  c private.catalog_reinsert_candidates%rowtype;
  op public.team_operations%rowtype;
  result jsonb := '[]'::jsonb;
  v_state text;
  v_result uuid;
begin
  if p_team is null or p_actor is null or p_videos is null or cardinality(p_videos) not between 1 and 100
     or array_position(p_videos, null) is not null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.require_space_actor(p_team, p_actor, 'process');
  for v in
    select distinct material.id from public.team_materials material
     where material.id = any(p_videos) and material.team_id = p_team and material.connection_id is null
       and material.kind = 'file' and material.lifecycle = 'active'
     order by material.id
  loop
    c := null; op := null; v_state := null; v_result := null;
    select * into c from private.catalog_reinsert_candidates candidate
     where candidate.team_id = p_team and candidate.video_material_id = v
       and candidate.state in ('open', 'accepted', 'applied', 'lapsed')
     order by (candidate.state in ('open', 'accepted')) desc, candidate.created_at desc limit 1;
    if c.state = 'lapsed' then c := null; end if;
    if c.id is not null then
      select * into op from public.team_operations where id = c.operation_id;
      v_result := coalesce(c.result_material_id, op.result_material_id);
      v_state := case
        when c.state <> 'open' then c.state
        when op.state in ('pending', 'running') then 'making'
        when op.state = 'succeeded' and exists (select 1 from public.team_materials made
               where made.id = op.result_material_id and made.lifecycle = 'active') then 'ready'
        else 'failed' end;
    end if;
    result := result || jsonb_build_array(jsonb_build_object(
      'videoMaterialId', v,
      'blocker', (select target.blocker from private.catalog_reinsert_targets(p_team, v) target
                   where target.catalog_material_id is null limit 1),
      'catalogs', coalesce((select jsonb_agg(jsonb_build_object(
          'catalogId', target.catalog_material_id, 'lane', target.lane, 'blocker', target.blocker,
          'swap', (select jsonb_build_object(
                     'id', swap.id, 'state', swap.state,
                     'fromMaterialId', swap.from_material_id,
                     'fromName', (select before.name from public.team_materials before
                                   where before.id = swap.from_material_id and before.team_id = p_team
                                     and before.lifecycle = 'active'),
                     'toMaterialId', swap.to_material_id,
                     'acceptedAt', swap.accepted_at)
                     from private.catalog_video_swaps swap
                    where swap.catalog_material_id = target.catalog_material_id and swap.team_id = p_team
                      and swap.to_material_id = v
                      and not exists (select 1 from private.catalog_video_swaps later
                                       where later.catalog_material_id = swap.catalog_material_id
                                         and later.accepted_at > swap.accepted_at)
                    limit 1))
          order by target.catalog_material_id)
        from private.catalog_reinsert_targets(p_team, v) target where target.catalog_material_id is not null), '[]'::jsonb),
      'candidate', case when c.id is null then null else jsonb_build_object(
        'id', c.id,
        'state', v_state,
        'resultMaterialId', v_result,
        'operationId', c.operation_id,
        'originCatalogId', c.origin_catalog_id,
        'createdAt', c.created_at,
        'copyReady', c.accepted_content_id is not null and exists (
          select 1 from private.catalog_video_r2_copies copy
           where copy.team_id = p_team and copy.source_version = c.accepted_content_id and copy.state = 'ready'))
      end));
  end loop;
  return jsonb_build_object('videos', result, 'swap', true);
end;
$$;

-- 6. Grants and the cron ---------------------------------------------------------------------------
revoke all on function public.service_swap_catalog_video(uuid, uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.service_settle_catalog_video_swaps(integer) from public, anon, authenticated, service_role;
grant execute on function public.service_swap_catalog_video(uuid, uuid, uuid, uuid, uuid) to service_role;
grant execute on function public.service_settle_catalog_video_swaps(integer) to service_role;

select cron.schedule('soty-catalog-video-swap-settle', '* * * * *',
  $cron$select public.service_settle_catalog_video_swaps(50)$cron$);
