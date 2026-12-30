-- 20270426100000: a person's own agent works in Soty through a key they made (soty-mcp).
--
-- The `mcp` edge function holds no session of anybody. It knows a key; the database knows whose it
-- is. Everything an agent does goes through `service_agent_access_call`, which on EVERY call reads
-- the key's row again (known, not revoked, not over, its level, the space in its list, the person
-- still an active member of that space) and takes the person from that row and from nowhere else: a
-- call that names another person or another space is refused, not corrected in silence. It then runs
-- one function of a closed list, and that function checks the person's rights exactly as it does for
-- the web. A read runs in a read-only transaction.
--
-- The key itself is shown once and never stored: only its SHA-256 is. The journal keeps who, by
-- which key, which tool, when and how it ended. No argument, name or text is written there.

set local lock_timeout = '1950ms';

create table private.agent_access_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  key_sha256 bytea not null unique check (octet_length(key_sha256) = 32),
  key_tail text not null check (key_tail ~ '^[0-9a-f]{4}$'),
  level text not null check (level in ('read', 'write')),
  created_at timestamptz not null default now(),
  -- Null: until it is revoked.
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz,
  -- Requests of the key since minute_at, those that reach no tool as well.
  minute_at timestamptz not null default clock_timestamp(),
  minute_requests integer not null default 0
);
create index agent_access_keys_person on private.agent_access_keys (user_id) where revoked_at is null;

create table private.agent_access_spaces (
  access_id uuid not null references private.agent_access_keys (id) on delete cascade,
  team_id uuid not null references public.teams (id) on delete cascade,
  primary key (access_id, team_id)
);
create index agent_access_spaces_team on private.agent_access_spaces (team_id);

create table private.agent_access_calls (
  id uuid primary key default gen_random_uuid(),
  access_id uuid not null references private.agent_access_keys (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  team_id uuid references public.teams (id) on delete set null,
  tool text not null check (tool ~ '^[a-z][a-z_]{1,47}$'),
  level text not null check (level in ('read', 'write')),
  client text check (client ~ '^[a-z0-9][a-z0-9._-]{0,39}$'),
  -- SHA-256 of what the agent called its request, and of its arguments: neither can be read back.
  request_sha256 text check (request_sha256 ~ '^[0-9a-f]{64}$'),
  args_sha256 text check (args_sha256 ~ '^[0-9a-f]{64}$'),
  state text not null default 'running' check (state in ('running', 'succeeded', 'refused', 'failed')),
  code text check (code ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  -- The ids of what was made, so that the same request answers the same thing. Never a name.
  result_ref jsonb check (result_ref is null
    or (jsonb_typeof(result_ref) = 'object' and pg_column_size(result_ref) <= 8192)),
  steps integer not null default 0,
  audited boolean not null default false,
  started_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz
);
create index agent_access_calls_recent on private.agent_access_calls (access_id, started_at desc);
create index agent_access_calls_age on private.agent_access_calls (started_at);
create index agent_access_calls_space on private.agent_access_calls (team_id, started_at desc);
create unique index agent_access_calls_request on private.agent_access_calls (access_id, tool, request_sha256)
  where request_sha256 is not null and state in ('running', 'succeeded');

-- What an agent may reach. `runs_as`: 'member' is a function the web calls with the person's own
-- session; 'service' is one an edge function calls after it has recognised the person, and
-- `person_arg` is where it is told who that is. `team_arg` is where the space is named: an argument,
-- 'p_input.teamId', 'upload' (the space of the upload p_upload), or null for a function that reads
-- nothing of anybody.
create table private.agent_access_functions (
  name text primary key,
  signature text not null,
  level text not null check (level in ('read', 'write')),
  runs_as text not null check (runs_as in ('member', 'service')),
  team_arg text,
  person_arg text,
  check (runs_as = 'member' or person_arg is not null or team_arg is null)
);

alter table private.agent_access_keys enable row level security;
alter table private.agent_access_spaces enable row level security;
alter table private.agent_access_calls enable row level security;
alter table private.agent_access_functions enable row level security;
revoke all on private.agent_access_keys, private.agent_access_spaces, private.agent_access_calls,
  private.agent_access_functions from public, anon, authenticated, service_role;

-- None of the three keeps a file in use; without these lines the search for files of finished tasks
-- stops for the whole database (private.task_cleanup_coverage_verified).
do $exempt$
declare
  body text := pg_get_functiondef('private.task_cleanup_exempt_tables()'::regprocedure);
  first_row constant text := '    (''private'', ''task_cleanup_passes'', ';
begin
  if (length(body) - length(replace(body, first_row, ''))) <> length(first_row) then
    raise exception 'AGENT_ACCESS_PATCH_MISSING: private.task_cleanup_exempt_tables()';
  end if;
  execute replace(body, first_row,
    '    (''private'', ''agent_access_calls'', ''id,access_id,user_id,team_id,tool,level,client,request_sha256,args_sha256,state,code,result_ref'', ''keys, leases and devices''),
    (''private'', ''agent_access_functions'', ''name,signature,level,runs_as,team_arg,person_arg'', ''keys, leases and devices''),
    (''private'', ''agent_access_keys'', ''id,user_id,name,key_tail,level'', ''keys, leases and devices''),
    (''private'', ''agent_access_spaces'', ''access_id,team_id'', ''keys, leases and devices''),
' || first_row);
end
$exempt$;

-- ---------------------------------------------------------------------------------------------
-- The person's own page: make a key, see the keys, take one back.
-- ---------------------------------------------------------------------------------------------

create function private.agent_access_json(p_access uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', k.id, 'name', k.name, 'tail', k.key_tail, 'level', k.level,
    'createdAt', k.created_at, 'expiresAt', k.expires_at, 'lastUsedAt', k.last_used_at,
    'expired', k.expires_at is not null and k.expires_at <= now(),
    'spaces', coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name) order by t.name, t.id)
        from private.agent_access_spaces s join public.teams t on t.id = s.team_id
       where s.access_id = k.id and private.team_role(t.id, k.user_id) is not null), '[]'::jsonb))
    from private.agent_access_keys k where k.id = p_access;
