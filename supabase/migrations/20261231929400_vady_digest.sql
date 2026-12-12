-- Vady, phase 4a: the daily and weekly summaries, and the quiet closing of what went away.
--
-- * private.vady_close_quiet   a finding still `new` that has been gone for 24 hours is written
--                              down once as 'quiet_closed'. Its status does not change, so a
--                              return is told by the rules that already exist.
-- * private.vady_digests       one row per summary: the day, or the week by its Monday. The key is
--                              what makes a summary go out once, across restarts.
-- * private.vady_digest_slots  which summaries may be sent at a moment: from digest_hour (08:00)
--                              Kyiv until the quiet hours. A slot whose hour passed before the
--                              chat was first connected is not owed.
-- * private.vady_digest_data   the numbers of a summary; null when there is nothing to say. No
--                              model is asked: the edge function words them from a template.
-- * private.vady_invoke_tick   now also closes and opens the slots, and wakes the function while a
--                              summary is unsent, with no new finding at all.
-- The public.service_vady_* functions are the same, reachable by the service key alone.
--
-- Additive. Rollback: ROLLBACK.md.
begin;

-- No json and no reference to a material: outside the attachment-cleanup inventory.
create table private.vady_digests (
  kind text not null,
  period date not null,
  opened_at timestamptz not null,
  claimed_at timestamptz,
  done_at timestamptz,
  outcome text,
  tg_message_id bigint,
  primary key (kind, period),
  constraint vady_digests_kind_check check (kind in ('daily', 'weekly')),
  constraint vady_digests_outcome_check check (outcome in ('sent', 'empty'))
);
alter table private.vady_digests enable row level security;
alter table private.vady_digests force row level security;
revoke all on private.vady_digests from public, anon, authenticated, service_role;

create function private.vady_close_quiet(p_now timestamptz)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  closed integer;
begin
  insert into private.vady_events (at, finding_id, kind, detail)
    select p_now, finding.id, 'quiet_closed',
           pg_catalog.jsonb_build_object('cleared_at', finding.cleared_at)
    from public.vady_findings as finding
    where finding.status = 'new' and finding.cleared_at <= p_now - interval '24 hours'
      and not exists (select 1 from private.vady_events as event
        where event.finding_id = finding.id and event.kind = 'quiet_closed'
          and event.at >= finding.cleared_at);
  get diagnostics closed = row_count;
  return closed;
end;
$$;

create function private.vady_digest_slots(p_now timestamptz)
returns table(kind text, period date) language sql stable security definer set search_path = '' as $$
  with clock as (
    select p_now at time zone 'Europe/Kyiv' as local, settings.digest_hour::integer as hour
    from private.vady_settings as settings
    where settings.id and settings.tg_chat_id is not null
  ), slot as (
    select 'daily' as kind, clock.local::date as period, clock.local, clock.hour from clock
    union all
    select 'weekly', pg_catalog.date_trunc('week', clock.local)::date, clock.local, clock.hour
    from clock
  )
  select slot.kind, slot.period from slot
  where slot.local >= slot.period + pg_catalog.make_interval(hours => slot.hour)
    -- Never in the quiet hours: a summary that could not go out in the day waits for the morning.
    and extract(hour from slot.local) between slot.hour and greatest(slot.hour, 22)
    and (slot.period + pg_catalog.make_interval(hours => slot.hour)) at time zone 'Europe/Kyiv'
      >= coalesce((select pg_catalog.min(event.at) from private.vady_events as event
           where event.kind = 'telegram_connected'), '-infinity'::timestamptz)
$$;

