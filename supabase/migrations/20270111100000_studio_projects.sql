-- Studio (087): a person's projects on the server, so a montage begun on one computer is there on
-- the next.
--
-- The browser goes on working from its own copy; this table is where the copies of one person's
-- browsers meet. A project is its author's: nobody else in the space reads it, and no function
-- here answers for anybody but the caller. `p_owner` is whose projects the browser holds. It must
-- be the caller: what one account left waiting must never be written into another one that has
-- signed in since.
--
-- A save names the revision it was made from. When the row is at another one nothing is written,
-- and the answer says which it is at and which browser wrote it (`device`): a browser that lost
-- the answer to its own save goes on, any other one keeps both versions.
--
-- `seq` grows with every write, so a browser asks for what changed since it last looked. One
-- person's writes wait for one another, so a higher number is never seen before a lower one. A
-- removed project stays as an empty row, or the other browsers would never hear of it.
--
-- `summary` (what the list shows) and `data` (the tool's own) are the browser's JSON kept as
-- text: the database never looks inside.
--
-- Forward-only: adds one sequence, one table and five functions. Reverse step in ROLLBACK.md.

set local lock_timeout = '950ms';

create sequence private.studio_projects_seq as bigint;
revoke all on sequence private.studio_projects_seq from public, anon, authenticated;

create table private.studio_projects (
  owner_id uuid not null references auth.users (id) on delete cascade,
  team_id uuid not null references public.teams (id) on delete cascade,
  id text not null check (id ~ '^[A-Za-z0-9_-]{8,64}$'),
  tool text not null check (tool ~ '^[a-z][a-z0-9_]{1,39}$'),
  summary text not null check (octet_length(summary) <= 65536),
  data text not null check (octet_length(data) <= 4194304),
  revision bigint not null check (revision > 0),
  seq bigint not null,
  device text not null check (device ~ '^[A-Za-z0-9_-]{8,64}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  removed_at timestamptz,
  primary key (owner_id, team_id, id)
);
create index studio_projects_changes on private.studio_projects (owner_id, team_id, seq);
create index studio_projects_team on private.studio_projects (team_id);

alter table private.studio_projects enable row level security;
alter table private.studio_projects force row level security;
revoke all on table private.studio_projects from public, anon, authenticated;

-- The one door: the caller, for their own projects, in a space where they may run tools.
create function private.studio_projects_guard(p_owner uuid, p_team uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or p_owner is distinct from auth.uid()
     or not private.can(p_team, 'process', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
end;
$$;

-- What changed after `p_after`, oldest change first, at most 200 a call; 0 asks for everything.
create function public.studio_projects(p_owner uuid, p_team uuid, p_after bigint)
returns table (
  id text,
  tool text,
  summary text,
  revision bigint,
  seq bigint,
  device text,
  removed boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.studio_projects_guard(p_owner, p_team);
  return query
  select project.id, project.tool, project.summary, project.revision, project.seq, project.device,
         project.removed_at is not null
  from private.studio_projects as project
  where project.owner_id = p_owner
    and project.team_id = p_team
    and project.seq > coalesce(p_after, 0)
  order by project.seq
  limit 200;
end;
$$;

-- One project whole; no row when there is none or it was removed.
create function public.studio_project(p_owner uuid, p_team uuid, p_id text)
returns table (
  id text,
  tool text,
  summary text,
  data text,
  revision bigint,
  seq bigint,
  device text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.studio_projects_guard(p_owner, p_team);
  return query
  select project.id, project.tool, project.summary, project.data, project.revision, project.seq,
         project.device
  from private.studio_projects as project
  where project.owner_id = p_owner
    and project.team_id = p_team
    and project.id = p_id
    and project.removed_at is null;
end;
$$;

-- Writes a project made from revision `p_base`. 'saved': it is now at `revision`. 'conflict':
-- nothing was written, the row is at `revision` by `device`. A removed project is written again
-- by a save that knows of the removal. A row that is not there is made whatever `p_base` says:
-- what the browser has is all there is.
create function public.studio_project_save(
  p_owner uuid,
  p_team uuid,
  p_id text,
  p_base bigint,
  p_tool text,
  p_summary text,
  p_data text,
  p_device text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row private.studio_projects;
  v_revision bigint;
begin
  perform private.studio_projects_guard(p_owner, p_team);
  if p_id is null or p_base is null or p_base < 0 or p_tool is null or p_device is null
     or p_summary is null or p_data is null or p_id !~ '^[A-Za-z0-9_-]{8,64}$'
     or p_tool !~ '^[a-z][a-z0-9_]{1,39}$' or p_device !~ '^[A-Za-z0-9_-]{8,64}$' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if octet_length(p_summary) > 65536 or octet_length(p_data) > 4194304 then
    raise exception 'STUDIO_PROJECT_TOO_LARGE' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(
    hashtextextended('studio_projects:' || p_owner::text || ':' || p_team::text, 0)
  );
  select * into v_row from private.studio_projects project
  where project.owner_id = p_owner and project.team_id = p_team and project.id = p_id;
  if found and v_row.revision <> p_base then
    return jsonb_build_object(
      'state', 'conflict',
      'revision', v_row.revision,
      'device', v_row.device,
      'removed', v_row.removed_at is not null
    );
  end if;
  if not found and (
    select count(*) from private.studio_projects project
    where project.owner_id = p_owner and project.team_id = p_team and project.removed_at is null
  ) >= 5000 then
    raise exception 'STUDIO_PROJECTS_LIMIT' using errcode = '22023';
  end if;
  v_revision := p_base + 1;
  insert into private.studio_projects as project
    (owner_id, team_id, id, tool, summary, data, revision, seq, device)
  values (p_owner, p_team, p_id, p_tool, p_summary, p_data, v_revision,
          nextval('private.studio_projects_seq'), p_device)
  on conflict (owner_id, team_id, id) do update
  set tool = excluded.tool,
      summary = excluded.summary,
      data = excluded.data,
      revision = excluded.revision,
      seq = excluded.seq,
      device = excluded.device,
      updated_at = now(),
      removed_at = null;
  return jsonb_build_object('state', 'saved', 'revision', v_revision, 'device', p_device);
end;
$$;

-- Takes a project away, whatever revision it is at. Its name and contents go now; the empty row
-- tells the person's other browsers.
create function public.studio_project_remove(p_owner uuid, p_team uuid, p_id text, p_device text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.studio_projects_guard(p_owner, p_team);
  if p_id is null or p_device is null or p_device !~ '^[A-Za-z0-9_-]{8,64}$' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(
    hashtextextended('studio_projects:' || p_owner::text || ':' || p_team::text, 0)
  );
  update private.studio_projects project
  set summary = '{}',
      data = '{}',
      revision = project.revision + 1,
      seq = nextval('private.studio_projects_seq'),
      device = p_device,
      updated_at = now(),
      removed_at = now()
  where project.owner_id = p_owner and project.team_id = p_team and project.id = p_id
    and project.removed_at is null;
end;
$$;

revoke all on function private.studio_projects_guard(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.studio_projects(uuid, uuid, bigint)
  from public, anon, authenticated, service_role;
revoke all on function public.studio_project(uuid, uuid, text)
  from public, anon, authenticated, service_role;
revoke all on function public.studio_project_save(uuid, uuid, text, bigint, text, text, text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.studio_project_remove(uuid, uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.studio_projects(uuid, uuid, bigint) to authenticated;
grant execute on function public.studio_project(uuid, uuid, text) to authenticated;
grant execute on function public.studio_project_save(uuid, uuid, text, bigint, text, text, text, text)
  to authenticated;
grant execute on function public.studio_project_remove(uuid, uuid, text, text) to authenticated;
