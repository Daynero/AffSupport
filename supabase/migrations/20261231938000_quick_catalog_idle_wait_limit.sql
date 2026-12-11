-- catalog-flow 2.3 (2026-12-10): a quick-catalog row cannot wait for ever on nothing.
--
-- A row that stops to wait (service_settle_quick_catalog_row with p_yield, 20261227500000) gives
-- its claim back, so the bound of 24 claims never reaches it: a row whose wait never ends comes
-- back every 3–15 seconds without end. Production: row 87987331 stood `pending` for fourteen
-- hours with `claims = 0`.
--
-- Two waits are a row's own business and stay as they are:
-- * its videos are being made, or wait for a computer (private.request_videos_computer answers,
--   20261230630000): the coordinator's decision of 2026-12-07 stands — a computer that sleeps
--   continues on waking, and the hard stop is a week of its silence (20261230670000, untouched).
--   A variation that fails for good now closes the row at once (20261231936000);
-- * anything shorter than the limit below.
-- Every other wait (R2 copies of its videos, another pass holding the creation, a step that
-- handed on) takes seconds or minutes. Yields are now counted (`yields`), and a row that has
-- been yielding with nothing being made for it for two hours since the first such wait
-- (`idle_since`, cleared whenever its videos are what it waits for) ends `failed` with
-- LAUNCH_RESULT_UNCERTAIN — the code the 24-claims bound already ends a row with.
--
-- Additive and idempotent: two columns, one function, one seam of three anchors (refuses to
-- apply if any moved; applying twice changes nothing). Rollback: ROLLBACK.md.
begin;

alter table private.quick_catalog_rows
  add column if not exists yields integer not null default 0,
  add column if not exists idle_since timestamptz;

create or replace function private.quick_catalog_idle_limit()
returns interval
language sql
immutable
set search_path = ''
as $$ select interval '2 hours' $$;
revoke all on function private.quick_catalog_idle_limit() from public, anon, authenticated;

do $$
declare
  d text := pg_catalog.pg_get_functiondef(
    'public.service_settle_quick_catalog_row(uuid,integer,uuid,text,boolean,boolean,boolean)'::regprocedure);
  declared constant text := E'  copy_turned_ready boolean;\n';
  branch constant text := E'  if catalog is null and not canceled and coalesce(p_yield, false) then\n';
  waited constant text := E'    set state = ''pending'', claims = greatest(0, claims - 1),\n';
  a text;
begin
  if strpos(d, 'quick_catalog_idle_limit') > 0 then return; end if;
  foreach a in array array[declared, branch, waited] loop
    if (length(d) - length(replace(d, a, ''))) / length(a) <> 1 then
      raise exception 'service_settle_quick_catalog_row moved: %', a;
    end if;
  end loop;
  d := replace(d, declared, declared || E'  videos_wait boolean;\n');
  d := replace(d, branch, branch
    || E'    -- catalog-flow 2.3: a wait with nothing being made for the row is bounded; a wait for\n'
    || E'    -- its videos or their computer is not this bound''s (20261230670000 owns that one).\n'
    || E'    videos_wait := private.request_videos_computer(attempt.team_id, attempt.actor_id,\n'
    || E'      ''product-catalog:'' || row_record.child_key) is not null;\n'
    || E'    if not videos_wait\n'
    || E'       and row_record.idle_since < clock_timestamp() - private.quick_catalog_idle_limit() then\n'
    || E'      update private.quick_catalog_rows\n'
    || E'      set state = ''failed'', error_code = ''LAUNCH_RESULT_UNCERTAIN'', yields = yields + 1,\n'
    || E'          lease_owner = null, lease_until = null, updated_at = clock_timestamp()\n'
    || E'      where attempt_id = p_attempt and ordinal = p_ordinal;\n'
    || E'      return true;\n'
    || E'    end if;\n');
  d := replace(d, waited, waited
    || E'        yields = yields + 1,\n'
    || E'        idle_since = case when videos_wait then null else coalesce(idle_since, clock_timestamp()) end,\n');
  execute d;
end;
$$;

commit;