create function private.vady_digest_data(p_kind text, p_period date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  hour integer;
  slot_at timestamptz;
  from_at timestamptz;
  night_from timestamptz;
  open_count integer;
  top jsonb;
  new_count integer;
  healed integer;
  healed_classes jsonb;
  gone integer;
  fixed integer;
  fixed_list jsonb;
  ignored integer;
  week_usd numeric;
  budget jsonb;
begin
  select digest_hour into hour from private.vady_settings where id;
  -- Local arithmetic first, so that a day with a clock change is still a day.
  slot_at := (p_period + pg_catalog.make_interval(hours => hour)) at time zone 'Europe/Kyiv';
  from_at := ((p_period - case p_kind when 'weekly' then 7 else 1 end)
    + pg_catalog.make_interval(hours => hour)) at time zone 'Europe/Kyiv';

  -- Open: still reported and still asking for something.
  select pg_catalog.count(*)::integer into open_count
  from public.vady_findings as finding
  join private.vady_classes as class on class.class = finding.class
  where finding.cleared_at is null and class.enabled
    and finding.status in ('new', 'approved', 'in_progress', 'later');

  if p_kind = 'daily' then
    -- The night is the quiet hours before this morning.
    night_from := ((p_period - 1) + interval '23 hours') at time zone 'Europe/Kyiv';
    select pg_catalog.count(distinct event.finding_id)::integer into new_count
    from private.vady_events as event
    join public.vady_findings as finding on finding.id = event.finding_id
    where event.kind in ('opened', 'regression') and event.at >= night_from and event.at < slot_at
      and finding.status <> 'ignored';

    select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'severity', worst.severity, 'line', worst.line, 'status', worst.status)
        order by worst.place), '[]'::jsonb)
      into top
    from (
      select class.severity, coalesce(finding.owner_line, class.title_uk) as line, finding.status,
             pg_catalog.row_number() over (order by (finding.status = 'later'), class.severity desc,
               finding.open_subjects desc, finding.first_seen_at, finding.id) as place
      from public.vady_findings as finding
      join private.vady_classes as class on class.class = finding.class
      where finding.cleared_at is null and class.enabled
        and finding.status in ('new', 'approved', 'in_progress', 'later')
      order by place
      limit 5
    ) as worst;

    -- Mended by itself: a subject gone in the last day that a healer had acted on.
    with mended as (
      select finding.class
      from public.vady_finding_subjects as subject
      join public.vady_findings as finding on finding.id = subject.finding_id
      where subject.cleared_at >= from_at and subject.cleared_at < slot_at
        and exists (select 1 from private.vady_events as event
          where event.finding_id = subject.finding_id and event.kind = 'heal'
            and event.detail ->> 'subject_key' = subject.subject_key
            and event.detail ->> 'acted' = 'true'
            and event.at <= subject.cleared_at
            and event.at >= subject.cleared_at - interval '24 hours')
    ), by_class as (
      select class.title_uk, pg_catalog.count(*)::integer as subjects
      from mended join private.vady_classes as class on class.class = mended.class
      group by class.class, class.title_uk
    )
    select coalesce(pg_catalog.sum(subjects), 0)::integer,
           coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'title', title_uk, 'count', subjects) order by subjects desc, title_uk), '[]'::jsonb)
      into healed, healed_classes
    from by_class;

    select pg_catalog.count(distinct event.finding_id)::integer into gone
    from private.vady_events as event
    join public.vady_findings as finding on finding.id = event.finding_id
    where event.kind = 'cleared' and event.at >= from_at and event.at < slot_at
      and finding.cleared_at is not null and finding.status <> 'ignored';

    if open_count = 0 and new_count = 0 and healed = 0 and gone = 0 then return null; end if;
    return pg_catalog.jsonb_build_object('new', new_count, 'open', open_count, 'top', top,
      'healed', healed, 'healed_classes', healed_classes, 'gone', gone);
  end if;

  select pg_catalog.count(distinct event.finding_id)::integer into new_count
  from private.vady_events as event
  where event.kind in ('opened', 'regression') and event.finding_id is not null
    and event.at >= from_at and event.at < slot_at;

  select pg_catalog.count(*)::integer,
         coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'line', coalesce(finding.owner_line, class.title_uk), 'sha', finding.fix_sha)
           order by finding.fixed_at, finding.id), '[]'::jsonb)
    into fixed, fixed_list
  from public.vady_findings as finding
  join private.vady_classes as class on class.class = finding.class
  where finding.status = 'fixed' and finding.fixed_at >= from_at and finding.fixed_at < slot_at;

  select pg_catalog.count(*)::integer into ignored from public.vady_findings as finding
  where finding.status = 'ignored' and finding.status_at >= from_at and finding.status_at < slot_at;

  select pg_catalog.count(distinct event.finding_id)::integer into gone
  from private.vady_events as event
  where event.kind = 'quiet_closed' and event.at >= from_at and event.at < slot_at;

  select coalesce(pg_catalog.sum(event.cost_usd), 0) into week_usd from private.vady_events as event
  where event.kind = 'report_attempt' and event.at >= from_at and event.at < slot_at;
  budget := private.vady_budget();

  -- Never null: an empty week is said too, so that the owner knows Vady is alive.
  return pg_catalog.jsonb_build_object('new', new_count, 'fixed', fixed, 'fixed_list', fixed_list,
    'ignored', ignored, 'gone', gone, 'open', open_count, 'week_usd', week_usd,
    'month_usd', budget -> 'spent_usd', 'cap_usd', budget -> 'cap_usd');
