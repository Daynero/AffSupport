-- A scheduled round of an R2 catalog is written although its re-stitch cannot be made.
--
-- 20261231880000 ends a round `failed` when a variation of a set made for it ran out of tries
-- (20261231943000 names the variation's own code: no sound, the space is full, a pool with no
-- picture the computer can read). That is right for a round a person started: the person
-- asked for a new video, is there to read the reason, and no other round is coming. Since
-- 20261231973000 a scheduled round re-stitches too, and such a catalog would end `failed` at
-- every slot of its schedule, its table never written again — for a reason the table does not
-- depend on.
--
-- The owner's rule: the table is updated whether or not the re-stitch could be made. So for a
-- round the schedule opened (`trigger_kind = 'schedule'`) the failed set stops as before, and
-- the round is not closed. It goes on without its video (`private.defer_catalog_r2_round`,
-- 20261231973000): the attempt gets `_videoDeferredAt`, the variation's code in
-- `_videoKeptReason` and `_restitchFailedAt`, the claim takes it, texts, prices and pictures are
-- written, and it ends «partial». The sets of its other creatives stay in the making for the
-- next round that re-stitches (`round_kept_at`). A person's round ends `failed` as before.
--
-- `_restitchFailedAt` is read by 20261231977000: a re-stitch that failed for good is not asked
-- for again at the next slot.
--
-- Order: after 20261231973000 (the defer) and 20261231943000 (the code). The one change to
-- `private.close_catalog_r2_round_sets` is an exact replacement of an anchored fragment found in
-- the live body: a definition that moved fails loudly here. Applying it twice changes nothing.
-- Forward-only; ROLLBACK.md names the reverse steps.
begin;

do $need$
begin
  if to_regprocedure('private.defer_catalog_r2_round(uuid,text,timestamptz,boolean)') is null
     or to_regprocedure('private.close_catalog_r2_round_sets()') is null then
    raise exception 'MIGRATION_ORDER: 20261231975000 applies after 20261231973000';
  end if;
end $need$;

create function private.patch_function_1231975(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  -- Applied already: this very replacement is in the body.
  if pg_catalog.strpos(d, p_replace) > 0 then return; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_1231975_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

-- The round goes on without the re-stitch that failed; the code says which failure it was.
create or replace function private.defer_failed_catalog_r2_round(p_attempt uuid, p_code text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not private.defer_catalog_r2_round(p_attempt, p_code, null, true) then return false; end if;
  update public.team_catalog_update_attempts
     set actual_changes = coalesce(actual_changes, '{}'::jsonb)
           || jsonb_build_object('_restitchFailedAt', clock_timestamp())
   where attempt_id = p_attempt and result = 'running';
  return true;
end;
$$;
revoke all on function private.defer_failed_catalog_r2_round(uuid, text) from public, anon, authenticated, service_role;

select private.patch_function_1231975(
  'private.close_catalog_r2_round_sets()'::regprocedure,
  $find$      if v_failed and v_attempt is not null
         and (select attempt.started_at from public.team_catalog_update_attempts as attempt
               where attempt.attempt_id = v_attempt) <= dead.created_at$find$,
  $repl$      if v_failed and v_attempt is not null
         and exists (select 1 from public.team_catalog_update_attempts as attempt
                      where attempt.attempt_id = v_attempt and attempt.trigger_kind = 'schedule'
                        and attempt.started_at <= dead.created_at) then
        -- 20261231975000: a round the schedule opened is written without the re-stitch that
        -- cannot be made; it ends «partial» with the variation's code as the reason.
        perform private.defer_failed_catalog_r2_round(v_attempt, code);
      elsif v_failed and v_attempt is not null
         and (select attempt.started_at from public.team_catalog_update_attempts as attempt
               where attempt.attempt_id = v_attempt) <= dead.created_at$repl$);

drop function private.patch_function_1231975(regprocedure, text, text);

commit;
