-- Production 2026-12-10 (R2 space, read only): a person's catalog round with re-stitching on
-- waited for its variation set (20261231830000). One variation used its three attempts without an
-- output (every run drew a picture it could not read, RESTITCH_SCREEN_FETCH_FAILED; see
-- 20261231870000), so `private.space_catalog_variant_state` said 'failed' for good. Nothing reads
-- that state for a round's set: the set stayed 'preparing' and never became ready, the attempt
-- stayed «running», the updater item had no lease, and the manager kept showing «Готуємо
-- оновлення каталогу… · чекає черги» (`catalog_r2_round_sets_status` = 'preparing').
-- When that round finally went (at its deadline, «partial» at 09:02), the dead set stayed
-- 'preparing'; the person's next round (09:16) was attached to it again by
-- `queue_catalog_r2_round_sets` (a segment with a set in the making gets no new one) and hung the
-- same way, with no new set and no runs.
--
-- What changes:
--
-- 1. `private.close_catalog_r2_round_sets()`, called by `private.claim_catalog_updater_items` before
--    every claim (next to `close_unreachable_catalog_rounds`), closes a round's set in the making
--    (a) that has a variation in state 'failed' (three attempts, no output), or
--    (b) whose round has ended: no round is open on the catalog's item (no `running`/`unknown`
--        attempt for its `round_due_at`), whatever the round ended with (success, partial, failure,
--        cancel). A set that becomes the catalog's (a swap) is 'ready' in the same transaction that
--        ends its round, so it is never seen here.
--    The set is cancelled (what it made stays as files of the space, as for a stale set). When it
--    has a failed variation and was made for the round now open (made after the round's attempt
--    started), that round ends «failed» the way an unreachable one does: the attempt gets the failed
--    variation's last run error code (when valid, e.g. RESTITCH_SCREEN_FETCH_FAILED; otherwise
--    PROCESS_FAILED, which the page translates), the catalog's last error is that code, the item's
--    round is cleared and its lease and attempt counter reset, so the next scheduled or manual round
--    can run. Otherwise, with a round open, a fresh set is asked for at once
--    (`queue_catalog_r2_round_sets`). A catalog whose item a worker holds (a live lease) is left for
--    the next tick; a round whose write awaits reconciliation is not ended here.
-- 2. `private.queue_catalog_r2_round_sets` (every sync) counts as stale, and cancels before asking,
--    a set in the making with a failed variation that was not made for the round now open: a new
--    round never takes over a dead set; it gets a fresh one with three attempts per variation.
-- 3. On apply, the pass of 1 runs once, so sets and rounds already stuck (set 280a7d60 on catalog
--    9867a745 and the round of 09:16) are healed without waiting for a worker tick: the open round
--    gets a fresh set, the dead one is cancelled.
--
-- Each set is closed in its own subtransaction; a set that raises is backed off (scope
-- 'catalog_r2_round_set_failed') and the pass goes on. The two functions are changed by exact
-- replacement of one anchored fragment each (marker `20261231880000`), so a definition that moved
-- under this migration fails loudly here. Applying it twice changes nothing. Forward-only;
-- ROLLBACK.md names the reverse steps.
begin;

