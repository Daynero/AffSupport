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
--            the folder and what waits to be sent stay. A computer past its term is never closed for that,
--            however long it slept; 30 days later it only stops being counted (asleep_at).
--   closed   403, with the reason: this folder is over on this computer, and its files go. Never 401, or a
--            computer that was off when its person left would keep the files.

-- As in 20270320100000: two seconds of waiting, or nothing of this file, and the run is repeated.
set local lock_timeout = '450ms';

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
  -- The token before the last renewal, good until that moment: the answer with the new term may be lost.
  old_token_hash text unique,
  old_token_until timestamptz,
  -- The term of the pass, not of the folder: a computer past it stays `active` and is asked to sign in.
  expires_at timestamptz not null default now() + interval '90 days',
  -- Past its term for 30 days: not one of streams.mounts any more. Closing it does not count it out twice.
  asleep_at timestamptz,
  -- The newest channel name this computer was told; 0: none yet. Also kept after it is closed: a computer
  -- that unmounted still knows the name.
  channel_epoch bigint not null default 0,
  missed_signals integer not null default 0,
  last_missed_at timestamptz,
  state text not null default 'active' check (state in ('active', 'closed')),
  reason text,
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  constraint space_folder_mounts_old_token_check check ((old_token_hash is null) = (old_token_until is null)),
  constraint space_folder_mounts_closed_check check (
    (state = 'closed') = (closed_at is not null) and (state = 'closed') = (reason is not null))
);
create unique index space_folder_mounts_computer_idx
  on private.space_folder_mounts (team_id, device) where state = 'active';
-- All the spaces of one computer: its person signs out.
create index space_folder_mounts_device_idx on private.space_folder_mounts (device) where state = 'active';

alter table private.space_folder_flags enable row level security;
alter table private.space_folder_flags force row level security;
alter table private.space_folder_mounts enable row level security;
alter table private.space_folder_mounts force row level security;
revoke all on table private.space_folder_flags, private.space_folder_mounts
  from public, anon, authenticated, service_role;

-- 2. The rule ----------------------------------------------------------------------------------

-- Has this person every one of these permissions, whatever the tariff says? While the space is open this
-- is the same answer as private.can for each of them; tests/space-folder-db compares the two over every
-- role and override.
create function private.space_folder_permits(p_team uuid, p_user uuid, p_permissions text[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select private.team_profile_active(p_user) and (
      select bool_and(coalesce(
        case when t.owner_id <> p_user and member.permission_overrides ? need.permission
          then coalesce((member.permission_overrides ->> need.permission)::boolean, false) end,
        granted.allowed, false))
      from unnest(p_permissions) as need(permission)
      left join public.role_permissions granted on granted.permission = need.permission
        and granted.role = case when t.owner_id = p_user then 'owner' else member.base_role end)
    from public.teams t
    join public.team_members member on member.team_id = t.id and member.user_id = p_user and member.status = 'active'
    where t.id = p_team and t.status = 'active'), false);
$$;

