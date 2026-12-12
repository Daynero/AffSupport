-- Three small rules around the re-stitches of a scheduled R2 round (20261231981000).
--
-- 1. A person's work goes first. `public.service_claim_space_catalog_variant` hands a computer
--    one variation at a time: creations first, then the sets of rounds by age (20261231830000).
--    Now that the schedule asks for sets too, a person who pressed «update» would wait behind
--    every scheduled catalog that came due before. Among the sets of rounds, those of a round a
--    person started («manual», «retry») are handed out before the rest: the schedule's, and
--    sets kept in the making with no round open.
-- 2. The safety net does not knock every ten seconds for a round that waits.
--    `private.recovery_safety_net` (20261230340000) wakes the updater when a round's next try
--    is overdue and nobody holds it. A round that waits for the re-stitches of its creatives is
--    exactly that for its first ten minutes, and the worker it wakes leaves the round alone
--    (`private.catalog_r2_round_awaits_sets`). Such a round no longer counts; the claim and the
--    video deadline take it when the wait is over. The Drive rule beside it (a round with a
--    re-stitch job) is untouched.
-- 3. Whose computer makes a scheduled round's re-stitches. `private.catalog_r2_round_actor`
--    (20261231830000) takes the person the round's attempt names (`requested_by`), else
--    whoever's computer claimed work last. A round the schedule opened names the owner of the
--    space (`recovery_attempt_actor`, the trigger on the attempts), so its re-stitches went to
--    the owner's computer, with the owner's re-stitch settings, although another member looks
--    after the catalog. For a round the schedule opened the order is now: the person who last
--    ran this catalog by hand, else the owner of the space, then as before. Each still has to
--    pass every condition the function already has (a live delegation, the right to process, a
--    computer seen within `private.catalog_executor_silence_limit()`). A person's round is made
--    by that person's computer, as before.
--
-- Order: after 20261231981000. Changes to existing functions are exact replacements of anchored
-- fragments found in the live body; each leaves the replacements of earlier migrations whole.
-- Applying it twice changes nothing. Forward-only; ROLLBACK.md names the reverse steps.
begin;

do $need$
begin
  if to_regprocedure('private.catalog_r2_round_awaits_sets(uuid)') is null
     or to_regprocedure('private.catalog_r2_round_actor(uuid)') is null
     or to_regprocedure('private.recovery_safety_net()') is null
     or to_regprocedure('public.service_claim_space_catalog_variant(uuid,uuid,bytea,integer)') is null then
    raise exception 'MIGRATION_ORDER: 20261231986000 applies after 20261231981000';
  end if;
end $need$;

create function private.patch_function_1231986(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  -- Applied already: this very replacement is in the body.
  if pg_catalog.strpos(d, p_replace) > 0 then return; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_1231986_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

-- 1. A person's round before the schedule's ---------------------------------------------------------

select private.patch_function_1231986(
  'public.service_claim_space_catalog_variant(uuid,uuid,bytea,integer)'::regprocedure,
  $find$  order by s2.round_catalog_id is not null, s2.created_at, s2.id, v2.ordinal -- 20261231830000: creations first$find$,
  $repl$  order by s2.round_catalog_id is not null, -- 20261231830000: creations first
           -- 20261231986000: among the sets of rounds, a person's round before the schedule's.
           coalesce((select attempt.trigger_kind not in ('manual', 'retry')
                       from public.team_catalog_updater_items as item
                       join public.team_catalog_update_attempts as attempt
                         on attempt.catalog_material_id = item.catalog_material_id
                        and attempt.round_due_at = item.round_due_at
                      where item.catalog_material_id = s2.round_catalog_id
                        and attempt.result in ('running', 'unknown')), true),
           s2.created_at, s2.id, v2.ordinal$repl$);

-- 2. The safety net leaves a waiting round alone ------------------------------------------------------

select private.patch_function_1231986(
  'private.recovery_safety_net()'::regprocedure,
  $find$             where job.catalog_material_id = i.catalog_material_id
          )
     ) then$find$,
  $repl$             where job.catalog_material_id = i.catalog_material_id
          )
          -- 20261231986000: nor a round that waits for the re-stitches of its creatives.
          and not private.catalog_r2_round_awaits_sets(i.catalog_material_id)
     ) then$repl$);

-- 3. Whose computer makes a scheduled round's re-stitches ---------------------------------------------

-- The lookup below reads one row.
create index if not exists team_catalog_update_attempts_by_hand
  on public.team_catalog_update_attempts (catalog_material_id, started_at desc)
  where trigger_kind in ('manual', 'retry') and requested_by is not null;

select private.patch_function_1231986(
  'private.catalog_r2_round_actor(uuid)'::regprocedure,
  $find$  order by (delegation.actor_id = attempt.requested_by) desc nulls last,$find$,
  $repl$  order by -- 20261231986000: a round the schedule opened is made by the person who last ran the
           -- catalog by hand; else by the owner of the space, whom its attempt names.
           (attempt.trigger_kind = 'schedule' and delegation.actor_id = (
              select manual.requested_by from public.team_catalog_update_attempts as manual
               where manual.catalog_material_id = catalog.material_id
                 and manual.trigger_kind in ('manual', 'retry') and manual.requested_by is not null
               order by manual.started_at desc limit 1)) desc nulls last,
           (delegation.actor_id = attempt.requested_by) desc nulls last,$repl$);

drop function private.patch_function_1231986(regprocedure, text, text);

commit;