create function private.patch_function_1231880(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  if pg_catalog.strpos(d, p_replace) > 0 then return; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_1231880_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

-- Whether a round's set has a variation that used its three attempts without an output.
create or replace function private.catalog_r2_round_set_failed(p_set uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.space_catalog_variants as variant
    where variant.set_id = p_set and private.space_catalog_variant_state(variant) = 'failed');
$$;
revoke all on function private.catalog_r2_round_set_failed(uuid)
  from public, anon, authenticated, service_role;

-- When the round now open on a catalog started, if one is.
create or replace function private.catalog_open_round_started_at(p_catalog uuid)
returns timestamptz language sql stable security definer set search_path = '' as $$
  select attempt.started_at
  from public.team_catalog_updater_items as item
  join public.team_catalog_update_attempts as attempt
    on attempt.catalog_material_id = item.catalog_material_id and attempt.round_due_at = item.round_due_at
  where item.catalog_material_id = p_catalog and item.round_due_at is not null
    and attempt.result in ('running', 'unknown');
$$;
revoke all on function private.catalog_open_round_started_at(uuid)
  from public, anon, authenticated, service_role;

create or replace function private.close_catalog_r2_round_sets()
returns integer language plpgsql security definer set search_path = '' as $$
declare
  closed integer := 0;
  dead record;
  item public.team_catalog_updater_items%rowtype;
  v_attempt uuid;
  v_failed boolean;
  code text;
begin
  for dead in
    select variant_set.id, variant_set.round_catalog_id as catalog_id, variant_set.team_id,
           variant_set.created_at
    from private.space_catalog_variant_sets as variant_set
    where variant_set.round_catalog_id is not null and variant_set.catalog_material_id is null
      and variant_set.state = 'preparing'
      and (private.catalog_r2_round_set_failed(variant_set.id)
           or private.catalog_open_round_started_at(variant_set.round_catalog_id) is null)
      and not private.settle_row_deferred('catalog_r2_round_set_failed', variant_set.id)
    order by variant_set.created_at, variant_set.id
    limit 50
    for update of variant_set skip locked
  loop
    begin
      -- A worker on the round finishes first; the next tick sees the set again.
      if exists (
        select 1 from public.team_catalog_updater_items as leased
        where leased.catalog_material_id = dead.catalog_id
          and leased.lease_owner is not null and leased.lease_expires_at > clock_timestamp()) then
        continue;
      end if;

      v_failed := private.catalog_r2_round_set_failed(dead.id);
      code := null;
      if v_failed then
        select o.error_code into code
          from private.space_catalog_variants as variant
          join public.team_operations as o on o.id = variant.operation_id
         where variant.set_id = dead.id and private.space_catalog_variant_state(variant) = 'failed'
         order by o.updated_at desc nulls last
         limit 1;
        if code is null or code !~ '^[A-Z_]{2,64}$' then code := 'PROCESS_FAILED'; end if;
      end if;

      -- The set can never be ready, or its round is over: it stops; what it made stays as files.
      update private.space_catalog_variant_sets set state = 'canceled', updated_at = clock_timestamp()
       where id = dead.id;
      perform private.space_material_ref_sync(variant.output_material_id)
         from private.space_catalog_variants as variant
        where variant.set_id = dead.id and variant.output_material_id is not null;

      v_attempt := null;
      select * into item from public.team_catalog_updater_items as open_item
       where open_item.catalog_material_id = dead.catalog_id
       for update;
      if item.round_due_at is not null then
        select attempt.attempt_id into v_attempt
          from public.team_catalog_update_attempts as attempt
         where attempt.catalog_material_id = item.catalog_material_id
           and attempt.round_due_at = item.round_due_at
           and attempt.result in ('running', 'unknown');
      end if;

      if v_failed and v_attempt is not null
         and (select attempt.started_at from public.team_catalog_update_attempts as attempt
               where attempt.attempt_id = v_attempt) <= dead.created_at
         and item.tariff_pause_id is null and not item.reconciliation_required
         and not exists (select 1 from private.catalog_update_reconciliations as pending
                         where pending.catalog_material_id = item.catalog_material_id) then
        -- The round waited for this very set: it ends as a failure, as an unreachable one does.
        update public.team_catalog_update_attempts
           set result = 'failed', failure_code = code, ended_at = clock_timestamp()
         where attempt_id = v_attempt;
        update public.team_product_catalogs
           set last_update_error = code, last_update_error_at = clock_timestamp()
         where material_id = item.catalog_material_id;
        update public.team_catalog_updater_items
           set round_due_at = null, attempts = 0, lease_owner = null, lease_expires_at = null,
               next_attempt_at = clock_timestamp()
         where catalog_material_id = item.catalog_material_id;
        insert into public.team_catalog_events (team_id, material_id, event_kind)
        values (item.team_id, item.catalog_material_id, 'upserted');
        perform private.sync_catalog_updater(item.team_id);
        closed := closed + 1;
      elsif v_attempt is not null then
        -- A set left by an earlier round: the open round (if it wants one) gets a fresh set.
        perform private.queue_catalog_r2_round_sets(dead.catalog_id);
      end if;
      perform private.clear_settle_row_failure('catalog_r2_round_set_failed', dead.id);
    exception when others then
      perform private.note_settle_row_failure('catalog_r2_round_set_failed', dead.id, sqlstate, sqlerrm);
    end;
  end loop;
  return closed;
end;
$$;
revoke all on function private.close_catalog_r2_round_sets()
  from public, anon, authenticated, service_role;

-- 1. Every claim closes them first, next to the unreachable rounds.
select private.patch_function_1231880(
  'private.claim_catalog_updater_items(text,integer,integer)'::regprocedure,
  $find$perform private.close_unreachable_catalog_rounds();$find$,
  $repl$perform private.close_unreachable_catalog_rounds();
  -- 20261231880000: a round's set that failed or outlived its round is closed (and a round that
  -- waited for a failed one ends «failed»).
  perform private.close_catalog_r2_round_sets();$repl$);

-- 2. A new round never takes over a dead set of an earlier round.
select private.patch_function_1231880(
  'private.queue_catalog_r2_round_sets(uuid)'::regprocedure,
  $find$               and wanted.variant_count = variant_set.variant_count))
    for update of variant_set$find$,
  $repl$               and wanted.variant_count = variant_set.variant_count)
           -- 20261231880000: a set with a variation out of attempts, not made for the open round.
           or (private.catalog_r2_round_set_failed(variant_set.id)
               and coalesce(private.catalog_open_round_started_at(p_catalog) > variant_set.created_at, true)))
    for update of variant_set$repl$);

drop function private.patch_function_1231880(regprocedure, text, text);

-- 3. Heal what is stuck now.
select private.close_catalog_r2_round_sets();

commit;
