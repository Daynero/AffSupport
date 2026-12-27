-- The Telegram support bot: a person writes to the bot, support answers from a topic of its group,
-- and the bot answers by itself when nobody did.
--
-- * Working hours (10:00-20:00 Kyiv): a question waits five minutes for a person, then the bot
--   answers. Outside them the bot answers at once. All of it is private.support_settings.
-- * One conversation row per Telegram chat. The countdown is on it (question_from, pending_since,
--   due_at), so it outlives a restart; messages sent in a row join the countdown already running.
-- * A person of support taking the conversation (a reply, or the button) ends the countdown, takes
--   the claim from a bot that is writing its answer and drops what the bot has not sent yet.
-- * Everything Telegram is told goes through private.support_outbox. A bot message is checked
--   against the conversation once more under its lock when it is taken for sending. What went to the
--   person with no clear answer from Telegram is never sent again; what goes to the group is.
-- * Nothing works until private.support_settings.enabled is true. It starts false.
--
-- No column is jsonb on purpose: such a table would need the task cleanup fence.
-- Additive. Rollback: ROLLBACK.md.
begin;
set local lock_timeout = '1800ms';

create table private.support_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  ai_enabled boolean not null default true,
  work_from time not null default '10:00',
  work_to time not null default '20:00',
  answer_after_seconds integer not null default 300 check (answer_after_seconds between 0 and 3600),
  -- Outside working hours: how long to wait for the rest of a thought sent in pieces.
  gather_seconds integer not null default 8 check (gather_seconds between 0 and 30),
  -- Working minutes a person may wait before the topic is reminded, and before a conversation that
  -- support took and left goes back to the bot (null: never).
  remind_after_minutes integer not null default 30 check (remind_after_minutes between 1 and 600),
  release_after_minutes integer default 120 check (release_after_minutes between 5 and 6000),
  daily_messages integer not null default 10 check (daily_messages between 1 and 200),
  monthly_cap_usd numeric(8, 2) not null default 10 check (monthly_cap_usd >= 0),
  retention_days integer not null default 30 check (retention_days between 1 and 365),
  payouts_thread_id bigint,
  updated_at timestamptz not null default now(),
  check (work_from < work_to)
);
insert into private.support_settings (id) values (true);

create table private.support_conversations (
  id uuid primary key default gen_random_uuid(),
  chat_id bigint not null unique,
  user_name text not null default '',
  lang text not null default 'uk' check (lang in ('uk', 'en')),
  thread_id bigint unique,
  mode text not null default 'bot' check (mode in ('bot', 'human')),
  taken_by text,
  needs_human text check (needs_human in
    ('money', 'access', 'files', 'asked', 'not_helped', 'unknown', 'media', 'budget', 'failed',
     'limit')),
  opened_at timestamptz not null default now(),
  last_message_at timestamptz not null default now(),
  closed_at timestamptz,
  greeted_at timestamptz,
  limit_told_on date,
  human_called_at timestamptz,
  -- When support was last told that a plain message in the topic does not reach the person.
  hinted_at timestamptz,
  -- When the person was last told that support answers after the opening.
  told_later_at timestamptz,
  -- The first message nobody has answered yet.
  question_from bigint,
  pending_since timestamptz,
  due_at timestamptz,
  tries integer not null default 0,
  claim uuid,
  claimed_until timestamptz,
  claimed_seq bigint,
  -- Somebody waits for a person of support.
  waiting_since timestamptz,
  remind_at timestamptz,
  release_at timestamptz,
  check ((pending_since is null) = (due_at is null))
);
create index support_conversations_due on private.support_conversations (due_at) where due_at is not null;
create index support_conversations_waiting on private.support_conversations (waiting_since)
  where waiting_since is not null;
create index support_conversations_closed on private.support_conversations (closed_at)
  where closed_at is not null;

create table private.support_messages (
  id bigint generated always as identity primary key,
  conversation_id uuid not null references private.support_conversations(id) on delete cascade,
  at timestamptz not null default now(),
  author text not null check (author in ('user', 'bot', 'human')),
  kind text not null default 'text' check (kind in ('text', 'photo', 'media')),
  body text not null default '' check (char_length(body) <= 4096),
  file_id text,
  sensitive text check (sensitive in ('money', 'access', 'files', 'asked')),
  -- Began a countdown: the daily limit counts questions, not the pieces they were sent in.
  asks boolean not null default false
);
create index support_messages_conversation on private.support_messages (conversation_id, id);
create index support_messages_at on private.support_messages (at);

-- Telegram sends an update again until it hears 200.
create table private.support_updates (
  update_id bigint primary key,
  at timestamptz not null default now()
);

create table private.support_outbox (
  id bigint generated always as identity primary key,
  conversation_id uuid not null references private.support_conversations(id) on delete cascade,
  target text not null check (target in ('user', 'group')),
  kind text not null check (kind in ('text', 'copy', 'drop_topic')),
  -- The bot speaking for itself: dropped when a person of support has taken the conversation.
  by_bot boolean not null default false,
  -- An answer, as opposed to «we have your question»: kept in the conversation once sent.
  is_answer boolean not null default false,
  body text not null default '',
  buttons text not null default '' check (buttons in ('', 'answer', 'human', 'helped', 'desk')),
  from_chat_id bigint,
  from_message_id bigint,
  silent boolean not null default false,
  state text not null default 'queued'
    check (state in ('queued', 'sending', 'sent', 'failed', 'unknown', 'dropped')),
  tries integer not null default 0,
  next_at timestamptz not null default now(),
  sending_at timestamptz,
  sent_message_id bigint,
  error text,
  created_at timestamptz not null default now()
);
create index support_outbox_active on private.support_outbox (conversation_id, target, id)
  where state in ('queued', 'sending');

create index support_outbox_done on private.support_outbox (created_at)
  where state not in ('queued', 'sending');

create table private.support_usage (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  conversation_id uuid references private.support_conversations(id) on delete set null,
  model text not null,
  outcome text not null check (outcome in ('completed', 'refused', 'failed')),
  cost_usd numeric(12, 6) not null default 0 check (cost_usd >= 0),
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  cache_read_tokens integer not null default 0
);
create index support_usage_at on private.support_usage (at);
create index support_usage_conversation on private.support_usage (conversation_id);

-- What stays when a conversation is gone: figures without a word of it.
create table private.support_counters (
  day date not null,
  name text not null check (name ~ '^[a-z_]{1,40}$'),
  n integer not null default 0,
  primary key (day, name)
);

alter table private.support_settings enable row level security;
alter table private.support_conversations enable row level security;
alter table private.support_messages enable row level security;
alter table private.support_updates enable row level security;
alter table private.support_outbox enable row level security;
alter table private.support_usage enable row level security;
alter table private.support_counters enable row level security;
revoke all on private.support_settings, private.support_conversations, private.support_messages,
  private.support_updates, private.support_outbox, private.support_usage, private.support_counters
  from public, anon, authenticated, service_role;

-- Time ------------------------------------------------------------------------------------------

create function private.support_working(p_at timestamptz)
returns boolean language sql stable security definer set search_path = '' as $$
  select (p_at at time zone 'Europe/Kyiv')::time >= work_from
     and (p_at at time zone 'Europe/Kyiv')::time < work_to
  from private.support_settings where id