$$;

create function public.create_agent_access(p_name text, p_level text, p_teams uuid[], p_days integer default 90)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  person uuid := auth.uid();
  title text := btrim(regexp_replace(coalesce(p_name, ''), '[[:cntrl:][:space:]]+', ' ', 'g'));
  teams uuid[];
  secret text;
  made uuid;
begin
  if person is null or not private.team_profile_active(person) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  select array_agg(distinct one) into teams from unnest(p_teams) as one where one is not null;
  if char_length(title) not between 1 and 60 or p_level is null or p_level not in ('read', 'write')
     or coalesce(cardinality(teams), 0) not between 1 and 50
     or (p_days is not null and p_days not in (7, 30, 90, 365)) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(teams) as one where private.team_role(one, person) is null) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  -- One person at a time, so that two pages cannot pass the limit together.
  perform pg_advisory_xact_lock(hashtextextended('agent_access:' || person::text, 0));
  if (select count(*) from private.agent_access_keys
       where user_id = person and revoked_at is null
         and (expires_at is null or expires_at > now())) >= 20 then
    raise exception 'RATE_LIMITED' using errcode = '54000';
  end if;
  -- 244 random bits; the prefix lets a person and a secret scanner recognise it.
  secret := 'soty_' || replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into private.agent_access_keys (user_id, name, key_sha256, key_tail, level, expires_at)
  values (person, title, sha256(convert_to(secret, 'UTF8')), right(secret, 4), p_level,
          case when p_days is null then null else now() + make_interval(days => p_days) end)
  returning id into made;
  insert into private.agent_access_spaces (access_id, team_id) select made, one from unnest(teams) as one;
  return private.agent_access_json(made) || jsonb_build_object('key', secret);
end;
$$;

create function public.list_agent_accesses() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'PERMISSION_DENIED' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(private.agent_access_json(k.id) order by k.created_at desc, k.id)
      from private.agent_access_keys k
     where k.user_id = auth.uid() and k.revoked_at is null), '[]'::jsonb);
end;
$$;

create function public.revoke_agent_access(p_access uuid) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'PERMISSION_DENIED' using errcode = '42501'; end if;
  update private.agent_access_keys set revoked_at = coalesce(revoked_at, now())
   where id = p_access and user_id = auth.uid();
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  return true;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- The edge function's side. The key arrives as its SHA-256 in hex.
-- ---------------------------------------------------------------------------------------------

-- Why this key may not be used now, or null.
create function private.agent_access_refusal(k private.agent_access_keys, p_level text, p_team uuid)
returns text
language sql stable security definer set search_path = '' as $$
  select case
    when k.id is null then 'ACCESS_KEY_UNKNOWN'
    when k.revoked_at is not null then 'ACCESS_KEY_REVOKED'
    when k.expires_at is not null and k.expires_at <= clock_timestamp() then 'ACCESS_KEY_EXPIRED'
    when not private.team_profile_active(k.user_id) then 'ACCESS_KEY_REVOKED'
    when p_level = 'write' and k.level <> 'write' then 'ACCESS_READ_ONLY'
    when p_team is not null and (
      not exists (select 1 from private.agent_access_spaces s where s.access_id = k.id and s.team_id = p_team)
      or private.team_role(p_team, k.user_id) is null) then 'ACCESS_SPACE_CLOSED'
  end;
$$;

create function private.agent_access_by_key(p_key text) returns private.agent_access_keys
language sql stable security definer set search_path = '' as $$
  select k from private.agent_access_keys k
   where p_key ~ '^[0-9a-f]{64}$' and k.key_sha256 = decode(p_key, 'hex');
