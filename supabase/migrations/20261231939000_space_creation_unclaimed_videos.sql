-- catalog-flow 2.2 (2026-12-10): first videos of an R2 space that no computer ever took are
-- stopped by the same rule a Drive space has.
--
-- 20261226890000 stops a creation's first videos that nothing can start: after an hour when the
-- member has no background work at all (AGENT_REQUIRED), after a day when the background work is
-- set up but has not claimed anything for a day (AGENT_STALLED). It reads Drive video sets only.
-- An R2 space's variation sets (private.space_catalog_variant_sets, 20261226250000) had no such
-- rule: a creation with re-stitching made where no computer does the work waited without end,
-- the dialog saying «nothing is making the variations» (space_catalog_variant_wait_reason).
--
-- private.settle_unclaimed_space_creation_videos (every five minutes) applies the same two terms
-- to a creation's own variation sets (never an update round's):
-- * nothing of the creation has ever started — no run, no hand-out, no output, on any of its sets;
-- * an hour after the set was made the member has no live background work in the space
--   (AGENT_REQUIRED); or a day after, the background work exists but has not claimed anything
--   for a day and holds nothing else of the member's in the space (AGENT_STALLED).
-- The creation is closed through private.close_catalog_creation (20261231935000).
--
-- Whose creations: private.unclaimed_creation_video_origins() — here only a standalone one, the
-- same scope the Drive rule has. Launches and quick catalogs are added by 20261231939500, kept
-- apart because it reverses a decision of 2026-12-07 (see there).
--
-- Additive and idempotent: two functions, one cron job. Rollback: ROLLBACK.md.
begin;

create or replace function private.unclaimed_creation_video_origins()
returns text[]
language sql
stable
set search_path = ''
as $$ select array['standalone']::text[] $$;

create or replace function private.settle_unclaimed_space_creation_videos(p_limit integer default 20)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  v_closed integer := 0;
begin
  if p_limit is null or p_limit not between 1 and 100 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  for r in
    with waiting as materialized (
      select distinct on (i.id)
             i.id as intent_id, i.team_id, i.actor_id, i.request_key, s.created_at,
             live.computers, live.last_claim_at
      from private.space_catalog_variant_sets s
      join private.catalog_generation_intents i on i.id = s.catalog_intent_id and i.team_id = s.team_id
      cross join lateral (
        select count(*) as computers, max(d.last_claim_at) as last_claim_at
        from private.team_recovery_delegations d
        where d.team_id = s.team_id and d.actor_id = s.actor_id
          and d.revoked_at is null and d.expires_at > clock_timestamp()) live
      where s.state = 'preparing' and s.round_catalog_id is null
        and s.created_at < clock_timestamp() - interval '1 hour'
        and i.state not in ('registered', 'canceled', 'cleanup_pending')
        -- Nothing of the creation has ever started on a computer.
        and not exists (
          select 1 from private.space_catalog_variant_sets mine
          join private.space_catalog_variants v on v.set_id = mine.id
          where mine.catalog_intent_id = i.id
            and (v.attempt > 0 or v.operation_id is not null or v.output_material_id is not null
                 or v.job_id is not null or v.unstarted_handouts > 0 or v.silent_requeues > 0))
        and (
          live.computers = 0
          or (s.created_at < clock_timestamp() - interval '24 hours'
              -- A laptop shut for the night is silent for hours and still comes back: only a day
              -- without a single claim reads as gone (20261226890000).
              and coalesce(live.last_claim_at, '-infinity'::timestamptz) < clock_timestamp() - interval '24 hours'
              and not exists (
                select 1 from private.space_catalog_variant_sets busy
                join private.space_catalog_variants v on v.set_id = busy.id
                where busy.team_id = s.team_id and busy.actor_id = s.actor_id and busy.state = 'preparing'
                  and busy.catalog_intent_id is distinct from i.id
                  and (private.space_catalog_variant_state(v) = 'working'
                       or v.lease_expires_at > clock_timestamp()))))
      order by i.id, s.created_at
    )
    select w.intent_id, case when w.computers = 0 then 'AGENT_REQUIRED' else 'AGENT_STALLED' end as code
    from waiting w
    where private.creation_origin(w.team_id, w.actor_id, w.request_key)
            = any (private.unclaimed_creation_video_origins())
      and private.creation_close_plan(w.intent_id, 'no_computer') in ('launch_stop', 'cancel_space')
      and not private.settle_row_deferred('catalog_creation_unclaimed', w.intent_id)
    order by w.created_at
    limit p_limit
  loop
    begin
      if private.close_catalog_creation(r.intent_id, 'no_computer', r.code) = 'closed' then
        v_closed := v_closed + 1;
      end if;
      perform private.clear_settle_row_failure('catalog_creation_unclaimed', r.intent_id);
    exception when others then
      perform private.note_settle_row_failure('catalog_creation_unclaimed', r.intent_id, sqlstate, sqlerrm);
    end;
  end loop;
  return jsonb_build_object('closed', v_closed);
end;
$$;

revoke all on function private.unclaimed_creation_video_origins(),
  private.settle_unclaimed_space_creation_videos(integer) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'soty-space-creation-unclaimed-videos';
    perform cron.schedule('soty-space-creation-unclaimed-videos', '*/5 * * * *',
      'select private.settle_unclaimed_space_creation_videos()');
  end if;
end;
$$;

commit;