end;
$$;

-- Opens the slots that are due; one with nothing to say is closed at once, so that a finding of
-- the afternoon does not turn into a late «morning» summary.
create function private.vady_digest_settle(p_now timestamptz)
returns void language plpgsql security definer set search_path = '' as $$
declare
  slot record;
  empty boolean;
begin
  for slot in select * from private.vady_digest_slots(p_now) loop
    continue when exists (select 1 from private.vady_digests
      where kind = slot.kind and period = slot.period);
    empty := private.vady_digest_data(slot.kind, slot.period) is null;
    insert into private.vady_digests (kind, period, opened_at, done_at, outcome)
      values (slot.kind, slot.period, p_now, case when empty then p_now end,
        case when empty then 'empty' end)
      on conflict (kind, period) do nothing;
  end loop;
end;
$$;

create function private.vady_digest_due(p_now timestamptz)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.vady_digest_slots(p_now) as slot
    join private.vady_digests as digest on digest.kind = slot.kind and digest.period = slot.period
    where digest.done_at is null
      and (digest.claimed_at is null or digest.claimed_at <= p_now - interval '5 minutes'))
$$;

-- Take the summaries to be sent, the week's before the day's.
create function private.vady_claim_digests(p_now timestamptz default pg_catalog.clock_timestamp())
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  chat bigint;
  taken record;
  data jsonb;
  items jsonb := '[]'::jsonb;
begin
  select tg_chat_id into chat from private.vady_settings where id;
  if chat is null then
    return pg_catalog.jsonb_build_object('chat_id', null, 'digests', items);
  end if;
  perform private.vady_close_quiet(p_now);
  perform private.vady_digest_settle(p_now);
  for taken in
    with claimed as (
      update private.vady_digests as digest set claimed_at = p_now
      from private.vady_digest_slots(p_now) as slot
      where digest.kind = slot.kind and digest.period = slot.period and digest.done_at is null
        and (digest.claimed_at is null or digest.claimed_at <= p_now - interval '5 minutes')
      returning digest.kind, digest.period
    )
    select kind, period from claimed order by kind desc
  loop
    data := private.vady_digest_data(taken.kind, taken.period);
    if data is null then
      update private.vady_digests set claimed_at = null, done_at = p_now, outcome = 'empty'
        where kind = taken.kind and period = taken.period;
    else
      items := items || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'kind', taken.kind, 'period', taken.period, 'data', data));
    end if;
  end loop;
  return pg_catalog.jsonb_build_object('chat_id', chat, 'digests', items);
end;
$$;

-- p_sent false gives the claim back for the next tick.
create function private.vady_digest_done(
  p_kind text, p_period date, p_sent boolean, p_message_id bigint default null
) returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_kind is null or p_kind not in ('daily', 'weekly') or p_period is null or p_sent is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  update private.vady_digests set claimed_at = null,
      done_at = case when p_sent then pg_catalog.clock_timestamp() end,
      outcome = case when p_sent then 'sent' end,
      tg_message_id = p_message_id
    where kind = p_kind and period = p_period and done_at is null;
  if found and p_sent then
    insert into private.vady_events (kind, detail)
      values ('digest_sent', pg_catalog.jsonb_build_object('kind', p_kind, 'period', p_period));
  end if;
