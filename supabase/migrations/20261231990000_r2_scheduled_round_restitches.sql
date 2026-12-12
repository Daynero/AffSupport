-- A scheduled update of an R2 catalog re-stitches its videos as a person's update does.
--
-- Production 2026-12-10 (read only, `analytics_catalog_updates`): of the 11 scheduled rounds R2
-- catalogs with re-stitching on have run, 6 ended «partial» with `videoReplaced = false`, 4
-- «success», 1 failed. The successes are one catalog without a publication policy; every round of
-- a catalog with a policy kept its video.
--
-- Where the two paths part, from the code:
-- 1. `private.catalog_r2_round_sets_wanted` (20261231830000) and
--    `private.catalog_r2_spare_takes_video` (20261230900000) ask for a round a person started
--    (`trigger_kind in ('manual', 'retry')`). A scheduled round therefore gets no set per creative,
--    and the publication gate never lets it write the video column: it writes texts, pictures and
--    IDs through the non-video lane and ends «partial».
-- 2. `private.claim_catalog_updater_items` takes a scheduled round the moment it opens
--    (`update_interval is not null and trigger_kind not in ('manual', 'retry')`), so it would not
--    wait for its sets even if it had them.
-- 3. `public.service_open_catalog_updater_rounds` opens the round and asks for nothing. A person's
--    round asks for its sets through `private.sync_catalog_updater` -> `queue_restitch_jobs`.
--
-- What changes, in an R2 space only:
-- 1. Both predicates take any open round, whoever opened it. The frozen profile of the round
--    (`profile_snapshot`, else the profile) decides as before: re-stitching on, the variation
--    count, one set per creative. A catalog of one video and one variation keeps its spare, made
--    ahead of the round; a scheduled round of such a catalog with a publication policy now writes
--    that spare, as a person's round does.
-- 2. A scheduled round asks for its sets when it opens (`queue_catalog_r2_round_sets`, the same
--    function the sync calls). A failure to ask is recorded (`catalog_r2_round_sets_open`) and
--    the round goes on without them.
-- 3. The claim leaves a round that waits for its sets alone, whoever opened it
--    (`private.catalog_r2_round_awaits_sets`): one seam above the old alternatives, so the legacy
--    30-minute rule (20261230660000) no longer sends a person's round off while a computer is
--    still making its videos. Before, that rule ended the wait at 30 minutes although
--    20261231830000 meant an hour: such a catalog has no re-stitch job, and the rule reads «no job»
--    as «nothing is being made».
-- 4. The wait ends where every round's wait for its videos ends: the video deadline
--    (`private.defer_catalog_round_videos`, every minute, 20261230620000 and 20261230660000). It
--    now also passes over R2 rounds (`private.defer_catalog_r2_round_videos`), with the same
--    limits and the same words:
--    * a scheduled round 10 minutes after it opened (a person's own: 30) with no sign of work in
--      the last 3 minutes — a variation of the space's round sets its computer claimed, beats on
--      or finished, or a public copy of its own being made — or 45 minutes (a person's own:
--      2 hours) whatever moves;
--    * the attempt gets `actual_changes._videoDeferredAt` and the claim takes the round: texts,
--      pictures and IDs are written, the video stays, the round ends «partial»
--      (`private.defer_catalog_r2_round`). No R2 round ends `failed` at the deadline: the table
--      is updated without the re-stitch;
--    * when the computer showed no life for 3 minutes (`private.catalog_executor_last_seen`,
--      20261231934500, and the signs of its work on any set of the space) the attempt gets
--      `_videoKeptReason = 'COMPUTER_SILENT'` and `_computerSeenAt`, the keys of 20261231934500;
--      `private.catalog_video_kept_note` reads them for an R2 round too (one seam). The round's
--      sets in the making are cancelled (a run in progress is told to stop);
--    * when the computer is there and its videos were only not ready in time, the attempt gets
--      `_videoKeptReason = 'VIDEO_NOT_READY'` and the sets are NOT cancelled: they are marked
--      (`space_catalog_variant_sets.round_kept_at`), the computer goes on making them, and the
--      next round of the catalog that re-stitches takes them instead of asking for new ones.
--      Otherwise the last catalogs of a long queue would be cancelled at every deadline and
--      never finish. 20261231880000 closes a set whose round is over; a kept set is passed over
--      while its computer shows life within `private.catalog_executor_silence_limit()` and the
--      catalog keeps a schedule (`private.catalog_r2_round_set_kept`).
--    Should the deadline pass not run at all, the claim takes the round 5 minutes after its last
--    limit (50 minutes; a person's own: 2 hours 5 minutes).
-- 5. The round's computer is one that showed life in the last two hours
--    (`private.catalog_executor_silence_limit`, 20261231934500): `private.catalog_r2_round_actor`
--    passes over a member whose computers have all been silent longer. With no such computer no
--    set is asked for and the round goes at once, as a round with no background work did before.
-- 6. A round under a publication a person holds asks for no set (20261231934000 for Drive): the
--    hold forbids the new video, so an hourly schedule would have made 24 sets of videos a day
--    only to cancel them. It goes at once and keeps its video.
-- 7. In both cases the result says why the video stayed, with the keys of 20261231934000 and
--    20261231934500 (`private.note_catalog_r2_round_video_kept`, called where the sets are asked
--    for): `_videoKeptReason = 'PUBLICATION_HELD'`, or `'COMPUTER_SILENT'` with `_computerSeenAt`
--    (absent when no computer of the space was ever seen). The note is taken back when the hold
--    is lifted or a computer comes back while the round is still open. A hold put on while the
--    round waits is noted before the round is taken (`private.note_held_catalog_r2_rounds`, the
--    first statement of `public.service_claim_catalog_updater_items`).
--
-- What stays: Drive spaces; a round with re-stitching off; a set with a variation out of attempts
-- ends its round «failed» (20261231880000) whoever opened the round.
--
-- Order: after 20261231830000..20261231850000 (release 1.8.2), 20261231880000 (hotfix) and
-- 20261231931000..20261231934700 (fix/catalog-round-sweeper), whose functions it calls; it stops
-- with MIGRATION_ORDER when they are missing. Functions other work also changes
-- (`claim_catalog_updater_items`: 20261231880000, 20261231933000; `queue_catalog_r2_round_sets`:
-- 20261231880000; `defer_catalog_round_videos`: 20261231934500, 20261231934700;
-- `catalog_video_kept_note`: 20261231934500) are changed by exact replacement of one anchored
-- fragment each, found in the live body: a definition that moved fails loudly here. Applying it
-- twice changes nothing, also after 20261231991000–20261231995000: none of them redefines or
-- patches a function this migration creates, and each patch here finds its own replacement in
-- the live body and leaves it. Forward-only; ROLLBACK.md names the reverse steps.
begin;

do $need$
begin
  if to_regprocedure('private.catalog_r2_round_sets_wanted(uuid)') is null
     or to_regprocedure('private.catalog_r2_round_set_failed(uuid)') is null
     or to_regprocedure('private.catalog_executor_last_seen(uuid,uuid,uuid)') is null
     or to_regprocedure('private.catalog_executor_silence_limit()') is null
     or to_regprocedure('private.catalog_video_kept_note(uuid,uuid)') is null
     or to_regprocedure('private.close_catalog_variant_round(uuid,text)') is null
     or to_regprocedure('private.catalog_round_keeps_its_time(uuid)') is null then
    raise exception 'MIGRATION_ORDER: 20261231990000 applies after 20261231880000 and 20261231934700';
  end if;
end $need$;

create function private.patch_function_1231990(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  -- Applied already: this very replacement is in the body.
  if pg_catalog.strpos(d, p_replace) > 0 then return; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_1231990_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

-- 1. Any open round re-stitches --------------------------------------------------------------------

select private.patch_function_1231990(
  'private.catalog_r2_round_sets_wanted(uuid)'::regprocedure,
  $find$        and attempt.trigger_kind in ('manual', 'retry')
        and attempt.result in ('running', 'unknown')$find$,
  $repl$        -- 20261231990000: a scheduled round re-stitches as a person's does. A round whose
        -- videos the deadline deferred goes without them; one whose publication a person holds
        -- re-stitches nothing (20261231934000).
        and not coalesce(attempt.actual_changes ? '_videoDeferredAt', false)
        and not exists (
          select 1 from private.catalog_video_publication_policies as held
          where held.catalog_material_id = item.catalog_material_id and held.mode = 'held')
        and attempt.result in ('running', 'unknown')$repl$);

select private.patch_function_1231990(
  'private.catalog_r2_spare_takes_video(uuid)'::regprocedure,
  $find$      and attempt.trigger_kind in ('manual', 'retry')
      and attempt.result in ('running', 'unknown')$find$,
  $repl$      -- 20261231990000: a scheduled round takes its ready spare as a person's does.
      and attempt.result in ('running', 'unknown')$repl$);

-- The round's computer showed life in the last two hours (20261231934500).
select private.patch_function_1231990(
  'private.catalog_r2_round_actor(uuid)'::regprocedure,
  $find$    and private.can(catalog.team_id, 'process', delegation.actor_id)$find$,
  $repl$    and private.can(catalog.team_id, 'process', delegation.actor_id)
    -- 20261231990000: not a computer silent for two hours or longer.
    and private.catalog_executor_last_seen(catalog.team_id, delegation.actor_id, delegation.installation_id)
          > clock_timestamp() - private.catalog_executor_silence_limit()$repl$);

-- 2. What a round waits for --------------------------------------------------------------------------

-- The claim leaves this round alone: its sets are in the making and not ready. Past the
-- deadline's own last limit the claim takes it whatever happened.
create or replace function private.catalog_r2_round_awaits_sets(p_catalog uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
      select 1
      from public.team_catalog_updater_items as item
      join public.team_catalog_update_attempts as attempt
        on attempt.catalog_material_id = item.catalog_material_id and attempt.round_due_at = item.round_due_at
      where item.catalog_material_id = p_catalog
        and private.space_is_r2(item.team_id)
        and attempt.result in ('running', 'unknown')
        and attempt.started_at > clock_timestamp() - case when attempt.trigger_kind = 'schedule'
              then interval '50 minutes' else interval '2 hours 5 minutes' end)
    and exists (
      select 1 from private.space_catalog_variant_sets as variant_set
      where variant_set.round_catalog_id = p_catalog and variant_set.catalog_material_id is null
        and variant_set.state = 'preparing')
    and private.catalog_r2_round_sets_wanted(p_catalog)
    and not private.catalog_r2_round_sets_ready(p_catalog);
$$;

-- The last sign of work on the round's videos. Its computer makes the round sets of the space
-- one variation at a time, so a variation of any of them it claimed, beats on or finished counts
-- (each moves `updated_at`): a round whose turn has not come is not «nothing is being made».
-- So does a public copy of one of the round's own videos being made now.
create or replace function private.catalog_r2_round_beat(p_catalog uuid)
returns timestamptz language sql stable security definer set search_path = '' as $$
  select greatest(
    (select max(variant.updated_at)
       from private.space_catalog_variant_sets as own
       join private.space_catalog_variant_sets as variant_set
         on variant_set.team_id = own.team_id and variant_set.actor_id = own.actor_id
        and variant_set.round_catalog_id is not null and variant_set.catalog_material_id is null
        and variant_set.state = 'preparing'
       join private.space_catalog_variants as variant on variant.set_id = variant_set.id
      where own.round_catalog_id = p_catalog and own.catalog_material_id is null and own.state = 'preparing'
        and (variant.job_id is not null or variant.operation_id is not null or variant.output_material_id is not null)),
    (select clock_timestamp()
       from private.space_catalog_variant_sets as variant_set
       join private.space_catalog_variants as variant on variant.set_id = variant_set.id
       join private.catalog_video_r2_uses as use
         on use.catalog_material_id = p_catalog and use.source_material_id = variant.output_material_id
       join private.catalog_video_r2_copies as copy on copy.id = use.copy_id
      where variant_set.round_catalog_id = p_catalog and variant_set.catalog_material_id is null
        and variant_set.state = 'preparing' and copy.state in ('planned', 'uploading', 'verifying')
      limit 1));
$$;

-- The member whose computer makes the round's sets: the one they were asked of, else the one
-- they would be asked of.
create or replace function private.catalog_r2_round_member(p_catalog uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select variant_set.actor_id from private.space_catalog_variant_sets as variant_set
      where variant_set.round_catalog_id = p_catalog and variant_set.catalog_material_id is null
        and variant_set.state = 'preparing'
      order by variant_set.created_at desc limit 1),
    private.catalog_r2_round_actor(p_catalog));
$$;

-- When the round's computer last showed life: any of its member's computers
-- (20261231934500), a beat of the round's work, or its work on any other set of the space in
-- the making — a creation's or a launch's too: a variation it claimed, beats on or finished
-- (a set's own row moves when the server makes it, which is no sign of a computer). With no
-- computer the round could be handed to, the one last seen in the space. Null when there is none.
create or replace function private.catalog_r2_round_computer_seen(p_catalog uuid)
returns timestamptz language sql stable security definer set search_path = '' as $$
  select coalesce(
    greatest(
      private.catalog_executor_last_seen(catalog.team_id, private.catalog_r2_round_member(p_catalog), null),
      private.catalog_r2_round_beat(p_catalog),
      (select max(variant.updated_at)
         from private.space_catalog_variant_sets as variant_set
         join private.space_catalog_variants as variant on variant.set_id = variant_set.id
        where variant_set.team_id = catalog.team_id
          and variant_set.actor_id = private.catalog_r2_round_member(p_catalog)
          and variant_set.state = 'preparing'
          and (variant.job_id is not null or variant.operation_id is not null
               or variant.output_material_id is not null))),
    (select max(private.catalog_executor_last_seen(d.team_id, d.actor_id, d.installation_id))
       from private.team_recovery_delegations as d
      where d.team_id = catalog.team_id and d.revoked_at is null))
  from public.team_product_catalogs as catalog where catalog.material_id = p_catalog;
$$;

-- What the video deadline does with an R2 round that waits for its sets. Null: it does not wait.
-- {"keep": true}: its time is not over. {"defer": true, "reason", "computerSeenAt"?, "keepSets"?}:
-- it goes without its videos; with "keepSets" its computer goes on making them for the next round.
create or replace function private.catalog_r2_round_set_verdict(p_attempt uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case
    when not private.catalog_r2_round_awaits_sets(a.catalog_material_id) then null
    when not t.over and s.beat > clock_timestamp() - interval '3 minutes' then jsonb_build_object('keep', true)
    -- The computer is there; its videos were only not ready in time.
    when s.seen > clock_timestamp() - interval '3 minutes' then
      jsonb_build_object('defer', true, 'reason', 'VIDEO_NOT_READY', 'keepSets', true)
    else jsonb_strip_nulls(jsonb_build_object(
      'defer', true, 'reason', 'COMPUTER_SILENT', 'computerSeenAt', s.seen))
  end
  from public.team_catalog_update_attempts as a
  cross join lateral (
    select private.catalog_r2_round_computer_seen(a.catalog_material_id) as seen,
           private.catalog_r2_round_beat(a.catalog_material_id) as beat) as s
  cross join lateral (
    select a.started_at < clock_timestamp() - case when a.trigger_kind = 'schedule'
             then interval '45 minutes' else interval '2 hours' end as over) as t
  where a.attempt_id = p_attempt;
$$;

-- The round's sets in the making stop; what they made goes to the trash of the space
-- (20261231993000).
create or replace function private.cancel_catalog_r2_round_sets(p_catalog uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare live record; n integer := 0;
begin
  for live in
    select variant_set.id from private.space_catalog_variant_sets as variant_set
    where variant_set.round_catalog_id = p_catalog and variant_set.catalog_material_id is null
      and variant_set.state = 'preparing'
    for update of variant_set
  loop
    update private.space_catalog_variant_sets set state = 'canceled', updated_at = clock_timestamp()
     where id = live.id;
    perform private.space_material_ref_sync(variant.output_material_id)
       from private.space_catalog_variants as variant
      where variant.set_id = live.id and variant.output_material_id is not null;
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- A set the deadline left in the making for the next round of its catalog.
alter table private.space_catalog_variant_sets add column if not exists round_kept_at timestamptz;

-- Such a set is still worth keeping: its computer shows life, and its catalog is there, keeps a
-- schedule and still re-stitches.
create or replace function private.catalog_r2_round_set_kept(p_set uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from private.space_catalog_variant_sets as variant_set
    join public.team_catalog_updater_items as item on item.catalog_material_id = variant_set.round_catalog_id
    join public.team_materials as catalog on catalog.id = item.catalog_material_id and catalog.lifecycle = 'active'
    join public.team_catalog_update_profiles as profile
      on profile.catalog_material_id = item.catalog_material_id and profile.restitch
    where variant_set.id = p_set and variant_set.round_kept_at is not null
      and variant_set.catalog_material_id is null and variant_set.state = 'preparing'
      and item.update_interval is not null
      and private.catalog_executor_last_seen(variant_set.team_id, variant_set.actor_id, null)
            > clock_timestamp() - private.catalog_executor_silence_limit());
$$;

-- 20261231880000 closes a set whose round is over. A kept set waits for the next round.
select private.patch_function_1231990(
  'private.close_catalog_r2_round_sets()'::regprocedure,
  $find$           or private.catalog_open_round_started_at(variant_set.round_catalog_id) is null)$find$,
  $repl$           or (private.catalog_open_round_started_at(variant_set.round_catalog_id) is null
               -- 20261231990000: a set its computer goes on making is kept for the next round.
               and not private.catalog_r2_round_set_kept(variant_set.id)))$repl$);

-- The one way an R2 round goes on without its re-stitch: the reason is written while it still
-- runs, and the claim may take it. Its sets in the making stop (`p_keep_sets` false), stay in
-- the making for the next round (true), or are left as they are (null).
create or replace function private.defer_catalog_r2_round(
  p_attempt uuid, p_reason text, p_seen timestamptz, p_keep_sets boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
declare a public.team_catalog_update_attempts%rowtype;
begin
  select * into a from public.team_catalog_update_attempts
   where attempt_id = p_attempt and result = 'running' for update;
  if a.attempt_id is null then return false; end if;
  update public.team_catalog_update_attempts
     set actual_changes = (coalesce(actual_changes, '{}'::jsonb) - '_videoKeptReason' - '_computerSeenAt')
           || jsonb_strip_nulls(jsonb_build_object('_videoKeptReason', p_reason, '_computerSeenAt', p_seen))
           || jsonb_build_object('_videoDeferredAt', clock_timestamp())
   where attempt_id = p_attempt;
  if p_keep_sets then
    update private.space_catalog_variant_sets set round_kept_at = clock_timestamp()
     where round_catalog_id = a.catalog_material_id and catalog_material_id is null and state = 'preparing';
  elsif not p_keep_sets then
    perform private.cancel_catalog_r2_round_sets(a.catalog_material_id);
  end if;
  update public.team_catalog_updater_items
     set lease_owner = null, lease_expires_at = null, next_attempt_at = clock_timestamp()
   where catalog_material_id = a.catalog_material_id and team_id = a.team_id
     and round_due_at = a.round_due_at
     and (lease_owner is null or lease_expires_at is null or lease_expires_at <= clock_timestamp());
  insert into public.team_catalog_events (team_id, material_id, event_kind)
  values (a.team_id, a.catalog_material_id, 'sync_state');
  return true;
end;
$$;

-- 3. The video deadline passes over R2 rounds --------------------------------------------------------

create or replace function private.defer_catalog_r2_round_videos(p_limit integer default 10)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  c record;
  i public.team_catalog_updater_items%rowtype;
  a public.team_catalog_update_attempts%rowtype;
  v jsonb;
  done integer := 0;
begin
  if p_limit is null or p_limit not between 1 and 50 then raise exception 'INVALID_INPUT' using errcode = '22023'; end if;
  for c in
    select i0.team_id, i0.catalog_material_id, a0.attempt_id
    from public.team_catalog_updater_items as i0
    join public.team_catalog_update_attempts as a0
      on a0.catalog_material_id = i0.catalog_material_id and a0.team_id = i0.team_id
     and a0.round_due_at = i0.round_due_at
    where i0.round_due_at is not null and not i0.reconciliation_required and i0.tariff_pause_id is null
      and (i0.lease_owner is null or i0.lease_expires_at is null or i0.lease_expires_at <= clock_timestamp())
      and a0.result = 'running' and a0.trigger_kind in ('schedule', 'manual', 'retry')
      -- The limits of 20261230620000 and 20261230660000.
      and a0.started_at < clock_timestamp() - case when a0.trigger_kind = 'schedule'
            then interval '10 minutes' else interval '30 minutes' end
      and private.space_is_r2(i0.team_id)
      and private.catalog_r2_round_awaits_sets(i0.catalog_material_id)
      and not coalesce((private.catalog_r2_round_set_verdict(a0.attempt_id) ->> 'keep')::boolean, false)
      and not private.settle_row_deferred('catalog_round_video_deadline', a0.attempt_id)
    order by a0.started_at limit p_limit
  loop
    begin
      -- The lock order of the deadline: updater, item, attempt.
      perform 1 from public.team_catalog_updaters where team_id = c.team_id for update;
      select * into i from public.team_catalog_updater_items
       where catalog_material_id = c.catalog_material_id and team_id = c.team_id for update;
      select * into a from public.team_catalog_update_attempts where attempt_id = c.attempt_id for update;
      if a.result <> 'running' or i.round_due_at is distinct from a.round_due_at
         or i.reconciliation_required or i.tariff_pause_id is not null
         or (i.lease_owner is not null and i.lease_expires_at > clock_timestamp()) then
        continue;
      end if;
      v := private.catalog_r2_round_set_verdict(c.attempt_id);
      if v is null or v ? 'keep' then continue; end if;
      perform private.defer_catalog_r2_round(c.attempt_id, v ->> 'reason',
        (v ->> 'computerSeenAt')::timestamptz, coalesce((v ->> 'keepSets')::boolean, false));
      perform private.clear_settle_row_failure('catalog_round_video_deadline', c.attempt_id);
      done := done + 1;
    exception when others then
      perform private.note_settle_row_failure('catalog_round_video_deadline', c.attempt_id, sqlstate, sqlerrm);
    end;
  end loop;
  return done;
end;
$$;

-- The same pass, every minute: Drive rounds first, then R2 rounds.
select private.patch_function_1231990(
  'private.defer_catalog_round_videos(integer)'::regprocedure,
  $find$ end loop;
 return done;$find$,
  $repl$ end loop;
 -- 20261231990000: an R2 round waits for its sets under the same deadline. Its pass has its
 -- own guard per round; should the pass itself fail, the Drive rounds above stay done.
 begin
  done:=done+private.defer_catalog_r2_round_videos(p_limit);
 exception when others then
  raise warning 'CATALOG_R2_ROUND_DEADLINE_FAILED' using detail=sqlstate||' '||sqlerrm;
 end;
 return done;$repl$);

-- 4. The claim leaves a round that waits for its sets alone ------------------------------------------

select private.patch_function_1231990(
  'private.claim_catalog_updater_items(text,integer,integer)'::regprocedure,
  $find$      and private.team_workspace_allowed(item.team_id)$find$,
  $repl$      and private.team_workspace_allowed(item.team_id)
      -- 20261231990000: an R2 round whose re-stitches are being made waits for them, whoever
      -- opened it; the video deadline ends the wait.
      and not private.catalog_r2_round_awaits_sets(item.catalog_material_id)$repl$);

-- 5. Why a round that would re-stitch keeps its video ------------------------------------------------

-- Called where the round's sets are asked for. The round open on the catalog re-stitches by its
-- frozen profile, and either a person holds the publication, or no computer of the space works
-- in the background and nothing made ahead serves the round. The reason is written while the
-- round runs and is taken back when it no longer holds; a round the deadline deferred keeps the
-- deadline's own word.
create or replace function private.note_catalog_r2_round_video_kept(p_catalog uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare a record; reason text; seen timestamptz; note jsonb;
begin
  select attempt.attempt_id, attempt.team_id, attempt.actual_changes into a
  from public.team_catalog_updater_items as item
  join public.team_catalog_update_profiles as profile on profile.catalog_material_id = item.catalog_material_id
  join public.team_catalog_update_attempts as attempt
    on attempt.catalog_material_id = item.catalog_material_id and attempt.round_due_at = item.round_due_at
  where item.catalog_material_id = p_catalog and private.space_is_r2(item.team_id)
    and attempt.result = 'running'
    and not coalesce(attempt.actual_changes ? '_videoDeferredAt', false)
    and coalesce((attempt.profile_snapshot ->> 'restitch')::boolean, profile.restitch)
    and exists (select 1 from private.catalog_r2_round_segments(p_catalog));
  if a.attempt_id is null then return; end if;
  if exists (select 1 from private.catalog_video_publication_policies as held
             where held.catalog_material_id = p_catalog and held.mode = 'held') then
    reason := 'PUBLICATION_HELD';
  elsif private.catalog_r2_round_actor(p_catalog) is null
        and (private.catalog_r2_spare_unserved(p_catalog) or not private.catalog_has_usable_spare(p_catalog)) then
    reason := 'COMPUTER_SILENT';
    select max(private.catalog_executor_last_seen(d.team_id, d.actor_id, d.installation_id)) into seen
      from private.team_recovery_delegations as d
     where d.team_id = a.team_id and d.revoked_at is null;
  end if;
  note := jsonb_strip_nulls(jsonb_build_object('_videoKeptReason', reason, '_computerSeenAt', seen));
  if note is distinct from jsonb_strip_nulls(jsonb_build_object(
       '_videoKeptReason', a.actual_changes -> '_videoKeptReason',
       '_computerSeenAt', a.actual_changes -> '_computerSeenAt')) then
    update public.team_catalog_update_attempts
       set actual_changes = (coalesce(actual_changes, '{}'::jsonb) - '_videoKeptReason' - '_computerSeenAt') || note
     where attempt_id = a.attempt_id and result = 'running';
  end if;
end;
$$;

select private.patch_function_1231990(
  'private.queue_catalog_r2_round_sets(uuid)'::regprocedure,
  $find$  if not private.catalog_r2_round_sets_wanted(p_catalog) then return; end if;$find$,
  $repl$  -- 20261231990000: the result says why a round that would re-stitch keeps its video.
  perform private.note_catalog_r2_round_video_kept(p_catalog);
  if not private.catalog_r2_round_sets_wanted(p_catalog) then return; end if;$repl$);

-- A publication held after the round opened (its sets asked for, or not yet): the reason is
-- written before the round is taken. One failing catalog does not hold the claim of the rest.
create or replace function private.note_held_catalog_r2_rounds()
returns void language plpgsql security definer set search_path = '' as $$
declare held record;
begin
  for held in
    select item.catalog_material_id
    from public.team_catalog_updater_items as item
    join public.team_catalog_update_profiles as profile on profile.catalog_material_id = item.catalog_material_id
    join public.team_catalog_update_attempts as attempt
      on attempt.catalog_material_id = item.catalog_material_id and attempt.round_due_at = item.round_due_at
    where item.round_due_at is not null
      and attempt.result = 'running'
      and coalesce((attempt.profile_snapshot ->> 'restitch')::boolean, profile.restitch)
      and not coalesce(attempt.actual_changes ? '_videoDeferredAt', false)
      and exists (select 1 from private.catalog_video_publication_policies as policy
                  where policy.catalog_material_id = item.catalog_material_id and policy.mode = 'held')
      and private.space_is_r2(item.team_id)
  loop
    begin
      perform private.note_catalog_r2_round_video_kept(held.catalog_material_id);
    exception when others then
      perform private.note_settle_row_failure('catalog_r2_round_held_note', held.catalog_material_id, sqlstate, sqlerrm);
    end;
  end loop;
end;
$$;

select private.patch_function_1231990(
  'public.service_claim_catalog_updater_items(text,integer,integer)'::regprocedure,
  $find$  select item.catalog_material_id, item.team_id, item.attempts,$find$,
  $repl$  -- 20261231990000: a publication held after an R2 round opened is noted before the claim.
  select private.note_held_catalog_r2_rounds();
  select item.catalog_material_id, item.team_id, item.attempts,$repl$);

-- 6. A scheduled round asks for its sets when it opens -----------------------------------------------

create or replace function private.open_catalog_r2_round_sets(p_team uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare opened record;
begin
  if not private.space_is_r2(p_team) then return; end if;
  for opened in
    select item.catalog_material_id from public.team_catalog_updater_items as item
    where item.team_id = p_team and item.round_due_at is not null
  loop
    begin
      perform private.queue_catalog_r2_round_sets(opened.catalog_material_id);
      perform private.clear_settle_row_failure('catalog_r2_round_sets_open', opened.catalog_material_id);
    exception when others then
      -- The round goes on without its sets; the schedule of the space is not held by one catalog.
      perform private.note_settle_row_failure('catalog_r2_round_sets_open', opened.catalog_material_id, sqlstate, sqlerrm);
    end;
  end loop;
end;
$$;

select private.patch_function_1231990(
  'public.service_open_catalog_updater_rounds()'::regprocedure,
  $find$    opened := opened + 1;$find$,
  $repl$    opened := opened + 1;
    -- 20261231990000: a scheduled round of an R2 catalog asks for its re-stitches as a person's does.
    perform private.open_catalog_r2_round_sets(due.team_id);$repl$);

-- 7. The manager's note reads an R2 round too --------------------------------------------------------

select private.patch_function_1231990(
  'private.catalog_video_kept_note(uuid,uuid)'::regprocedure,
  $find$        from private.catalog_variant_round_snapshots as n where n.attempt_id = a.attempt_id), false) then$find$,
  $repl$        from private.catalog_variant_round_snapshots as n where n.attempt_id = a.attempt_id),
        -- 20261231990000: an R2 round has no snapshot; its computer is the space's round computer.
        (select private.catalog_executor_last_seen(p_team, private.catalog_r2_round_actor(p_catalog), null) > a.ended_at
          where private.space_is_r2(p_team)),
        false) then$repl$);

revoke all on function private.catalog_r2_round_awaits_sets(uuid) from public, anon, authenticated, service_role;
revoke all on function private.catalog_r2_round_beat(uuid) from public, anon, authenticated, service_role;
revoke all on function private.catalog_r2_round_member(uuid) from public, anon, authenticated, service_role;
revoke all on function private.catalog_r2_round_computer_seen(uuid) from public, anon, authenticated, service_role;
revoke all on function private.catalog_r2_round_set_verdict(uuid) from public, anon, authenticated, service_role;
revoke all on function private.cancel_catalog_r2_round_sets(uuid) from public, anon, authenticated, service_role;
revoke all on function private.defer_catalog_r2_round_videos(integer) from public, anon, authenticated, service_role;
revoke all on function private.note_catalog_r2_round_video_kept(uuid) from public, anon, authenticated, service_role;
revoke all on function private.open_catalog_r2_round_sets(uuid) from public, anon, authenticated, service_role;
revoke all on function private.note_held_catalog_r2_rounds() from public, anon, authenticated, service_role;
revoke all on function private.catalog_r2_round_set_kept(uuid) from public, anon, authenticated, service_role;
revoke all on function private.defer_catalog_r2_round(uuid, text, timestamptz, boolean) from public, anon, authenticated, service_role;

drop function private.patch_function_1231990(regprocedure, text, text);

commit;
