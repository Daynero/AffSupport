-- Who may have a space as a folder, the computers that have it, and the name of their channel.
--
-- Everything is off: a space gets the folder only when private.space_folder_flags says so. No request
-- of the web, of an agent or of a member reaches these tables; the functions are for the service role
-- of the edge function, and `anon` gets one policy on realtime.messages.
--
-- The rule has a reason, not a yes or no:
--   RIGHT_LOST     this person: role, override, membership, profile. The folder goes away.
--   FOLDER_OFF     the switch of the space is off (this is also our rollback). The folder goes away.
--   SPACE_BLOCKED  the space: its tariff or pilot ended. The folder stays, sending waits.
--   ok
-- private.can alone cannot tell them apart: it contains the tariff, so a late payment would take the
-- folder from everybody. It also answers `false` about anyone but the caller, so a trigger that runs
-- while the owner removes one member would close the folder of every other member.
--
-- Before the right comes the pass of the computer (private.space_folder_standing), with two refusals that
-- must not be mixed up:
--   unknown  401: the pass is not known, its term is over, or it came from other hardware. "Sign in again";
--            the folder and what waits to be sent stay.
--   closed   403, with the reason: this folder is over on this computer, and its files go. Never 401, or a
--            computer that was off when its person left would keep the files.

-- 1. The switch and the computers --------------------------------------------------------------

create table private.space_folder_flags (
  team_id uuid primary key,
  enabled boolean not null default false,
  changed_at timestamptz not null default now()
);

-- The number of a computer: the same after every new sign-in, another one for another person and on other
-- hardware. The installation of Soty alone is not enough: it is a file, so a Mac set up from the copy of
-- an old one has it too, and the two would pass for one computer and delete each other's changes unseen.
-- It goes to the other computers of the space (`by` of a signal), so it does not show what it is made of.
create function private.space_folder_device(p_user uuid, p_installation text, p_host_hash text) returns text
language sql immutable strict set search_path = '' as $$
  select pg_catalog.left(pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    p_user::text || ' ' || p_host_hash || ' ' || p_installation, 'UTF8')), 'hex'), 32);
$$;

create table private.space_folder_mounts (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null,
  user_id uuid not null,
  installation text not null check (char_length(installation) between 8 and 128),
  -- SHA-256 of the number of the hardware. The pass works on that hardware only.
  host_hash text not null check (host_hash ~ '^[0-9a-f]{64}$'),
  device text not null generated always as (private.space_folder_device(user_id, installation, host_hash)) stored,
  -- SHA-256 of the token; the token itself is only on the computer.
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  -- The term of the pass, not of the folder: a computer past it stays `active` and is asked to sign in.
  expires_at timestamptz not null default now() + interval '90 days',
  -- The newest channel name this computer was told. Also kept after it is closed: a computer that
  -- unmounted still knows the name.
  channel_epoch bigint not null default 0,
  missed_signals integer not null default 0,
  last_missed_at timestamptz,
  state text not null default 'active' check (state in ('active', 'closed')),
  reason text,
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  constraint space_folder_mounts_closed_check check (
    (state = 'closed') = (closed_at is not null) and (state = 'closed') = (reason is not null))
);
create unique index space_folder_mounts_computer_idx
  on private.space_folder_mounts (team_id, device) where state = 'active';

alter table private.space_folder_flags enable row level security;
alter table private.space_folder_flags force row level security;
alter table private.space_folder_mounts enable row level security;
alter table private.space_folder_mounts force row level security;
revoke all on table private.space_folder_flags, private.space_folder_mounts
  from public, anon, authenticated, service_role;

-- 2. The rule ----------------------------------------------------------------------------------

