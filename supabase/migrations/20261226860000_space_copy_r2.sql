-- 080: an operator copies one Google-Drive space of Soty into a NEW R2 space
-- (specs/080-space-copy-r2/spec.md). No UI: scripts/space-copy.mjs drives it with the service
-- role, domain by domain, and the old space is only ever read.
--
-- Additive: two private tables (the run and its id map), service_role-only functions, and one
-- guard line in private.team_set_updated_at.
--
-- * service_space_copy_begin creates the target through service_create_r2_space (the owner must
--   be an R2 pilot) and opens a run. The same key returns the same run and the same space.
-- * private.space_copy_material_plan is the one place that decides what of the old tree is
--   copied: trashed/missing rows, shortcuts, Google-native documents, catalog sheets and
--   «Soty Cache» are skipped (a file in «Soty Cache» that a task or the restitch settings use
--   is kept and lands in «Task attachments»). Everything else keeps its folder.
-- * service_space_copy_domain copies one metadata domain in one transaction, ids remapped
--   through private.space_copy_map (inside jsonb too, by private.space_copy_remap). A domain
--   runs once; its prerequisites must be done. p_dry_run does the work and rolls it back.
-- * Files are not copied here: the script reads the bytes from Drive, writes them through the
--   ordinary upload path (service_admit_space_upload → multipart → mark completing →
--   service_complete_space_upload, so object, references, usage, reservation and the derivative
--   backfill job are made the way every upload makes them) and then binds the new file to its
--   source row with service_space_copy_bind_file (names, tags, times, transcript).
-- * service_space_copy_drive_credential hands the space-copy edge function the credential of
--   the old space's connection, for a short-lived Drive token; it refuses an R2 source.
-- * Triggers are kept. Their effects on insert are ordered around (accounts and agents are
--   inserted live and archived at `finalize`; automatic placements and parent history are
--   replaced by the copied ones; name reservations of copied generations are dropped). The only
--   new switch is the transaction-local `soty.space_copy` that keeps a copied row's own
--   updated_at; `soty.finance_historical_correction` and `soty.task_tags_follow` are the
--   existing ones. session_replication_role is never touched.
-- * Both new tables carry jsonb, so both get task_cleanup_reference_fence (else attachment
--   cleanup would stop for the whole database).

set local lock_timeout = '5s';

-- 0. A copied row keeps its own updated_at --------------------------------------------------

create or replace function private.team_set_updated_at()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  -- 080: only a space copy sets this flag, transaction-locally, to restore the source's time.
  if pg_catalog.current_setting('soty.space_copy', true) = 'on' then
    return new;
  end if;
  new.updated_at = clock_timestamp();
  return new;
end;
$function$;

-- 1. Run and map ----------------------------------------------------------------------------

create table private.space_copy_runs (
  id uuid primary key default gen_random_uuid(),
  source_team_id uuid not null references public.teams(id) on delete cascade,
  target_team_id uuid not null unique references public.teams(id) on delete cascade,
  source_connection_id uuid references public.team_drive_connections(id) on delete set null,
  actor_id uuid not null references auth.users(id) on delete cascade,
  idempotency_key text not null unique check (idempotency_key ~ '^[A-Za-z0-9_-]{16,128}$'),
  domains_done text[] not null default '{}'::text[],
  token_grants integer not null default 0 check (token_grants >= 0),
  last_token_at timestamptz,
  detail jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (source_team_id <> target_team_id)
);

create table private.space_copy_map (
  run_id uuid not null references private.space_copy_runs(id) on delete cascade,
  kind text not null check (kind ~ '^[a-z_]{1,40}$'),
  old_id uuid not null,
  new_id uuid,
  state text not null default 'copied' check (state in ('copying', 'copied', 'failed')),
  bytes bigint check (bytes is null or bytes >= 0),
  checksum text check (checksum is null or checksum ~ '^[0-9a-f]{32}$'),
  content_id text check (content_id is null or content_id ~ '^[0-9a-f]{64}$'),
  attempts integer not null default 0 check (attempts >= 0),
  detail jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (run_id, kind, old_id),
  check (state <> 'copied' or new_id is not null)
);
create index space_copy_map_old_idx on private.space_copy_map (run_id, old_id) where new_id is not null;
create index space_copy_map_new_idx on private.space_copy_map (run_id, new_id) where new_id is not null;

alter table private.space_copy_runs enable row level security;
alter table private.space_copy_map enable row level security;
revoke all on table private.space_copy_runs from public, anon, authenticated;
revoke all on table private.space_copy_map from public, anon, authenticated;

create trigger task_cleanup_reference_fence before insert or update on private.space_copy_runs
  for each row execute function private.guard_task_cleanup_reference();
create trigger task_cleanup_reference_fence before insert or update on private.space_copy_map
  for each row execute function private.guard_task_cleanup_reference();

-- 2. Small helpers ----------------------------------------------------------------------------

-- A name the R2 tree accepts (space_normalized_name): no control characters, no '/' (a Drive
-- name may have one; it becomes U+2215, which looks the same), 1..1024 characters.
create function private.space_copy_name(p_name text) returns text
language sql immutable set search_path = '' as $$
  select coalesce(nullif(left(btrim(regexp_replace(replace(coalesce(p_name, ''), '/', chr(8725)), '[[:cntrl:]]', ' ', 'g')), 1024), ''), 'Untitled');
$$;

