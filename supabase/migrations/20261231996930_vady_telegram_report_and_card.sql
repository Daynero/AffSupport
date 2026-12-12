-- Vady: the report in Telegram, and a card that follows the work.
--
-- * public.service_vady_report   what the «Звіт» button sends: the finding's facts and the stored
--                                report, for the bound chat only. No email: space names and counts.
-- * tg_card_status               the status the finding's Telegram message shows. A status moved by
--                                the admin page or the agent leaves the card stale; the edge function
--                                edits it (at once for the agent, at the next tick for the rest) and
--                                writes the status it showed here.
-- * public.service_vady_card / _cards_stale / _card_done   the three calls that sync needs.
-- * private.vady_delivery_due    a stale card also wakes the function.
-- * public.admin_vady_set_status wakes the function after a change, as «send test» does.
--
-- Additive. Rollback: ROLLBACK.md.
begin;

alter table public.vady_findings add column tg_card_status text;
-- A card sent before this migration shows the status the finding has now, as far as is known.
update public.vady_findings set tg_card_status = status where tg_message_id is not null;

-- What a report is made of. Subjects are the open ones; a space is named by the space's own name.
create function private.vady_report_data(p_finding uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'finding_id', finding.id, 'class', finding.class, 'title', class.title_uk,
    'severity', class.severity, 'status', finding.status, 'status_at', finding.status_at,
    'owner_line', finding.owner_line, 'open_subjects', finding.open_subjects,
    'teams', finding.teams, 'peak_subjects', finding.peak_subjects,
    'first_seen_at', finding.first_seen_at, 'last_seen_at', finding.last_seen_at,
    'cleared_at', finding.cleared_at, 'reopened_count', finding.reopened_count,
    'fix_sha', finding.fix_sha, 'report_model', finding.report_model,
    'report_at', finding.report_at, 'report_json', finding.report_json,
    'catalogs', (
      select pg_catalog.count(*) from public.vady_finding_subjects as s
      where s.finding_id = finding.id and s.cleared_at is null and s.subject_key like 'catalog:%'),
    'spaces', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('name', named.name, 'count', named.n)
          order by named.n desc, named.name), '[]'::jsonb)
      from (
        select team.name, pg_catalog.count(*) as n
        from public.vady_finding_subjects as s
        join public.teams as team on team.id = s.team_id
        where s.finding_id = finding.id and s.cleared_at is null
        group by team.id, team.name
        order by pg_catalog.count(*) desc, team.name
        limit 12) as named),
    'spaces_total', (
      select pg_catalog.count(distinct s.team_id) from public.vady_finding_subjects as s
      where s.finding_id = finding.id and s.cleared_at is null and s.team_id is not null))
  from public.vady_findings as finding
  join private.vady_classes as class on class.class = finding.class
  where finding.id = p_finding
$$;

-- Only the bound chat. A read: nothing changes.
create function private.vady_report(p_chat_id bigint, p_finding uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  data jsonb;
begin
  if p_chat_id is null
     or not exists (select 1 from private.vady_settings where tg_chat_id = p_chat_id) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'VADY_CHAT_FOREIGN');
  end if;
  data := private.vady_report_data(p_finding);
  if data is null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'VADY_FINDING_NOT_FOUND');
  end if;
  return pg_catalog.jsonb_build_object('ok', true) || data;
end;
$$;

-- The card of one finding: its message, the chat and what the card shows now.
create function private.vady_card(p_finding uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  chat bigint;
  f public.vady_findings%rowtype;
begin
  select tg_chat_id into chat from private.vady_settings where id;
  select * into f from public.vady_findings where id = p_finding;
  if chat is null or not found or f.tg_message_id is null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'VADY_NO_CARD');
  end if;
  return pg_catalog.jsonb_build_object('ok', true, 'chat_id', chat, 'message_id', f.tg_message_id,
    'card_status', f.tg_card_status) || private.vady_message(p_finding);
end;
$$;

-- Cards that show another status than the finding has. A card two days old is let go: a message
-- that cannot be edited must not be tried for ever.
create function private.vady_cards_stale(p_limit integer default 10)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  chat bigint;
begin
  select tg_chat_id into chat from private.vady_settings where id;
  if chat is null then
    return pg_catalog.jsonb_build_object('chat_id', null, 'cards', '[]'::jsonb);
  end if;
  return pg_catalog.jsonb_build_object('chat_id', chat, 'cards', (
    select coalesce(pg_catalog.jsonb_agg(card.item order by card.at desc), '[]'::jsonb)
    from (
      select private.vady_message(finding.id) || pg_catalog.jsonb_build_object(
          'message_id', finding.tg_message_id, 'card_status', finding.tg_card_status) as item,
        finding.status_at as at
      from public.vady_findings as finding
      where finding.tg_message_id is not null
        and finding.tg_card_status is distinct from finding.status
        and coalesce(finding.status_at, finding.first_seen_at) > pg_catalog.clock_timestamp() - interval '2 days'
      order by finding.status_at desc nulls last
      limit greatest(0, least(coalesce(p_limit, 10), 20))) as card));
end;
$$;

create function private.vady_card_done(p_finding uuid, p_status text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_status is null or p_status not in ('new', 'approved', 'later', 'in_progress', 'fixed', 'ignored') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  update public.vady_findings set tg_card_status = p_status where id = p_finding;
end;
$$;

create function public.service_vady_report(p_chat_id bigint, p_finding uuid)
returns jsonb language sql security definer set search_path = '' as $$
  select private.vady_report(p_chat_id, p_finding)
$$;
create function public.service_vady_card(p_finding uuid)
returns jsonb language sql security definer set search_path = '' as $$
  select private.vady_card(p_finding)
$$;
create function public.service_vady_cards_stale(p_limit integer default 10)
returns jsonb language sql security definer set search_path = '' as $$
  select private.vady_cards_stale(p_limit)
$$;
create function public.service_vady_card_done(p_finding uuid, p_status text)
returns void language sql security definer set search_path = '' as $$
  select private.vady_card_done(p_finding, p_status)
$$;

-- As 20261231929400, plus a stale card.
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
      or private.vady_digest_due(pg_catalog.clock_timestamp())
      or exists (
        select 1 from public.vady_findings as finding
        where finding.tg_message_id is not null
          and finding.tg_card_status is distinct from finding.status
          and coalesce(finding.status_at, finding.first_seen_at) > pg_catalog.clock_timestamp() - interval '2 days')))
$$;

-- As 20261231929300, and the function is woken so the card follows at once.
create or replace function public.admin_vady_set_status(p_id uuid, p_status text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  answer jsonb;
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  answer := private.vady_set_status(p_id, p_status, 'owner:admin');
  if coalesce((answer ->> 'changed')::boolean, false) then
    perform private.vady_invoke_tick();
  end if;
  return answer;
end;
$$;

revoke all on function
  private.vady_report_data(uuid), private.vady_report(bigint, uuid), private.vady_card(uuid),
  private.vady_cards_stale(integer), private.vady_card_done(uuid, text)
  from public, anon, authenticated, service_role;
revoke all on function
  public.service_vady_report(bigint, uuid), public.service_vady_card(uuid),
  public.service_vady_cards_stale(integer), public.service_vady_card_done(uuid, text)
  from public, anon, authenticated;
grant execute on function
  public.service_vady_report(bigint, uuid), public.service_vady_card(uuid),
  public.service_vady_cards_stale(integer), public.service_vady_card_done(uuid, text)
  to service_role;

commit;
