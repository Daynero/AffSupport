-- A round a tariff pause took off its catalog (bulk catalogs audit, О6).
--
-- private.apply_tariff_pauses moves the round to tariff_paused_round_at and leaves its attempt
-- running. The sweepers read «the item does not own this round» as a lost round and closed the
-- attempt (after fifteen minutes with a re-stitch, six hours without), and at payment
-- private.dispatch_workspace_recovery read the closed attempt as a person's stop: the schedule was
-- never restored. Now the sweepers leave a paused round alone, and an ended round costs the
-- schedule nothing: the interval returns, only the round does not.

create or replace function private.catalog_round_paused_by_tariff(p_catalog uuid, p_due timestamptz)
returns boolean
language sql
stable security definer
set search_path to ''
as $function$
  select exists (
    select 1 from public.team_catalog_updater_items item
    where item.catalog_material_id = p_catalog and item.tariff_pause_id is not null
      and item.tariff_paused_round_at = p_due);
$function$;
revoke all on function private.catalog_round_paused_by_tariff(uuid, timestamptz) from public, anon, authenticated;

do $patch$
declare p record; src text; hits integer; k integer;
begin
  -- One function at a time, all its pieces at once: half of a pair does not compile.
  for p in
    select v.proc, array_agg(v.old order by v.n) as olds, array_agg(v.new order by v.n) as news
    from (values
      (1, 'public.service_sweep_catalog_updater_rounds(integer)',
$old$  where req.canceled_at is null
    and exists(select 1 from private.catalog_video_variants v where v.video_set_id=rs.set_id and v.state in('working','unknown'))$old$,
$new$  where req.canceled_at is null
    and not private.catalog_round_paused_by_tariff(a.catalog_material_id,a.round_due_at)
    and exists(select 1 from private.catalog_video_variants v where v.video_set_id=rs.set_id and v.state in('working','unknown'))$new$),
      (2, 'public.service_sweep_catalog_updater_rounds(integer)',
$old$  where a.result='running' and a.started_at<clock_timestamp()-interval '6 hours'$old$,
$new$  where a.result='running' and a.started_at<clock_timestamp()-interval '6 hours'
    and not private.catalog_round_paused_by_tariff(a.catalog_material_id,a.round_due_at)$new$),
      -- A paused catalog that left the space is still closed here.
      (3, 'private.settle_catalog_round_limits(integer)',
$old$      or not exists(select 1 from public.team_catalog_updater_items i where i.catalog_material_id=req.catalog_material_id and i.team_id=req.team_id and i.round_due_at=a.round_due_at))$old$,
$new$      or (not private.catalog_round_paused_by_tariff(a.catalog_material_id,a.round_due_at)
        and not exists(select 1 from public.team_catalog_updater_items i where i.catalog_material_id=req.catalog_material_id and i.team_id=req.team_id and i.round_due_at=a.round_due_at)))$new$),
      (4, 'private.settle_catalog_round_limits(integer)',
$old$    and c.state not in('connected','unavailable')$old$,
$new$    and c.state not in('connected','unavailable')
    and not private.catalog_round_paused_by_tariff(a.catalog_material_id,a.round_due_at)$new$),
      (5, 'private.settle_catalog_round_limits(integer)',
$old$    and private.catalog_round_state(req.set_id)='accepted'$old$,
$new$    and private.catalog_round_state(req.set_id)='accepted'
    and not private.catalog_round_paused_by_tariff(a.catalog_material_id,a.round_due_at)$new$),
      (6, 'private.settle_catalog_stuck_shapes(integer)',
$old$    and a.started_at<clock_timestamp()-interval '24 hours'$old$,
$new$    and a.started_at<clock_timestamp()-interval '24 hours'
    and not private.catalog_round_paused_by_tariff(a.catalog_material_id,a.round_due_at)$new$),

      -- An ended round is the end of a one-off update only; a schedule outlives its rounds.
      (7, 'private.dispatch_workspace_recovery(uuid)',
$old$      elsif exists(select 1 from public.team_catalog_update_attempts where catalog_material_id=entry.resource_id
        and round_due_at=entry.round_due_at$old$,
$new$      elsif entry.kind='catalog_round' and exists(select 1 from public.team_catalog_update_attempts where catalog_material_id=entry.resource_id
        and round_due_at=entry.round_due_at$new$),
      (8, 'private.dispatch_workspace_recovery(uuid)',
$old$          round_due_at=entry.round_due_at,tariff_pause_id=null$old$,
$new$          round_due_at=case when not exists(select 1 from public.team_catalog_update_attempts ended
            where ended.catalog_material_id=entry.resource_id and ended.round_due_at=entry.round_due_at
              and ended.result in ('success','partial','failed','cancelled')) then entry.round_due_at end,
          tariff_pause_id=null$new$),

      -- A paused attempt is not a stuck one.
      (9, 'private.vady_check_catalog_attempt_stuck()',
$old$    and not private.vady_round_healing(a.attempt_id)$old$,
$new$    and not private.vady_round_healing(a.attempt_id)
    and not private.catalog_round_paused_by_tariff(a.catalog_material_id, a.round_due_at)$new$)
    ) as v(n, proc, old, new) group by v.proc order by min(v.n)
  loop
    src := pg_get_functiondef(p.proc::regprocedure);
    for k in 1 .. cardinality(p.olds) loop
      if strpos(src, p.news[k]) > 0 then continue; end if;
      hits := (length(src) - length(replace(src, p.olds[k], ''))) / length(p.olds[k]);
      if hits <> 1 then
        raise exception 'PATCH_ANCHOR_CHANGED' using detail = p.proc || ' #' || k || ': ' || hits;
      end if;
      src := replace(src, p.olds[k], p.news[k]);
    end loop;
    execute src;
  end loop;
end $patch$;