$$;

-- Who the key is for, before any tool runs: its level and the spaces open to it now. Every request
-- comes through here, so here they are counted: a list of tools or a wrong argument reaches no tool
-- and would otherwise cost nothing. The limit lies above that of the tools, whose refusal says more.
create function public.service_agent_access_open(p_key text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  k private.agent_access_keys := private.agent_access_by_key(p_key);
  refusal text := private.agent_access_refusal(k, 'read', null);
  this_minute integer;
begin
  if refusal is not null then return jsonb_build_object('ok', false, 'code', refusal); end if;
  update private.agent_access_keys as one
     set minute_requests = case when one.minute_at > clock_timestamp() - interval '1 minute'
           then one.minute_requests + 1 else 1 end,
         minute_at = case when one.minute_at > clock_timestamp() - interval '1 minute'
           then one.minute_at else clock_timestamp() end
   where one.id = k.id returning one.minute_requests into this_minute;
  if this_minute > 300 then return jsonb_build_object('ok', false, 'code', 'RATE_LIMITED'); end if;
  return jsonb_build_object('ok', true, 'level', k.level, 'expiresAt', k.expires_at,
    'spaces', coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'storage', t.storage_backend,
               'role', private.team_role(t.id, k.user_id)) order by t.name, t.id)
        from private.agent_access_spaces s join public.teams t on t.id = s.team_id
       where s.access_id = k.id and private.team_role(t.id, k.user_id) is not null), '[]'::jsonb));
end;
$$;

-- A tool begins. The key's row is held, so its calls are counted one after another. A refusal is an
-- answer, not an error: an error would take the journal's line back with it.
create function public.service_agent_access_begin(
  p_key text, p_tool text, p_level text, p_team uuid default null, p_request text default null,
  p_args_sha256 text default null, p_client text default null)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  k private.agent_access_keys;
  refusal text;
  before private.agent_access_calls;
  request_hash text;
  in_minute integer;
  writes_in_minute integer;
  in_day integer;
  made uuid;
begin
  if p_level is null or p_level not in ('read', 'write') or p_tool is null
     or (p_request is not null and char_length(p_request) not between 1 and 200) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select * into k from private.agent_access_keys
   where p_key ~ '^[0-9a-f]{64}$' and key_sha256 = decode(p_key, 'hex') for update;
  if k.id is null then return jsonb_build_object('ok', false, 'code', 'ACCESS_KEY_UNKNOWN'); end if;

  select count(*), count(*) filter (where c.level = 'write') into in_minute, writes_in_minute
    from private.agent_access_calls c
   where c.access_id = k.id and c.started_at > clock_timestamp() - interval '1 minute';
  if in_minute >= 120 or (p_level = 'write' and writes_in_minute >= 40) then
    return jsonb_build_object('ok', false, 'code', 'RATE_LIMITED', 'retryAfter', 60);
  end if;
  select count(*) into in_day from private.agent_access_calls c
   where c.access_id = k.id and c.started_at > clock_timestamp() - interval '1 day';
  if in_day >= 10000 then
    return jsonb_build_object('ok', false, 'code', 'RATE_LIMITED', 'retryAfter', 3600);
  end if;

  refusal := private.agent_access_refusal(k, p_level, p_team);
  if refusal is not null then
    insert into private.agent_access_calls (access_id, user_id, team_id, tool, level, client, state, code, finished_at)
    values (k.id, k.user_id, (select t.id from public.teams t join private.agent_access_spaces s
              on s.team_id = t.id and s.access_id = k.id where t.id = p_team),
            p_tool, p_level, p_client, 'refused', refusal, clock_timestamp());
    return jsonb_build_object('ok', false, 'code', refusal);
  end if;

  if p_request is not null then
    request_hash := encode(sha256(convert_to(p_request, 'UTF8')), 'hex');
    select * into before from private.agent_access_calls c
     where c.access_id = k.id and c.tool = p_tool and c.request_sha256 = request_hash
       and (c.state in ('running', 'succeeded') or c.result_ref is not null)
     order by c.result_ref is null, c.started_at desc limit 1;
    if before.id is not null then
      if before.args_sha256 is distinct from p_args_sha256 or before.team_id is distinct from p_team then
        return jsonb_build_object('ok', false, 'code', 'REQUEST_ID_REUSED');
      end if;
      -- With a ref it is done, even if the answer or the end of the call was lost on the way.
      if before.state = 'succeeded' or before.result_ref is not null then
        return jsonb_build_object('ok', true, 'replay', coalesce(before.result_ref, '{}'::jsonb));
      end if;
      if before.started_at > clock_timestamp() - interval '3 minutes' then
        return jsonb_build_object('ok', false, 'code', 'REQUEST_IN_PROGRESS', 'retryAfter', 15);
      end if;
      -- It was cut off half way, and running it again finishes it. The functions under a tool have
      -- request keys of their own, made from the same request, or come to the same state twice; a
      -- copy has neither, so service_agent_access_call writes down what it made.
      update private.agent_access_calls set state = 'failed', code = 'ABANDONED', finished_at = clock_timestamp()
       where id = before.id;
    end if;
  end if;

  insert into private.agent_access_calls
    (access_id, user_id, team_id, tool, level, client, request_sha256, args_sha256)
  values (k.id, k.user_id, p_team, p_tool, p_level, p_client, request_hash, p_args_sha256)
  returning id into made;
  update private.agent_access_keys set last_used_at = clock_timestamp() where id = k.id;
  return jsonb_build_object('ok', true, 'call', made, 'access', k.id, 'person', k.user_id, 'level', k.level);
