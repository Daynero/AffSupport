-- Vady, phase 3: what the edge function `vady` needs to talk to the owner and to the agents.
--
-- * connect       the owner binds his Telegram chat with a one-time code; only the code's sha256
--                 is kept, for 15 minutes.
-- * delivery      what is to be sent now (findings of private.vady_pending_notifications that have
--                 a written line, a queued test, the month's «budget is gone»), claimed for five
--                 minutes so that two ticks never send the same message twice.
-- * owner_action  a button in the bound chat: the status changes as 'owner:tg'.
-- * agent         `npm run vady` check / take / fixed, behind the sha256 of the agent's token. The
--                 actor is always 'agent:…', so only approved → in_progress → fixed is possible.
-- * private.vady_invoke_tick   now wakes the function when there is only something to send.
-- * private.vady_heartbeat_pass the heartbeat wakes it too: a detector that stopped cannot.
-- * private.vady_set_status    «Пізніше» pressed again after its three days ran out postpones
--                 again (the status is the same, so it used to change nothing).
-- The public.service_vady_* functions are the same, reachable by the service key alone.
--
-- Additive. Rollback: ROLLBACK.md.
begin;

alter table public.vady_findings add column notify_claimed_at timestamptz;
alter table private.vady_settings
  add column test_requested_at timestamptz,
  add column test_claimed_at timestamptz,
  add column budget_claimed_at timestamptz;

-- Connect -------------------------------------------------------------------------------------

create function private.vady_connect_begin(p_code_hash text)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare
  expires constant timestamptz := pg_catalog.clock_timestamp() + interval '15 minutes';
begin
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- A new code replaces the one before it.
  update private.vady_settings set connect_code_hash = p_code_hash, connect_expires_at = expires,
      updated_at = pg_catalog.clock_timestamp()
    where id;
  return expires;
end;
$$;

create function private.vady_connect_redeem(p_code_hash text, p_chat_id bigint)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_code_hash is null or p_chat_id is null then return false; end if;
  -- One statement: of two messages with the same code only one finds it.
  update private.vady_settings set tg_chat_id = p_chat_id, connect_code_hash = null,
      connect_expires_at = null, updated_at = pg_catalog.clock_timestamp()
    where id and connect_code_hash = p_code_hash and connect_expires_at > pg_catalog.clock_timestamp();
  if not found then return false; end if;
  insert into private.vady_events (kind) values ('telegram_connected');
  return true;
end;
$$;

-- Delivery ------------------------------------------------------------------------------------

-- What a message about a finding is made of.
create function private.vady_message(p_finding uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'finding_id', finding.id, 'severity', class.severity,
    'owner_line', coalesce(finding.owner_line, class.title_uk), 'status', finding.status,
    'status_at', finding.status_at, 'reopened_count', finding.reopened_count, 'fix_sha', finding.fix_sha)
  from public.vady_findings as finding
  join private.vady_classes as class on class.class = finding.class
  where finding.id = p_finding
$$;

-- Owed a message now: the rules and the quiet hours are the view's. A finding waits for its line
-- (the next tick writes it), unless its class is switched off and no line will ever be written.
create function private.vady_deliverable()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select pending.finding_id
  from private.vady_pending_notifications as pending
  join public.vady_findings as finding on finding.id = pending.finding_id
  join private.vady_classes as class on class.class = finding.class
  where pending.deliver_now
    and (finding.owner_line is not null or not class.enabled)
    and (finding.notify_claimed_at is null
      or finding.notify_claimed_at <= pg_catalog.clock_timestamp() - interval '5 minutes')
$$;

-- Once a month, in the day: the model's budget is gone and reports are templates from here on.
create function private.vady_budget_notice_due()
returns boolean language sql stable security definer set search_path = '' as $$
  select extract(hour from pg_catalog.now() at time zone 'Europe/Kyiv') between 8 and 22
    and exists (select 1 from private.vady_events where kind = 'budget_exhausted'
      and at >= pg_catalog.date_trunc('month', pg_catalog.now() at time zone 'UTC') at time zone 'UTC')
    and not exists (select 1 from private.vady_events where kind = 'budget_notified'
      and at >= pg_catalog.date_trunc('month', pg_catalog.now() at time zone 'UTC') at time zone 'UTC')
    and exists (select 1 from private.vady_settings where budget_claimed_at is null
      or budget_claimed_at <= pg_catalog.clock_timestamp() - interval '5 minutes')
$$;

create function private.vady_delivery_due()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.vady_settings as settings
    where settings.tg_chat_id is not null and (
      (settings.test_requested_at > pg_catalog.clock_timestamp() - interval '15 minutes'
        and (settings.test_claimed_at is null
          or settings.test_claimed_at <= pg_catalog.clock_timestamp() - interval '5 minutes'))
      or exists (select 1 from private.vady_deliverable())
      or private.vady_budget_notice_due()))
