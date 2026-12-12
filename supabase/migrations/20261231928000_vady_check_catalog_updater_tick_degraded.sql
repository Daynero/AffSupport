-- Vady: the catalog updater's tick answers 200 and still skips work (from Cho, catalog-flow 2.7б).
--
-- The per-minute tick of the edge function catalog-updater used to fail as a whole (5xx) when one
-- step before the rounds failed, and then no space's rounds opened. Since fix/catalog-updater-tick-
-- hardening a failed step is logged («[catalog-updater] step pending») and skipped, and the tick
-- answers 200 with `{"ok":true,"value":{…,"drive":"available"|<code>,"degradedSteps":[<step>…]}}`.
-- That keeps the rounds going, and makes a step that fails every minute invisible: the database
-- health of the analytics CLI sees only the HTTP status. The tick is called through pg_net
-- (private.invoke_catalog_updater_worker), so its answers are in net._http_response.
--
-- Two classes read the answers of the last 30 minutes whose body has value.degradedSteps (an
-- answer of the code before that branch has no such key and is never counted; a body that is not
-- JSON or was cut short is skipped, never an error):
--   catalog.updater_tick_degraded   (2)  the last six answers in a row skipped steps
--                                        → cause 'steps:<names, sorted>';
--                                        or every answer of the last 15 minutes (two or more) had
--                                        Drive unavailable → cause 'drive:<code>'
--   catalog.updater_tick_drive_down (3)  every answer of the last 30 minutes had Drive unavailable,
--                                        the first of them at least 25 minutes old → 'drive:<code>'
-- A severity belongs to a class, so «3 when Drive is away 30 minutes» is the second class; past
-- 30 minutes the Drive cause leaves the first class and is the second one's.
-- Subject 'tick:catalog-updater'. Evidence: the last three answers' steps, Drive and status — not
-- their times, which move every minute (the first bad answer is the subject's `since`).
-- net._http_response is read by time only (pg_net keeps hours of it); where pg_net is absent the
-- checks return nothing. No index, no healer. Rollback: ROLLBACK.md.
begin;

create function private.vady_catalog_updater_ticks(p_within interval)
returns table(created timestamptz, status_code integer, steps jsonb, drive text)
language plpgsql stable security definer set search_path = '' as $$
declare
  r record;
  body jsonb;
begin
  if pg_catalog.to_regclass('net._http_response') is null then
    return;
  end if;
  for r in execute
    'select h.created, h.status_code, h.content from net._http_response as h
     where h.created > pg_catalog.clock_timestamp() - $1
       and h.content like ''%"degradedSteps"%''
     order by h.created desc limit 500'
    using p_within
  loop
    begin
      body := r.content::jsonb;
    exception when others then
      continue;
    end;
    if coalesce(pg_catalog.jsonb_typeof(body -> 'value'), '') <> 'object'
       or coalesce(pg_catalog.jsonb_typeof(body -> 'value' -> 'degradedSteps'), '') <> 'array' then
      continue;
    end if;
    created := r.created;
    status_code := r.status_code;
    steps := body -> 'value' -> 'degradedSteps';
    drive := case when pg_catalog.jsonb_typeof(body -> 'value' -> 'drive') = 'string'
                  then body -> 'value' ->> 'drive' end;
    return next;
  end loop;
end;
$$;

create function private.vady_catalog_updater_tick_state()
returns table(steps_cause text, steps_since timestamptz, drive_code text, drive_since timestamptz,
  drive_for_30 boolean, evidence jsonb)
language sql stable security definer set search_path = '' as $$
  with t as (
    select x.*, row_number() over (order by x.created desc) as n
    from private.vady_catalog_updater_ticks(interval '30 minutes') as x
  ), last6 as (
    select * from t where t.n <= 6
  ), steps as (
    select count(*) as answers,
           coalesce(bool_and(pg_catalog.jsonb_array_length(l.steps) > 0), false) as all_degraded,
           min(l.created) as since,
           (select pg_catalog.string_agg(distinct private.vady_key(name), ':' order by private.vady_key(name))
            from last6 as l2 cross join pg_catalog.jsonb_array_elements_text(l2.steps) as name) as names
    from last6 as l
  ), drive15 as (
    select count(*) as answers,
           coalesce(bool_and(t.drive is not null and t.drive <> 'available'), false) as all_down,
           min(t.created) as since
    from t where t.created > pg_catalog.clock_timestamp() - interval '15 minutes'
  ), drive30 as (
    select count(*) as answers,
           coalesce(bool_and(t.drive is not null and t.drive <> 'available'), false) as all_down,
           min(t.created) as since
    from t
  )
  select case when steps.answers = 6 and steps.all_degraded
              then pg_catalog.left('steps:' || coalesce(steps.names, 'none'), 80) end,
         steps.since,
         case when drive15.answers >= 2 and drive15.all_down
              then private.vady_key((select t.drive from t where t.n = 1)) end,
         case when drive30.answers >= 2 and drive30.all_down
                and drive30.since < pg_catalog.clock_timestamp() - interval '25 minutes'
              then drive30.since else drive15.since end,
         drive30.answers >= 2 and drive30.all_down
           and drive30.since < pg_catalog.clock_timestamp() - interval '25 minutes',
         (select coalesce(jsonb_agg(jsonb_build_object(
                    'degraded_steps', t.steps, 'drive', t.drive, 'status', t.status_code) order by t.n), '[]'::jsonb)
          from t where t.n <= 3)
  from steps cross join drive15 cross join drive30
$$;

create function private.vady_check_catalog_updater_tick_degraded()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  select c.cause, 'tick:catalog-updater', null::uuid, jsonb_build_object('last_answers', s.evidence), c.since
  from private.vady_catalog_updater_tick_state() as s
  cross join lateral (values
    (s.steps_cause, s.steps_since),
    (case when s.drive_code is not null and not s.drive_for_30 then 'drive:' || s.drive_code end, s.drive_since)
  ) as c(cause, since)
  where c.cause is not null
$$;

create function private.vady_check_catalog_updater_tick_drive_down()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  select 'drive:' || s.drive_code, 'tick:catalog-updater', null::uuid,
         jsonb_build_object('last_answers', s.evidence), s.drive_since
  from private.vady_catalog_updater_tick_state() as s
  where s.drive_for_30 and s.drive_code is not null
$$;

revoke all on function private.vady_catalog_updater_ticks(interval), private.vady_catalog_updater_tick_state(),
  private.vady_check_catalog_updater_tick_degraded(), private.vady_check_catalog_updater_tick_drive_down()
  from public, anon, authenticated, service_role;

insert into private.vady_classes (class, area, title_uk, check_fn, severity) values
  ('catalog.updater_tick_degraded', 'catalogs',
   'Оновлювач каталогів щохвилини пропускає кроки', 'vady_check_catalog_updater_tick_degraded', 2),
  ('catalog.updater_tick_drive_down', 'catalogs',
   'Оновлювач каталогів пів години без Drive', 'vady_check_catalog_updater_tick_drive_down', 3);

commit;
