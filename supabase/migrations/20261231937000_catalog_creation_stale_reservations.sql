-- catalog-flow 2.2 (2026-12-10): a creation abandoned before its sheet was begun is released.
--
-- A creation in `reserved`, `planning` or `planned` has no `next_attempt_at`
-- (service_checkpoint_catalog_intent sets one only from `interrupted` on), so no recovery lane
-- lists it (20261217130000), and once its lease lapses nothing ever looks at it again. It holds
-- its variant number and reads as «assembling the catalog» in the list of unfinished creations
-- for ever. Production: fa54ed68 has stood `reserved` since 2026-11-26, its launch canceled the
-- same day.
--
-- Nothing has been made for such a creation yet (the sheet begins at `create_started`), so
-- releasing it loses nothing. private.close_stale_catalog_reservations (every five minutes)
-- releases, through private.close_catalog_creation (20261231935000), a creation in one of the
-- three states that nobody has held or touched for an hour, when nothing drives it any more:
-- * a launch's — its generation is canceled for good or gone (PROCESS_CANCELED). A launch that
--   can still be retried keeps its reservation: the retry reuses it;
-- * a quick catalog's — its row already ended, with the row's own code, or was canceled. A row
--   still being worked drives its creation itself;
-- * a standalone one — only the person's open dialog could resume it (LEASE_EXPIRED).
-- A creation somebody holds, or touched within the hour, is left alone.
--
-- Additive and idempotent: one index, one function, one cron job. Rollback: ROLLBACK.md.
begin;

create index if not exists catalog_generation_unfinished_reservations
  on private.catalog_generation_intents (updated_at)
  where state in ('reserved', 'planning', 'planned');

create or replace function private.close_stale_catalog_reservations(
  p_limit integer default 20,
  p_idle interval default interval '1 hour'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  v_closed integer := 0;
begin
  if p_limit is null or p_limit not between 1 and 100 or p_idle is null or p_idle < interval '0 seconds' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  for r in
    with stale as materialized (
      select i.id, i.team_id, i.actor_id, i.request_key, i.updated_at
      from private.catalog_generation_intents i
      where i.state in ('reserved', 'planning', 'planned')
        and i.updated_at < clock_timestamp() - p_idle
        and coalesce(i.lease_expires_at, i.updated_at) < clock_timestamp() - p_idle
    )
    select s.id,
           case private.creation_origin(s.team_id, s.actor_id, s.request_key)
             when 'launch' then 'PROCESS_CANCELED'
             when 'quick' then coalesce((
               select case when q.state = 'failed' and q.error_code ~ '^[A-Z][A-Z0-9_]{1,63}$'
                           then q.error_code end
               from private.quick_catalog_rows q
               where q.child_key = substring(s.request_key from 17)::uuid), 'PROCESS_CANCELED')
             else 'LEASE_EXPIRED' end as code
    from stale s
    where private.creation_close_plan(s.id, 'stale') in ('cancel_space', 'cancel_plain')
      and not private.settle_row_deferred('catalog_creation_stale', s.id)
    order by s.updated_at
    limit p_limit
  loop
    begin
      if private.close_catalog_creation(r.id, 'stale', r.code) = 'closed' then
        v_closed := v_closed + 1;
      end if;
      perform private.clear_settle_row_failure('catalog_creation_stale', r.id);
    exception when others then
      perform private.note_settle_row_failure('catalog_creation_stale', r.id, sqlstate, sqlerrm);
    end;
  end loop;
  return jsonb_build_object('closed', v_closed);
end;
$$;

revoke all on function private.close_stale_catalog_reservations(integer, interval)
  from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'soty-catalog-creation-stale-reservations';
    perform cron.schedule('soty-catalog-creation-stale-reservations', '*/5 * * * *',
      'select private.close_stale_catalog_reservations()');
  end if;
end;
$$;

commit;