$$;

-- Take what is to be sent. With no chat bound nothing is taken.
create function private.vady_claim_delivery(p_limit integer default 10)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  chat bigint;
  test boolean := false;
  budget jsonb;
  items jsonb := '[]'::jsonb;
begin
  select tg_chat_id into chat from private.vady_settings where id;
  if chat is null then
    return pg_catalog.jsonb_build_object('chat_id', null, 'test', false, 'budget', null, 'findings', items);
  end if;

  update private.vady_settings set test_claimed_at = pg_catalog.clock_timestamp()
    where id and test_requested_at > pg_catalog.clock_timestamp() - interval '15 minutes'
      and (test_claimed_at is null or test_claimed_at <= pg_catalog.clock_timestamp() - interval '5 minutes');
  test := found;

  if private.vady_budget_notice_due() then
    update private.vady_settings set budget_claimed_at = pg_catalog.clock_timestamp()
      where id and (budget_claimed_at is null
        or budget_claimed_at <= pg_catalog.clock_timestamp() - interval '5 minutes');
    if found then budget := private.vady_budget(); end if;
  end if;

  with due as (
    select finding.id, pending.reason, pending.severity
    from public.vady_findings as finding
    join private.vady_pending_notifications as pending on pending.finding_id = finding.id
    where finding.id in (select private.vady_deliverable())
      -- Repeated here so that it is checked again on the row once it is locked.
      and (finding.notify_claimed_at is null
        or finding.notify_claimed_at <= pg_catalog.clock_timestamp() - interval '5 minutes')
    order by pending.severity desc, finding.first_seen_at, finding.id
    limit greatest(0, least(coalesce(p_limit, 10), 20))
    for update of finding skip locked
  ), claimed as (
    update public.vady_findings as finding set notify_claimed_at = pg_catalog.clock_timestamp()
    from due where finding.id = due.id
    returning finding.id, due.reason, due.severity, finding.first_seen_at
  )
  select coalesce(pg_catalog.jsonb_agg(
      private.vady_message(claimed.id) || pg_catalog.jsonb_build_object('reason', claimed.reason)
      order by claimed.severity desc, claimed.first_seen_at, claimed.id), '[]'::jsonb)
    into items from claimed;

  return pg_catalog.jsonb_build_object('chat_id', chat, 'test', test, 'budget', budget, 'findings', items);
end;
$$;

-- p_kind: 'finding' | 'test' | 'budget'. p_sent false gives the claim back for the next tick.
create function private.vady_delivery_done(
  p_kind text, p_sent boolean, p_finding uuid default null, p_message_id bigint default null
) returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_kind = 'finding' then
    if p_sent then perform private.vady_mark_notified(p_finding, p_message_id); end if;
    update public.vady_findings set notify_claimed_at = null where id = p_finding;
  elsif p_kind = 'test' then
    update private.vady_settings set test_claimed_at = null,
        test_requested_at = case when p_sent then null else test_requested_at end
      where id;
    if p_sent then insert into private.vady_events (kind) values ('test_sent'); end if;
  elsif p_kind = 'budget' then
    update private.vady_settings set budget_claimed_at = null where id;
    if p_sent then insert into private.vady_events (kind) values ('budget_notified'); end if;
  else
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
end;
$$;

-- The owner's button ---------------------------------------------------------------------------

-- Only the bound chat. p_finding null is the test message's button: nothing changes.
create function private.vady_owner_action(p_chat_id bigint, p_finding uuid, p_to text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  answer jsonb;
begin
  if p_chat_id is null
     or not exists (select 1 from private.vady_settings where tg_chat_id = p_chat_id) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'VADY_CHAT_FOREIGN');
  end if;
  if p_to is null or p_to not in ('approved', 'later', 'ignored') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if p_finding is null then
    return pg_catalog.jsonb_build_object('ok', true, 'status', p_to, 'status_at', pg_catalog.clock_timestamp());
  end if;
  answer := private.vady_set_status(p_finding, p_to, 'owner:tg');
  if not (answer ->> 'ok')::boolean then return answer; end if;
  return pg_catalog.jsonb_build_object('ok', true) || private.vady_message(p_finding);