-- View, download, upload and edit, all four, whatever the tariff says. While the space is open this is
-- the same answer as private.can for the four; tests/space-folder-db compares the two over every role
-- and override.
create function private.space_folder_person(p_team uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select private.team_profile_active(p_user) and (
      select bool_and(coalesce(
        case when t.owner_id <> p_user and member.permission_overrides ? need.permission
          then coalesce((member.permission_overrides ->> need.permission)::boolean, false) end,
        granted.allowed, false))
      from unnest(array['view', 'download', 'upload', 'edit']) as need(permission)
      left join public.role_permissions granted on granted.permission = need.permission
        and granted.role = case when t.owner_id = p_user then 'owner' else member.base_role end)
    from public.teams t
    join public.team_members member on member.team_id = t.id and member.user_id = p_user and member.status = 'active'
    where t.id = p_team and t.status = 'active'), false);
$$;

create function private.space_folder_allowed(p_team uuid, p_user uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when not private.space_folder_person(p_team, p_user) then 'RIGHT_LOST'
    when not private.space_is_r2(p_team) or not exists (
      select 1 from private.space_folder_flags f where f.team_id = p_team and f.enabled) then 'FOLDER_OFF'
    when not private.team_workspace_allowed(p_team) then 'SPACE_BLOCKED'
    else 'ok' end;
$$;

-- What the pass of a request is worth; the only place that says so. The request brings the token and the
-- hardware it runs on, both as hashes. A closed computer is `closed` first of all, also after its term
-- and on other hardware: its files have to go either way.
--   expired  401 like `unknown`; told apart only because such a computer may still leave.
create function private.space_folder_standing(m private.space_folder_mounts, p_host_hash text) returns text
language sql stable set search_path = '' as $$
  select case
    when m.id is null then 'unknown'
    when m.state = 'closed' then 'closed'
    when m.host_hash is distinct from p_host_hash then 'unknown'
    when m.expires_at <= now() then 'expired'
    else 'ok' end;
$$;

-- 3. A lost right retires the channel name -----------------------------------------------------

-- Called by the stamp only, under the lock of the stream row. Closes the computers whose person has no
-- right any more, and gives the channel a new name when such a person was told the current one. A
-- change that takes nothing away from anybody changes no name.
create function private.space_folder_settle_rights(p_team uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  s private.space_folder_streams%rowtype;
  v_closed uuid[];
  v_told uuid[];
begin
  select * into s from private.space_folder_streams x where x.team_id = p_team for update;

  -- The update waits for a computer that is being told the name right now, and then sees it.
  with judged as (
    select people.user_id, private.space_folder_allowed(p_team, people.user_id) as answer
      from (select distinct m.user_id from private.space_folder_mounts m where m.team_id = p_team) people
  ), closed as (
    update private.space_folder_mounts m
       set state = 'closed', reason = judged.answer, closed_at = now()
      from judged
     where m.team_id = p_team and m.user_id = judged.user_id and m.state = 'active'
       and judged.answer in ('RIGHT_LOST', 'FOLDER_OFF')
    returning m.id
  )
  select coalesce(array_agg(closed.id), '{}') into v_closed from closed;

  -- Closed ones count too: whoever unmounted yesterday still knows the name.
  select coalesce(array_agg(m.id), '{}') into v_told from private.space_folder_mounts m
   where m.team_id = p_team and m.channel_epoch = s.channel_epoch and m.state = 'closed'
     and private.space_folder_allowed(p_team, m.user_id) in ('RIGHT_LOST', 'FOLDER_OFF');

  update private.space_folder_streams x set
    mounts = x.mounts - cardinality(v_closed),
    channel = case when cardinality(v_told) > 0 then private.space_folder_new_channel() else x.channel end,
    channel_epoch = x.channel_epoch + case when cardinality(v_told) > 0 then 1 else 0 end
   where x.team_id = p_team;

  -- The last word in the old channel. The computers it names ask at once and hear why; the rest take
  -- the new name within 0-20 s.
  if cardinality(v_told) > 0 then
    perform private.space_folder_send(s.channel, 'rights', jsonb_build_object('lost', to_jsonb(v_closed)));
  end if;
end;
$$;

-- "Somebody's right in this space may have changed." The answer is worked out at commit, by the stamp.
create function private.space_folder_recheck(p_team uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if private.space_folder_watched(p_team) then
    perform private.space_folder_mark(p_team, true);
  end if;
end;
$$;

create function private.space_folder_rights_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_team uuid;
begin
  if tg_table_name = 'team_members' then
    perform private.space_folder_recheck(old.team_id);
    if tg_op = 'UPDATE' and new.team_id is distinct from old.team_id then
      perform private.space_folder_recheck(new.team_id);
    end if;
  elsif tg_table_name = 'teams' then
    perform private.space_folder_recheck(old.id);
    if tg_op = 'DELETE' then
      -- An opened stream is removed by its last stamp, after the farewell in its channel.
      delete from private.space_folder_streams s where s.team_id = old.id and s.opened_at is null;
      delete from private.space_folder_flags f where f.team_id = old.id;
    end if;
  else
    for v_team in
      select member.team_id from public.team_members member
        join public.teams t on t.id = member.team_id and t.storage_backend = 'r2'
       where member.user_id = new.id and member.status = 'active' order by member.team_id
    loop
      perform private.space_folder_recheck(v_team);
    end loop;
  end if;
  return null;
end;
$$;
create trigger space_folder_member_rights after update or delete on public.team_members
  for each row execute function private.space_folder_rights_changed();
create trigger space_folder_team_rights after update of owner_id, status or delete on public.teams
  for each row execute function private.space_folder_rights_changed();
create trigger space_folder_profile_rights after update of account_status on public.profiles
  for each row when (old.account_status is distinct from new.account_status)
  execute function private.space_folder_rights_changed();

-- 4. What the edge function calls --------------------------------------------------------------

create function public.service_space_folder_enable(p_team uuid, p_enabled boolean) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if p_enabled and not private.space_is_r2(p_team) then
    raise exception 'STORAGE_BACKEND_MISMATCH' using errcode = '55000';
  end if;
  insert into private.space_folder_flags (team_id, enabled) values (p_team, p_enabled)
  on conflict (team_id) do update set enabled = excluded.enabled, changed_at = now();
  perform private.space_folder_recheck(p_team);
end;
$$;

-- `busy`: ask again in 100-300 ms, in a new transaction. `epoch`: a computer that already has files of
-- this space under another one puts them aside first. `device` is `by` in the signals of its own changes.
create function public.service_space_folder_mount(
  p_actor uuid, p_team uuid, p_installation text, p_host_hash text, p_token_hash text
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  s private.space_folder_streams%rowtype;
  v_answer text := private.space_folder_allowed(p_team, p_actor);
  m private.space_folder_mounts%rowtype;
  v_replaced integer;
begin
  if v_answer <> 'ok' then return jsonb_build_object('kind', 'refused', 'reason', v_answer); end if;
  if private.space_folder_open(p_team) = 'busy' then return jsonb_build_object('kind', 'busy'); end if;

  -- The stream row first, the right after it: a right taken away by a transaction that has just
  -- committed is seen here, and one that is still running will find this computer in its own stamp.
  select * into s from private.space_folder_streams x where x.team_id = p_team for update;
  v_answer := private.space_folder_allowed(p_team, p_actor);
  if v_answer <> 'ok' then return jsonb_build_object('kind', 'refused', 'reason', v_answer); end if;

  update private.space_folder_mounts x set state = 'closed', reason = 'REPLACED', closed_at = now()
   where x.team_id = p_team and x.state = 'active'
     and x.device = private.space_folder_device(p_actor, p_installation, p_host_hash);
  get diagnostics v_replaced = row_count;
  insert into private.space_folder_mounts (team_id, user_id, installation, host_hash, token_hash, channel_epoch)
  values (p_team, p_actor, p_installation, p_host_hash, p_token_hash, s.channel_epoch) returning * into m;
  update private.space_folder_streams x set mounts = x.mounts + 1 - v_replaced where x.team_id = p_team;

  return jsonb_build_object('kind', 'ok', 'mountId', m.id, 'device', m.device, 'expiresAt', m.expires_at,
    'epoch', s.epoch, 'seq', s.seq,
    'rootId', (select t.storage_root_material_id from public.teams t where t.id = p_team),
    'channel', s.channel, 'channelHash', private.space_folder_channel_hash(s.channel));
end;
$$;

-- The name of the channel goes to the logs of a computer only as this.
create function private.space_folder_channel_hash(p_channel text) returns text
language sql immutable strict set search_path = '' as $$
  select pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_channel, 'UTF8')), 'hex');
$$;

-- Leaving. Answers `closed` with the reason that came first, however often it is asked, or `unknown`: other
-- hardware cannot close the folder of the computer it was copied from. A pass past its term can still
-- leave; otherwise that computer would count as one that has the folder for ever.
create function public.service_space_folder_unmount(p_token_hash text, p_host_hash text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  m private.space_folder_mounts%rowtype;
begin
  select * into m from private.space_folder_mounts x where x.token_hash = p_token_hash;
  if private.space_folder_standing(m, p_host_hash) = 'unknown' then
    return jsonb_build_object('kind', 'unknown');
  end if;
  if m.state = 'active' then
    perform 1 from private.space_folder_streams x where x.team_id = m.team_id for update;
    update private.space_folder_mounts x set state = 'closed', reason = 'UNMOUNTED', closed_at = now()
     where x.id = m.id and x.state = 'active';
    if found then
      update private.space_folder_streams x set mounts = x.mounts - 1 where x.team_id = m.team_id;
    end if;
  end if;
  return (select jsonb_build_object('kind', 'closed', 'reason', x.reason)
    from private.space_folder_mounts x where x.id = m.id);
end;
$$;

-- The changes after a cursor of an epoch, with the current name of the channel. Answers:
--   unknown                     401
--   closed {reason}             403 MOUNT_CLOSED
--   refused {reason}            403 RIGHT_LOST or FOLDER_OFF, 409 SPACE_BLOCKED: the computer is still open
--   expired {epoch}, ok         private.space_folder_changes
create function public.service_space_folder_changes(
  p_token_hash text, p_host_hash text, p_epoch uuid, p_since bigint,
  p_limit integer default 1000, p_missed boolean default false
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  m private.space_folder_mounts%rowtype;
  v_standing text;
  v_answer text;
  v_channel text;
  v_changes jsonb;
begin
  select * into m from private.space_folder_mounts x where x.token_hash = p_token_hash;
  v_standing := private.space_folder_standing(m, p_host_hash);
  if v_standing = 'closed' then return jsonb_build_object('kind', 'closed', 'reason', m.reason); end if;
  if v_standing <> 'ok' then return jsonb_build_object('kind', 'unknown'); end if;
  v_answer := private.space_folder_allowed(m.team_id, m.user_id);
  if v_answer <> 'ok' then return jsonb_build_object('kind', 'refused', 'reason', v_answer); end if;

  v_changes := private.space_folder_changes(m.team_id, p_epoch, p_since, p_limit);

  if v_changes ->> 'kind' <> 'closed' then
    -- Telling the name is a write, so that a right lost in the same moment knows who was told: either
    -- the stamp of the loss sees this row, or this update finds the computer closed and tells nothing.
    select s.channel into v_channel from private.space_folder_streams s
     where s.team_id = m.team_id and s.channel_epoch = m.channel_epoch;
    if not found or p_missed then
      update private.space_folder_mounts x set
        channel_epoch = s.channel_epoch,
        missed_signals = x.missed_signals + case when p_missed then 1 else 0 end,
        last_missed_at = case when p_missed then now() else x.last_missed_at end
      from private.space_folder_streams s
      where x.id = m.id and x.state = 'active' and s.team_id = x.team_id
      returning s.channel into v_channel;
    end if;
    if found then
      return v_changes || jsonb_build_object('channel', v_channel,
        'channelHash', private.space_folder_channel_hash(v_channel));
    end if;
  end if;

  -- Closed while this request was running. The reason is there by now, and it need not be a lost right.
  -- Without one nobody closed it, and `closed` would cost the person their files.
  select * into m from private.space_folder_mounts x where x.id = m.id;
  if m.state = 'closed' then return jsonb_build_object('kind', 'closed', 'reason', m.reason); end if;
  return jsonb_build_object('kind', 'unknown');
end;
$$;

-- The rare check: [{token, epoch, seq, channelHash}] of one computer in, only the spaces that need
-- something out. An empty answer is 204. No names and no numbers leave here:
--   behind {epoch}    ask for changes. Another epoch is behind also when the number is the same
--   closed {reason}   what 403 MOUNT_CLOSED is to a request about one space
--   unknown           what 401 is
create function public.service_space_folder_check(p_host_hash text, p_spaces jsonb) returns jsonb
language sql volatile security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('token', asked.token) || told.answer), '[]'::jsonb)
    from jsonb_to_recordset(p_spaces) as asked(token text, epoch text, seq bigint, "channelHash" text)
    left join private.space_folder_mounts m on m.token_hash = asked.token
    left join private.space_folder_streams s on s.team_id = m.team_id
    cross join lateral (select case private.space_folder_standing(m, p_host_hash)
      when 'closed' then jsonb_build_object('state', 'closed', 'reason', m.reason)
      when 'ok' then case
        when s.epoch::text is distinct from asked.epoch or s.seq is distinct from asked.seq
          or private.space_folder_channel_hash(s.channel) is distinct from asked."channelHash"
        then jsonb_build_object('state', 'behind', 'epoch', s.epoch) end
      else jsonb_build_object('state', 'unknown') end as answer) told
   where told.answer is not null;
$$;

-- 5. Listening ---------------------------------------------------------------------------------

-- Realtime sets `realtime.topic` to the name a client asks for, and reads realtime.messages as that
-- client. The name is a bearer pass: whoever has the current one may listen, and nobody may send,
-- because there is no insert policy. An old name opens nothing, its kept messages included.
create function private.space_folder_channel_open() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.space_folder_streams s
     where s.channel = nullif(pg_catalog.current_setting('realtime.topic', true), '')
       and s.opened_at is not null);