-- What the folder needs: all four.
create function private.space_folder_person(p_team uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.space_folder_permits(p_team, p_user, array['view', 'download', 'upload', 'edit']);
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

-- "It is over", as every 403 of the folder says it: why, and the epoch that the history of the space has now.
-- A database restored from a copy may have forgotten a person or a switch, and such an answer would cost the
-- person the files that are only on their disk. A computer that knows another epoch puts them aside first. Without
-- `epoch` there is no stream: the space was deleted for good. Only who brought a pass that we know hears it.
create function private.space_folder_over(p_team uuid, p_kind text, p_reason text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object('kind', p_kind, 'reason', p_reason, 'epoch',
    (select s.epoch from private.space_folder_streams s where s.team_id = p_team)));
$$;

-- What a closed computer hears. The first reason stays, except REPLACED: with it the files stay as well, until
-- the person signs in there again. Who has lost the right since then hears that, or they would stay for ever.
create function private.space_folder_closed(m private.space_folder_mounts) returns jsonb
language sql stable security definer set search_path = '' as $$
  select private.space_folder_over(m.team_id, 'closed', case when m.reason = 'REPLACED' then (
      select case when rule.answer in ('RIGHT_LOST', 'FOLDER_OFF') then rule.answer else m.reason end
        from (select private.space_folder_allowed(m.team_id, m.user_id) as answer) rule)
    else m.reason end);
$$;

-- What the pass of a request is worth; the only place that says so. The request brings the token and the
-- hardware it runs on, both as hashes. A closed computer is `closed` first of all, also after its term
-- and on other hardware: its files have to go either way.
--   unknown {expired}  told apart only because a computer past its term may still leave
--   closed {reason, epoch}
--                      also for a computer past its term whose person has no right any more. Nobody has
--                      closed it when the space had no other computers left and was not watched.
create function private.space_folder_standing(
  m private.space_folder_mounts, p_host_hash text, p_token_hash text
) returns jsonb
language sql stable set search_path = '' as $$
  select case
    when m.id is null then jsonb_build_object('kind', 'unknown')
    when m.state = 'closed' then private.space_folder_closed(m)
    when m.host_hash is distinct from p_host_hash then jsonb_build_object('kind', 'unknown')
    when m.token_hash <> p_token_hash and m.old_token_until <= now() then jsonb_build_object('kind', 'unknown')
    when m.expires_at > now() then jsonb_build_object('kind', 'ok')
    else (
      select case when rule.answer in ('RIGHT_LOST', 'FOLDER_OFF')
        then private.space_folder_over(m.team_id, 'closed', rule.answer)
        else jsonb_build_object('kind', 'unknown', 'expired', true) end
      from (select private.space_folder_allowed(m.team_id, m.user_id) as answer) rule) end;
$$;

-- The first half of every request that brings a pass: `refusal` is the whole answer when there is one. The
-- pass comes first and the right second, both as they are now.
create function private.space_folder_enter(
  p_token_hash text, p_host_hash text, out refusal jsonb, out mount private.space_folder_mounts
)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_answer text;
begin
  select * into mount from private.space_folder_mounts x
   where x.token_hash = p_token_hash or x.old_token_hash = p_token_hash;
  refusal := private.space_folder_standing(mount, p_host_hash, p_token_hash);
  if refusal ->> 'kind' <> 'ok' then return; end if;
  v_answer := private.space_folder_allowed(mount.team_id, mount.user_id);
  -- An unpaid space takes no files away, so its answer names no epoch.
  refusal := case v_answer when 'ok' then null
    when 'SPACE_BLOCKED' then jsonb_build_object('kind', 'refused', 'reason', v_answer)
    else private.space_folder_over(mount.team_id, 'refused', v_answer) end;
end;
$$;

-- 3. A lost right retires the channel name -----------------------------------------------------

-- Called by the stamp only, under the lock of the stream row. Closes the computers whose person has no
-- right any more, and gives the channel a new name when such a person was told the current one. A
-- change that takes nothing away from anybody changes no name. What these computers were sending is over too
-- (private.space_folder_stop_uploads comes with the uploads, two migrations later).
create function private.space_folder_settle_rights(p_team uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  s private.space_folder_streams%rowtype;
  v_closed uuid[];
  v_awake integer;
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
    returning m.id, m.asleep_at is null as awake
  )
  select coalesce(array_agg(closed.id), '{}'), count(*) filter (where closed.awake)
    into v_closed, v_awake from closed;
  if cardinality(v_closed) > 0 then perform private.space_folder_stop_uploads(p_team); end if;

  -- Closed ones count too: whoever unmounted yesterday still knows the name.
  select coalesce(array_agg(m.id), '{}') into v_told from private.space_folder_mounts m
   where m.team_id = p_team and m.channel_epoch = s.channel_epoch and m.state = 'closed'
     and private.space_folder_allowed(p_team, m.user_id) in ('RIGHT_LOST', 'FOLDER_OFF');

  update private.space_folder_streams x set
    mounts = x.mounts - v_awake,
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
-- The space first, as those who write do: the other way round the two would wait for each other.
create trigger space_folder_team_rights after update of owner_id, status or delete on public.teams
  for each row execute function private.space_folder_rights_changed();
create trigger space_folder_member_rights after update or delete on public.team_members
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

-- What the page says about the folder of this space to this person, before anybody asks for one. It changes
-- nothing and keeps nothing. A space that is not there and one that is somebody else's are both `no_right`, as
-- for a member who may not edit: the answer tells no stranger that there is such a space.
create function public.service_space_folder_available(p_actor uuid, p_team uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('kind', 'ok', 'folder',
    case private.space_folder_allowed(p_team, p_actor)
      when 'ok' then 'available' when 'FOLDER_OFF' then 'off' when 'SPACE_BLOCKED' then 'blocked'
      else 'no_right' end);
$$;

-- `busy`: ask again in 100-300 ms, in a new transaction. `epoch`: a computer that already has files of
-- this space under another one puts them aside first. `device` is `by` in the signals of its own changes.
-- The same request again gets the same answer: the first one may have been lost. TOKEN_USED: this token
-- already belongs to another opening, or to one that is over.
--
-- A page asks for this and sees the answer, so it carries no name of the channel: only
-- service_space_folder_changes gives that, to the computer that has the token.
create function public.service_space_folder_mount(
  p_actor uuid, p_team uuid, p_installation text, p_host_hash text, p_token_hash text
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  s private.space_folder_streams%rowtype;
  v_answer text := private.space_folder_allowed(p_team, p_actor);
  v_device text := private.space_folder_device(p_actor, p_installation, p_host_hash);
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

  select * into m from private.space_folder_mounts x
   where x.token_hash = p_token_hash or x.old_token_hash = p_token_hash;
  if not found then
    with replaced as (
      update private.space_folder_mounts x set state = 'closed', reason = 'REPLACED', closed_at = now()
       where x.team_id = p_team and x.state = 'active' and x.device = v_device
      returning x.asleep_at is null as awake
    )
    select count(*) filter (where replaced.awake) into v_replaced from replaced;
    insert into private.space_folder_mounts (team_id, user_id, installation, host_hash, token_hash)
    values (p_team, p_actor, p_installation, p_host_hash, p_token_hash) returning * into m;
    update private.space_folder_streams x set mounts = x.mounts + 1 - v_replaced where x.team_id = p_team;
  elsif (m.team_id, m.device, m.token_hash) is distinct from (p_team, v_device, p_token_hash)
     or private.space_folder_standing(m, p_host_hash, p_token_hash) ->> 'kind' <> 'ok' then
    return jsonb_build_object('kind', 'refused', 'reason', 'TOKEN_USED');
  end if;

  return jsonb_build_object('kind', 'ok', 'mountId', m.id, 'device', m.device, 'expiresAt', m.expires_at,
    'epoch', s.epoch, 'seq', s.seq,
    'rootId', (select t.storage_root_material_id from public.teams t where t.id = p_team));
end;
$$;

-- The name of the channel goes to the logs of a computer only as this.
create function private.space_folder_channel_hash(p_channel text) returns text
language sql immutable strict set search_path = '' as $$
  select pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_channel, 'UTF8')), 'hex');