end;
$$;

-- One function of the closed list, as the person the key belongs to.
create function public.service_agent_access_call(p_key text, p_call uuid, p_function text, p_args jsonb default '{}'::jsonb)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  k private.agent_access_keys := private.agent_access_by_key(p_key);
  c private.agent_access_calls;
  f private.agent_access_functions;
  proc record;
  args jsonb := coalesce(p_args, '{}'::jsonb);
  refusal text;
  named_team text;
  columns text;
  passed text;
  source text;
  answer jsonb;
  previous_sub text := coalesce(current_setting('request.jwt.claim.sub', true), '');
  previous_claims text := coalesce(current_setting('request.jwt.claims', true), '');
begin
  select * into f from private.agent_access_functions where name = p_function;
  if f.name is null or jsonb_typeof(args) <> 'object' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select * into c from private.agent_access_calls where id = p_call;
  refusal := private.agent_access_refusal(k, f.level, c.team_id);
  if refusal is not null then raise exception '%', refusal using errcode = '42501'; end if;
  -- The call is this key's, still open, and a reading tool does not write.
  if c.id is null or c.access_id <> k.id or c.user_id <> k.user_id or c.state <> 'running'
     or c.started_at < clock_timestamp() - interval '10 minutes'
     or (f.level = 'write' and c.level <> 'write') then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if c.steps >= 400 then raise exception 'RATE_LIMITED' using errcode = '54000'; end if;

  -- The person is the key's. Naming somebody else is refused; naming nobody is filled in.
  if f.person_arg is not null then
    if args ? f.person_arg and args->>f.person_arg is distinct from k.user_id::text then
      raise exception 'PERMISSION_DENIED' using errcode = '42501';
    end if;
    args := args || jsonb_build_object(f.person_arg, k.user_id);
  end if;
  -- The space is the call's, which the key was checked for just above.
  if f.team_arg is not null then
    named_team := case f.team_arg
      when 'p_input.teamId' then args->'p_input'->>'teamId'
      when 'upload' then (select u.team_id::text from public.space_uploads u where u.id = (args->>'p_upload')::uuid)
      else args->>f.team_arg end;
    if c.team_id is null or named_team is distinct from c.team_id::text then
      raise exception 'PERMISSION_DENIED' using errcode = '42501';
    end if;
  end if;

  select p.oid, p.proname, p.proretset, p.prorettype, coalesce(p.proargnames, '{}'::text[]) as names,
         p.proargtypes::oid[] as types, p.pronargs
    into proc from pg_catalog.pg_proc p
   where p.oid = to_regprocedure('public.' || f.signature) and p.prosecdef;
  if proc.oid is null
     or (f.runs_as = 'member' and not has_function_privilege('authenticated', proc.oid, 'execute')) then
    raise exception 'TEAM_TRANSPORT_UNAVAILABLE' using errcode = '55000';
  end if;
  if exists (select 1 from jsonb_object_keys(args) as given(name)
              where given.name <> all (proc.names[1:proc.pronargs])) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select string_agg(format('%I %s', proc.names[i], format_type(proc.types[i - 1], null)), ', ' order by i),
         string_agg(format('%1$I => r.%1$I', proc.names[i]), ', ' order by i)
    into columns, passed
    from generate_series(1, proc.pronargs) as i where args ? proc.names[i];
  source := case when columns is null then format('public.%I() as f', proc.proname)
    else format('jsonb_to_record($1) as r(%s) cross join lateral public.%I(%s) as f', columns, proc.proname, passed) end;

  if f.level = 'write' or c.level = 'write' then
    update private.agent_access_calls set steps = steps + 1 where id = c.id;
  end if;
  perform set_config('soty.agent_access_call', c.id::text, true);
  if f.runs_as = 'member' then
    perform set_config('request.jwt.claim.sub', k.user_id::text, true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', k.user_id::text, 'role', 'authenticated')::text, true);
  end if;
  if f.level = 'read' then perform set_config('transaction_read_only', 'on', true); end if;

  if proc.prorettype = 'void'::regtype then
    execute 'select count(*) from ' || source using args;
  elsif proc.proretset then
    execute 'select coalesce(jsonb_agg(to_jsonb(f)), ''[]''::jsonb) from ' || source into answer using args;
  else
    execute 'select to_jsonb(f) from ' || source into answer using args;
  end if;

  -- Copying twice makes two files, so what was made is written down with the copy itself, and the
  -- space's history with it: whatever is lost after this, the same request is answered from here.
  if f.name = 'service_mutate_space_materials' and args->'p_input'->>'action' = 'copy'
     and answer->>'kind' = 'ok' then
    update private.agent_access_calls
       set result_ref = jsonb_build_object('files', (
             select jsonb_agg(made->'id') from jsonb_array_elements(answer->'materials') as made))
     where id = c.id returning audited into c.audited;
    if not c.audited then
      perform private.record_team_audit(c.team_id, c.user_id, 'agent.' || c.tool, '{}'::jsonb, 'succeeded');
    end if;
  end if;

  perform set_config('request.jwt.claim.sub', previous_sub, true);
  perform set_config('request.jwt.claims', previous_claims, true);
  perform set_config('soty.agent_access_call', '', true);
  return answer;
end;
$$;

-- A tool ended. What it changed is in the space's own history once: by the line the change itself
-- wrote (marked by the trigger below), or by this one.
create function public.service_agent_access_finish(
  p_key text, p_call uuid, p_state text, p_code text default null, p_ref jsonb default null)
returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  k private.agent_access_keys := private.agent_access_by_key(p_key);
  c private.agent_access_calls;
begin
  if p_state is null or p_state not in ('succeeded', 'refused', 'failed') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  update private.agent_access_calls
     set state = p_state, code = p_code, finished_at = clock_timestamp(),
         result_ref = case when p_state = 'succeeded' then coalesce(p_ref, result_ref) else result_ref end
   where id = p_call and access_id = k.id and state = 'running'
  returning * into c;
  if c.id is null then return false; end if;
  if c.level = 'write' and c.state = 'succeeded' and c.team_id is not null and not c.audited then
    perform set_config('soty.agent_access_call', c.id::text, true);
    perform private.record_team_audit(c.team_id, c.user_id, 'agent.' || c.tool, '{}'::jsonb, 'succeeded');
    perform set_config('soty.agent_access_call', '', true);
  end if;
  return true;
end;
$$;

-- The history of a space says when a person's agent did it. The mark comes from the call that is
-- running, never from what the agent sent.
create function private.mark_agent_audit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  running uuid := nullif(current_setting('soty.agent_access_call', true), '')::uuid;
begin
  if running is not null then
    new.target := new.target || jsonb_build_object('via', 'agent');
    update private.agent_access_calls set audited = true where id = running and not audited;
  end if;
  return new;
end;
$$;
create trigger team_audit_events_agent before insert on public.team_audit_events
  for each row execute function private.mark_agent_audit();

-- Ninety days of the journal; a key that has been gone for as long leaves with its lines.
create function private.agent_access_sweep() returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare gone integer;
begin
  delete from private.agent_access_calls where id in (
    select id from private.agent_access_calls where started_at < now() - interval '90 days'
     order by started_at limit 20000);
  get diagnostics gone = row_count;
  delete from private.agent_access_keys
   where coalesce(revoked_at, expires_at) < now() - interval '90 days';
  return gone;
end;
$$;

do $cron$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.schedule('soty-agent-access-sweep', '41 2 * * *',
      $job$set statement_timeout = '60s'; select private.agent_access_sweep()$job$);
  end if;
end
$cron$;

-- The closed list. No payments or plans, no deleting of a space, an account or for good, no members or
-- rights, no keys, nothing of the administration, no secrets and no two-factor codes.
insert into private.agent_access_functions (name, signature, level, runs_as, team_arg, person_arg) values
  ('list_launch_dictionaries', 'list_launch_dictionaries(uuid)', 'read', 'member', 'p_team', null),
  ('list_launch_assignees', 'list_launch_assignees(uuid)', 'read', 'member', 'p_team', null),
  ('get_launch_name_templates', 'get_launch_name_templates(uuid)', 'read', 'member', 'p_team', null),
  ('list_launches', 'list_launches(uuid,jsonb,integer)', 'read', 'member', 'p_team', null),
  ('get_launch', 'get_launch(uuid,uuid,uuid)', 'read', 'member', 'p_team', null),
  ('list_launch_revisions', 'list_launch_revisions(uuid,uuid,integer)', 'read', 'member', 'p_team', null),
  ('get_launch_defaults', 'get_launch_defaults(uuid)', 'read', 'member', 'p_team', null),
  ('get_launch_offer_defaults', 'get_launch_offer_defaults(uuid,uuid)', 'read', 'member', 'p_team', null),
  ('get_launch_batch', 'get_launch_batch(uuid,uuid)', 'read', 'member', 'p_team', null),
  ('list_launch_batches', 'list_launch_batches(uuid,integer,timestamp with time zone,uuid)', 'read', 'member', 'p_team', null),
  ('get_launch_archive_warning', 'get_launch_archive_warning(uuid,uuid)', 'read', 'member', 'p_team', null),
  ('get_launch_sources', 'get_launch_sources(uuid,uuid)', 'read', 'member', 'p_team', null),
  ('get_effective_restitch_defaults', 'get_effective_restitch_defaults(uuid)', 'read', 'member', 'p_team', null),
  ('find_launch_generation', 'find_launch_generation(uuid,text)', 'read', 'member', 'p_team', null),
  ('resolve_launch_selection', 'resolve_launch_selection(uuid,jsonb)', 'read', 'member', 'p_team', null),
  ('search_materials', 'search_materials(uuid,text,jsonb,integer,integer,text,text[],boolean)', 'read', 'member', 'p_team', null),
  ('list_team_folder_page', 'list_team_folder_page(uuid,text,text[],text,uuid,integer)', 'read', 'member', 'p_team', null),
  ('list_team_trashed_materials_v2', 'list_team_trashed_materials_v2(uuid,integer,timestamp with time zone,uuid)', 'read', 'member', 'p_team', null),
  ('space_deletion_effect', 'space_deletion_effect(uuid,uuid[])', 'read', 'member', 'p_team', null),
  ('get_material_product_catalog', 'get_material_product_catalog(uuid,uuid)', 'read', 'member', 'p_team', null),
  ('list_team_product_catalogs', 'list_team_product_catalogs(uuid)', 'read', 'member', 'p_team', null),
  ('get_team_catalog_updater', 'get_team_catalog_updater(uuid)', 'read', 'member', 'p_team', null),
  ('list_team_product_catalog_texts', 'list_team_product_catalog_texts(uuid)', 'read', 'member', 'p_team', null),
  ('list_team_tasks', 'list_team_tasks(uuid,timestamp with time zone,timestamp with time zone,uuid,integer,text,uuid,uuid,date,date,uuid[],text,uuid,boolean)', 'read', 'member', 'p_team', null),
  ('get_team_task', 'get_team_task(uuid,uuid,bigint,integer)', 'read', 'member', 'p_team', null),
  ('list_team_labels', 'list_team_labels(uuid,text)', 'read', 'member', 'p_team', null),
  ('list_team_accounts', 'list_team_accounts(uuid)', 'read', 'member', 'p_team', null),
  ('get_team_accounts_overview', 'get_team_accounts_overview(uuid,date,date,text)', 'read', 'member', 'p_team', null),
  ('get_team_agent_finance_v2', 'get_team_agent_finance_v2(uuid,date,date,text)', 'read', 'member', 'p_team', null),
  ('list_team_audit_events', 'list_team_audit_events(uuid,integer,timestamp with time zone)', 'read', 'member', 'p_team', null),
  ('save_launch_draft', 'save_launch_draft(uuid,uuid,text,text,jsonb,jsonb)', 'write', 'member', 'p_team', null),
  ('update_launch_metadata', 'update_launch_metadata(uuid,uuid,text,text,text,uuid)', 'write', 'member', 'p_team', null),
  ('save_launch_overrides', 'save_launch_overrides(uuid,uuid,uuid,text,text,jsonb)', 'write', 'member', 'p_team', null),
  ('copy_launch', 'copy_launch(uuid,uuid,uuid,text,text,text)', 'write', 'member', 'p_team', null),
  ('archive_launch', 'archive_launch(uuid,uuid,text,text,boolean)', 'write', 'member', 'p_team', null),
  ('cancel_launch_generation', 'cancel_launch_generation(uuid,uuid,uuid,text)', 'write', 'member', 'p_team', null),
  ('create_launch_dictionary', 'create_launch_dictionary(uuid,text,text,text)', 'write', 'member', 'p_team', null),
  ('edit_launch_dictionary', 'edit_launch_dictionary(uuid,text,uuid,text,text,text,text)', 'write', 'member', 'p_team', null),
  ('archive_launch_dictionary', 'archive_launch_dictionary(uuid,text,uuid,text)', 'write', 'member', 'p_team', null),
  ('run_team_catalog_update_now', 'run_team_catalog_update_now(uuid,uuid[])', 'write', 'member', 'p_team', null),
  ('set_team_catalog_update_interval', 'set_team_catalog_update_interval(uuid,uuid[],text)', 'write', 'member', 'p_team', null),
  ('create_team_task_once', 'create_team_task_once(uuid,uuid,text,text,uuid,uuid)', 'write', 'member', 'p_team', null),
  ('update_team_task', 'update_team_task(uuid,uuid,jsonb)', 'write', 'member', 'p_team', null),
  ('attach_team_task_materials', 'attach_team_task_materials(uuid,uuid,uuid[])', 'write', 'member', 'p_team', null),
  ('detach_team_task_material', 'detach_team_task_material(uuid,uuid,uuid)', 'write', 'member', 'p_team', null),
  ('create_team_account', 'create_team_account(uuid,text,date,text)', 'write', 'member', 'p_team', null),
  ('rename_team_account', 'rename_team_account(uuid,uuid,text)', 'write', 'member', 'p_team', null),
  ('add_team_account_agent', 'add_team_account_agent(uuid,uuid,text,text,text,date)', 'write', 'member', 'p_team', null),
  ('update_team_account_agent', 'update_team_account_agent(uuid,uuid,text)', 'write', 'member', 'p_team', null),
  ('set_team_agent_finance_value', 'set_team_agent_finance_value(uuid,uuid,date,text,text,text,text,uuid,uuid,text)', 'write', 'member', 'p_team', null),
  ('get_team_account_archive_preflight', 'get_team_account_archive_preflight(uuid,text,uuid)', 'read', 'member', 'p_team', null),
  ('set_team_account_archived', 'set_team_account_archived(uuid,text,uuid,boolean,text,text,uuid)', 'write', 'member', 'p_team', null),
  ('create_team_label', 'create_team_label(uuid,text,text,text)', 'write', 'member', 'p_team', null),
  ('update_team_label', 'update_team_label(uuid,uuid,text,text)', 'write', 'member', 'p_team', null),
  ('attach_team_task_label', 'attach_team_task_label(uuid,uuid,uuid)', 'write', 'member', 'p_team', null),
  ('detach_team_task_label', 'detach_team_task_label(uuid,uuid,uuid)', 'write', 'member', 'p_team', null),
  ('attach_team_agent_label', 'attach_team_agent_label(uuid,uuid,uuid)', 'write', 'member', 'p_team', null),
  ('detach_team_agent_label', 'detach_team_agent_label(uuid,uuid,uuid)', 'write', 'member', 'p_team', null),
  ('update_material_metadata', 'update_material_metadata(uuid,uuid,jsonb)', 'write', 'member', 'p_team', null),
  ('set_team_material_labels', 'set_team_material_labels(uuid,uuid[],uuid[],uuid[])', 'write', 'member', 'p_team', null),
  ('space_share_link_get_or_create', 'space_share_link_get_or_create(uuid,uuid)', 'write', 'member', 'p_team', null),
  ('service_space_storage_backend', 'service_space_storage_backend(uuid,uuid)', 'read', 'service', 'p_team', 'p_actor'),
  ('service_space_storage_context', 'service_space_storage_context(uuid,uuid,text)', 'read', 'service', 'p_team', 'p_actor'),
  ('service_read_space_materials', 'service_read_space_materials(uuid,uuid,uuid[])', 'read', 'service', 'p_team', 'p_actor'),
  ('service_launch_name_template_context', 'service_launch_name_template_context(uuid,uuid,uuid)', 'read', 'service', 'p_team', 'p_actor'),
  ('service_cap_catalog_request', 'service_cap_catalog_request(uuid,uuid,jsonb)', 'read', 'service', 'p_team', 'p_actor'),
  ('service_launch_worker_ready', 'service_launch_worker_ready()', 'read', 'service', null, null),
  ('service_catalog_publication_clock', 'service_catalog_publication_clock()', 'read', 'service', null, null),
  ('service_restitch_settings_for_end', 'service_restitch_settings_for_end(uuid,uuid,text)', 'read', 'service', 'p_team', 'p_actor'),
  ('service_launch_sources', 'service_launch_sources(uuid,uuid,uuid)', 'read', 'service', 'p_team', 'p_actor'),
  ('service_space_catalog_material', 'service_space_catalog_material(uuid,uuid,uuid,text)', 'read', 'service', 'p_team', 'p_actor'),
  ('service_assert_space_launch_video_sizes', 'service_assert_space_launch_video_sizes(uuid,uuid,uuid[])', 'read', 'service', 'p_team', 'p_actor'),
  ('service_accept_launch_generation', 'service_accept_launch_generation(uuid,uuid,uuid,text,text,text,jsonb,jsonb,jsonb)', 'write', 'service', 'p_team', 'p_actor'),
  ('service_accept_launch_catalog_video_generation', 'service_accept_launch_catalog_video_generation(uuid,uuid,uuid,text,text,text,jsonb,jsonb,jsonb,jsonb)', 'write', 'service', 'p_team', 'p_actor'),
  ('service_launch_catalog_name', 'service_launch_catalog_name(uuid,uuid,uuid)', 'read', 'service', 'p_team', 'p_actor'),
  ('service_freeze_launch_catalog_name', 'service_freeze_launch_catalog_name(uuid,uuid,uuid,integer,text)', 'write', 'service', 'p_team', 'p_actor'),
  ('service_publish_launch_generation', 'service_publish_launch_generation(uuid,uuid,uuid,text)', 'write', 'service', 'p_team', 'p_actor'),
  ('service_wake_launch_recovery', 'service_wake_launch_recovery(boolean,boolean)', 'write', 'service', null, null),
  ('service_launch_batch_context', 'service_launch_batch_context(uuid,uuid,uuid,jsonb)', 'write', 'service', 'p_team', 'p_actor'),
  ('service_initial_catalog_video_context', 'service_initial_catalog_video_context(uuid,uuid,uuid,uuid,boolean)', 'write', 'service', 'p_team', 'p_actor'),
  ('service_space_upload_session', 'service_space_upload_session(uuid,uuid,uuid)', 'write', 'service', 'p_team', 'p_actor'),
  ('service_space_share_open', 'service_space_share_open(text)', 'write', 'service', null, null),
  ('service_accept_launch_batch', 'service_accept_launch_batch(uuid,uuid,uuid,jsonb,jsonb)', 'write', 'service', 'p_team', 'p_actor'),
  ('service_mutate_space_materials', 'service_mutate_space_materials(uuid,uuid,jsonb)', 'write', 'service', 'p_team', 'p_actor'),
  ('service_admit_space_upload', 'service_admit_space_upload(uuid,jsonb)', 'write', 'service', 'p_input.teamId', 'p_actor'),
  ('service_attach_space_upload', 'service_attach_space_upload(uuid,uuid,text)', 'write', 'service', 'upload', 'p_actor'),
  ('service_mark_space_upload_completing', 'service_mark_space_upload_completing(uuid,uuid,uuid,text,text)', 'write', 'service', 'p_team', 'p_actor'),
  ('service_complete_space_upload', 'service_complete_space_upload(uuid,uuid,uuid,jsonb)', 'write', 'service', 'p_team', 'p_actor'),
  ('service_abort_space_upload', 'service_abort_space_upload(uuid,uuid,uuid)', 'write', 'service', 'p_team', 'p_actor'),
  ('service_reject_space_upload', 'service_reject_space_upload(uuid,uuid,uuid,text)', 'write', 'service', 'p_team', 'p_actor'),
  ('studio_projects', 'studio_projects(uuid,uuid,bigint)', 'read', 'member', 'p_team', 'p_owner');

-- What the read-only analytics CLI may see (`npm run analytics -- agent-access`): ids, tools, codes
-- and times. Not the key's name, its tail or its hash.
create view public.analytics_agent_accesses with (security_invoker = false) as
select k.id, k.user_id, k.level, k.created_at, k.expires_at, k.revoked_at, k.last_used_at,
  (select count(*) from private.agent_access_spaces s where s.access_id = k.id)::integer as spaces
from private.agent_access_keys k;
create view public.analytics_agent_access_calls with (security_invoker = false) as
select c.id, c.access_id, c.user_id, c.team_id, c.tool, c.level, c.client, c.state, c.code, c.steps,
  c.audited, c.started_at, c.finished_at
from private.agent_access_calls c;
revoke all on public.analytics_agent_accesses, public.analytics_agent_access_calls
  from public, anon, authenticated, service_role;
do $analytics$
begin
  if exists (select 1 from pg_roles where rolname = 'wishly_analytics_ro') then
    grant select on public.analytics_agent_accesses, public.analytics_agent_access_calls to wishly_analytics_ro;
  end if;
end
$analytics$;

do $list$
declare missing text;
begin
  select string_agg(name, ', ') into missing from private.agent_access_functions
   where to_regprocedure('public.' || signature) is null;
  if missing is not null then raise exception 'AGENT_ACCESS_UNKNOWN_FUNCTION: %', missing; end if;
end
$list$;

revoke all on function private.agent_access_json(uuid), private.agent_access_by_key(text),
  private.agent_access_refusal(private.agent_access_keys, text, uuid), private.mark_agent_audit(),
  private.agent_access_sweep() from public, anon, authenticated, service_role;
revoke all on function public.create_agent_access(text, text, uuid[], integer),
  public.list_agent_accesses(), public.revoke_agent_access(uuid) from public, anon, service_role;
grant execute on function public.create_agent_access(text, text, uuid[], integer),
  public.list_agent_accesses(), public.revoke_agent_access(uuid) to authenticated;
revoke all on function public.service_agent_access_open(text),
  public.service_agent_access_begin(text, text, text, uuid, text, text, text),
  public.service_agent_access_call(text, uuid, text, jsonb),
  public.service_agent_access_finish(text, uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.service_agent_access_open(text),
  public.service_agent_access_begin(text, text, text, uuid, text, text, text),
  public.service_agent_access_call(text, uuid, text, jsonb),
  public.service_agent_access_finish(text, uuid, text, text, jsonb) to service_role;