-- The new id of one old row of this run, or null.
create function private.space_copy_new_id(p_run uuid, p_kind text, p_old uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select m.new_id from private.space_copy_map m
  where m.run_id = p_run and m.kind = p_kind and m.old_id = p_old and m.state = 'copied';
$$;

-- The new id of an old id of any kind (ids are random uuids, so one old id has one kind).
create function private.space_copy_any_new_id(p_run uuid, p_old uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select m.new_id from private.space_copy_map m
  where m.run_id = p_run and m.old_id = p_old and m.state = 'copied' and m.new_id is not null
  limit 1;
$$;

-- Every uuid string inside a jsonb value (keys too) that this run copied becomes its new id;
-- anything else (user ids, ids of what is not copied, plain text) stays as it is.
create function private.space_copy_remap(p_run uuid, p_value jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_type text;
  v_text text;
  v_new uuid;
  v_out jsonb;
begin
  if p_value is null then return null; end if;
  v_type := jsonb_typeof(p_value);
  if v_type = 'string' then
    v_text := p_value #>> '{}';
    if v_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      v_new := private.space_copy_any_new_id(p_run, v_text::uuid);
      if v_new is not null then return to_jsonb(v_new::text); end if;
    end if;
    return p_value;
  elsif v_type = 'array' then
    select coalesce(jsonb_agg(private.space_copy_remap(p_run, e.value) order by e.ordinality), '[]'::jsonb)
      into v_out from jsonb_array_elements(p_value) with ordinality e;
    return v_out;
  elsif v_type = 'object' then
    select coalesce(jsonb_object_agg(
        coalesce(case when e.key ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                      then private.space_copy_any_new_id(p_run, e.key::uuid)::text end, e.key),
        private.space_copy_remap(p_run, e.value)), '{}'::jsonb)
      into v_out from jsonb_each(p_value) e;
    return v_out;
  end if;
  return p_value;
end;
$$;

-- A uuid[] of materials: the copied ones in their order; what was not copied is dropped.
create function private.space_copy_remap_ids(p_run uuid, p_ids uuid[]) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(n.new_id order by n.ordinality), '{}'::uuid[])
  from (
    select i.ordinality, private.space_copy_any_new_id(p_run, i.id) as new_id
    from unnest(coalesce(p_ids, '{}'::uuid[])) with ordinality i(id, ordinality)
  ) n
  where n.new_id is not null;
$$;

-- The connection a copy reads: the newest one of the space that is not detached.
create function private.space_copy_source_connection(p_source uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select c.id from public.team_drive_connections c
  where c.team_id = p_source and c.state <> 'detached'
  order by c.connected_at desc nulls last, c.created_at desc
  limit 1;
$$;

-- 3. What of the old tree is copied -----------------------------------------------------------
--
-- action: 'root' (the connection's root folder itself: it becomes the new space's root),
-- 'copy', 'drop' («Soty Cache» when a file in it is kept: it becomes «Task attachments» at the
-- root) or 'skip' with a reason. parent_material_id is the old row whose new id is the new
-- parent; null means the new root.
create function private.space_copy_material_plan(p_source uuid, p_connection uuid)
returns table (
  material_id uuid, kind text, action text, reason text, parent_material_id uuid, depth integer,
  name text, content_type text, size_bytes bigint, drive_file_id text, resource_key text,
  checksum text, category text, file_extension text)
language sql stable security definer set search_path = '' as $$
with recursive
conn as (
  select c.root_folder_id from public.team_drive_connections c where c.id = p_connection and c.team_id = p_source
),
m as (
  select x.id, x.kind, x.name, x.mime_type, x.size_bytes, x.drive_file_id, x.resource_key,
    x.parent_folder_id, x.checksum, x.category, x.file_extension, x.lifecycle,
    case
      when x.kind = 'shortcut' then 'shortcut'
      when x.lifecycle = 'trashed' or x.trashed_at is not null then 'trashed'
      when x.lifecycle = 'missing' or x.missing_at is not null then 'missing'
      when x.kind = 'file' and x.mime_type like 'application/vnd.google-apps.%' then 'google_native'
      when x.companion_kind = 'product_catalog' then 'catalog'
      when x.kind = 'file' and x.size_bytes is null then 'no_size'
    end as own_reason,
    (x.kind = 'folder' and x.name = 'Soty Cache') as is_cache,
    coalesce(x.drive_file_id = (select conn.root_folder_id from conn), false) as is_root
  from public.team_materials x
  where x.team_id = p_source and x.connection_id = p_connection
),
linked as (
  select m.*, parent.id as parent_id
  from m
  left join m parent on parent.kind = 'folder' and parent.drive_file_id = m.parent_folder_id and not m.is_root
),
tree as (
  select l.id, l.parent_id, 0 as depth,
    case when l.is_root then null else l.own_reason end as reason,
    l.is_cache as in_cache,
    case when l.is_cache then l.id end as cache_id,
    l.is_root,
    array[l.id] as path
  from linked l where l.parent_id is null
  union all
  select c.id, c.parent_id, t.depth + 1,
    case when t.reason is not null then 'parent_skipped' else c.own_reason end,
    t.in_cache or c.is_cache,
    coalesce(t.cache_id, case when c.is_cache then c.id end),
    false,
    t.path || c.id
  from linked c join tree t on c.parent_id = t.id
  where not c.id = any(t.path) and t.depth < 200
),
refs as (
  select a.material_id as id from public.team_task_attachments a where a.team_id = p_source
  union select s.material_id from public.team_restitch_sources s where s.team_id = p_source and s.material_id is not null
  union select unnest(d.start_image_ids || d.end_image_ids) from public.team_restitch_defaults d where d.team_id = p_source
  union select unnest(p.start_image_ids || p.end_image_ids) from public.team_member_restitch_preferences p where p.team_id = p_source
),
decided as (
  select t.*, l.kind, l.name, l.mime_type, l.size_bytes, l.drive_file_id, l.resource_key, l.checksum,
    l.category, l.file_extension, l.is_cache,
    case
      when t.is_root then 'root'
      when t.reason is not null then 'skip'
      when t.in_cache and l.kind = 'file' and exists (select 1 from refs where refs.id = t.id) then 'copy'
      when t.in_cache then 'skip'
      else 'copy'
    end as action
  from tree t join linked l on l.id = t.id
),
drops as (
  -- Where a kept «Soty Cache» file goes: an existing «Task attachments» folder that is copied,
  -- the highest one; else the cache folder itself becomes «Task attachments» at the root.
  select (select d.id from decided d
           where d.kind = 'folder' and d.action = 'copy' and d.name = 'Task attachments' and not d.in_cache
           order by d.depth, d.id limit 1) as existing
),
resolved as (
  select d.*,
    (d.is_cache and d.id = d.cache_id and d.reason is null
      and (select existing from drops) is null
      and exists (select 1 from decided f where f.cache_id = d.id and f.kind = 'file' and f.action = 'copy')) as is_drop
  from decided d
)
select d.id, d.kind,
  case when d.is_drop then 'drop' else d.action end,
  case when d.action = 'skip' and not d.is_drop then coalesce(d.reason, 'soty_cache') end,
  case
    when d.is_cache and d.id = d.cache_id then null
    when d.in_cache then coalesce((select existing from drops), d.cache_id)
    else d.parent_id end,
  d.depth,
  case when d.is_drop then 'Task attachments' else private.space_copy_name(d.name) end,
  case when lower(coalesce(d.mime_type, '')) ~ '^[a-z0-9][a-z0-9.+-]{0,63}/[a-z0-9][a-z0-9.+-]{0,127}$'
       then lower(d.mime_type) else 'application/octet-stream' end,
  d.size_bytes, d.drive_file_id, d.resource_key,
  case when lower(coalesce(d.checksum, '')) ~ '^[0-9a-f]{32}$' then lower(d.checksum) end,
  d.category,
  case when lower(coalesce(d.file_extension, '')) ~ '^[a-z0-9][a-z0-9._+-]{0,31}$' then lower(d.file_extension) end
from resolved d
union all
-- Rows the tree never reaches (a parent cycle) are reported, never copied.
select l.id, l.kind, 'skip', 'unreachable', null, null, private.space_copy_name(l.name), null,
  l.size_bytes, l.drive_file_id, l.resource_key, null, l.category, null
from linked l
where not exists (select 1 from tree t where t.id = l.id);
$$;

-- 4. Run lifecycle ----------------------------------------------------------------------------

create function private.space_copy_snapshot(p_run uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'runId', r.id,
    'sourceTeamId', r.source_team_id,
    'targetTeamId', r.target_team_id,
    'targetRootMaterialId', t.storage_root_material_id,
    'targetName', t.name,
    'sourceConnectionId', r.source_connection_id,
    'actorId', r.actor_id,
    'domainsDone', to_jsonb(r.domains_done),
    'tokenGrants', r.token_grants,
    'files', (select jsonb_object_agg(s.state, s.n) from (
       select m.state, count(*) as n from private.space_copy_map m
       where m.run_id = r.id and m.kind = 'material' and m.detail ? 'file'
       group by m.state) s),
    'createdAt', r.created_at,
    'updatedAt', r.updated_at)
  from private.space_copy_runs r
  join public.teams t on t.id = r.target_team_id
  where r.id = p_run;
$$;

-- The run, locked for one domain at a time, with both spaces still what they were.
create function private.space_copy_open(p_run uuid) returns private.space_copy_runs
language plpgsql security definer set search_path = '' as $$
declare r private.space_copy_runs%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('space-copy:' || p_run::text, 0));
  select * into r from private.space_copy_runs where id = p_run for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if not exists (select 1 from public.teams where id = r.source_team_id and storage_backend = 'drive') then
    raise exception 'STORAGE_BACKEND_MISMATCH' using errcode = '55000';
  end if;
  if not exists (select 1 from public.teams where id = r.target_team_id and storage_backend = 'r2' and status = 'active') then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;
  return r;
end;
$$;

create function public.service_space_copy_begin(p_source uuid, p_actor uuid, p_name text, p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  s public.teams%rowtype;
  v_existing uuid;
  v_connection uuid;
  v_space jsonb;
  v_target uuid;
  v_run uuid;
begin
  if p_idempotency_key is null or p_idempotency_key !~ '^[A-Za-z0-9_-]{16,128}$' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select r.id into v_existing from private.space_copy_runs r where r.idempotency_key = p_idempotency_key;
  if v_existing is not null then
    if not exists (select 1 from private.space_copy_runs r where r.id = v_existing
                   and r.source_team_id = p_source and r.actor_id = p_actor) then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
    return private.space_copy_snapshot(v_existing);
  end if;

  select * into s from public.teams where id = p_source and status = 'active';
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if s.storage_backend <> 'drive' then
    raise exception 'STORAGE_BACKEND_MISMATCH' using errcode = '55000';
  end if;
  -- The person who will own the copy must own or administer the old space.
  if s.owner_id <> p_actor and not exists (
    select 1 from public.team_members m
    where m.team_id = p_source and m.user_id = p_actor and m.status = 'active' and m.base_role = 'admin') then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  v_connection := private.space_copy_source_connection(p_source);
  if v_connection is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;

  v_space := public.service_create_r2_space(p_actor, p_name, p_idempotency_key);
  v_target := (v_space ->> 'teamId')::uuid;
  insert into private.space_copy_runs (source_team_id, target_team_id, source_connection_id, actor_id, idempotency_key)
  values (p_source, v_target, v_connection, p_actor, p_idempotency_key)
  returning id into v_run;
  insert into private.space_copy_map (run_id, kind, old_id, new_id) values (v_run, 'team', p_source, v_target);

  perform set_config('soty.space_copy', 'on', true);
  update public.teams t set task_progress_max_default = s.task_progress_max_default
  where t.id = v_target and t.task_progress_max_default is distinct from s.task_progress_max_default;
  perform set_config('soty.space_copy', 'off', true);
  return private.space_copy_snapshot(v_run);
end;
$$;

create function public.service_space_copy_status(p_run uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v jsonb := private.space_copy_snapshot(p_run);
begin
  if v is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  return v;
end;
$$;

-- 5. Domains ----------------------------------------------------------------------------------

create function private.space_copy_prerequisites(p_domain text) returns text[]
language plpgsql immutable set search_path = '' as $$
begin
  return case p_domain
    when 'members' then '{}'::text[]
    when 'labels' then '{}'::text[]
    when 'folders' then '{}'::text[]
    when 'launch_setup' then '{}'::text[]
    when 'accounts' then array['labels']
    when 'tasks' then array['members', 'labels', 'accounts']
    when 'attachments' then array['files', 'tasks']
    when 'launches' then array['files', 'tasks', 'accounts', 'launch_setup']
    when 'ranks' then array['launches']
    when 'restitch' then array['files', 'members']
    when 'finalize' then array['members', 'labels', 'folders', 'accounts', 'tasks', 'launch_setup',
                               'files', 'attachments', 'launches', 'ranks', 'restitch']
    else null end;
end;
$$;

create function private.space_copy_members(r private.space_copy_runs) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_members integer; v_share integer; v_launch integer;
begin
  insert into public.team_members (team_id, user_id, base_role, permission_overrides, status, joined_at, removed_at, created_at, updated_at)
  select r.target_team_id, m.user_id, m.base_role, m.permission_overrides, m.status, m.joined_at, m.removed_at, m.created_at, m.updated_at
  from public.team_members m
  where m.team_id = r.source_team_id and m.user_id <> r.actor_id
  order by m.created_at, m.id;
  get diagnostics v_members = row_count;
  insert into public.team_share_preferences (team_id, user_id, allow_link_on_copy, created_at, updated_at)
  select r.target_team_id, p.user_id, p.allow_link_on_copy, p.created_at, p.updated_at
  from public.team_share_preferences p where p.team_id = r.source_team_id
  on conflict do nothing;
  get diagnostics v_share = row_count;
  insert into public.team_launch_member_preferences (team_id, user_id, suppress_catalog_retention_warning, updated_at)
  select r.target_team_id, p.user_id, p.suppress_catalog_retention_warning, p.updated_at
  from public.team_launch_member_preferences p where p.team_id = r.source_team_id
  on conflict do nothing;
  get diagnostics v_launch = row_count;
  return jsonb_build_object('team_members', v_members, 'team_share_preferences', v_share,
    'team_launch_member_preferences', v_launch);
end;
$$;

create function private.space_copy_labels(r private.space_copy_runs) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v integer;
begin
  insert into private.space_copy_map (run_id, kind, old_id, new_id)
  select r.id, 'label', l.id, gen_random_uuid() from public.team_labels l where l.team_id = r.source_team_id;
  insert into public.team_labels (id, team_id, created_by, name, color, created_at, updated_at, scope)
  select m.new_id, r.target_team_id, l.created_by, l.name, l.color, l.created_at, l.updated_at, l.scope
  from public.team_labels l
  join private.space_copy_map m on m.run_id = r.id and m.kind = 'label' and m.old_id = l.id
  where l.team_id = r.source_team_id;
  get diagnostics v = row_count;
  return jsonb_build_object('team_labels', v);
end;
$$;

create function private.space_copy_folders(r private.space_copy_runs) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  f record;
  v_root uuid;
  v_parent uuid;
  v_new uuid;
  v_count integer := 0;
begin
  select t.storage_root_material_id into v_root from public.teams t where t.id = r.target_team_id;
  for f in
    select p.* from private.space_copy_material_plan(r.source_team_id, r.source_connection_id) p
    where p.kind = 'folder' and p.action in ('root', 'copy', 'drop')
    order by p.depth, p.material_id
  loop
    if f.action = 'root' then
      insert into private.space_copy_map (run_id, kind, old_id, new_id, detail)
      values (r.id, 'material', f.material_id, v_root, jsonb_build_object('folder', true, 'root', true));
      continue;
    end if;
    v_parent := case when f.parent_material_id is null then v_root
                     else private.space_copy_new_id(r.id, 'material', f.parent_material_id) end;
    if v_parent is null then raise exception 'WRONG_STATE' using errcode = '55000'; end if;
    v_new := gen_random_uuid();
    insert into public.team_materials (id, team_id, parent_folder_id, name, kind, placement_state,
      tags, tag_color, note, geo, language, offer, created_at, updated_at, modified_at)
    select v_new, r.target_team_id, v_parent::text, f.name, 'folder', 'ready',
      s.tags, s.tag_color, s.note, s.geo, s.language, s.offer, s.created_at, s.updated_at, s.modified_at
    from public.team_materials s where s.id = f.material_id;
    insert into private.space_copy_map (run_id, kind, old_id, new_id, detail)
    values (r.id, 'material', f.material_id, v_new, jsonb_build_object('folder', true));
    v_count := v_count + 1;
  end loop;
  perform private.space_content_changed(r.target_team_id, v_root, false);
  return jsonb_build_object('folders', v_count);
end;
$$;

create function private.space_copy_accounts(r private.space_copy_runs) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a record;
  v_new uuid;
  v_accounts integer := 0;
  v_agents integer := 0;
  v_two_factor integer := 0;
  v_placements integer;
  v_history integer;
  v_lifecycle integer;
  v_values integer;
  v_events integer;
  v_transfers integer;
  v_legacy integer;
  v_preferences integer;
  v_labels integer;
begin
  -- Social accounts in their order (the insert trigger numbers sort_rank in this order). They
  -- are inserted live: a child cannot be added under an archived parent. `finalize` archives.
  for a in select x.* from public.team_accounts x where x.team_id = r.source_team_id
           order by x.sort_rank, x.created_at, x.id loop
    v_new := gen_random_uuid();
    insert into public.team_accounts (id, team_id, created_by, name, created_at, updated_at, lifecycle_version, starts_on)
    values (v_new, r.target_team_id, a.created_by, a.name, a.created_at, a.updated_at, a.lifecycle_version, a.starts_on);
    insert into private.space_copy_map (run_id, kind, old_id, new_id) values (r.id, 'account', a.id, v_new);
    v_accounts := v_accounts + 1;
    -- 2FA seed: a new Vault secret with the same seed, so neither account's removal can take
    -- the other's seed with it.
    if exists (select 1 from private.team_account_two_factor tf where tf.account_id = a.id) then
      insert into private.team_account_two_factor (account_id, vault_secret_id)
      select v_new, vault.create_secret(ds.decrypted_secret, 'soty-account-2fa-' || v_new::text, 'Soty social account 2FA seed')
      from private.team_account_two_factor tf
      join vault.decrypted_secrets ds on ds.id = tf.vault_secret_id
      where tf.account_id = a.id;
      v_two_factor := v_two_factor + 1;
    end if;
  end loop;

  -- Ad accounts (RK) under their parent, in order, also live.
  for a in select g.* from public.team_account_agents g
           join public.team_accounts p on p.id = g.account_id
           where g.team_id = r.source_team_id
           order by p.sort_rank, p.created_at, p.id, g.sort_rank, g.created_at, g.id loop
    v_new := gen_random_uuid();
    insert into public.team_account_agents (id, team_id, account_id, created_by, agent_id, created_at, updated_at,
      balance, topup, lifecycle_version, starts_on)
    values (v_new, r.target_team_id, private.space_copy_new_id(r.id, 'account', a.account_id), a.created_by,
      a.agent_id, a.created_at, a.updated_at, a.balance, a.topup, a.lifecycle_version, a.starts_on);
    insert into private.space_copy_map (run_id, kind, old_id, new_id) values (r.id, 'agent', a.id, v_new);
    v_agents := v_agents + 1;
  end loop;

  -- The insert triggers opened a placement and an 'observed' parent history row per RK; the
  -- copied ones replace them (the target space is new, so these are all of its rows).
  delete from public.team_agent_placements where team_id = r.target_team_id;
  delete from public.team_account_parent_history where team_id = r.target_team_id;

  insert into private.space_copy_map (run_id, kind, old_id, new_id)
  select r.id, 'placement', p.id, gen_random_uuid() from public.team_agent_placements p where p.team_id = r.source_team_id;
  insert into public.team_agent_placements (id, team_id, agent_row_id, account_id, starts_on, ends_on, version)
  select mp.new_id, r.target_team_id, private.space_copy_new_id(r.id, 'agent', p.agent_row_id),
    private.space_copy_new_id(r.id, 'account', p.account_id), p.starts_on, p.ends_on, p.version
  from public.team_agent_placements p
  join private.space_copy_map mp on mp.run_id = r.id and mp.kind = 'placement' and mp.old_id = p.id
  where p.team_id = r.source_team_id;
  get diagnostics v_placements = row_count;

  insert into public.team_account_parent_history (team_id, agent_row_id, account_id, starts_at, ends_at, provenance)
  select r.target_team_id, private.space_copy_new_id(r.id, 'agent', h.agent_row_id),
    private.space_copy_new_id(r.id, 'account', h.account_id), h.starts_at, h.ends_at, h.provenance
  from public.team_account_parent_history h
  where h.team_id = r.source_team_id
    and private.space_copy_new_id(r.id, 'agent', h.agent_row_id) is not null
    and private.space_copy_new_id(r.id, 'account', h.account_id) is not null
  order by h.starts_at, h.id;
  get diagnostics v_history = row_count;

  insert into public.team_account_lifecycle_events (team_id, entity_kind, entity_id, archived, occurred_at, actor_id, request_id, version)
  select r.target_team_id, e.entity_kind,
    private.space_copy_new_id(r.id, case e.entity_kind when 'social' then 'account' else 'agent' end, e.entity_id),
    e.archived, e.occurred_at, e.actor_id, e.request_id, e.version
  from public.team_account_lifecycle_events e
  where e.team_id = r.source_team_id
    and private.space_copy_new_id(r.id, case e.entity_kind when 'social' then 'account' else 'agent' end, e.entity_id) is not null
  order by e.occurred_at, e.id;
  get diagnostics v_lifecycle = row_count;

  insert into public.team_agent_finance_values (team_id, agent_row_id, placement_id, account_id, entry_date, metric,
    amount_cents, currency, version, updated_at, updated_by)
  select r.target_team_id, private.space_copy_new_id(r.id, 'agent', v.agent_row_id),
    private.space_copy_new_id(r.id, 'placement', v.placement_id), private.space_copy_new_id(r.id, 'account', v.account_id),
    v.entry_date, v.metric, v.amount_cents, v.currency, v.version, v.updated_at, v.updated_by
  from public.team_agent_finance_values v where v.team_id = r.source_team_id;
  get diagnostics v_values = row_count;

  insert into private.space_copy_map (run_id, kind, old_id, new_id)
  select r.id, 'finance_event', e.id, gen_random_uuid() from public.team_agent_finance_events e where e.team_id = r.source_team_id;
  insert into public.team_agent_finance_events (id, team_id, agent_row_id, account_id, placement_id, entry_date, metric,
    old_cents, new_cents, previous_version, new_version, actor_id, occurred_at, request_id)
  select me.new_id, r.target_team_id, private.space_copy_new_id(r.id, 'agent', e.agent_row_id),
    private.space_copy_new_id(r.id, 'account', e.account_id), private.space_copy_new_id(r.id, 'placement', e.placement_id),
    e.entry_date, e.metric, e.old_cents, e.new_cents, e.previous_version, e.new_version, e.actor_id, e.occurred_at, e.request_id
  from public.team_agent_finance_events e
  join private.space_copy_map me on me.run_id = r.id and me.kind = 'finance_event' and me.old_id = e.id
  where e.team_id = r.source_team_id
  order by e.occurred_at, e.id;
  get diagnostics v_events = row_count;

  insert into public.team_agent_transfer_events (team_id, agent_row_id, from_placement_id, to_placement_id, effective_on,
    actor_id, occurred_at, request_id, from_account_id, to_account_id, from_account_name, to_account_name)
  select r.target_team_id, private.space_copy_new_id(r.id, 'agent', e.agent_row_id),
    private.space_copy_new_id(r.id, 'placement', e.from_placement_id), private.space_copy_new_id(r.id, 'placement', e.to_placement_id),
    e.effective_on, e.actor_id, e.occurred_at, e.request_id,
    private.space_copy_new_id(r.id, 'account', e.from_account_id), private.space_copy_new_id(r.id, 'account', e.to_account_id),
    e.from_account_name, e.to_account_name
  from public.team_agent_transfer_events e where e.team_id = r.source_team_id
  order by e.occurred_at, e.id;
  get diagnostics v_transfers = row_count;

  insert into public.team_agent_finance_legacy (team_id, agent_row_id, account_id, captured_at, balance_units,
    requested_topup_units, balance_imported_event_id, topup_imported_event_id)
  select r.target_team_id, private.space_copy_new_id(r.id, 'agent', l.agent_row_id),
    private.space_copy_new_id(r.id, 'account', l.account_id), l.captured_at, l.balance_units, l.requested_topup_units,
    private.space_copy_new_id(r.id, 'finance_event', l.balance_imported_event_id),
    private.space_copy_new_id(r.id, 'finance_event', l.topup_imported_event_id)
  from public.team_agent_finance_legacy l where l.team_id = r.source_team_id;
  get diagnostics v_legacy = row_count;

  insert into public.team_account_preferences (team_id, user_id, agent_id, name_color, version)
  select r.target_team_id, p.user_id, private.space_copy_new_id(r.id, 'agent', p.agent_id), p.name_color, p.version
  from public.team_account_preferences p
  where p.team_id = r.source_team_id and private.space_copy_new_id(r.id, 'agent', p.agent_id) is not null;
  get diagnostics v_preferences = row_count;

  insert into public.team_agent_labels (team_id, agent_row_id, label_id, attached_by, attached_at)
  select r.target_team_id, private.space_copy_new_id(r.id, 'agent', l.agent_row_id),
    private.space_copy_new_id(r.id, 'label', l.label_id), l.attached_by, l.attached_at
  from public.team_agent_labels l
  where l.team_id = r.source_team_id and private.space_copy_new_id(r.id, 'label', l.label_id) is not null;
  get diagnostics v_labels = row_count;

  return jsonb_build_object('team_accounts', v_accounts, 'team_account_agents', v_agents,
    'team_account_two_factor', v_two_factor, 'team_agent_placements', v_placements,
    'team_account_parent_history', v_history, 'team_account_lifecycle_events', v_lifecycle,
    'team_agent_finance_values', v_values, 'team_agent_finance_events', v_events,
    'team_agent_transfer_events', v_transfers, 'team_agent_finance_legacy', v_legacy,
    'team_account_preferences', v_preferences, 'team_agent_labels', v_labels);
end;
$$;

create function private.space_copy_tasks(r private.space_copy_runs) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_tasks integer; v_links integer; v_agents integer; v_runs integer;
begin
  insert into private.space_copy_map (run_id, kind, old_id, new_id)
  select r.id, 'task', t.id, gen_random_uuid() from public.team_tasks t where t.team_id = r.source_team_id;
  insert into public.team_tasks (id, team_id, created_by, title, note, assignee_id, assignee_label_snapshot, status,
    progress_max, progress_value, progress_manually_set, created_at, updated_at, completed_at, task_date)
  select m.new_id, r.target_team_id, t.created_by, t.title, t.note, t.assignee_id, t.assignee_label_snapshot, t.status,
    t.progress_max, t.progress_value, t.progress_manually_set, t.created_at, t.updated_at, t.completed_at, t.task_date
  from public.team_tasks t
  join private.space_copy_map m on m.run_id = r.id and m.kind = 'task' and m.old_id = t.id
  where t.team_id = r.source_team_id
  order by t.created_at, t.id;
  get diagnostics v_tasks = row_count;

  insert into public.team_task_label_links (team_id, task_id, label_id, attached_by, attached_at)
  select r.target_team_id, private.space_copy_new_id(r.id, 'task', l.task_id), private.space_copy_new_id(r.id, 'label', l.label_id),
    l.attached_by, l.attached_at
  from public.team_task_label_links l
  where l.team_id = r.source_team_id and private.space_copy_new_id(r.id, 'label', l.label_id) is not null;
  get diagnostics v_links = row_count;

  -- The insert trigger takes the RK's current account; the tag's own account and name (what the
  -- task showed) are put back under the existing soty.task_tags_follow switch.
  insert into public.team_task_agents (team_id, task_id, agent_row_id, attached_by, attached_at, account_id, account_name_snapshot)
  select r.target_team_id, private.space_copy_new_id(r.id, 'task', a.task_id), private.space_copy_new_id(r.id, 'agent', a.agent_row_id),
    a.attached_by, a.attached_at, private.space_copy_new_id(r.id, 'account', a.account_id), a.account_name_snapshot
  from public.team_task_agents a
  where a.team_id = r.source_team_id and private.space_copy_new_id(r.id, 'agent', a.agent_row_id) is not null;
  get diagnostics v_agents = row_count;
  perform set_config('soty.task_tags_follow', 'on', true);
  update public.team_task_agents t
     set account_id = coalesce(private.space_copy_new_id(r.id, 'account', s.account_id), t.account_id),
         account_name_snapshot = s.account_name_snapshot
    from public.team_task_agents s
   where s.team_id = r.source_team_id and t.team_id = r.target_team_id
     and t.task_id = private.space_copy_new_id(r.id, 'task', s.task_id)
     and t.agent_row_id = private.space_copy_new_id(r.id, 'agent', s.agent_row_id)
     and (t.account_name_snapshot is distinct from s.account_name_snapshot
          or t.account_id is distinct from coalesce(private.space_copy_new_id(r.id, 'account', s.account_id), t.account_id));
  perform set_config('soty.task_tags_follow', 'off', true);

  insert into public.team_agent_runs (team_id, agent_row_id, created_by, note, created_at, updated_at, marker)
  select r.target_team_id, private.space_copy_new_id(r.id, 'agent', x.agent_row_id), x.created_by, x.note,
    x.created_at, x.updated_at, x.marker
  from public.team_agent_runs x
  where x.team_id = r.source_team_id and private.space_copy_new_id(r.id, 'agent', x.agent_row_id) is not null
  order by x.created_at, x.id;
  get diagnostics v_runs = row_count;

  return jsonb_build_object('team_tasks', v_tasks, 'team_task_label_links', v_links,
    'team_task_agents', v_agents, 'team_agent_runs', v_runs);
end;
$$;

create function private.space_copy_launch_setup(r private.space_copy_runs) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_offers integer; v_buyers integer; v_defaults integer; v_offer_defaults integer; v_templates integer;
begin
  insert into private.space_copy_map (run_id, kind, old_id, new_id)
  select r.id, 'offer', o.id, gen_random_uuid() from public.team_launch_offers o where o.team_id = r.source_team_id;
  insert into public.team_launch_offers (id, team_id, name, normalized_key, archived_at, created_by, created_at, updated_at)
  select m.new_id, r.target_team_id, o.name, o.normalized_key, o.archived_at, o.created_by, o.created_at, o.updated_at
  from public.team_launch_offers o
  join private.space_copy_map m on m.run_id = r.id and m.kind = 'offer' and m.old_id = o.id
  where o.team_id = r.source_team_id;
  get diagnostics v_offers = row_count;

  -- Buyers go in live (the defaults' check wants a live buyer) and are archived right after.
  insert into private.space_copy_map (run_id, kind, old_id, new_id)
  select r.id, 'buyer', b.id, gen_random_uuid() from public.team_launch_buyers b where b.team_id = r.source_team_id;
  insert into public.team_launch_buyers (id, team_id, value, normalized_key, archived_at, created_by, created_at, updated_at)
  select m.new_id, r.target_team_id, b.value, b.normalized_key, null, b.created_by, b.created_at, b.updated_at
  from public.team_launch_buyers b
  join private.space_copy_map m on m.run_id = r.id and m.kind = 'buyer' and m.old_id = b.id
  where b.team_id = r.source_team_id;
  get diagnostics v_buyers = row_count;

  insert into public.team_launch_defaults (team_id, config, sub_config, schema_version, version, updated_by, updated_at)
  select r.target_team_id, private.space_copy_remap(r.id, d.config), d.sub_config, d.schema_version, d.version, d.updated_by, d.updated_at
  from public.team_launch_defaults d where d.team_id = r.source_team_id;
  get diagnostics v_defaults = row_count;
  insert into public.team_launch_offer_defaults (team_id, offer_id, config, sub_config, version, updated_by, updated_at)
  select r.target_team_id, private.space_copy_new_id(r.id, 'offer', d.offer_id), private.space_copy_remap(r.id, d.config),
    d.sub_config, d.version, d.updated_by, d.updated_at
  from public.team_launch_offer_defaults d where d.team_id = r.source_team_id;
  get diagnostics v_offer_defaults = row_count;

  update public.team_launch_buyers t set archived_at = b.archived_at, updated_at = b.updated_at
  from public.team_launch_buyers b
  where b.team_id = r.source_team_id and b.archived_at is not null
    and t.id = private.space_copy_new_id(r.id, 'buyer', b.id);

  insert into private.launch_name_templates (team_id, version, campaign, catalog)
  select r.target_team_id, n.version, private.space_copy_remap(r.id, n.campaign), private.space_copy_remap(r.id, n.catalog)
  from private.launch_name_templates n where n.team_id = r.source_team_id;
  get diagnostics v_templates = row_count;

  return jsonb_build_object('team_launch_offers', v_offers, 'team_launch_buyers', v_buyers,
    'team_launch_defaults', v_defaults, 'team_launch_offer_defaults', v_offer_defaults,
    'launch_name_templates', v_templates);
end;
$$;

create function private.space_copy_attachments(r private.space_copy_runs) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_attached integer; v_missing integer; v_companions integer;
begin
  insert into public.team_task_attachments (team_id, task_id, material_id, position, attached_by, attached_at)
  select r.target_team_id, private.space_copy_new_id(r.id, 'task', a.task_id), private.space_copy_new_id(r.id, 'material', a.material_id),
    a.position, a.attached_by, a.attached_at
  from public.team_task_attachments a
  where a.team_id = r.source_team_id and private.space_copy_new_id(r.id, 'material', a.material_id) is not null
  order by a.task_id, a.position;
  get diagnostics v_attached = row_count;
  select count(*) into v_missing from public.team_task_attachments a
  where a.team_id = r.source_team_id and private.space_copy_new_id(r.id, 'material', a.material_id) is null;

  -- A transcript stays the companion of its video when both were copied.
  perform set_config('soty.space_copy', 'on', true);
  update public.team_materials t
     set companion_of = private.space_copy_new_id(r.id, 'material', s.companion_of), companion_kind = 'transcript'
    from public.team_materials s
   where s.team_id = r.source_team_id and s.companion_kind = 'transcript' and s.companion_of is not null
     and t.id = private.space_copy_new_id(r.id, 'material', s.id) and t.team_id = r.target_team_id
     and private.space_copy_new_id(r.id, 'material', s.companion_of) is not null;
  get diagnostics v_companions = row_count;
  perform set_config('soty.space_copy', 'off', true);
  return jsonb_build_object('team_task_attachments', v_attached, 'attachments_not_copied', v_missing,
    'transcript_companions', v_companions);
end;
$$;

-- A revision's sources with its RK remapped; an RK that no longer exists is dropped from them,
-- because the revision guard refuses an unknown RK.
create function private.space_copy_launch_sources(p_run uuid, p_target uuid, p_sources jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v jsonb := private.space_copy_remap(p_run, p_sources);
begin
  if jsonb_typeof(v) = 'object' and v ? 'agentRowId' and nullif(v ->> 'agentRowId', '') is not null
     and not exists (select 1 from public.team_account_agents a
                     where a.team_id = p_target and a.id::text = v ->> 'agentRowId') then
    v := v - 'agentRowId';
  end if;
  return v;
end;
$$;

create function private.space_copy_launches(r private.space_copy_runs) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_launches integer; v_revisions integer; v_campaigns integer; v_generations integer; v_steps integer;
  v_snapshots integer; v_assignments integer; v_assignment_events integer; v_task_launches integer; v_marks integer;
  v_skipped_generations integer;
begin
  insert into private.space_copy_map (run_id, kind, old_id, new_id)
  select r.id, 'launch', l.id, gen_random_uuid() from public.team_launches l where l.team_id = r.source_team_id;
  insert into private.space_copy_map (run_id, kind, old_id, new_id)
  select r.id, 'revision', v.id, gen_random_uuid() from public.team_launch_revisions v where v.team_id = r.source_team_id;
  -- Only finished generations: anything in flight would be picked up by a worker in the copy.
  insert into private.space_copy_map (run_id, kind, old_id, new_id)
  select r.id, 'generation', g.id, gen_random_uuid() from public.team_launch_generations g
  where g.team_id = r.source_team_id and g.state in ('succeeded', 'failed', 'canceled');
  select count(*) into v_skipped_generations from public.team_launch_generations g
  where g.team_id = r.source_team_id and g.state not in ('succeeded', 'failed', 'canceled');

  -- active_revision_id is a deferred reference, checked when the revisions are in.
  insert into public.team_launches (id, team_id, created_by, assignee_id, assignee_label_snapshot, work_status, draft_config,
    expected_source_snapshot, draft_version, aggregate_version, active_revision_id, effective_launch_date,
    copied_from_launch_id, copied_from_revision_id, archived_at, created_at, updated_at, created_via, assistant_command_id)
  select m.new_id, r.target_team_id, l.created_by, l.assignee_id, l.assignee_label_snapshot, l.work_status,
    private.space_copy_remap(r.id, l.draft_config), private.space_copy_remap(r.id, l.expected_source_snapshot),
    l.draft_version, l.aggregate_version, private.space_copy_new_id(r.id, 'revision', l.active_revision_id), l.effective_launch_date,
    private.space_copy_new_id(r.id, 'launch', l.copied_from_launch_id), private.space_copy_new_id(r.id, 'revision', l.copied_from_revision_id),
    l.archived_at, l.created_at, l.updated_at, l.created_via, null
  from public.team_launches l
  join private.space_copy_map m on m.run_id = r.id and m.kind = 'launch' and m.old_id = l.id
  where l.team_id = r.source_team_id
  order by l.created_at, l.id;
  get diagnostics v_launches = row_count;

  insert into public.team_launch_revisions (id, team_id, launch_id, revision_no, result_kind, base_revision_id,
    baseline_revision_id, config, sources, original_url, generated_url, sub_values, generator_versions, result_overrides,
    created_by, created_at)
  select m.new_id, r.target_team_id, private.space_copy_new_id(r.id, 'launch', v.launch_id), v.revision_no, v.result_kind,
    private.space_copy_new_id(r.id, 'revision', v.base_revision_id), private.space_copy_new_id(r.id, 'revision', v.baseline_revision_id),
    private.space_copy_remap(r.id, v.config), private.space_copy_launch_sources(r.id, r.target_team_id, v.sources),
    v.original_url, v.generated_url, private.space_copy_remap(r.id, v.sub_values), v.generator_versions,
    private.space_copy_remap(r.id, v.result_overrides), v.created_by, v.created_at
  from public.team_launch_revisions v
  join private.space_copy_map m on m.run_id = r.id and m.kind = 'revision' and m.old_id = v.id
  where v.team_id = r.source_team_id
  order by v.launch_id, v.revision_no;
  get diagnostics v_revisions = row_count;

  insert into public.team_launch_campaigns (team_id, revision_id, ordinal, budget_usd, ad_start, ad_end, name)
  select r.target_team_id, private.space_copy_new_id(r.id, 'revision', c.revision_id), c.ordinal, c.budget_usd, c.ad_start, c.ad_end, c.name
  from public.team_launch_campaigns c where c.team_id = r.source_team_id;
  get diagnostics v_campaigns = row_count;

  insert into public.team_launch_generations (id, team_id, launch_id, revision_id, actor_id, request_key, request_digest,
    input_version, state, stage, state_version, attempt_no, lease_owner, lease_expires_at, fence, next_attempt_at, progress,
    safe_error_code, retryable, cancel_requested_at, created_at, updated_at, catalog_retry_from_attempt,
    catalog_image_contract_version, catalog_image_attempt_id)
  select m.new_id, r.target_team_id, private.space_copy_new_id(r.id, 'launch', g.launch_id),
    private.space_copy_new_id(r.id, 'revision', g.revision_id), g.actor_id, g.request_key, g.request_digest, g.input_version,
    g.state, g.stage, g.state_version, g.attempt_no, null, null, g.fence, null, private.space_copy_remap(r.id, g.progress),
    g.safe_error_code, false, g.cancel_requested_at, g.created_at, g.updated_at, g.catalog_retry_from_attempt,
    g.catalog_image_contract_version, gen_random_uuid()
  from public.team_launch_generations g
  join private.space_copy_map m on m.run_id = r.id and m.kind = 'generation' and m.old_id = g.id
  where g.team_id = r.source_team_id
  order by g.created_at, g.id;
  get diagnostics v_generations = row_count;
  -- The insert trigger reserved a catalog name for each catalog generation; catalogs are not
  -- copied, so the copy holds no reservation.
  delete from private.launch_catalog_name_reservations n
  where n.team_id = r.target_team_id
    and n.generation_id in (select m.new_id from private.space_copy_map m where m.run_id = r.id and m.kind = 'generation');

  insert into public.team_launch_generation_steps (team_id, generation_id, stage, attempt_no, stable_step_key,
    team_operation_id, state, input_signature, result_material_id, reserved_variant, provider_intent_key, provider_file_id,
    fence, safe_error_code, created_at, updated_at, checkpoint)
  select r.target_team_id, private.space_copy_new_id(r.id, 'generation', s.generation_id), s.stage, s.attempt_no, s.stable_step_key,
    null, case when s.state in ('pending', 'running') then 'canceled' else s.state end, s.input_signature,
    private.space_copy_new_id(r.id, 'material', s.result_material_id), s.reserved_variant, s.provider_intent_key, s.provider_file_id,
    s.fence, s.safe_error_code, s.created_at, s.updated_at, private.space_copy_remap(r.id, s.checkpoint)
  from public.team_launch_generation_steps s
  where s.team_id = r.source_team_id and private.space_copy_new_id(r.id, 'generation', s.generation_id) is not null;
  get diagnostics v_steps = row_count;

  insert into private.launch_name_template_snapshots (generation_id, team_id, template_version, campaign, catalog)
  select private.space_copy_new_id(r.id, 'generation', n.generation_id), r.target_team_id, n.template_version,
    private.space_copy_remap(r.id, n.campaign), private.space_copy_remap(r.id, n.catalog)
  from private.launch_name_template_snapshots n
  where n.team_id = r.source_team_id and private.space_copy_new_id(r.id, 'generation', n.generation_id) is not null;
  get diagnostics v_snapshots = row_count;

  insert into private.team_launch_assignments (launch_id, team_id, agent_row_id, source_agent_row_id, state, version, updated_at, updated_by)
  select private.space_copy_new_id(r.id, 'launch', a.launch_id), r.target_team_id,
    private.space_copy_new_id(r.id, 'agent', a.agent_row_id), private.space_copy_new_id(r.id, 'agent', a.source_agent_row_id),
    case when private.space_copy_new_id(r.id, 'agent', a.agent_row_id) is null then 'released' else a.state end,
    a.version, a.updated_at, a.updated_by
  from private.team_launch_assignments a where a.team_id = r.source_team_id;
  get diagnostics v_assignments = row_count;

  insert into private.team_launch_assignment_events (team_id, launch_id, agent_row_id, previous_agent_row_id, state,
    previous_state, version, actor_id, action, request_key, occurred_at)
  select r.target_team_id, private.space_copy_new_id(r.id, 'launch', e.launch_id),
    private.space_copy_new_id(r.id, 'agent', e.agent_row_id), private.space_copy_new_id(r.id, 'agent', e.previous_agent_row_id),
    e.state, e.previous_state, e.version, e.actor_id, e.action, e.request_key, e.occurred_at
  from private.team_launch_assignment_events e where e.team_id = r.source_team_id
  order by e.occurred_at, e.id;
  get diagnostics v_assignment_events = row_count;

  insert into public.team_task_launches (team_id, task_id, launch_id, attached_by, attached_at)
  select r.target_team_id, private.space_copy_new_id(r.id, 'task', t.task_id), private.space_copy_new_id(r.id, 'launch', t.launch_id),
    t.attached_by, t.attached_at
  from public.team_task_launches t
  where t.team_id = r.source_team_id and private.space_copy_new_id(r.id, 'task', t.task_id) is not null;
  get diagnostics v_task_launches = row_count;

  insert into private.launch_copy_marks (user_id, team_id, launch_id, baseline_revision_id, field, fingerprint, copied_at)
  select c.user_id, r.target_team_id, private.space_copy_new_id(r.id, 'launch', c.launch_id),
    private.space_copy_new_id(r.id, 'revision', c.baseline_revision_id), c.field, c.fingerprint, c.copied_at
  from private.launch_copy_marks c
  where c.team_id = r.source_team_id
    and (c.baseline_revision_id is null or private.space_copy_new_id(r.id, 'revision', c.baseline_revision_id) is not null)
  on conflict do nothing;
  get diagnostics v_marks = row_count;

  return jsonb_build_object('team_launches', v_launches, 'team_launch_revisions', v_revisions,
    'team_launch_campaigns', v_campaigns, 'team_launch_generations', v_generations,
    'generations_in_flight_not_copied', v_skipped_generations,
    'team_launch_generation_steps', v_steps, 'launch_name_template_snapshots', v_snapshots,
    'team_launch_assignments', v_assignments, 'team_launch_assignment_events', v_assignment_events,
    'team_task_launches', v_task_launches, 'launch_copy_marks', v_marks);
end;
$$;

create function private.space_copy_ranks(r private.space_copy_runs) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e record; v_ranks integer; v_events integer := 0;
begin
  -- As they are: nothing is credited again (the rank triggers fire on generation state
  -- changes and catalog inserts, neither of which a copy makes).
  insert into public.team_creative_ranks (team_id, material_id, launch_count, rank_credit, last_launched_at, demoted_at,
    demoted_by, demote_reason, demote_request_key, version, updated_at, promoted_at, promoted_by, promote_request_key)
  select r.target_team_id, private.space_copy_new_id(r.id, 'material', c.material_id), c.launch_count, c.rank_credit,
    c.last_launched_at, c.demoted_at, c.demoted_by, c.demote_reason, c.demote_request_key, c.version, c.updated_at,
    c.promoted_at, c.promoted_by, c.promote_request_key
  from public.team_creative_ranks c
  where c.team_id = r.source_team_id and private.space_copy_new_id(r.id, 'material', c.material_id) is not null;
  get diagnostics v_ranks = row_count;
  -- One by one in the old order, so the identity numbers keep that order.
  for e in select x.* from public.team_creative_launch_events x
           where x.team_id = r.source_team_id and private.space_copy_new_id(r.id, 'material', x.material_id) is not null
           order by x.id loop
    insert into public.team_creative_launch_events (team_id, material_id, source_kind, source_id, occurred_at, counted,
      absorbed_by_launch_id, backfilled, created_at)
    values (r.target_team_id, private.space_copy_new_id(r.id, 'material', e.material_id), e.source_kind,
      coalesce(private.space_copy_any_new_id(r.id, e.source_id), e.source_id), e.occurred_at, e.counted,
      private.space_copy_new_id(r.id, 'launch', e.absorbed_by_launch_id), e.backfilled, e.created_at);
    v_events := v_events + 1;
  end loop;
  return jsonb_build_object('team_creative_ranks', v_ranks, 'team_creative_launch_events', v_events);
end;
$$;

create function private.space_copy_restitch(r private.space_copy_runs) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_defaults integer; v_sources integer; v_preferences integer;
begin
  insert into public.team_restitch_defaults (team_id, operation, start_image_ids, end_image_ids, fit_mode, final_duration_mode,
    custom_final_duration_seconds, configured, updated_by, created_at, updated_at, start_enabled, end_enabled,
    start_duration_mode, custom_start_duration_ms, source_mode, final_duration_range_seconds)
  select r.target_team_id, d.operation, private.space_copy_remap_ids(r.id, d.start_image_ids),
    private.space_copy_remap_ids(r.id, d.end_image_ids), d.fit_mode, d.final_duration_mode, d.custom_final_duration_seconds,
    d.configured, d.updated_by, d.created_at, d.updated_at, d.start_enabled, d.end_enabled, d.start_duration_mode,
    d.custom_start_duration_ms, d.source_mode, d.final_duration_range_seconds
  from public.team_restitch_defaults d where d.team_id = r.source_team_id
  on conflict (team_id) do nothing;
  get diagnostics v_defaults = row_count;
  -- A source still pending as a Drive folder id has nothing to point at in R2.
  insert into public.team_restitch_sources (team_id, user_id, slot, material_id, drive_file_id, kind, sort_order, added_by, added_at)
  select r.target_team_id, s.user_id, s.slot, private.space_copy_new_id(r.id, 'material', s.material_id), null, s.kind,
    s.sort_order, s.added_by, s.added_at
  from public.team_restitch_sources s
  where s.team_id = r.source_team_id and s.material_id is not null
    and private.space_copy_new_id(r.id, 'material', s.material_id) is not null
  order by s.added_at, s.id;
  get diagnostics v_sources = row_count;
  insert into public.team_member_restitch_preferences (team_id, user_id, use_owner, operation, start_image_ids, end_image_ids,
    start_enabled, end_enabled, start_duration_mode, custom_start_duration_ms, fit_mode, final_duration_mode,
    custom_final_duration_seconds, configured, updated_at, source_mode, final_duration_range_seconds)
  select r.target_team_id, p.user_id, p.use_owner, p.operation, private.space_copy_remap_ids(r.id, p.start_image_ids),
    private.space_copy_remap_ids(r.id, p.end_image_ids), p.start_enabled, p.end_enabled, p.start_duration_mode,
    p.custom_start_duration_ms, p.fit_mode, p.final_duration_mode, p.custom_final_duration_seconds, p.configured,
    p.updated_at, p.source_mode, p.final_duration_range_seconds
  from public.team_member_restitch_preferences p where p.team_id = r.source_team_id
  on conflict do nothing;
  get diagnostics v_preferences = row_count;
  return jsonb_build_object('team_restitch_defaults', v_defaults, 'team_restitch_sources', v_sources,
    'team_member_restitch_preferences', v_preferences);
end;
$$;

create function private.space_copy_finalize(r private.space_copy_runs) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_agents integer; v_accounts integer; v_root uuid;
begin
  -- What was archived in the old space is archived here too, children first; times as they were.
  update public.team_account_agents t
     set archived_at = s.archived_at, updated_at = s.updated_at
    from public.team_account_agents s
   where s.team_id = r.source_team_id and s.archived_at is not null
     and t.id = private.space_copy_new_id(r.id, 'agent', s.id) and t.team_id = r.target_team_id;
  get diagnostics v_agents = row_count;
  update public.team_accounts t
     set archived_at = s.archived_at, updated_at = s.updated_at, starts_on = s.starts_on
    from public.team_accounts s
   where s.team_id = r.source_team_id
     and (s.archived_at is not null or t.starts_on is distinct from s.starts_on)
     and t.id = private.space_copy_new_id(r.id, 'account', s.id) and t.team_id = r.target_team_id;
  get diagnostics v_accounts = row_count;
  select t.storage_root_material_id into v_root from public.teams t where t.id = r.target_team_id;
  perform private.space_content_changed(r.target_team_id, v_root);
  update private.space_copy_runs set detail = detail || jsonb_build_object('finishedAt', now()) where id = r.id;
  return jsonb_build_object('archived_agents', v_agents, 'accounts_restored', v_accounts);
end;
$$;

-- One domain in one transaction. p_dry_run does the whole domain, checks the deferred
-- constraints, and rolls it back.
create function public.service_space_copy_domain(p_run uuid, p_domain text, p_dry_run boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r private.space_copy_runs%rowtype;
  v_required text[] := private.space_copy_prerequisites(p_domain);
  v_result jsonb;
begin
  if v_required is null or p_domain = 'files' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  r := private.space_copy_open(p_run);
  if p_domain = any(r.domains_done) then
    return jsonb_build_object('domain', p_domain, 'state', 'already', 'counts', r.detail -> 'domains' -> p_domain);
  end if;
  if not (v_required <@ r.domains_done) then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;
  begin
    perform set_config('soty.space_copy', 'on', true);
    perform set_config('soty.finance_historical_correction', 'yes', true);
    v_result := case p_domain
      when 'members' then private.space_copy_members(r)
      when 'labels' then private.space_copy_labels(r)
      when 'folders' then private.space_copy_folders(r)
      when 'accounts' then private.space_copy_accounts(r)
      when 'tasks' then private.space_copy_tasks(r)
      when 'launch_setup' then private.space_copy_launch_setup(r)
      when 'attachments' then private.space_copy_attachments(r)
      when 'launches' then private.space_copy_launches(r)
      when 'ranks' then private.space_copy_ranks(r)
      when 'restitch' then private.space_copy_restitch(r)
      when 'finalize' then private.space_copy_finalize(r)
    end;
    set constraints all immediate;
    perform set_config('soty.space_copy', 'off', true);
    perform set_config('soty.finance_historical_correction', '', true);
    if p_dry_run then
      raise exception 'SPACE_COPY_DRY_RUN' using errcode = 'SC080';
    end if;
  exception when sqlstate 'SC080' then
    return jsonb_build_object('domain', p_domain, 'state', 'dry_run', 'counts', v_result);
  end;
  update private.space_copy_runs
     set domains_done = domains_done || p_domain,
         detail = jsonb_set(case when detail ? 'domains' then detail else detail || '{"domains":{}}'::jsonb end,
                            array['domains', p_domain], v_result),
         updated_at = now()
   where id = r.id;
  return jsonb_build_object('domain', p_domain, 'state', 'copied', 'counts', v_result);
end;
$$;

-- 6. Files ------------------------------------------------------------------------------------

-- A page of the files to copy, with where each goes and how far it got.
create function public.service_space_copy_files(p_run uuid, p_after uuid default null, p_limit integer default 500)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r private.space_copy_runs%rowtype; v_root uuid;
begin
  select * into r from private.space_copy_runs where id = p_run;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if not ('folders' = any(r.domains_done)) then raise exception 'WRONG_STATE' using errcode = '55000'; end if;
  select t.storage_root_material_id into v_root from public.teams t where t.id = r.target_team_id;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'materialId', p.material_id,
      'name', p.name,
      'contentType', p.content_type,
      'bytes', p.size_bytes::text,
      'driveFileId', p.drive_file_id,
      'resourceKey', p.resource_key,
      'md5', p.checksum,
      'category', p.category,
      'fileExtension', p.file_extension,
      'targetParentId', case when p.parent_material_id is null then v_root
                             else private.space_copy_new_id(r.id, 'material', p.parent_material_id) end,
      'state', m.state,
      'newId', m.new_id,
      'attempts', coalesce(m.attempts, 0),
      'contentId', m.content_id) order by p.material_id)
    from (
      select x.* from private.space_copy_material_plan(r.source_team_id, r.source_connection_id) x
      where x.kind = 'file' and x.action = 'copy' and (p_after is null or x.material_id > p_after)
      order by x.material_id
      limit greatest(1, least(coalesce(p_limit, 500), 1000))
    ) p
    left join private.space_copy_map m on m.run_id = r.id and m.kind = 'material' and m.old_id = p.material_id
  ), '[]'::jsonb);
end;
$$;

-- One file starts (or starts over). p_fresh asks for a new upload key after the old session
-- expired. Answers the attempt number the upload key carries.
create function public.service_space_copy_file_begin(p_run uuid, p_old uuid, p_fresh boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r private.space_copy_runs%rowtype; m private.space_copy_map%rowtype;
begin
  select * into r from private.space_copy_runs where id = p_run;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if not exists (select 1 from public.team_materials s where s.id = p_old and s.team_id = r.source_team_id and s.kind = 'file') then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  insert into private.space_copy_map (run_id, kind, old_id, state, attempts, detail)
  values (p_run, 'material', p_old, 'copying', 1, jsonb_build_object('file', true))
  on conflict (run_id, kind, old_id) do update
    set state = case when private.space_copy_map.state = 'copied' then 'copied' else 'copying' end,
        attempts = private.space_copy_map.attempts
          + case when private.space_copy_map.state <> 'copied' and (p_fresh or private.space_copy_map.attempts = 0) then 1 else 0 end,
        detail = (private.space_copy_map.detail - 'code') || jsonb_build_object('file', true),
        updated_at = now()
  returning * into m;
  return jsonb_build_object('state', m.state, 'attempt', m.attempts, 'newId', m.new_id);
end;
$$;

create function public.service_space_copy_file_failed(p_run uuid, p_old uuid, p_code text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_code is null or p_code !~ '^[A-Z][A-Z0-9_]{0,63}$' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  update private.space_copy_map set state = 'failed', detail = detail || jsonb_build_object('code', p_code), updated_at = now()
  where run_id = p_run and kind = 'material' and old_id = p_old and state <> 'copied';
end;
$$;

-- The committed upload becomes the copy of its source row: names, tags, times and transcript
-- as they were. One source row, one new file: when the upload path handed back a file another
-- source row already owns (the same bytes in the same folder), a second file is made on the
-- same object, as dedup within a space does.
create function public.service_space_copy_bind_file(p_run uuid, p_old uuid, p_material uuid, p_info jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r private.space_copy_runs%rowtype;
  s public.team_materials%rowtype;
  t public.team_materials%rowtype;
  v_material uuid := p_material;
  v_md5 text := lower(coalesce(p_info ->> 'md5', ''));
  v_content text;
begin
  select * into r from private.space_copy_runs where id = p_run;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if v_md5 !~ '^[0-9a-f]{32}$' then raise exception 'INVALID_INPUT' using errcode = '22023'; end if;
  perform 1 from private.space_copy_map where run_id = p_run and kind = 'material' and old_id = p_old for update;
  if exists (select 1 from private.space_copy_map where run_id = p_run and kind = 'material' and old_id = p_old and state = 'copied') then
    return jsonb_build_object('state', 'already', 'newId', private.space_copy_new_id(p_run, 'material', p_old));
  end if;
  select * into s from public.team_materials where id = p_old and team_id = r.source_team_id and kind = 'file';
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  select * into t from public.team_materials
   where id = p_material and team_id = r.target_team_id and kind = 'file' and connection_id is null and lifecycle = 'active';
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;

  if exists (select 1 from private.space_copy_map
             where run_id = p_run and kind = 'material' and new_id = p_material and old_id <> p_old) then
    perform 1 from public.teams where id = r.target_team_id for no key update;
    v_material := private.space_insert_file(r.target_team_id, t.parent_folder_id::uuid, t.space_object_id, t.name,
      jsonb_build_object('category', t.category, 'classificationSource', t.classification_source,
                         'fileExtension', t.file_extension));
    perform private.space_content_changed(r.target_team_id, t.parent_folder_id::uuid);
  end if;

  perform set_config('soty.space_copy', 'on', true);
  update public.team_materials set
    name = private.space_copy_name(s.name),
    tags = s.tags, tag_color = s.tag_color, note = s.note,
    geo = s.geo, language = s.language, offer = s.offer,
    language_decision_source = s.language_decision_source,
    library_stage = s.library_stage,
    structural_offer = s.structural_offer, structural_language = s.structural_language, structural_type = s.structural_type,
    audio_fingerprint = s.audio_fingerprint,
    transcript_text = case when s.transcript_ingest_state in ('full', 'truncated') then s.transcript_text else transcript_text end,
    transcript_ingest_state = case when s.transcript_ingest_state in ('full', 'truncated') then s.transcript_ingest_state else transcript_ingest_state end,
    transcript_truncated = case when s.transcript_ingest_state in ('full', 'truncated') then s.transcript_truncated else transcript_truncated end,
    transcript_indexed_bytes = case when s.transcript_ingest_state in ('full', 'truncated') then s.transcript_indexed_bytes else transcript_indexed_bytes end,
    transcript_ingested_at = case when s.transcript_ingest_state in ('full', 'truncated') then s.transcript_ingested_at else transcript_ingested_at end,
    transcript_source_version = case when s.transcript_ingest_state in ('full', 'truncated') then null else transcript_source_version end,
    transcript_source_checksum = case when s.transcript_ingest_state in ('full', 'truncated') then null else transcript_source_checksum end,
    created_at = s.created_at,
    updated_at = s.updated_at,
    modified_at = coalesce(s.modified_at, s.updated_at)
  where id = v_material;
  perform set_config('soty.space_copy', 'off', true);

  select o.content_id into v_content from public.team_materials x join public.space_objects o on o.id = x.space_object_id
  where x.id = v_material;
  insert into private.space_copy_map (run_id, kind, old_id, new_id, state, bytes, checksum, content_id, attempts, detail)
  values (p_run, 'material', p_old, v_material, 'copied', (select size_bytes from public.team_materials where id = v_material),
    v_md5, v_content, 1, jsonb_build_object('file', true))
  on conflict (run_id, kind, old_id) do update
    set new_id = excluded.new_id, state = 'copied', bytes = excluded.bytes, checksum = excluded.checksum,
        content_id = excluded.content_id, detail = (private.space_copy_map.detail - 'code') || jsonb_build_object('file', true),
        updated_at = now();
  return jsonb_build_object('state', 'copied', 'newId', v_material);
end;
$$;

-- Files are done when every file the plan copies is copied; p_force accepts failed ones (they
-- are in the report).
create function public.service_space_copy_finish_files(p_run uuid, p_force boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r private.space_copy_runs%rowtype; v_planned integer; v_copied integer;
begin
  r := private.space_copy_open(p_run);
  if not ('folders' = any(r.domains_done)) then raise exception 'WRONG_STATE' using errcode = '55000'; end if;
  select count(*), count(m.old_id) filter (where m.state = 'copied') into v_planned, v_copied
  from private.space_copy_material_plan(r.source_team_id, r.source_connection_id) p
  left join private.space_copy_map m on m.run_id = r.id and m.kind = 'material' and m.old_id = p.material_id
  where p.kind = 'file' and p.action = 'copy';
  if v_copied < v_planned and not coalesce(p_force, false) then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;
  if not ('files' = any(r.domains_done)) then
    update private.space_copy_runs
       set domains_done = domains_done || 'files'::text,
           detail = jsonb_set(case when detail ? 'domains' then detail else detail || '{"domains":{}}'::jsonb end,
                              '{domains,files}', jsonb_build_object('planned', v_planned, 'copied', v_copied)),
           updated_at = now()
     where id = r.id;
  end if;
  return jsonb_build_object('planned', v_planned, 'copied', v_copied, 'forced', v_copied < v_planned);
end;
$$;

-- The Drive credential of the old space's connection, for the space-copy edge function only.
-- Never for an R2 space; every hand-out is counted on the run.
create function public.service_space_copy_drive_credential(p_run uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r private.space_copy_runs%rowtype; c public.team_drive_connections%rowtype;
begin
  select * into r from private.space_copy_runs where id = p_run for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if not exists (select 1 from public.teams where id = r.source_team_id and storage_backend = 'drive') then
    raise exception 'STORAGE_BACKEND_MISMATCH' using errcode = '55000';
  end if;
  select * into c from public.team_drive_connections
  where id = r.source_connection_id and team_id = r.source_team_id and state <> 'detached';
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  update private.space_copy_runs set token_grants = token_grants + 1, last_token_at = now() where id = r.id;
  return jsonb_build_object('credentialId', c.credential_id, 'connectionId', c.id, 'sourceTeamId', r.source_team_id);
end;
$$;

-- 7. Estimate and verify (read only) ---------------------------------------------------------

-- Row counts of what a copy carries, for one space.
create function private.space_copy_counts(p_team uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'team_members_active', (select count(*) from public.team_members where team_id = p_team and status = 'active'),
    'team_members_all', (select count(*) from public.team_members where team_id = p_team),
    'team_labels', (select count(*) from public.team_labels where team_id = p_team),
    'team_tasks', (select count(*) from public.team_tasks where team_id = p_team),
    'team_task_label_links', (select count(*) from public.team_task_label_links where team_id = p_team),
    'team_task_agents', (select count(*) from public.team_task_agents where team_id = p_team),
    'team_task_attachments', (select count(*) from public.team_task_attachments where team_id = p_team),
    'team_task_launches', (select count(*) from public.team_task_launches where team_id = p_team),
    'team_agent_runs', (select count(*) from public.team_agent_runs where team_id = p_team),
    'team_agent_labels', (select count(*) from public.team_agent_labels where team_id = p_team),
    'team_accounts', (select count(*) from public.team_accounts where team_id = p_team),
    'team_accounts_archived', (select count(*) from public.team_accounts where team_id = p_team and archived_at is not null),
    'team_account_agents', (select count(*) from public.team_account_agents where team_id = p_team),
    'team_account_agents_archived', (select count(*) from public.team_account_agents where team_id = p_team and archived_at is not null),
    'team_account_two_factor', (select count(*) from private.team_account_two_factor tf join public.team_accounts a on a.id = tf.account_id where a.team_id = p_team),
    'team_agent_placements', (select count(*) from public.team_agent_placements where team_id = p_team),
    'team_account_parent_history', (select count(*) from public.team_account_parent_history where team_id = p_team),
    'team_account_lifecycle_events', (select count(*) from public.team_account_lifecycle_events where team_id = p_team),
    'team_agent_finance_values', (select count(*) from public.team_agent_finance_values where team_id = p_team),
    'team_agent_finance_values_sum_cents', (select coalesce(sum(amount_cents), 0) from public.team_agent_finance_values where team_id = p_team),
    'team_agent_finance_events', (select count(*) from public.team_agent_finance_events where team_id = p_team),
    'team_agent_transfer_events', (select count(*) from public.team_agent_transfer_events where team_id = p_team),
    'team_agent_finance_legacy', (select count(*) from public.team_agent_finance_legacy where team_id = p_team),
    'team_account_preferences', (select count(*) from public.team_account_preferences where team_id = p_team),
    'team_launch_offers', (select count(*) from public.team_launch_offers where team_id = p_team),
    'team_launch_buyers', (select count(*) from public.team_launch_buyers where team_id = p_team),
    'team_launch_defaults', (select count(*) from public.team_launch_defaults where team_id = p_team),
    'team_launch_offer_defaults', (select count(*) from public.team_launch_offer_defaults where team_id = p_team),
    'launch_name_templates', (select count(*) from private.launch_name_templates where team_id = p_team),
    'team_launches', (select count(*) from public.team_launches where team_id = p_team),
    'team_launch_revisions', (select count(*) from public.team_launch_revisions where team_id = p_team),
    'team_launch_campaigns', (select count(*) from public.team_launch_campaigns where team_id = p_team),
    'team_launch_generations', (select count(*) from public.team_launch_generations where team_id = p_team),
    'team_launch_generations_finished', (select count(*) from public.team_launch_generations where team_id = p_team and state in ('succeeded', 'failed', 'canceled')),
    'team_launch_generation_steps', (select count(*) from public.team_launch_generation_steps where team_id = p_team),
    'team_launch_assignments', (select count(*) from private.team_launch_assignments where team_id = p_team),
    'team_launch_assignment_events', (select count(*) from private.team_launch_assignment_events where team_id = p_team),
    'team_creative_ranks', (select count(*) from public.team_creative_ranks where team_id = p_team),
    'team_creative_launch_events', (select count(*) from public.team_creative_launch_events where team_id = p_team),
    'team_restitch_defaults', (select count(*) from public.team_restitch_defaults where team_id = p_team),
    'team_restitch_sources', (select count(*) from public.team_restitch_sources where team_id = p_team),
    'team_member_restitch_preferences', (select count(*) from public.team_member_restitch_preferences where team_id = p_team),
    'team_share_preferences', (select count(*) from public.team_share_preferences where team_id = p_team),
    'team_launch_member_preferences', (select count(*) from public.team_launch_member_preferences where team_id = p_team),
    'folders_active', (select count(*) from public.team_materials where team_id = p_team and kind = 'folder' and lifecycle = 'active'),
    'files_active', (select count(*) from public.team_materials where team_id = p_team and kind = 'file' and lifecycle = 'active'),
    'files_active_bytes', (select coalesce(sum(size_bytes), 0) from public.team_materials where team_id = p_team and kind = 'file' and lifecycle = 'active'),
    'not_copied_catalogs', (select count(*) from public.team_product_catalogs where team_id = p_team));
$$;

create function public.service_space_copy_estimate(p_source uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  s public.teams%rowtype;
  v_connection uuid;
  v_capacity bigint;
begin
  select * into s from public.teams where id = p_source;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if s.storage_backend <> 'drive' then raise exception 'STORAGE_BACKEND_MISMATCH' using errcode = '55000'; end if;
  v_connection := private.space_copy_source_connection(p_source);
  select p.max_space_bytes into v_capacity from public.storage_r2_pilots p where p.user_id = s.owner_id;
  return (
    with plan as materialized (
      select * from private.space_copy_material_plan(p_source, v_connection)
    ),
    totals as (
      select coalesce(sum(size_bytes), 0)::bigint as copy_bytes from plan where kind = 'file' and action = 'copy'
    )
    select jsonb_build_object(
      'source', jsonb_build_object('teamId', s.id, 'name', s.name, 'ownerId', s.owner_id, 'status', s.status),
      'connection', (select jsonb_build_object('id', c.id, 'state', c.state, 'driveKind', c.drive_kind,
                       'rootFolderName', c.root_folder_name, 'lastSyncedAt', c.last_synced_at)
                     from public.team_drive_connections c where c.id = v_connection),
      'otherConnections', (select count(*) from public.team_drive_connections c
                           where c.team_id = p_source and c.id is distinct from v_connection),
      'materialsOfOtherConnections', (select count(*) from public.team_materials m
                                      where m.team_id = p_source and m.connection_id is distinct from v_connection),
      'plan', (select jsonb_object_agg(agg.k, agg.v) from (
         select x.kind || ':' || x.action || coalesce(':' || x.reason, '') as k,
                jsonb_build_object('count', count(*), 'bytes', coalesce(sum(x.size_bytes), 0)::text) as v
         from plan x group by x.kind, x.action, x.reason) agg),
      'copyFiles', (select count(*) from plan where kind = 'file' and action = 'copy'),
      'copyBytes', (select copy_bytes from totals)::text,
      'copyFolders', (select count(*) from plan where kind = 'folder' and action in ('copy', 'drop')),
      'largestFile', (select jsonb_build_object('materialId', x.material_id, 'name', x.name, 'bytes', x.size_bytes::text)
                      from plan x where x.kind = 'file' and x.action = 'copy'
                      order by x.size_bytes desc nulls last limit 1),
      'filesWithoutMd5', (select count(*) from plan where kind = 'file' and action = 'copy' and checksum is null),
      'skipped', (select coalesce(jsonb_agg(jsonb_build_object('materialId', x.material_id, 'kind', x.kind,
                    'reason', x.reason, 'name', x.name, 'bytes', x.size_bytes::text) order by x.reason, x.name), '[]'::jsonb)
                  from plan x where x.action = 'skip' and x.reason <> 'parent_skipped'),
      'skippedUnderSkippedFolders', (select count(*) from plan where action = 'skip' and reason = 'parent_skipped'),
      'ownerPilot', jsonb_build_object(
        'isPilot', private.is_storage_r2_pilot_user(s.owner_id),
        'maxSpaceBytes', coalesce(v_capacity, 0)::text,
        'fits', coalesce(v_capacity, 0) >= (select copy_bytes from totals)),
      'membersNotPilots', (select coalesce(jsonb_agg(jsonb_build_object('userId', m.user_id, 'role', m.base_role)), '[]'::jsonb)
                           from public.team_members m where m.team_id = p_source and m.status = 'active'
                             and not private.is_storage_r2_pilot_user(m.user_id)),
      'counts', private.space_copy_counts(p_source),
      'runs', (select coalesce(jsonb_agg(jsonb_build_object('runId', r.id, 'targetTeamId', r.target_team_id,
                 'domainsDone', to_jsonb(r.domains_done), 'createdAt', r.created_at) order by r.created_at), '[]'::jsonb)
               from private.space_copy_runs r where r.source_team_id = p_source))
  );
end;
$$;

create function public.service_space_copy_verify(p_run uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r private.space_copy_runs%rowtype;
begin
  select * into r from private.space_copy_runs where id = p_run;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  return jsonb_build_object(
    'run', private.space_copy_snapshot(p_run),
    'source', private.space_copy_counts(r.source_team_id),
    'target', private.space_copy_counts(r.target_team_id),
    'domains', r.detail -> 'domains',
    'files', (
      select jsonb_build_object(
        'planned', count(*),
        'plannedBytes', coalesce(sum(p.size_bytes), 0)::text,
        'copied', count(m.old_id) filter (where m.state = 'copied'),
        'copiedBytes', coalesce(sum(m.bytes) filter (where m.state = 'copied'), 0)::text,
        'failed', count(m.old_id) filter (where m.state = 'failed'),
        'notStarted', count(*) filter (where m.old_id is null),
        -- Drive's md5 recorded at sync time against the md5 of the bytes copied now.
        'md5Mismatches', coalesce(jsonb_agg(jsonb_build_object('materialId', p.material_id, 'name', p.name,
            'driveMd5', p.checksum, 'copiedMd5', m.checksum))
          filter (where m.state = 'copied' and p.checksum is not null and m.checksum is distinct from p.checksum), '[]'::jsonb),
        'sizeMismatches', coalesce(jsonb_agg(jsonb_build_object('materialId', p.material_id, 'name', p.name,
            'sourceBytes', p.size_bytes::text, 'copiedBytes', m.bytes::text))
          filter (where m.state = 'copied' and m.bytes is distinct from p.size_bytes), '[]'::jsonb),
        'failures', coalesce(jsonb_agg(jsonb_build_object('materialId', p.material_id, 'name', p.name,
            'code', m.detail ->> 'code')) filter (where m.state = 'failed'), '[]'::jsonb))
      from private.space_copy_material_plan(r.source_team_id, r.source_connection_id) p
      left join private.space_copy_map m on m.run_id = r.id and m.kind = 'material' and m.old_id = p.material_id
      where p.kind = 'file' and p.action = 'copy'),
    'storage', jsonb_build_object(
      'objects', (select count(*) from public.space_objects o where o.team_id = r.target_team_id and o.kind = 'original' and o.state = 'committed'),
      'objectBytes', (select coalesce(sum(o.byte_size), 0) from public.space_objects o
                      where o.team_id = r.target_team_id and o.kind = 'original' and o.state = 'committed')::text,
      'usage', (select coalesce(jsonb_object_agg(u.category, jsonb_build_object('bytes', u.bytes::text, 'objects', u.objects)), '{}'::jsonb)
                from public.space_storage_usage u where u.team_id = r.target_team_id),
      'usageBytes', (select coalesce(sum(u.bytes), 0) from public.space_storage_usage u where u.team_id = r.target_team_id)::text,
      'capacityBytes', private.space_capacity_bytes(r.target_team_id)::text,
      'derivativeJobs', (select coalesce(jsonb_object_agg(j.state, j.n), '{}'::jsonb) from (
          select d.state, count(*) as n from public.space_derivative_jobs d where d.team_id = r.target_team_id group by d.state) j)),
    -- Old material ids still written in the copy's launches (what they named was not copied).
    'launchesNamingUncopiedMaterials', (
      select count(distinct l.id) from public.team_launches l
      join public.team_materials s on s.team_id = r.source_team_id
       and position(s.id::text in l.draft_config::text) > 0
      where l.team_id = r.target_team_id
        and not exists (select 1 from private.space_copy_map m
                        where m.run_id = r.id and m.old_id = s.id and m.state = 'copied')),
    'membersNotPilots', (select coalesce(jsonb_agg(m.user_id), '[]'::jsonb) from public.team_members m
                         where m.team_id = r.target_team_id and m.status = 'active'
                           and not private.is_storage_r2_pilot_user(m.user_id)),
    'sourceUntouched', jsonb_build_object(
      'storageBackend', (select storage_backend from public.teams where id = r.source_team_id),
      'status', (select status from public.teams where id = r.source_team_id)));
end;
$$;

-- 8. Grants -----------------------------------------------------------------------------------

revoke all on function private.space_copy_name(text) from public, anon, authenticated;
revoke all on function private.space_copy_new_id(uuid, text, uuid) from public, anon, authenticated;
revoke all on function private.space_copy_any_new_id(uuid, uuid) from public, anon, authenticated;
revoke all on function private.space_copy_remap(uuid, jsonb) from public, anon, authenticated;
revoke all on function private.space_copy_remap_ids(uuid, uuid[]) from public, anon, authenticated;
revoke all on function private.space_copy_source_connection(uuid) from public, anon, authenticated;
revoke all on function private.space_copy_material_plan(uuid, uuid) from public, anon, authenticated;
revoke all on function private.space_copy_snapshot(uuid) from public, anon, authenticated;
revoke all on function private.space_copy_open(uuid) from public, anon, authenticated;
revoke all on function private.space_copy_prerequisites(text) from public, anon, authenticated;
revoke all on function private.space_copy_members(private.space_copy_runs) from public, anon, authenticated;
revoke all on function private.space_copy_labels(private.space_copy_runs) from public, anon, authenticated;
revoke all on function private.space_copy_folders(private.space_copy_runs) from public, anon, authenticated;
revoke all on function private.space_copy_accounts(private.space_copy_runs) from public, anon, authenticated;
revoke all on function private.space_copy_tasks(private.space_copy_runs) from public, anon, authenticated;
revoke all on function private.space_copy_launch_setup(private.space_copy_runs) from public, anon, authenticated;
revoke all on function private.space_copy_attachments(private.space_copy_runs) from public, anon, authenticated;
revoke all on function private.space_copy_launch_sources(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function private.space_copy_launches(private.space_copy_runs) from public, anon, authenticated;
revoke all on function private.space_copy_ranks(private.space_copy_runs) from public, anon, authenticated;
revoke all on function private.space_copy_restitch(private.space_copy_runs) from public, anon, authenticated;
revoke all on function private.space_copy_finalize(private.space_copy_runs) from public, anon, authenticated;
revoke all on function private.space_copy_counts(uuid) from public, anon, authenticated;

revoke all on function public.service_space_copy_begin(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.service_space_copy_status(uuid) from public, anon, authenticated;
revoke all on function public.service_space_copy_domain(uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.service_space_copy_files(uuid, uuid, integer) from public, anon, authenticated;
revoke all on function public.service_space_copy_file_begin(uuid, uuid, boolean) from public, anon, authenticated;
revoke all on function public.service_space_copy_file_failed(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.service_space_copy_bind_file(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.service_space_copy_finish_files(uuid, boolean) from public, anon, authenticated;
revoke all on function public.service_space_copy_drive_credential(uuid) from public, anon, authenticated;
revoke all on function public.service_space_copy_estimate(uuid) from public, anon, authenticated;
revoke all on function public.service_space_copy_verify(uuid) from public, anon, authenticated;
grant execute on function public.service_space_copy_begin(uuid, uuid, text, text) to service_role;
grant execute on function public.service_space_copy_status(uuid) to service_role;
grant execute on function public.service_space_copy_domain(uuid, text, boolean) to service_role;
grant execute on function public.service_space_copy_files(uuid, uuid, integer) to service_role;
grant execute on function public.service_space_copy_file_begin(uuid, uuid, boolean) to service_role;
grant execute on function public.service_space_copy_file_failed(uuid, uuid, text) to service_role;
grant execute on function public.service_space_copy_bind_file(uuid, uuid, uuid, jsonb) to service_role;
grant execute on function public.service_space_copy_finish_files(uuid, boolean) to service_role;
grant execute on function public.service_space_copy_drive_credential(uuid) to service_role;
grant execute on function public.service_space_copy_estimate(uuid) to service_role;
grant execute on function public.service_space_copy_verify(uuid) to service_role;