end;
$$;

-- Waking --------------------------------------------------------------------------------------

-- As 20261231929200, plus the unsent summary.
create or replace function private.vady_delivery_due()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.vady_settings as settings
    where settings.tg_chat_id is not null and (
      (settings.test_requested_at > pg_catalog.clock_timestamp() - interval '15 minutes'
        and (settings.test_claimed_at is null
          or settings.test_claimed_at <= pg_catalog.clock_timestamp() - interval '5 minutes'))
      or exists (select 1 from private.vady_deliverable())
      or private.vady_budget_notice_due()
      or private.vady_digest_due(pg_catalog.clock_timestamp())))
$$;

-- As 20261231929200, but first the closing and the slots: every pass comes through here.
create or replace function private.vady_invoke_tick()
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  endpoint text;
  worker_secret text;
  request_id bigint;
begin
  begin
    perform private.vady_close_quiet(pg_catalog.clock_timestamp());
    perform private.vady_digest_settle(pg_catalog.clock_timestamp());
  exception when others then
    -- A summary that cannot be made does not keep the findings from being sent.
    raise warning 'vady digest: %', sqlstate;
  end;
  if not exists (select 1 from private.vady_tick_candidates(1)) and not private.vady_delivery_due() then
    return null;
  end if;
  select private.vady_endpoint(secret.decrypted_secret) into endpoint
    from vault.decrypted_secrets as secret where secret.name = 'wishly_catalog_sync_url'
    order by secret.created_at desc limit 1;
  select secret.decrypted_secret into worker_secret
    from vault.decrypted_secrets as secret where secret.name = 'wishly_catalog_sync_secret'
    order by secret.created_at desc limit 1;
  if endpoint is null or worker_secret is null or char_length(worker_secret) < 32 then return null; end if;
  select net.http_post(
    url := endpoint,
    headers := pg_catalog.jsonb_build_object('content-type', 'application/json',
      'x-catalog-sync-secret', worker_secret),
    body := '{"scheduled":true}'::jsonb, timeout_milliseconds := 150000
  ) into request_id;
  return request_id;
exception when others then
  -- The detector's pass is not undone by a wake that did not go out.
  return null;
end;
$$;

-- The read-only CLI sees the two new kinds of the journal; neither carries a chat.
create or replace view public.analytics_vady_events with (security_invoker = false) as
select event.id, event.at, event.finding_id, event.kind, event.detail
from private.vady_events as event
where event.kind in ('installed', 'opened', 'cleared', 'regression', 'status', 'heal', 'notified',
  'quiet_closed', 'digest_sent');

-- Service-key doors ----------------------------------------------------------------------------

create function public.service_vady_claim_digests()
returns jsonb language sql security definer set search_path = '' as $$
  select private.vady_claim_digests()
$$;
create function public.service_vady_digest_done(
  p_kind text, p_period date, p_sent boolean, p_message_id bigint default null
) returns void language sql security definer set search_path = '' as $$
  select private.vady_digest_done(p_kind, p_period, p_sent, p_message_id)
$$;

revoke all on function
  private.vady_close_quiet(timestamptz), private.vady_digest_slots(timestamptz),
  private.vady_digest_data(text, date), private.vady_digest_settle(timestamptz),
  private.vady_digest_due(timestamptz), private.vady_claim_digests(timestamptz),
  private.vady_digest_done(text, date, boolean, bigint)
  from public, anon, authenticated, service_role;
revoke all on function
  public.service_vady_claim_digests(),
  public.service_vady_digest_done(text, date, boolean, bigint)
  from public, anon, authenticated;
grant execute on function
  public.service_vady_claim_digests(),
  public.service_vady_digest_done(text, date, boolean, bigint)
  to service_role;

commit;