$$;

-- The moment p_minutes of working time have passed since p_at. Zero: now, or the next opening.
create function private.support_work_deadline(p_at timestamptz, p_minutes integer)
returns timestamptz language plpgsql stable security definer set search_path = '' as $$
declare
  s private.support_settings%rowtype;
  at_now timestamptz := p_at;
  remaining interval := pg_catalog.make_interval(mins => p_minutes);
  day date;
  opens timestamptz;
  closes timestamptz;
begin
  if p_minutes is null then return null; end if;
  select * into s from private.support_settings where id;
  loop
    day := (at_now at time zone 'Europe/Kyiv')::date;
    opens := (day + s.work_from) at time zone 'Europe/Kyiv';
    closes := (day + s.work_to) at time zone 'Europe/Kyiv';
    if at_now < opens then at_now := opens; end if;
    if at_now < closes then
      if closes - at_now >= remaining then return at_now + remaining; end if;
      remaining := remaining - (closes - at_now);
    end if;
    at_now := ((day + 1) + s.work_from) at time zone 'Europe/Kyiv';
  end loop;
end;
$$;

-- Null in working hours; outside them, when support opens: «10:00».
create function private.support_opens(p_at timestamptz)
returns text language sql stable security definer set search_path = '' as $$
  select case when not private.support_working(p_at) then pg_catalog.to_char(work_from, 'HH24:MI') end
  from private.support_settings where id
$$;

create function private.support_count(p_name text, p_now timestamptz)
returns void language sql security definer set search_path = '' as $$
  insert into private.support_counters (day, name, n)
    values ((p_now at time zone 'Europe/Kyiv')::date, p_name, 1)
    on conflict (day, name) do update set n = private.support_counters.n + 1
$$;

-- Small steps shared by the doors below. Each is called with the conversation's row locked. ------

create function private.support_say(
  p_conversation uuid, p_target text, p_body text, p_buttons text, p_now timestamptz,
  p_by_bot boolean default false, p_is_answer boolean default false, p_silent boolean default false
) returns void language sql security definer set search_path = '' as $$
  insert into private.support_outbox
      (conversation_id, target, kind, body, buttons, by_bot, is_answer, silent, next_at, created_at)
    values (p_conversation, p_target, 'text', pg_catalog.left(p_body, 4000), p_buttons, p_by_bot,
      p_is_answer, p_silent, p_now, p_now)
$$;

create function private.support_copy(
  p_conversation uuid, p_target text, p_from_chat bigint, p_from_message bigint, p_now timestamptz,
  p_silent boolean default false
) returns void language sql security definer set search_path = '' as $$
  insert into private.support_outbox
      (conversation_id, target, kind, from_chat_id, from_message_id, silent, next_at, created_at)
    values (p_conversation, p_target, 'copy', p_from_chat, p_from_message, p_silent, p_now, p_now)
$$;

-- Somebody now waits for a person of support. At night the reminder is the next opening.
create function private.support_wait(p_conversation uuid, p_now timestamptz)
returns void language sql security definer set search_path = '' as $$
  update private.support_conversations as c set
      waiting_since = p_now,
      remind_at = private.support_work_deadline(p_now,
        case when private.support_working(p_now) then s.remind_after_minutes else 0 end),
      release_at = private.support_work_deadline(p_now, s.release_after_minutes)
    from private.support_settings as s
    where s.id and c.id = p_conversation and c.waiting_since is null
$$;

