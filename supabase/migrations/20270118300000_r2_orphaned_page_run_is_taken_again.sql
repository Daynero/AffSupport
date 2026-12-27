-- Vady b83e5bc4 (DreamTeam R2, 2026-12-18): a creation waited 80 minutes for variations nobody made,
-- and one the person had canceled kept its videos in the queue.
--
-- 1. An orphaned page run.
--    A variation the page of a creation hands to the member's computer is a run with no lease: the
--    server opened it (`awaiting_agent`) and issued tickets, the computer read the source once.
--    At 13:49 and 13:53 Soty on that computer was started again, and the run was left behind:
--    open, no lease, no output, nothing reported. The background claim takes only a variation no
--    run holds, and the sweep gives up on a run without a lease after two hours of silence, so
--    the creation stood still for two hours and a half (`be88855f`, `d7a8aac3`).
--    A run that never left `awaiting_agent` — no output upload, no execution fence, no lease —
--    and has been silent for thirty minutes is now given up on by the same sweep, the same way
--    (failed AGENT_STALLED, the variation keeps its attempt and goes back to the queue). Thirty
--    minutes is the bound the project already uses for «a computer that does not answer»
--    (20261231939600); a variation takes a minute or two. A run that went on (left
--    `awaiting_agent`, began an upload) keeps the two hours.
--    Not the conditions of private.space_catalog_variant_rehand: those need a lease and an unused
--    source ticket, and this run had neither — it is a page's run, the ticket was read once.
--
-- 2. «Cancel» that leaves its videos.
--    cancel_quick_catalog_attempt ends only the creations nobody opened (reserved, planning,
--    planned). One already waiting for its videos stayed `interrupted` with its set `preparing`:
--    the computer made videos for a creation the person had stopped. It now takes the set down as
--    the person's own Stop does (service_cancel_space_catalog_variants). And once, here: the set
--    of the creation 4985f539, canceled at 13:43 and left behind.
--
-- Additive: three functions, two seams (each refuses to apply if moved; applying twice changes
-- nothing). Rollback: ROLLBACK.md.
begin;

create or replace function private.space_variant_orphan_silence()
returns interval language sql immutable set search_path = '' as $$ select interval '30 minutes' $$;
revoke all on function private.space_variant_orphan_silence() from public, anon, authenticated, service_role;

create or replace function private.space_catalog_variant_run_orphaned(v private.space_catalog_variants)
returns boolean language sql stable security definer set search_path = '' as $$
  select v.job_id is null
    and v.output_material_id is null
    and exists (
      select 1 from public.team_operations as o
      where o.id = v.operation_id and o.team_id = v.team_id and o.kind = 'process'
        and o.state in ('pending', 'running') and o.stage = 'awaiting_agent'
        and not exists (select 1 from private.team_recovery_execution_fences as f where f.operation_id = o.id)
        and not exists (select 1 from public.space_uploads as u
                         where u.team_id = o.team_id and u.actor_id = o.actor_id and u.ingress = 'agent_output'
                           and u.idempotency_key = 'process_output_' || o.id::text));
$$;
revoke all on function private.space_catalog_variant_run_orphaned(private.space_catalog_variants)
  from public, anon, authenticated, service_role;

do $seam$
declare
  d text := pg_catalog.pg_get_functiondef(
    'private.sweep_space_catalog_variant_runs(interval,interval,integer)'::regprocedure);
  needle constant text :=
    E'        else private.space_catalog_variant_run_life(v.operation_id) <= clock_timestamp() - p_silence';
begin
  if strpos(d, 'space_catalog_variant_run_orphaned') > 0 then return; end if;
  if (length(d) - length(replace(d, needle, ''))) / length(needle) <> 1 then
    raise exception 'SPACE_VARIANT_SWEEP_SEAM_CHANGED';
  end if;
  d := replace(d, needle,
    E'        -- An orphaned page run (20270118300000): it never left awaiting_agent.\n'
    || E'        when private.space_catalog_variant_run_orphaned(v) then\n'
    || E'          private.space_catalog_variant_run_life(v.operation_id)\n'
    || E'            <= clock_timestamp() - least(p_silence, private.space_variant_orphan_silence())\n'
    || needle);
  execute d;
end
$seam$;

-- The videos of the creations of a canceled attempt that already wait for them. A creation that
-- cannot be taken down (the person lacks the right to process, or it moved on meanwhile) is
-- left: «Cancel» itself must not fail for it.
create or replace function private.cancel_waiting_creation_videos(p_attempt uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  c record;
  v_done integer := 0;
begin
  for c in
    select i.team_id, i.actor_id, i.request_key
    from private.quick_catalog_attempts as a
    join private.quick_catalog_rows as r on r.attempt_id = a.id
    join private.catalog_generation_intents as i
      on i.request_key = 'product-catalog:' || r.child_key and i.team_id = r.team_id and i.actor_id = a.actor_id
    where a.id = p_attempt and i.state = 'interrupted' and i.operation_id is null
      and exists (select 1 from private.space_catalog_variant_sets as s
                   where s.catalog_intent_id = i.id and s.state = 'preparing')
  loop
    begin
      perform public.service_cancel_space_catalog_variants(c.team_id, c.actor_id, c.request_key);
      v_done := v_done + 1;
    exception when others then
      raise warning 'cancel_waiting_creation_videos: %', sqlerrm;
    end;
  end loop;
  return v_done;
end
$$;
revoke all on function private.cancel_waiting_creation_videos(uuid) from public, anon, authenticated, service_role;

do $seam$
declare
  d text := pg_catalog.pg_get_functiondef('public.cancel_quick_catalog_attempt(uuid,uuid,uuid)'::regprocedure);
  needle constant text := E'  return private.quick_catalog_receipt(attempt.id);';
begin
  if strpos(d, 'service_cancel_space_catalog_variants') > 0 then return; end if;
  if (length(d) - length(replace(d, needle, ''))) / length(needle) <> 1 then
    raise exception 'CANCEL_QUICK_CATALOG_SEAM_CHANGED';
  end if;
  d := replace(d, needle,
    E'  -- 20270118300000: a creation already waiting for its videos takes its set down with it, as the\n'
    || E'  -- person''s own Stop does; its computer would make videos for a creation nobody wants.\n'
    || E'  perform private.cancel_waiting_creation_videos(attempt.id);\n'
    || needle);
  execute d;
end
$seam$;

-- Once: the creation 4985f539 (DreamTeam), canceled at 13:43 on 2026-12-18 and left with its set.
-- A refusal here (data changed since) is told, never a failed deploy.
do $once$
declare
  i private.catalog_generation_intents%rowtype;
begin
  select * into i from private.catalog_generation_intents
   where id = '4985f539-b581-4939-b482-eb69332a59a2'
     and state = 'interrupted' and operation_id is null
     and exists (select 1 from private.space_catalog_variant_sets as s
                  where s.catalog_intent_id = private.catalog_generation_intents.id and s.state = 'preparing');
  if i.id is not null then
    perform public.service_cancel_space_catalog_variants(i.team_id, i.actor_id, i.request_key);
  end if;
exception when others then
  raise notice 'one-time cancel of 4985f539 skipped: %', sqlerrm;
end
$once$;

commit;
