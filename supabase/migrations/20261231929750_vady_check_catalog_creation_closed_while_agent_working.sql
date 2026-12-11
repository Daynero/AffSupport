-- Vady: a creation closed for a silent computer while the computer was working
-- (catalog.creation_closed_while_agent_working).
--
-- The catalog lane closes a creation with AGENT_REQUIRED when nothing has come from the computer
-- that makes its videos for thirty minutes (20261231939600; the hour/day rule of 20261231939000
-- for a standalone one). A run handed over by an open page has no heartbeat while it renders, so a
-- working computer can be taken for a silent one. Two signs, within two hours of the closure:
--
--   * a variation set of the creation became `ready`;
--   * the person's journal has a record of work on it: a pipeline stage of one of its runs, or a
--     variant processing, registered or ready. A cancellation being read back is not work.
--
-- Not later than two hours, and not after «Повторити» (reopened_at): a computer that woke the next
-- day, or was asked again, was not «working while closed». A closure is looked at for seven days.
-- The closures table comes with 20261231935000: without it the class says nothing.
-- Read-only, no healer. Rollback: ROLLBACK.md.
begin;

create function private.vady_check_catalog_creation_closed_while_agent_working()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  if pg_catalog.to_regclass('private.creation_closures') is null then return; end if;
  return query
  with closed as (
    select c.intent_id, c.team_id, c.origin, c.closed_at, i.actor_id,
           least(c.closed_at + interval '2 hours',
                 coalesce((pg_catalog.to_jsonb(c) ->> 'reopened_at')::timestamptz, 'infinity')) as until
    from private.creation_closures as c
    join private.catalog_generation_intents as i on i.id = c.intent_id
    where c.reason = 'no_computer' and c.code = 'AGENT_REQUIRED'
      and c.closed_at > pg_catalog.clock_timestamp() - interval '7 days'
  ), seen as (
    select cl.intent_id, cl.team_id, cl.origin, cl.closed_at,
           exists (
             select 1 from private.space_catalog_variant_sets as s
             where s.catalog_intent_id = cl.intent_id and s.state = 'ready'
               and s.updated_at > cl.closed_at and s.updated_at <= cl.until) as set_ready,
           work.first_at, work.codes
    from closed as cl
    cross join lateral (
      -- The names the agent journals this creation's work under: its sets, their runs and requests.
      select array(
        select s.id::text from private.space_catalog_variant_sets as s
         where s.catalog_intent_id = cl.intent_id
        union
        select u.name
          from private.space_catalog_variant_sets as s
          join private.space_catalog_variants as v on v.set_id = s.id
          cross join lateral (values (v.operation_id::text), (v.request_id::text)) as u(name)
         where s.catalog_intent_id = cl.intent_id and u.name is not null) as names
    ) as ids
    cross join lateral (
      select min(r.recorded_at) as first_at,
             pg_catalog.to_jsonb(pg_catalog.array_agg(distinct r.code)) as codes
      from public.agent_journal_records as r
      where r.user_id = cl.actor_id
        and r.recorded_at > cl.closed_at and r.recorded_at <= cl.until
        and r.category in ('stitcher', 'team')
        and (r.code in ('pipeline_stage_started', 'pipeline_stage_completed')
             or (r.code = 'catalog_variant_stage'
                 and r.props ->> 'stage' in ('processing', 'registered', 'ready')))
        and (r.props ->> 'runId' = any (ids.names)
             or r.props ->> 'operationId' = any (ids.names)
             or r.props ->> 'childOperationId' = any (ids.names)
             or r.props ->> 'requestId' = any (ids.names))
    ) as work
  )
  select s.origin,
         'creation:' || s.intent_id::text,
         s.team_id,
         pg_catalog.jsonb_build_object(
           'closed_at', s.closed_at,
           'set_ready', s.set_ready,
           'first_work_at', s.first_at,
           'work_codes', s.codes),
         s.closed_at
  from seen as s
  where s.set_ready or s.first_at is not null;
end;
$$;

revoke all on function private.vady_check_catalog_creation_closed_while_agent_working()
  from public, anon, authenticated, service_role;

insert into private.vady_classes (class, area, title_uk, check_fn, severity) values
  ('catalog.creation_closed_while_agent_working', 'catalogs',
   'Створення закрили «без комп''ютера», а комп''ютер працював',
   'vady_check_catalog_creation_closed_while_agent_working', 2);

commit;