$$;

do $$
begin
  if pg_catalog.to_regclass('realtime.messages') is null then
    raise notice 'space folder: no realtime.messages here, nobody can listen';
  else
    create policy space_folder_listen on realtime.messages for select to anon
      using (extension = 'broadcast' and private.space_folder_channel_open());
  end if;
end;
$$;

revoke all on function
  private.space_folder_device(uuid, text, text),
  private.space_folder_standing(private.space_folder_mounts, text),
  private.space_folder_person(uuid, uuid),
  private.space_folder_allowed(uuid, uuid),
  private.space_folder_settle_rights(uuid),
  private.space_folder_recheck(uuid),
  private.space_folder_rights_changed(),
  private.space_folder_channel_hash(text),
  private.space_folder_channel_open(),
  public.service_space_folder_enable(uuid, boolean),
  public.service_space_folder_mount(uuid, uuid, text, text, text),
  public.service_space_folder_unmount(text, text),
  public.service_space_folder_changes(text, text, uuid, bigint, integer, boolean),
  public.service_space_folder_check(text, jsonb)
from public, anon, authenticated, service_role;
-- The policy runs as the listener. `anon` has no usage on the schema `private`, so it cannot call this
-- by name; the policy keeps the function by its id.
grant execute on function private.space_folder_channel_open() to anon;
grant execute on function
  public.service_space_folder_enable(uuid, boolean),
  public.service_space_folder_mount(uuid, uuid, text, text, text),
  public.service_space_folder_unmount(text, text),
  public.service_space_folder_changes(text, text, uuid, bigint, integer, boolean),
  public.service_space_folder_check(text, jsonb)
to service_role;
