-- perf-pickup (2026-12-07): a launch or a quick catalog whose videos wait for a computer that has
-- been silent for a week stops, and says why.
--
-- Coordinator's decision 2026-12-07 (owner: «поставив на ніч — не зробилось» is not acceptable): a
-- launch's videos have no «previous video» to fall back on, so the server does not stop them after an
-- hour or a day (20261230630000 stands): a video not yet taken waits, and the computer continues on
-- waking; one that started and went silent is requeued (20261230600000, 20261230650000). The screen
-- says «Чекає ваш комп'ютер» meanwhile (perf-launch-ux, from `computer`). The hard stop is the
-- person's own cancel, or a week in which that computer was not seen at all.
--
-- Production, 60 days to 2026-12-07: one launch/quick video set unfinished for more than 7 days.
--
-- private.stop_silent_launch_videos (every 15 minutes, a few per pass), for
-- * a launch generation still running (accepted, running, waiting_dependency), created more than 7
--   days ago, whose catalog video sets are unfinished and whose computer (video_sets_computer: last
--   claim, probe or heartbeat; or since when they wait if it never showed) is 7 days silent: the
--   generation is cancelled exactly as public.cancel_launch_generation does;
-- * a quick-catalog row pending or running on the same terms: cancelled as
--   public.cancel_quick_catalog_row does.
-- The reason is kept apart (a cancel's settle rewrites the generation's error code) and read back as
-- `generation.stoppedFor` in get_launch and `stoppedFor` on the quick-catalog receipt row:
-- {code: 'AGENT_STALLED', silentDays: 7, at}.
--
-- Additive and idempotent: two tables, one function, one cron job, two seams (each refuses to apply
-- if moved). Rollback: ROLLBACK.md.
begin;

create table if not exists private.agent_silence_launch_stops (
 generation_id uuid primary key references public.team_launch_generations(id) on delete cascade,
 team_id uuid not null, code text not null, stopped_at timestamptz not null default clock_timestamp());
create table if not exists private.agent_silence_quick_stops (
 attempt_id uuid not null references private.quick_catalog_attempts(id) on delete cascade,
 ordinal integer not null, team_id uuid not null, code text not null,
 stopped_at timestamptz not null default clock_timestamp(), primary key(attempt_id, ordinal));
revoke all on private.agent_silence_launch_stops, private.agent_silence_quick_stops
 from public, anon, authenticated;

create or replace function private.stop_silent_launch_videos(p_limit integer default 5)
returns integer language plpgsql security definer set search_path='' as $$
declare c record;g public.team_launch_generations%rowtype;l public.team_launches%rowtype;done integer:=0;
 week constant interval:=interval '7 days';