-- The bot has nothing left to say here: no countdown, no claim, and what it queued is dropped. If an
-- answer is among that, its question is open again: nobody has heard it.
create function private.support_silence_bot(p_conversation uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  unheard boolean;
begin
  with dropped as (
    update private.support_outbox set state = 'dropped'
      where conversation_id = p_conversation and by_bot and state = 'queued' returning is_answer)
  select coalesce(bool_or(is_answer), false) into unheard from dropped;
  update private.support_conversations set pending_since = null, due_at = null, tries = 0,
      claim = null, claimed_until = null, claimed_seq = null,
      question_from = case when unheard then coalesce((
          select min(id) from private.support_messages
            where conversation_id = p_conversation and author = 'user'
              and id > coalesce((select max(id) from private.support_messages
                where conversation_id = p_conversation and author <> 'user'), 0)), question_from)
        else question_from end
    where id = p_conversation;
end;
$$;

-- The bot does not know whose account it is: support must not take the chat for a proof.
create function private.support_reason_uk(p_reason text)
returns text language sql immutable set search_path = '' as $$
  select case p_reason
    when 'money' then 'гроші (акаунт не підтверджено)'
    when 'access' then 'доступ (акаунт не підтверджено)' when 'files' then 'зникли файли'
    when 'asked' then 'просить людину' when 'not_helped' then 'порада не допомогла'
    when 'media' then 'надіслано відео або файл' when 'budget' then 'стелю ШІ вичерпано'
    when 'failed' then 'бот не зміг відповісти' when 'limit' then 'денний ліміт бота вичерпано' else 'бот не знає відповіді' end
$$;

-- A person writes ------------------------------------------------------------------------------

-- Answers: off | repeat | started | flood | thanks | limited | human | joined | counting | soon. p_kind:
-- start | text | thanks | photo | media; «thanks» is a text that asks nothing, so nobody has to answer. The bot's own words come from the function, so that all texts live in
-- one place: p_words is {uk: {greeting, ack, flood, limit, limit_later, wait_later}, en: {…}}; the «later»
-- ones are for outside working hours and have {opens} where the opening goes.
create function private.support_receive(
  p_update_id bigint, p_chat_id bigint, p_message_id bigint, p_name text, p_lang text, p_kind text,
  p_text text, p_file_id text, p_sensitive text, p_words jsonb,
  p_now timestamptz default clock_timestamp()
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  s private.support_settings%rowtype;
  c private.support_conversations%rowtype;
  words jsonb;
  working boolean;
  closed_since timestamptz;
  midnight timestamptz := ((p_now at time zone 'Europe/Kyiv')::date)::timestamp at time zone 'Europe/Kyiv';
  today integer;
  asked integer;
  seq bigint;
  answer text;
begin
  select * into s from private.support_settings where id;
  if not s.enabled then return jsonb_build_object('outcome', 'off'); end if;
  if p_update_id is null or p_chat_id is null or p_message_id is null
     or p_kind is null or p_kind not in ('start', 'text', 'thanks', 'photo', 'media')
     or p_words->'uk' is null or p_words->'en' is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  insert into private.support_updates (update_id, at) values (p_update_id, p_now) on conflict do nothing;
  if not found then return jsonb_build_object('outcome', 'repeat'); end if;

  insert into private.support_conversations (chat_id, user_name, lang, opened_at, last_message_at)
    values (p_chat_id, pg_catalog.left(coalesce(p_name, ''), 100), coalesce(p_lang, 'uk'), p_now, p_now)
    on conflict (chat_id) do update set user_name = excluded.user_name
    returning * into c;
  -- «mkv», «ok» or a pasted error is not a change of language: whoever has written Cyrillic here is
  -- answered in Ukrainian.
  if p_lang is distinct from c.lang and (p_lang = 'uk' or (p_lang = 'en' and not exists (
       select 1 from private.support_messages
       where conversation_id = c.id and author = 'user' and body ~ '[\u0400-\u04FF]'))) then
    update private.support_conversations set lang = p_lang where id = c.id returning * into c;
  end if;
  words := p_words->c.lang;
  working := private.support_working(p_now);

  if p_kind = 'start' then
    if c.greeted_at is null or c.greeted_at < p_now - interval '1 minute' then
      update private.support_conversations set greeted_at = p_now where id = c.id;
      perform private.support_say(c.id, 'user', words->>'greeting', '', p_now, false);
    end if;
    return jsonb_build_object('outcome', 'started', 'conversation', c.id);
  end if;

  select count(*), count(*) filter (where asks) into today, asked from private.support_messages
    where conversation_id = c.id and author = 'user' and at >= midnight;
  -- Only a flood is cut. Support is told at the last message it gets.
  if today >= s.daily_messages * 10 then
    return jsonb_build_object('outcome', 'flood', 'conversation', c.id);
  end if;

  if p_kind = 'thanks' and c.closed_at is not null then
    -- Not a reason to open it again. Support sees it if its topic is still there.
    insert into private.support_messages (conversation_id, at, author, kind, body)
      values (c.id, p_now, 'user', 'text', pg_catalog.left(coalesce(p_text, ''), 4096));
    if c.thread_id is not null and not exists (select 1 from private.support_outbox
         where conversation_id = c.id and kind = 'drop_topic') then
      perform private.support_copy(c.id, 'group', p_chat_id, p_message_id, p_now, true);
    end if;
    return jsonb_build_object('outcome', 'thanks', 'conversation', c.id);
  end if;

  if c.closed_at is not null then
    -- The same topic goes on; a removal of it that has not begun is called off.
    delete from private.support_outbox
      where conversation_id = c.id and kind = 'drop_topic' and state = 'queued';
    update private.support_conversations set closed_at = null, opened_at = p_now, mode = 'bot',
        taken_by = null, needs_human = null, waiting_since = null, remind_at = null, release_at = null,
        question_from = null
      where id = c.id returning * into c;
  end if;
  if today = 0 then perform private.support_count('conversations', p_now); end if;
  insert into private.support_messages (conversation_id, at, author, kind, body, file_id, sensitive)
    values (c.id, p_now, 'user', case p_kind when 'thanks' then 'text' else p_kind end, pg_catalog.left(coalesce(p_text, ''), 4096), p_file_id, p_sensitive)
    returning id into seq;
  update private.support_conversations set last_message_at = p_now where id = c.id;
  perform private.support_copy(c.id, 'group', p_chat_id, p_message_id, p_now, not working or p_kind = 'thanks');
  if today + 1 = s.daily_messages * 10 then
    perform private.support_say(c.id, 'group', 'Людина написала за день ' || (today + 1)
      || ' повідомлень. Решту сьогодні не показую.', 'desk', p_now);
    perform private.support_say(c.id, 'user', words->>'flood', '', p_now);
  end if;

  -- With a question still counting down it is a part of that question.
  if p_kind = 'thanks' and (c.mode = 'human' or c.pending_since is null) then
    return jsonb_build_object('outcome', 'thanks', 'conversation', c.id);
  end if;

  if c.mode = 'human' then
    update private.support_conversations set question_from = coalesce(question_from, seq) where id = c.id;
    -- In the evening nobody may be there till the morning. Said once an evening, and not in the
    -- middle of a talk.
    closed_since := (((p_now at time zone 'Europe/Kyiv') - s.work_to)::date + s.work_to) at time zone 'Europe/Kyiv';
    if not working and (c.told_later_at is null or c.told_later_at < closed_since)
       and not exists (select 1 from private.support_messages
         where conversation_id = c.id and author = 'human' and at > p_now - interval '2 hours') then
      update private.support_conversations set told_later_at = p_now where id = c.id;
      perform private.support_say(c.id, 'user', pg_catalog.replace(words->>'wait_later', '{opens}',
        private.support_opens(p_now)), '', p_now);
    end if;
    perform private.support_wait(c.id, p_now);
    return jsonb_build_object('outcome', 'human', 'conversation', c.id);
  end if;

  -- The limit silences the model, not the person: support gets the question instead.
  if c.pending_since is null and asked >= s.daily_messages then
    if c.needs_human is null
       or c.limit_told_on is distinct from (p_now at time zone 'Europe/Kyiv')::date then
      perform private.support_say(c.id, 'user', case when working then words->>'limit'
        else pg_catalog.replace(words->>'limit_later', '{opens}', private.support_opens(p_now)) end, '', p_now);
      perform private.support_say(c.id, 'group', 'Потрібна людина: '
        || private.support_reason_uk(coalesce(p_sensitive, 'limit')) || '.', 'desk', p_now, false, false, not working);
      perform private.support_count('limited', p_now);
    end if;
    update private.support_conversations set needs_human = coalesce(needs_human, p_sensitive, 'limit'),
        limit_told_on = (p_now at time zone 'Europe/Kyiv')::date
      where id = c.id;
    perform private.support_wait(c.id, p_now);
    return jsonb_build_object('outcome', 'limited', 'conversation', c.id);
  end if;

  if c.pending_since is not null then
    answer := 'joined';
    -- Outside working hours the wait is only for the rest of the thought, half a minute at most.
    if c.due_at <= c.pending_since + interval '30 seconds' then
      update private.support_conversations set due_at = least(pending_since + interval '30 seconds',
          greatest(due_at, p_now + pg_catalog.make_interval(secs => s.gather_seconds)))
        where id = c.id returning * into c;
    end if;
  else
    update private.support_messages set asks = true where id = seq;
    update private.support_conversations set question_from = coalesce(question_from, seq),
        pending_since = p_now, tries = 0, due_at = p_now + pg_catalog.make_interval(
          secs => case when working then s.answer_after_seconds else s.gather_seconds end)
      where id = c.id returning * into c;
    answer := case when working then 'counting' else 'soon' end;
    if c.greeted_at is null then
      update private.support_conversations set greeted_at = p_now where id = c.id;
      perform private.support_say(c.id, 'user', words->>'greeting', '', p_now);
    end if;
    if working then
      perform private.support_say(c.id, 'user', words->>'ack', '', p_now, true);
      perform private.support_say(c.id, 'group',
        case when p_sensitive is null then 'Нове питання.'
             else 'Потрібна людина: ' || private.support_reason_uk(p_sensitive) || '.' end
        || ' О ' || pg_catalog.to_char(c.due_at at time zone 'Europe/Kyiv', 'HH24:MI')
        || ' відповість бот.', 'desk', p_now, true);
    end if;
  end if;
  return jsonb_build_object('outcome', answer, 'conversation', c.id, 'due_at', c.due_at);
end;
$$;

-- The bot answers ------------------------------------------------------------------------------

create function private.support_spent(p_now timestamptz)
returns numeric language sql stable security definer set search_path = '' as $$
  select coalesce(sum(cost_usd), 0) from private.support_usage
  where at >= pg_catalog.date_trunc('month', p_now at time zone 'UTC') at time zone 'UTC'
$$;

-- Take one conversation whose countdown is over; null when there is none. A claim lasts long enough
-- for one call to the model; a bot that died in it leaves the question to the next tick.
create function private.support_claim(
  p_conversation uuid default null, p_now timestamptz default clock_timestamp()
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  s private.support_settings%rowtype;
  c private.support_conversations%rowtype;
begin
  select * into s from private.support_settings where id;
  if not s.enabled then return null; end if;
  loop
    select * into c from private.support_conversations
      where due_at <= p_now and mode = 'bot' and closed_at is null
        and (claimed_until is null or claimed_until <= p_now)
        and (p_conversation is null or id = p_conversation)
      order by due_at limit 1 for update skip locked;
    if not found then return null; end if;
    exit when c.tries < 5;
    -- The function dies on this one even where it only has to say «a person will answer». Without
    -- an end it would be first in the queue for ever, and paid for every time.
    perform private.support_silence_bot(c.id);
    update private.support_conversations set needs_human = coalesce(needs_human, 'failed'),
        question_from = null
      where id = c.id;
    perform private.support_wait(c.id, p_now);
    perform private.support_say(c.id, 'group', 'Потрібна людина: '
      || private.support_reason_uk('failed') || '. Людині про це не сказано.', 'desk', p_now, false, false,
      not private.support_working(p_now));
    perform private.support_count('handed_over', p_now);
  end loop;
  update private.support_conversations set claim = pg_catalog.gen_random_uuid(),
      claimed_until = p_now + interval '150 seconds', tries = tries + 1,
      claimed_seq = (select max(id) from private.support_messages where conversation_id = c.id)
    where id = c.id returning * into c;
  return jsonb_build_object(
    'conversation', c.id, 'claim', c.claim, 'lang', c.lang, 'tries', c.tries,
    'opens', private.support_opens(p_now), 'needs_human', c.needs_human,
    -- «And when does it come?» is about the money too, also after «Закрити»: for a week a person answers.
    'about', (select sensitive from private.support_messages
      where conversation_id = c.id and at >= p_now - interval '7 days'
        and sensitive in ('money', 'access', 'files')
      order by id desc limit 1),
    'ai_enabled', s.ai_enabled, 'cap_usd', s.monthly_cap_usd, 'spent_usd', private.support_spent(p_now),
    'messages', (
      select coalesce(jsonb_agg(jsonb_build_object('author', m.author, 'kind', m.kind, 'body', m.body,
          'file_id', m.file_id, 'sensitive', m.sensitive,
          'fresh', m.author = 'user' and m.id >= c.question_from) order by m.id), '[]'::jsonb)
      -- What was closed long ago is not a part of this question.
      from (select * from private.support_messages where conversation_id = c.id
              and (at >= c.opened_at - interval '1 day' or id >= c.question_from)
            order by id desc limit 20) as m));
end;
$$;

create function private.support_record_usage(
  p_conversation uuid, p_model text, p_outcome text, p_cost_usd numeric, p_input integer,
  p_output integer, p_cache_read integer, p_now timestamptz default clock_timestamp()
) returns void language sql security definer set search_path = '' as $$
  insert into private.support_usage
      (at, conversation_id, model, outcome, cost_usd, input_tokens, output_tokens, cache_read_tokens)
    values (p_now, p_conversation, p_model, p_outcome, p_cost_usd, p_input, p_output, p_cache_read)
$$;

-- The model did not answer: another try in half a minute.
create function private.support_try_later(
  p_conversation uuid, p_claim uuid, p_now timestamptz default clock_timestamp()
) returns void language sql security definer set search_path = '' as $$
  update private.support_conversations set claim = null, claimed_until = p_now + interval '30 seconds'
    where id = p_conversation and claim = p_claim
$$;

-- taken: support has the conversation, say nothing. stale: more was written meanwhile, read it all
-- again. queued: the answer is on its way.
create function private.support_answer(
  p_conversation uuid, p_claim uuid, p_text text, p_buttons text, p_handover text,
  p_now timestamptz default clock_timestamp()
) returns text language plpgsql security definer set search_path = '' as $$
declare
  c private.support_conversations%rowtype;
  s private.support_settings%rowtype;
  newer bigint;
begin
  if p_claim is null or coalesce(p_text, '') = '' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select * into c from private.support_conversations where id = p_conversation for update;
  if not found or c.claim is distinct from p_claim or c.mode <> 'bot' then return 'taken'; end if;
  select * into s from private.support_settings where id;
  if not s.enabled then return 'taken'; end if;
  select min(id) into newer from private.support_messages
    where conversation_id = c.id and author = 'user' and id > c.claimed_seq;
  if newer is not null and c.tries < 3 then
    update private.support_conversations set claim = null, claimed_until = null where id = c.id;
    return 'stale';
  end if;
  -- After three rounds the answer goes out; what it did not see is a question of its own.
  update private.support_conversations set claim = null, claimed_until = null, claimed_seq = null,
      tries = 0, question_from = newer,
      pending_since = case when newer is not null then p_now end,
      due_at = case when newer is not null then p_now + pg_catalog.make_interval(secs =>
        case when private.support_working(p_now) then s.answer_after_seconds else s.gather_seconds end) end,
      needs_human = coalesce(needs_human, p_handover)
    where id = c.id;
  -- What the model has read as money, access or files stays that for the rest of the conversation.
  update private.support_messages set sensitive = p_handover
    where id = c.question_from and p_handover in ('money', 'access', 'files') and sensitive is null;
  perform private.support_say(c.id, 'user', p_text, p_buttons, p_now, true, true);
  if p_handover is not null then
    perform private.support_wait(c.id, p_now);
    perform private.support_say(c.id, 'group', 'Потрібна людина: '
      || private.support_reason_uk(p_handover) || '.', 'desk', p_now, true, false,
      not private.support_working(p_now));
    perform private.support_count('handed_over', p_now);
  end if;
  return 'queued';
end;
$$;

-- Support ----------------------------------------------------------------------------------------

-- A reply in the topic, to a message of the bot's: goes to the person as it is. foreign: not a
-- topic of a conversation.
create function private.support_human_reply(
  p_update_id bigint, p_group_id bigint, p_thread_id bigint, p_message_id bigint, p_by text,
  p_text text, p_now timestamptz default clock_timestamp()
) returns text language plpgsql security definer set search_path = '' as $$
declare
  c private.support_conversations%rowtype;
begin
  if not (select enabled from private.support_settings where id) then return 'off'; end if;
  select * into c from private.support_conversations where thread_id = p_thread_id for update;
  if not found then return 'foreign'; end if;
  insert into private.support_updates (update_id, at) values (p_update_id, p_now) on conflict do nothing;
  if not found then return 'repeat'; end if;
  perform private.support_silence_bot(c.id);
  delete from private.support_outbox
    where conversation_id = c.id and kind = 'drop_topic' and state = 'queued';
  update private.support_conversations set mode = 'human', taken_by = pg_catalog.left(p_by, 100),
      closed_at = null, needs_human = null, waiting_since = null, remind_at = null, release_at = null,
      question_from = null, last_message_at = p_now
    where id = c.id;
  perform private.support_copy(c.id, 'user', p_group_id, p_message_id, p_now);
  insert into private.support_messages (conversation_id, at, author, kind, body)
    values (c.id, p_now, 'human', case when coalesce(p_text, '') = '' then 'media' else 'text' end,
      pg_catalog.left(coalesce(p_text, ''), 4096));
  perform private.support_count('human_replies', p_now);
  return 'queued';
end;
$$;

-- Support wrote in the topic without «Reply», and the person sees nothing of it. Said once an hour at
-- most, while the conversation is open.
create function private.support_desk_note(p_thread_id bigint, p_now timestamptz default clock_timestamp())
returns text language plpgsql security definer set search_path = '' as $$
declare
  c private.support_conversations%rowtype;
begin
  if not (select enabled from private.support_settings where id) then return 'off'; end if;
  select * into c from private.support_conversations where thread_id = p_thread_id for update;
  if not found then return 'foreign'; end if;
  if c.closed_at is not null or c.hinted_at > p_now - interval '1 hour' then return 'quiet'; end if;
  update private.support_conversations set hinted_at = p_now where id = c.id;
  perform private.support_say(c.id, 'group', 'Це бачите лише ви. Щоб людина отримала відповідь, '
    || 'натисніть «Відповісти» на повідомленні бота.', '', p_now, false, false, true);
  return 'told';
end;
$$;

-- The buttons of the topic. p_action: take | close. p_thread_id is null when Telegram no longer says
-- where an old button is.
create function private.support_desk_action(
  p_update_id bigint, p_conversation uuid, p_thread_id bigint, p_action text, p_by text,
  p_helped_uk text, p_helped_en text, p_now timestamptz default clock_timestamp()
) returns text language plpgsql security definer set search_path = '' as $$
declare
  c private.support_conversations%rowtype;
begin
  if p_action is null or p_action not in ('take', 'close') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if not (select enabled from private.support_settings where id) then return 'off'; end if;
  select * into c from private.support_conversations
    where id = p_conversation and (p_thread_id is null or thread_id = p_thread_id) for update;
  if not found then return 'foreign'; end if;
  insert into private.support_updates (update_id, at) values (p_update_id, p_now) on conflict do nothing;
  if not found then return 'repeat'; end if;

  if p_action = 'take' then
    if c.closed_at is not null then return 'closed'; end if;
    if c.mode = 'human' then return 'already'; end if;
    perform private.support_silence_bot(c.id);
    select * into c from private.support_conversations where id = c.id;
    -- needs_human stays until support answers or closes: whoever took it may still leave.
    update private.support_conversations set mode = 'human', taken_by = pg_catalog.left(p_by, 100),
        waiting_since = null, remind_at = null, release_at = null, last_message_at = p_now
      where id = c.id;
    -- Taken with a question open: from here the reminder watches whoever took it.
    if c.question_from is not null or c.needs_human is not null then
      perform private.support_wait(c.id, p_now);
    end if;
    perform private.support_say(c.id, 'group', 'Розмову веде ' || pg_catalog.left(p_by, 100)
      || '. Бот мовчить, доки не натиснете «Закрити» або доки не мине доба без нових повідомлень.', 'desk', p_now, false, false, true);
    perform private.support_count('taken', p_now);
    return 'taken';
  end if;

  if c.closed_at is not null then return 'already'; end if;
  perform private.support_silence_bot(c.id);
  select * into c from private.support_conversations where id = c.id;
  -- An answer of support clears question_from, so what is in it was asked after the last answer. The
  -- bot answers it now, or the person would never hear a word.
  if c.question_from is not null then
    update private.support_conversations set mode = 'bot', taken_by = null, needs_human = null,
        waiting_since = null, remind_at = null, release_at = null, pending_since = p_now, due_at = p_now
      where id = c.id;
    perform private.support_say(c.id, 'group', 'На останнє питання ще ніхто не відповів, тому зараз відповість бот.',
      'desk', p_now, false, false, true);
    return 'to_bot';
  end if;
  update private.support_conversations set mode = 'bot', taken_by = null, needs_human = null,
      waiting_since = null, remind_at = null, release_at = null, question_from = null, closed_at = p_now
    where id = c.id;
  -- Also to whom the bot has promised a person: «no» under it calls support again.
  if c.mode = 'human' or c.needs_human is not null then
    perform private.support_say(c.id, 'user', case c.lang when 'en' then p_helped_en else p_helped_uk end,
      'helped', p_now);
  end if;
  perform private.support_say(c.id, 'group', case when c.needs_human is not null
    then 'Закрито, хоча людина чекала відповіді й не отримала її. Запитав, чи їй допомогли.'
    else 'Закрито. Далі відповідає бот.' end, '', p_now, false, false, true);
  perform private.support_count('closed', p_now);
  return 'closed';
end;
$$;

-- The buttons under the bot's words. p_action: worked | not_helped | asked. The words for the
-- person come from the function: called, already called, solved.
create function private.support_person_action(
  p_update_id bigint, p_chat_id bigint, p_action text, p_called text, p_already text, p_solved text,
  p_now timestamptz default clock_timestamp()
) returns text language plpgsql security definer set search_path = '' as $$
declare
  c private.support_conversations%rowtype;
begin
  if p_action is null or p_action not in ('worked', 'not_helped', 'asked') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if not (select enabled from private.support_settings where id) then return 'off'; end if;
  select * into c from private.support_conversations where chat_id = p_chat_id for update;
  if not found then return 'foreign'; end if;
  insert into private.support_updates (update_id, at) values (p_update_id, p_now) on conflict do nothing;
  if not found then return 'repeat'; end if;

  if p_action = 'worked' then
    -- Support closes what support leads; a question still open is not closed by an older button.
    if c.mode = 'human' or c.question_from is not null then return 'noted'; end if;
    -- The button may be under an older answer, and the question that waits for support another one.
    if c.closed_at is null and c.needs_human is not null then
      perform private.support_say(c.id, 'group', 'Людина каже: запрацювало. Якщо відповідь уже не '
        || 'потрібна, натисніть «Закрити».', 'desk', p_now, false, false, true);
      return 'noted';
    end if;
    if c.closed_at is null then
      update private.support_conversations set closed_at = p_now where id = c.id;
      perform private.support_count('solved_by_bot', p_now);
      perform private.support_say(c.id, 'user', p_solved, '', p_now);
    end if;
    return 'solved';
  end if;

  if c.closed_at is null and c.mode = 'human' then
    perform private.support_say(c.id, 'user', p_already, '', p_now);
    perform private.support_wait(c.id, p_now);
    return 'already';
  end if;
  -- Called already and nobody has come yet. Once support has closed it, «no» calls again.
  if c.closed_at is null and c.needs_human is not null
     and c.human_called_at > p_now - interval '1 hour' then
    if c.human_called_at < p_now - interval '1 minute' then
      perform private.support_say(c.id, 'user', p_already, '', p_now);
    end if;
    return 'already';
  end if;
  perform private.support_silence_bot(c.id);
  delete from private.support_outbox
    where conversation_id = c.id and kind = 'drop_topic' and state = 'queued';
  update private.support_conversations set closed_at = null, mode = 'bot', taken_by = null,
      needs_human = coalesce(needs_human, p_action), human_called_at = p_now, last_message_at = p_now,
      question_from = null
    where id = c.id;
  perform private.support_wait(c.id, p_now);
  perform private.support_say(c.id, 'group', 'Потрібна людина: '
    || private.support_reason_uk(p_action) || '.', 'desk', p_now, false, false,
    not private.support_working(p_now));
  perform private.support_say(c.id, 'user', p_called, '', p_now);
  perform private.support_count('handed_over', p_now);
  return 'called';
end;
$$;

-- Sending ----------------------------------------------------------------------------------------

-- The next message to send, or null. The conversation's row is locked while it is decided, so a
-- person of support who has just answered is seen here, right before the request to Telegram.
create function private.support_outbox_claim(
  p_conversation uuid default null, p_now timestamptz default clock_timestamp()
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  c private.support_conversations%rowtype;
  o private.support_outbox%rowtype;
  candidate record;
begin
  if not (select enabled from private.support_settings where id) then return null; end if;
  for candidate in
    select item.id, item.conversation_id from private.support_outbox as item
    where (p_conversation is null or item.conversation_id = p_conversation)
      and ((item.state = 'queued' and item.next_at <= p_now)
        or (item.state = 'sending' and item.sending_at <= p_now - interval '1 minute'))
      -- One at a time to each side, in the order they were said.
      and not exists (select 1 from private.support_outbox as earlier
        where earlier.conversation_id = item.conversation_id and earlier.target = item.target
          and earlier.id < item.id and earlier.state in ('queued', 'sending'))
    order by item.id limit 50
  loop
    select * into c from private.support_conversations
      where id = candidate.conversation_id for update skip locked;
    continue when not found;
    select * into o from private.support_outbox where id = candidate.id for update;
    continue when not found;
    if o.state = 'sending' and o.sending_at <= p_now - interval '1 minute' then
      -- Whoever was sending it is gone. To the person: it may have arrived, so never again.
      perform private.support_outbox_done(o.id, case when o.target = 'user' then 'unknown' else 'retry' end,
        null, 'INTERRUPTED', 0, p_now);
      select * into o from private.support_outbox where id = candidate.id;
    end if;
    continue when o.state is distinct from 'queued' or o.next_at > p_now;
    if o.by_bot and (c.mode <> 'bot' or c.closed_at is not null) then
      update private.support_outbox set state = 'dropped' where id = o.id;
      -- «Беру» or «Закрити» came while the answer was on its way, and Telegram did not take it.
      if o.is_answer and not exists (select 1 from private.support_messages
           where conversation_id = c.id and author = 'human' and at >= o.created_at) then
        update private.support_conversations set closed_at = null, needs_human = coalesce(needs_human, 'failed')
          where id = c.id;
        perform private.support_wait(c.id, p_now);
        perform private.support_say(c.id, 'group', 'Відповідь бота не дійшла до людини. Потрібна людина.',
          'desk', p_now);
      end if;
      continue;
    end if;
    update private.support_outbox set state = 'sending', sending_at = p_now, tries = tries + 1
      where id = o.id returning * into o;
    return jsonb_build_object('id', o.id, 'conversation', c.id, 'target', o.target, 'kind', o.kind,
      'chat_id', c.chat_id, 'thread_id', c.thread_id, 'title', c.user_name, 'lang', c.lang,
      'body', o.body, 'buttons', o.buttons, 'from_chat_id', o.from_chat_id,
      'from_message_id', o.from_message_id, 'silent', o.silent, 'tries', o.tries);
  end loop;
  return null;
end;
$$;

create function private.support_topic_made(p_conversation uuid, p_thread_id bigint)
returns void language sql security definer set search_path = '' as $$
  update private.support_conversations set thread_id = p_thread_id where id = p_conversation
$$;

-- p_outcome: sent | retry (Telegram did not take it) | refused (it never will) | blocked (the person
-- stopped the bot) | unknown (no clear answer) | thread_gone (the topic was deleted by hand).
create function private.support_outbox_done(
  p_id bigint, p_outcome text, p_message_id bigint default null, p_error text default null,
  p_retry_after integer default 0, p_now timestamptz default clock_timestamp()
) returns void language plpgsql security definer set search_path = '' as $$
declare
  o private.support_outbox%rowtype;
  c private.support_conversations%rowtype;
  final text;
begin
  if p_outcome is null
     or p_outcome not in ('sent', 'retry', 'refused', 'blocked', 'unknown', 'thread_gone') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select conversation_id into c.id from private.support_outbox where id = p_id;
  if not found then return; end if;
  select * into c from private.support_conversations where id = c.id for update;
  select * into o from private.support_outbox where id = p_id for update;
  if o.state is distinct from 'sending' then return; end if;

  if p_outcome = 'thread_gone' then
    update private.support_conversations set thread_id = null where id = c.id;
  end if;
  -- The group may be out of order for days (a right taken from the bot), and what waits for it is
  -- somebody's question: three days of tries, once an hour in the end.
  if p_outcome in ('retry', 'thread_gone') and o.tries < (case when o.target = 'group' then 78 else 8 end) then
    update private.support_outbox set state = 'queued', error = p_error,
        next_at = p_now + pg_catalog.make_interval(secs => greatest(coalesce(p_retry_after, 0),
          case when p_outcome = 'thread_gone' and o.tries = 1 then 0 else least(5 * 3 ^ least(o.tries - 1, 8), 3600)::integer end))
      where id = o.id;
    return;
  end if;
  final := case when p_outcome = 'sent' then 'sent' when p_outcome = 'unknown' then 'unknown' else 'failed' end;
  update private.support_outbox set state = final, sent_message_id = p_message_id, error = p_error
    where id = o.id;

  if o.kind = 'drop_topic' then
    -- Written to again while the topic was being removed: the next message opens a new one.
    if c.closed_at is null then update private.support_conversations set thread_id = null where id = c.id;
    else delete from private.support_conversations where id = c.id; end if;
    if final <> 'sent' then perform private.support_count('topics_left', p_now); end if;
    return;
  end if;

  if final = 'sent' then
    if o.is_answer then
      insert into private.support_messages (conversation_id, at, author, body)
        values (c.id, p_now, 'bot', o.body);
      -- Without buttons it only promised a person, and «Потрібна людина» has told that already.
      if o.buttons <> '' then
        perform private.support_say(c.id, 'group', 'Бот відповів:' || pg_catalog.chr(10) || o.body, 'desk',
          p_now, false, false, true);
      end if;
      perform private.support_count('bot_answers', p_now);
    elsif o.kind = 'copy' and o.target = 'user' then
      -- A second try of support has come through: nobody waits for the first any more.
      update private.support_conversations set waiting_since = null, remind_at = null, release_at = null
        where id = c.id and mode = 'human' and question_from is null and needs_human is null;
    end if;
    return;
  end if;
  perform private.support_count('undelivered', p_now);
  if o.target = 'user' then
    if p_outcome = 'blocked' then
      perform private.support_silence_bot(c.id);
      update private.support_conversations set closed_at = coalesce(closed_at, p_now), mode = 'bot',
          taken_by = null, needs_human = null, waiting_since = null, remind_at = null, release_at = null,
          question_from = null
        where id = c.id;
    elsif o.is_answer and c.mode = 'bot' and c.closed_at is null then
      -- The person may have no answer at all: support is reminded until somebody looks.
      update private.support_conversations set needs_human = coalesce(needs_human, 'failed') where id = c.id;
      perform private.support_wait(c.id, p_now);
    elsif o.kind = 'copy' and c.mode = 'human' and c.closed_at is null then
      -- What support wrote may not have come: somebody still waits.
      perform private.support_wait(c.id, p_now);
    end if;
    -- A topic is not opened only to say this.
    if c.thread_id is not null then
      perform private.support_say(c.id, 'group', case
        when p_outcome = 'blocked' then 'Не доставлено: людина зупинила бота. Розмову закрито.'
        when final = 'unknown' then 'Telegram не підтвердив останнє повідомлення людині. Можливо, воно не дійшло.'
        else 'Не доставлено: Telegram не прийняв останнє повідомлення людині.' end,
        case when p_outcome = 'blocked' then '' else 'desk' end, p_now);
    end if;
  end if;
end;
$$;

-- Every minute -----------------------------------------------------------------------------------

create function private.support_timers(p_now timestamptz default clock_timestamp())
returns void language plpgsql security definer set search_path = '' as $$
declare
  s private.support_settings%rowtype;
  c private.support_conversations%rowtype;
begin
  select * into s from private.support_settings where id;
  if not s.enabled then return; end if;

  -- Taken and left: the conversation goes back to the bot, with the questions still open. What only
  -- a person may answer goes on waiting for one.
  for c in select * from private.support_conversations
    where release_at <= p_now and mode = 'human' and closed_at is null for update skip locked
  loop
    update private.support_conversations set mode = 'bot', taken_by = null, tries = 0, release_at = null,
        needs_human = case when c.question_from is null then coalesce(needs_human, 'asked') else needs_human end,
        waiting_since = case when c.question_from is null or needs_human is not null then waiting_since end,
        remind_at = case when c.question_from is null or needs_human is not null
          then private.support_work_deadline(p_now, s.remind_after_minutes) end,
        pending_since = case when c.question_from is not null then p_now end,
        due_at = case when c.question_from is not null then p_now end
      where id = c.id;
    perform private.support_say(c.id, 'group', case when c.question_from is not null
        then 'Довго нема відповіді людині. Розмову повернуто боту.'
        else 'Довго нема відповіді людині. Бот її не дасть. Потрібна людина: '
          || private.support_reason_uk(coalesce(c.needs_human, 'asked')) || '.' end, 'desk', p_now);
    perform private.support_count('released', p_now);
  end loop;

  -- Again at every opening, for as long as somebody waits.
  for c in select * from private.support_conversations
    where remind_at <= p_now and waiting_since is not null and closed_at is null for update skip locked
  loop
    update private.support_conversations set remind_at =
        (((p_now at time zone 'Europe/Kyiv')::date + 1) + s.work_from) at time zone 'Europe/Kyiv'
      where id = c.id;
    perform private.support_say(c.id, 'group', 'Людина чекає відповіді з '
      || pg_catalog.to_char(c.waiting_since at time zone 'Europe/Kyiv', 'DD.MM HH24:MI') || '.', 'desk', p_now);
  end loop;

  -- Support has answered and forgot to close: a day later the next question is the bot's again, or it
  -- would wait for whoever once took it. Where money, access or files were spoken of it takes a week.
  for c in select * from private.support_conversations
    where closed_at is null and mode = 'human' and question_from is null and needs_human is null
      and waiting_since is null and last_message_at < p_now - interval '1 day'
      and not exists (select 1 from private.support_messages as said
        where said.conversation_id = support_conversations.id and said.at >= p_now - interval '7 days'
          and said.sensitive in ('money', 'access', 'files'))
    for update skip locked
  loop
    update private.support_conversations set closed_at = p_now, mode = 'bot', taken_by = null,
        remind_at = null, release_at = null
      where id = c.id;
    perform private.support_say(c.id, 'group', 'Доба без нових повідомлень, закрито. Далі відповідає бот.',
      '', p_now, false, false, true);
  end loop;

  -- Nobody said goodbye.
  for c in select * from private.support_conversations
    where closed_at is null and pending_since is null
      and last_message_at < p_now - case when mode = 'bot' and needs_human is null
        then interval '3 days' else interval '30 days' end
    for update skip locked
  loop
    update private.support_conversations set closed_at = p_now, mode = 'bot', taken_by = null,
        needs_human = null, waiting_since = null, remind_at = null, release_at = null, question_from = null
      where id = c.id;
    if c.waiting_since is not null then
      perform private.support_say(c.id, 'group', 'Місяць без руху, закрито. Людина відповіді не отримала.',
        '', p_now);
    end if;
  end loop;

  -- Somebody who writes every few weeks never has a closed conversation: their old words go too.
  delete from private.support_messages where at < p_now - pg_catalog.make_interval(days => s.retention_days);
  delete from private.support_outbox where state not in ('queued', 'sending') and kind <> 'drop_topic'
    and created_at < p_now - pg_catalog.make_interval(days => s.retention_days);

  -- The words go first; the row waits for its topic to be removed from the group.
  for c in select * from private.support_conversations as old
    where old.closed_at < p_now - pg_catalog.make_interval(days => s.retention_days)
      and not exists (select 1 from private.support_outbox as item
        where item.conversation_id = old.id and item.kind = 'drop_topic')
    order by old.closed_at limit 50 for update skip locked
  loop
    if c.thread_id is null then
      delete from private.support_conversations where id = c.id;
    else
      delete from private.support_messages where conversation_id = c.id;
      delete from private.support_outbox where conversation_id = c.id;
      insert into private.support_outbox (conversation_id, target, kind, next_at, created_at)
        values (c.id, 'group', 'drop_topic', p_now, p_now);
    end if;
  end loop;
  delete from private.support_updates where at < p_now - interval '7 days';
end;
$$;

create function private.support_has_work(p_now timestamptz default clock_timestamp())
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.support_settings where id and enabled) and (
    exists (select 1 from private.support_conversations where due_at <= p_now and mode = 'bot'
      and closed_at is null and (claimed_until is null or claimed_until <= p_now))
    or exists (select 1 from private.support_outbox
      where (state = 'queued' and next_at <= p_now)
        or (state = 'sending' and sending_at <= p_now - interval '1 minute')))
$$;

-- p_route: tick | setup. The address and the secret are the catalog worker's, as Vady's are.
create function private.support_call(p_route text)
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  base text;
  worker_secret text;
  request_id bigint;
begin
  if p_route is null or p_route not in ('tick', 'setup') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select secret.decrypted_secret into base
    from vault.decrypted_secrets as secret where secret.name = 'wishly_catalog_sync_url'
    order by secret.created_at desc limit 1;
  select secret.decrypted_secret into worker_secret
    from vault.decrypted_secrets as secret where secret.name = 'wishly_catalog_sync_secret'
    order by secret.created_at desc limit 1;
  if base is null or base !~ '^https?://[^[:space:]]+/catalog-sync$'
     or worker_secret is null or char_length(worker_secret) < 32 then
    return null;
  end if;
  select net.http_post(
    url := regexp_replace(base, '/catalog-sync$', '/support-bot/' || p_route),
    headers := jsonb_build_object('content-type', 'application/json', 'x-catalog-sync-secret', worker_secret),
    body := '{"scheduled":true}'::jsonb, timeout_milliseconds := 150000
  ) into request_id;
  return request_id;
end;
$$;

create function private.support_minute()
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not (select enabled from private.support_settings where id) then return; end if;
  perform private.support_timers();
  if private.support_has_work() then perform private.support_call('tick'); end if;
end;
$$;

-- What the function's /setup found out: the topic «Виплати» of the group.
create function private.support_payouts_topic(p_thread_id bigint)
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  kept bigint;
begin
  if p_thread_id is not null then
    update private.support_settings set payouts_thread_id = coalesce(payouts_thread_id, p_thread_id),
        updated_at = pg_catalog.clock_timestamp()
      where id;
  end if;
  select payouts_thread_id into kept from private.support_settings where id;
  return kept;
end;
$$;

-- Doors for the service key ----------------------------------------------------------------------

create function public.service_support_receive(
  p_update_id bigint, p_chat_id bigint, p_message_id bigint, p_name text, p_lang text, p_kind text,
  p_text text, p_file_id text, p_sensitive text, p_words jsonb
) returns jsonb language sql security definer set search_path = '' as $$
  select private.support_receive(p_update_id, p_chat_id, p_message_id, p_name, p_lang, p_kind, p_text,
    p_file_id, p_sensitive, p_words)
$$;
create function public.service_support_claim(p_conversation uuid default null)
returns jsonb language sql security definer set search_path = '' as $$
  select private.support_claim(p_conversation)
$$;
create function public.service_support_record_usage(
  p_conversation uuid, p_model text, p_outcome text, p_cost_usd numeric, p_input integer,
  p_output integer, p_cache_read integer
) returns void language sql security definer set search_path = '' as $$
  select private.support_record_usage(p_conversation, p_model, p_outcome, p_cost_usd, p_input, p_output,
    p_cache_read)
$$;
create function public.service_support_try_later(p_conversation uuid, p_claim uuid)
returns void language sql security definer set search_path = '' as $$
  select private.support_try_later(p_conversation, p_claim)
$$;
create function public.service_support_answer(
  p_conversation uuid, p_claim uuid, p_text text, p_buttons text, p_handover text
) returns text language sql security definer set search_path = '' as $$
  select private.support_answer(p_conversation, p_claim, p_text, p_buttons, p_handover)
$$;
create function public.service_support_human_reply(
  p_update_id bigint, p_group_id bigint, p_thread_id bigint, p_message_id bigint, p_by text, p_text text
) returns text language sql security definer set search_path = '' as $$
  select private.support_human_reply(p_update_id, p_group_id, p_thread_id, p_message_id, p_by, p_text)
$$;
create function public.service_support_desk_note(p_thread_id bigint)
returns text language sql security definer set search_path = '' as $$
  select private.support_desk_note(p_thread_id)
$$;
create function public.service_support_desk_action(
  p_update_id bigint, p_conversation uuid, p_thread_id bigint, p_action text, p_by text,
  p_helped_uk text, p_helped_en text
) returns text language sql security definer set search_path = '' as $$
  select private.support_desk_action(p_update_id, p_conversation, p_thread_id, p_action, p_by, p_helped_uk,
    p_helped_en)
$$;
create function public.service_support_person_action(
  p_update_id bigint, p_chat_id bigint, p_action text, p_called text, p_already text, p_solved text
) returns text language sql security definer set search_path = '' as $$
  select private.support_person_action(p_update_id, p_chat_id, p_action, p_called, p_already, p_solved)
$$;
create function public.service_support_outbox_claim(p_conversation uuid default null)
returns jsonb language sql security definer set search_path = '' as $$
  select private.support_outbox_claim(p_conversation)
$$;
create function public.service_support_topic_made(p_conversation uuid, p_thread_id bigint)
returns void language sql security definer set search_path = '' as $$
  select private.support_topic_made(p_conversation, p_thread_id)
$$;
create function public.service_support_outbox_done(
  p_id bigint, p_outcome text, p_message_id bigint, p_error text, p_retry_after integer
) returns void language sql security definer set search_path = '' as $$
  select private.support_outbox_done(p_id, p_outcome, p_message_id, p_error, p_retry_after)
$$;
-- «The answer comes in the morning» is said only outside working hours.
create function public.service_support_opens()
returns text language sql security definer set search_path = '' as $$
  select private.support_opens(pg_catalog.clock_timestamp())
$$;
-- Null: only read. The payout messages of the referral program ask it for their topic.
create function public.service_support_payouts_topic(p_thread_id bigint default null)
returns bigint language sql security definer set search_path = '' as $$
  select private.support_payouts_topic(p_thread_id)
$$;

-- What the analytics CLI reads: no name, chat, topic or word ---------------------------------------

create view public.analytics_support_conversations with (security_invoker = false) as
select c.id as conversation_id, c.opened_at, c.last_message_at, c.closed_at, c.mode, c.needs_human,
       c.pending_since, c.due_at, c.tries, c.waiting_since, c.release_at,
       (select count(*) from private.support_messages as m where m.conversation_id = c.id and m.author = 'user') as from_person,
       (select count(*) from private.support_messages as m where m.conversation_id = c.id and m.author = 'bot') as from_bot,
       (select count(*) from private.support_messages as m where m.conversation_id = c.id and m.author = 'human') as from_support,
       (select count(*) from private.support_outbox as o where o.conversation_id = c.id and o.state in ('failed', 'unknown')) as undelivered,
       (select min(o.created_at) from private.support_outbox as o where o.conversation_id = c.id and o.state in ('queued', 'sending')) as unsent_since,
       (select o.error from private.support_outbox as o where o.conversation_id = c.id and o.error is not null order by o.id desc limit 1) as last_error
  from private.support_conversations as c;

create view public.analytics_support_days with (security_invoker = false) as
select day, name, n::numeric as value from private.support_counters
union all
select (at at time zone 'Europe/Kyiv')::date, 'model_' || outcome, count(*)::numeric
  from private.support_usage group by 1, 2
union all
select (at at time zone 'Europe/Kyiv')::date, 'model_usd', sum(cost_usd) from private.support_usage group by 1;

create view public.analytics_support_state with (security_invoker = false) as
select enabled, ai_enabled, work_from::text as work_from, work_to::text as work_to, answer_after_seconds,
       monthly_cap_usd,
       -- support_spent written out: a view calls a function with the reader's rights, not its own.
       (select coalesce(sum(u.cost_usd), 0) from private.support_usage as u
         where u.at >= pg_catalog.date_trunc('month', statement_timestamp() at time zone 'UTC') at time zone 'UTC') as month_usd
  from private.support_settings where id;

revoke all on public.analytics_support_conversations, public.analytics_support_days,
  public.analytics_support_state from public, anon, authenticated, service_role;

do $grants$
declare
  door record;
begin
  for door in select p.oid::regprocedure as signature, n.nspname
    from pg_catalog.pg_proc as p join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
    where (n.nspname = 'private' and p.proname like 'support\_%')
       or (n.nspname = 'public' and p.proname like 'service\_support\_%')
  loop
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', door.signature);
    if door.nspname = 'public' then
      execute pg_catalog.format('grant execute on function %s to service_role', door.signature);
    end if;
  end loop;
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'wishly_analytics_ro') then
    grant select on public.analytics_support_conversations, public.analytics_support_days,
      public.analytics_support_state to wishly_analytics_ro;
  end if;
end;
$grants$;

do $cron$
begin
  if exists (select 1 from pg_catalog.pg_namespace where nspname = 'cron') then
    perform cron.schedule('soty-support-bot', '* * * * *',
      $job$set statement_timeout = '20s'; select private.support_minute()$job$);
  end if;
end;
$cron$;

commit;