$$;

-- One computer leaves one space. Whoever comes second changes nothing, so the first reason stays.
create function private.space_folder_leave(p_team uuid, p_mount uuid, p_reason text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_awake integer;
begin
  perform 1 from private.space_folder_streams x where x.team_id = p_team for update;
  update private.space_folder_mounts x set state = 'closed', reason = p_reason, closed_at = now()
   where x.id = p_mount and x.state = 'active'
  returning (x.asleep_at is null)::integer into v_awake;
  if v_awake = 1 then
    update private.space_folder_streams x set mounts = x.mounts - 1 where x.team_id = p_team;
  end if;
  perform private.space_folder_stop_uploads(p_team);
end;
$$;

-- Leaving. Answers `closed` with the reason that came first, however often it is asked, or `unknown`: other
-- hardware cannot close the folder of the computer it was copied from. A pass past its term can still
-- leave; otherwise that computer would count as one that has the folder for ever.
create function public.service_space_folder_unmount(p_token_hash text, p_host_hash text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  m private.space_folder_mounts%rowtype;
  v_standing jsonb;
begin
  select * into m from private.space_folder_mounts x
   where x.token_hash = p_token_hash or x.old_token_hash = p_token_hash;
  v_standing := private.space_folder_standing(m, p_host_hash, p_token_hash);
  if v_standing ->> 'kind' = 'unknown' and not v_standing ? 'expired' then return v_standing; end if;
  if m.state = 'active' then perform private.space_folder_leave(m.team_id, m.id, 'UNMOUNTED'); end if;
  return (select private.space_folder_closed(x) from private.space_folder_mounts x where x.id = m.id);
end;
$$;

-- "Sign out" on the page: the folders of this person on this computer are over in every space, also when the
-- program there does not answer. The page asks in the session of the person, before it ends; a session that was
-- lost asks nothing. The number of the computer is made of the person and of the hardware, so nobody closes a
-- folder of somebody else, nor the one on the computer this one was copied from. Asked again it finds nothing
-- open. A program that is only cut off from the page hears it in the channel, by the same word as a lost right,
-- and not half an hour later by its rare check; the name stays, nobody lost a right.
create function public.service_space_folder_sign_out(
  p_actor uuid, p_installation text, p_host_hash text
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  m record;
begin
  -- In the order of every transaction that takes the stream rows of several spaces.
  for m in
    select x.id, x.team_id from private.space_folder_mounts x
     where x.device = private.space_folder_device(p_actor, p_installation, p_host_hash) and x.state = 'active'
     order by x.team_id
  loop
    perform private.space_folder_leave(m.team_id, m.id, 'SIGNED_OUT');
    perform private.space_folder_send(s.channel, 'rights', jsonb_build_object('lost', jsonb_build_array(m.id)))
      from private.space_folder_streams s where s.team_id = m.team_id;
  end loop;
  return jsonb_build_object('kind', 'ok');
end;
$$;

-- Closed while its request was running. The reason is there by now, and it need not be a lost right.
-- Without one nobody closed it, and `closed` would cost the person their files.
create function private.space_folder_closed_meanwhile(p_mount uuid) returns jsonb
language sql volatile security definer set search_path = '' as $$
  select coalesce((
    select private.space_folder_closed(m)
      from private.space_folder_mounts m where m.id = p_mount and m.state = 'closed'),
    jsonb_build_object('kind', 'unknown'));
$$;

-- What the person of this computer may do, as every list and every page of changes says it. Who may not
-- edit has no folder, so the role is always the same one; deleting is a permission of its own.
create function private.space_folder_role(m private.space_folder_mounts) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('role', 'editor',
    'mayDelete', private.space_folder_permits(m.team_id, m.user_id, array['delete']));
$$;

-- The changes after a cursor of an epoch, with the current name of the channel. Answers:
--   unknown                     401
--   closed {reason, epoch}      403 MOUNT_CLOSED
--   refused {reason, epoch}     403 RIGHT_LOST or FOLDER_OFF, and without `epoch` 409 SPACE_BLOCKED: the
--                               computer is still open
--   expired {epoch}, ok         private.space_folder_changes
create function public.service_space_folder_changes(
  p_token_hash text, p_host_hash text, p_epoch uuid, p_since bigint,
  p_limit integer default 1000, p_missed boolean default false
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  entered record;
  m private.space_folder_mounts%rowtype;
  v_channel text;
  v_changes jsonb;
begin
  select * into entered from private.space_folder_enter(p_token_hash, p_host_hash);
  if entered.refusal is not null then return entered.refusal; end if;
  m := entered.mount;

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
      return v_changes || private.space_folder_role(m) || jsonb_build_object(
        'channel', v_channel, 'channelHash', private.space_folder_channel_hash(v_channel));
    end if;
  end if;
  return private.space_folder_closed_meanwhile(m.id);
end;
$$;

-- The rare check: [{token, epoch, seq, channelHash}] of one computer in, only the spaces that need
-- something out, each by its place in the question, from 0. An empty answer is 204. No names, no tokens
-- and no numbers leave here:
--   behind {epoch}    ask for changes. Another epoch is behind also when the number is the same
--   closed {reason, epoch}   what 403 MOUNT_CLOSED is to a request about one space
--   unknown           what 401 is
create function public.service_space_folder_check(p_host_hash text, p_spaces jsonb) returns jsonb
language sql volatile security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('place', asked.place - 1) || told.answer order by asked.place), '[]'::jsonb)
    from rows from (jsonb_to_recordset(p_spaces) as (token text, epoch text, seq bigint, "channelHash" text))
      with ordinality as asked(token, epoch, seq, "channelHash", place)
    left join private.space_folder_mounts m on m.token_hash = asked.token or m.old_token_hash = asked.token
    left join private.space_folder_streams s on s.team_id = m.team_id
    cross join lateral (select private.space_folder_standing(m, p_host_hash, asked.token) as standing) pass
    cross join lateral (select case
      when pass.standing ->> 'kind' <> 'ok' then pass.standing - 'expired'
      when s.epoch::text is distinct from asked.epoch or s.seq is distinct from asked.seq
        or private.space_folder_channel_hash(s.channel) is distinct from asked."channelHash"
      then jsonb_build_object('kind', 'behind', 'epoch', s.epoch) end as answer) told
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
  private.space_folder_permits(uuid, uuid, text[]),
  private.space_folder_person(uuid, uuid),
  private.space_folder_allowed(uuid, uuid),
  private.space_folder_over(uuid, text, text),
  private.space_folder_closed(private.space_folder_mounts),
  private.space_folder_standing(private.space_folder_mounts, text, text),
  private.space_folder_enter(text, text),
  private.space_folder_role(private.space_folder_mounts),
  private.space_folder_closed_meanwhile(uuid),
  private.space_folder_leave(uuid, uuid, text),
  private.space_folder_settle_rights(uuid),
  private.space_folder_recheck(uuid),
  private.space_folder_rights_changed(),
  private.space_folder_channel_hash(text),
  private.space_folder_channel_open(),
  public.service_space_folder_enable(uuid, boolean),
  public.service_space_folder_available(uuid, uuid),
  public.service_space_folder_mount(uuid, uuid, text, text, text),
  public.service_space_folder_unmount(text, text),
  public.service_space_folder_sign_out(uuid, text, text),
  public.service_space_folder_changes(text, text, uuid, bigint, integer, boolean),
  public.service_space_folder_check(text, jsonb)
from public, anon, authenticated, service_role;
-- The policy runs as the listener. `anon` has no usage on the schema `private`, so it cannot call this
-- by name; the policy keeps the function by its id.
grant execute on function private.space_folder_channel_open() to anon;
grant execute on function
  public.service_space_folder_enable(uuid, boolean),
  public.service_space_folder_available(uuid, uuid),
  public.service_space_folder_mount(uuid, uuid, text, text, text),
  public.service_space_folder_unmount(text, text),
  public.service_space_folder_sign_out(uuid, text, text),
  public.service_space_folder_changes(text, text, uuid, bigint, integer, boolean),
  public.service_space_folder_check(text, jsonb)
to service_role;