begin
 if p_limit is null or p_limit not between 1 and 50 then raise exception 'INVALID_INPUT' using errcode='22023';end if;
 -- Launches.
 for c in
  select g0.id,g0.team_id,g0.launch_id from public.team_launch_generations g0
  cross join lateral (select private.video_sets_computer(g0.team_id, array(
     select s.id from private.catalog_video_sets s
       join private.catalog_generation_intents i on i.id=s.catalog_intent_id and i.team_id=s.team_id
      where i.team_id=g0.team_id and i.request_key='launch:'||g0.id::text||':catalog')) pc) p
  where g0.state in('accepted','running','waiting_dependency') and g0.created_at<clock_timestamp()-week
    and p.pc is not null
    and coalesce((p.pc->>'seenAt')::timestamptz,(p.pc->>'waitingSince')::timestamptz)<clock_timestamp()-week
    and not exists(select 1 from private.agent_silence_launch_stops x where x.generation_id=g0.id)
    and not private.settle_row_deferred('launch_videos_silent_week',g0.id)
  order by g0.created_at limit p_limit
 loop
  begin
   select * into l from public.team_launches where id=c.launch_id and team_id=c.team_id for update;
   select * into g from public.team_launch_generations where id=c.id and team_id=c.team_id for update;
   if g.state not in('accepted','running','waiting_dependency') then continue;end if;
   -- As public.cancel_launch_generation.
   update public.team_launch_generations set state=case when exists(select 1 from public.team_launch_generation_steps where generation_id=g.id) then 'cancel_requested' else 'canceled' end,
    stage='cancel',cancel_requested_at=clock_timestamp(),fence=fence+1,state_version=state_version+1,next_attempt_at=clock_timestamp(),updated_at=clock_timestamp() where id=g.id;
   update public.team_launches set aggregate_version=aggregate_version+1,updated_at=clock_timestamp() where id=l.id returning * into l;
   insert into private.agent_silence_launch_stops(generation_id,team_id,code) values(g.id,g.team_id,'AGENT_STALLED') on conflict do nothing;
   perform private.launch_signal(c.team_id,l.id,l.aggregate_version);
   perform private.clear_settle_row_failure('launch_videos_silent_week',c.id);
   done:=done+1;
  exception when others then
   perform private.note_settle_row_failure('launch_videos_silent_week',c.id,sqlstate,sqlerrm);
  end;
 end loop;
 -- Quick catalogs.
 for c in
  select r.attempt_id,r.ordinal,r.child_key,a.team_id,a.actor_id from private.quick_catalog_rows r
  join private.quick_catalog_attempts a on a.id=r.attempt_id
  cross join lateral (select private.video_sets_computer(a.team_id, array(
     select s.id from private.catalog_generation_intents i
       join private.catalog_video_sets s on s.catalog_intent_id=i.id and s.team_id=i.team_id
      where i.team_id=a.team_id and i.actor_id=a.actor_id and i.request_key='product-catalog:'||r.child_key)) pc) p
  where r.state in('pending','running') and r.canceled_at is null and a.created_at<clock_timestamp()-week
    and p.pc is not null
    and coalesce((p.pc->>'seenAt')::timestamptz,(p.pc->>'waitingSince')::timestamptz)<clock_timestamp()-week
    and not exists(select 1 from private.agent_silence_quick_stops x where x.attempt_id=r.attempt_id and x.ordinal=r.ordinal)
  order by a.created_at limit p_limit
 loop
  begin
   perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(c.team_id::text||c.actor_id::text||(select attempt_key from private.quick_catalog_attempts where id=c.attempt_id)::text||'quick-catalog',0));
   -- As public.cancel_quick_catalog_row: a running row finishes its step and settles canceled.
   update private.quick_catalog_rows set canceled_at=coalesce(canceled_at,clock_timestamp()),
     state=case when state='running' then state else 'canceled' end,updated_at=clock_timestamp()
    where attempt_id=c.attempt_id and ordinal=c.ordinal;
   update private.catalog_generation_intents set state='canceled'
    where team_id=c.team_id and actor_id=c.actor_id and request_key='product-catalog:'||c.child_key
      and state in('reserved','planning','planned');
   insert into private.agent_silence_quick_stops(attempt_id,ordinal,team_id,code)
    values(c.attempt_id,c.ordinal,c.team_id,'AGENT_STALLED') on conflict do nothing;
   done:=done+1;
  exception when others then
   perform private.note_settle_row_failure('quick_catalog_videos_silent_week',c.attempt_id,sqlstate,sqlerrm);
  end;
 end loop;
 return done;
end $$;
revoke all on function private.stop_silent_launch_videos(integer) from public,anon,authenticated,service_role;

-- get_launch: `generation.stoppedFor`, next to `generation.computer` (20261230630000).
do $launch$
declare d text;
 needle text:=$find$       where y.c is not null), detail_value);$find$;
begin
 select pg_get_functiondef('public.get_launch(uuid,uuid,uuid)'::regprocedure) into d;
 if strpos(d,'agent_silence_launch_stops')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then raise exception 'LAUNCH_SILENCE_STOP_SEAM_CHANGED';end if;
 d:=replace(d,needle,needle||$add$
    -- perf-pickup: the server stopped the videos after a week without the computer.
    detail_value := coalesce((select jsonb_set(detail_value, '{generation,stoppedFor}',
        jsonb_build_object('code', x.code, 'silentDays', 7, 'at', x.stopped_at))
       from private.agent_silence_launch_stops x where x.generation_id = generation), detail_value);$add$);
 execute d;
end $launch$;

-- Quick catalogs: the receipt row's `stoppedFor`.
do $quick$
declare d text;
 needle text:=$find$          'computer', case when r.state in ('pending', 'running') then$find$;
begin
 select pg_get_functiondef('private.quick_catalog_receipt(uuid)'::regprocedure) into d;
 if strpos(d,'agent_silence_quick_stops')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then raise exception 'QUICK_CATALOG_SILENCE_STOP_SEAM_CHANGED';end if;
 d:=replace(d,needle,$add$          'stoppedFor', (select jsonb_build_object('code', x.code, 'silentDays', 7, 'at', x.stopped_at)
            from private.agent_silence_quick_stops x where x.attempt_id = r.attempt_id and x.ordinal = r.ordinal),
$add$||needle);
 execute d;
end $quick$;

do $cron$
begin
 if exists(select 1 from pg_namespace where nspname='cron') then
  if exists(select 1 from cron.job where jobname='soty-launch-videos-silent-week') then
   perform cron.unschedule('soty-launch-videos-silent-week');
  end if;
  perform cron.schedule('soty-launch-videos-silent-week','*/15 * * * *',$job$select private.stop_silent_launch_videos()$job$);
 end if;
end $cron$;

commit;
