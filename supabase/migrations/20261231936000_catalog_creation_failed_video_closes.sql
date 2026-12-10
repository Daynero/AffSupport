-- catalog-flow 2.2 (2026-12-10): a creation whose re-stitched video failed for good is closed at
-- once, with the code the video failed with.
--
-- Production 2026-12-08..10: eighteen creations of R2 spaces stood `interrupted` with no code for
-- 10–40 hours (d0132131, 9a4ed457). Each had a variation out of its three runs (the agent said
-- STORAGE_QUOTA_EXCEEDED or STITCH_AUDIO_MISMATCH); nothing can make such a set whole
-- (private.space_catalog_variant_state, 20261226250000), yet the creation kept being read: the
-- dialog said «cancel and create again», a quick-catalog row came back every fifteen seconds or
-- ended with the general PROCESS_FAILED while its creation stayed open, and a launch was relisted
-- every fifteen seconds as PROCESS_RESULT_UNCERTAIN (service_wait_launch_catalog_video).
--
-- private.close_failed_space_creation_videos (every minute): for a creation's own variation set
-- (not an update round's: those belong to the round) that still prepares and has a failed
-- variation, the creation is closed through private.close_catalog_creation (20261231935000) with
-- the code of that variation's last run — the person's own Stop for a standalone creation, the
-- row `failed` for a quick catalog, the generation stopped for a launch. What is safe and why is
-- written there. A creation that already has its catalog is not touched: the catalog stays as it
-- is, without the re-stitched video.
--
-- Drive spaces are not covered: their sets say `unknown` for «cannot be proven yet» as well, and
-- a launch there is already stopped with the video's code (service_fail_launch_catalog_video).
--
-- Additive and idempotent: one function, one cron job. Rollback: ROLLBACK.md.
begin;

create or replace function private.close_failed_space_creation_videos(p_limit integer default 20)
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
    with failed as materialized (
      select distinct on (s.catalog_intent_id)
             s.catalog_intent_id as intent_id, s.created_at, o.error_code as code
      from private.space_catalog_variant_sets s
      join private.space_catalog_variants v on v.set_id = s.id
      left join public.team_operations o on o.id = v.operation_id
      where s.state = 'preparing' and s.catalog_intent_id is not null and s.round_catalog_id is null
        and v.attempt >= 3
        and private.space_catalog_variant_state(v) = 'failed'
      order by s.catalog_intent_id, s.created_at, v.ordinal
    )
    select f.intent_id, f.code
    from failed f
    where private.creation_close_plan(f.intent_id, 'video_failed') in ('launch_stop', 'cancel_space')
      and not private.settle_row_deferred('catalog_creation_video_failed', f.intent_id)
    order by f.created_at
    limit p_limit
  loop
    begin
      if private.close_catalog_creation(r.intent_id, 'video_failed', r.code) = 'closed' then
        v_closed := v_closed + 1;
      end if;
      perform private.clear_settle_row_failure('catalog_creation_video_failed', r.intent_id);
    exception when others then
      perform private.note_settle_row_failure('catalog_creation_video_failed', r.intent_id, sqlstate, sqlerrm);
    end;
  end loop;
  return jsonb_build_object('closed', v_closed);
end;
$$;

revoke all on function private.close_failed_space_creation_videos(integer) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'soty-catalog-creation-failed-videos';
    perform cron.schedule('soty-catalog-creation-failed-videos', '* * * * *',
      'select private.close_failed_space_creation_videos()');
  end if;
end;
$$;

commit;