end;
$$;

-- The agent's door -----------------------------------------------------------------------------

create function private.vady_agent(
  p_token_sha256 text, p_action text, p_finding uuid, p_actor text,
  p_sha text default null, p_note text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  f public.vady_findings%rowtype;
begin
  -- No hash in the settings matches nothing: every call is refused.
  if p_token_sha256 is null
     or not exists (select 1 from private.vady_settings where agent_token_sha256 = p_token_sha256) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'VADY_AGENT_UNAUTHORIZED');
  end if;
  -- This door is for agents: it can never speak as the owner.
  if p_actor is null or p_actor not like 'agent:%'
     or p_action is null or p_action not in ('check', 'take', 'fixed') or p_finding is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if p_action = 'take' then
    return private.vady_set_status(p_finding, 'in_progress', p_actor);
  elsif p_action = 'fixed' then
    return private.vady_set_status(p_finding, 'fixed', p_actor, p_sha, p_note);
  end if;
  select * into f from public.vady_findings where id = p_finding;
  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'VADY_FINDING_NOT_FOUND');
  end if;
  return pg_catalog.jsonb_build_object('ok', true, 'status', f.status, 'status_by', f.status_by,
    'status_at', f.status_at, 'fix_sha', f.fix_sha, 'class', f.class, 'owner_line', f.owner_line,
    'open_subjects', f.open_subjects);
end;
$$;

-- Waking --------------------------------------------------------------------------------------

create or replace function private.vady_invoke_tick()
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  endpoint text;
  worker_secret text;
  request_id bigint;
begin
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

-- The pass wakes the function while the detector runs; when it does not, the heartbeat must.
create function private.vady_heartbeat_pass()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  answer jsonb;
begin
  answer := private.vady_heartbeat();
  if coalesce((answer ->> 'stale')::boolean, false) or coalesce((answer ->> 'runs_failing')::boolean, false) then
    perform private.vady_invoke_tick();
  end if;
  return answer;
end;
$$;

-- «Пізніше» again -------------------------------------------------------------------------------

-- As 20261231920000, except: 'later' asked of a finding whose postponement has run out
-- postpones it again.
create or replace function private.vady_set_status(
  p_finding uuid, p_to text, p_actor text, p_sha text default null, p_note text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  f public.vady_findings%rowtype;
  by_owner boolean;
  at_now constant timestamptz := pg_catalog.clock_timestamp();
begin
  if p_finding is null
     or p_to is null or p_to not in ('new', 'approved', 'later', 'in_progress', 'fixed', 'ignored')
     or p_actor is null
     or p_actor !~ '^(owner:tg|owner:admin|detector|agent:[A-Za-z0-9][A-Za-z0-9._-]{0,63})$'
     or (p_sha is not null and p_sha !~ '^[0-9a-f]{7,40}$')
     or pg_catalog.length(p_note) > 500 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select * into f from public.vady_findings where id = p_finding for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'VADY_FINDING_NOT_FOUND');
  end if;

  if p_actor like 'agent:%' then
    if p_to not in ('in_progress', 'fixed') then
      return jsonb_build_object('ok', false, 'code', 'VADY_TRANSITION_FORBIDDEN', 'status', f.status);
    end if;
    -- The same agent asking again (a lost reply) is answered as done.
    if f.status = p_to and f.status_by = p_actor then
      return jsonb_build_object('ok', true, 'changed', false, 'status', f.status);
    end if;
    if (p_to = 'in_progress' and f.status <> 'approved') or (p_to = 'fixed' and f.status <> 'in_progress') then
      return jsonb_build_object('ok', false, 'code', 'VADY_STATUS_CHANGED', 'status', f.status,
        'status_by', f.status_by, 'status_at', f.status_at);
    end if;
    if p_to = 'fixed' and p_sha is null then
      return jsonb_build_object('ok', false, 'code', 'VADY_SHA_REQUIRED', 'status', f.status);
    end if;
  elsif f.status = p_to and not (p_to = 'later' and coalesce(f.later_until <= at_now, false)) then
    return jsonb_build_object('ok', true, 'changed', false, 'status', f.status);
  end if;

  by_owner := p_actor like 'owner:%';
  update public.vady_findings set
      status = p_to, status_by = p_actor, status_at = at_now,
      later_until = case when p_to = 'later' then at_now + interval '3 days' end,
      fixed_at = case when p_to = 'fixed' then at_now else fixed_at end,
      fix_sha = case when p_to = 'fixed' then p_sha else fix_sha end,
      fix_note = case when p_to = 'fixed' then p_note else fix_note end,
      -- The owner acting on a finding has seen it at the size it has now: growth is counted
      -- from here, and it is not announced to him as new.
      notified_at = case when by_owner then coalesce(notified_at, at_now) else notified_at end,
      notified_subjects = case when by_owner then open_subjects else notified_subjects end
    where id = f.id;
  insert into private.vady_events (at, finding_id, kind, detail)
    values (at_now, f.id, 'status', jsonb_build_object(
      'from', f.status, 'to', p_to, 'actor', p_actor, 'sha', p_sha, 'note', p_note));
  return jsonb_build_object('ok', true, 'changed', true, 'status', p_to, 'from', f.status);
end;
$$;

-- Service-key doors ----------------------------------------------------------------------------

create function public.service_vady_connect_begin(p_code_hash text)
returns timestamptz language sql security definer set search_path = '' as $$
  select private.vady_connect_begin(p_code_hash)
$$;
create function public.service_vady_connect_redeem(p_code_hash text, p_chat_id bigint)
returns boolean language sql security definer set search_path = '' as $$
  select private.vady_connect_redeem(p_code_hash, p_chat_id)
$$;
create function public.service_vady_claim_delivery(p_limit integer default 10)
returns jsonb language sql security definer set search_path = '' as $$
  select private.vady_claim_delivery(p_limit)
$$;
create function public.service_vady_delivery_done(
  p_kind text, p_sent boolean, p_finding uuid default null, p_message_id bigint default null
) returns void language sql security definer set search_path = '' as $$
  select private.vady_delivery_done(p_kind, p_sent, p_finding, p_message_id)
$$;
create function public.service_vady_owner_action(p_chat_id bigint, p_finding uuid, p_to text)
returns jsonb language sql security definer set search_path = '' as $$
  select private.vady_owner_action(p_chat_id, p_finding, p_to)
$$;
create function public.service_vady_agent(
  p_token_sha256 text, p_action text, p_finding uuid, p_actor text,
  p_sha text default null, p_note text default null
) returns jsonb language sql security definer set search_path = '' as $$
  select private.vady_agent(p_token_sha256, p_action, p_finding, p_actor, p_sha, p_note)
$$;

revoke all on function
  private.vady_connect_begin(text), private.vady_connect_redeem(text, bigint), private.vady_message(uuid),
  private.vady_deliverable(), private.vady_budget_notice_due(), private.vady_delivery_due(),
  private.vady_claim_delivery(integer), private.vady_delivery_done(text, boolean, uuid, bigint),
  private.vady_owner_action(bigint, uuid, text), private.vady_agent(text, text, uuid, text, text, text),
  private.vady_heartbeat_pass()
  from public, anon, authenticated, service_role;
revoke all on function
  public.service_vady_connect_begin(text), public.service_vady_connect_redeem(text, bigint),
  public.service_vady_claim_delivery(integer), public.service_vady_delivery_done(text, boolean, uuid, bigint),
  public.service_vady_owner_action(bigint, uuid, text),
  public.service_vady_agent(text, text, uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function
  public.service_vady_connect_begin(text), public.service_vady_connect_redeem(text, bigint),
  public.service_vady_claim_delivery(integer), public.service_vady_delivery_done(text, boolean, uuid, bigint),
  public.service_vady_owner_action(bigint, uuid, text),
  public.service_vady_agent(text, text, uuid, text, text, text)
  to service_role;

-- Same job, same schedule, same timeout.
do $cron$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if exists (select 1 from cron.job where jobname = 'soty-vady-heartbeat') then
      perform cron.unschedule('soty-vady-heartbeat');
    end if;
    perform cron.schedule('soty-vady-heartbeat', '*/15 * * * *',
      $job$set statement_timeout = '15s'; select private.vady_heartbeat_pass()$job$);
  end if;
end $cron$;

commit;
