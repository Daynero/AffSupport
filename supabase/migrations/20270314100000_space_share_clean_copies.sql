-- Public links give a ready clean copy instead of cleaning the file on its way out.
--
-- Taking the metadata out of a video costs the files host 17-49 ms of CPU on a cold start, and it
-- has 10 ms per request. So the work moves to the space-storage-sweeper function: it looks at each
-- file with a public link once and, only when there is metadata to remove, stores a clean copy next
-- to the file. The files host then does one read of one object.
--
--   * private.space_share_files holds one row per stored object: waiting, or the verdict on its
--     bytes. The verdict never depends on a name: one object may be several files.
--   * The copy is a derivative (`…/d/<content>/9001/clean`): not in the space's usage, gone with its
--     original, and purged once the last link that needs it is closed. Recipe numbers of previews
--     count from 1, and everything that lists previews asks for recipe 1.
--   * A link never gives a file that was not checked: until then it says «preparing». A file that was
--     replaced keeps giving its former content until the new one is ready, so an address standing in
--     an ad does not answer 503.
--   * Order: people and readers first, then links standing in ads, then the rest of the old links.
--     The last two go at most ten starts a minute, two at a time.
--
-- Additive; service_space_share_resolve stays for the files host that is live now. Reverse steps are
-- in ROLLBACK.md.
begin;
set local lock_timeout = '200ms';

-- 1. The copy as a derivative ---------------------------------------------------------------------

alter table public.space_objects drop constraint if exists space_objects_variant_check;
alter table public.space_objects add constraint space_objects_variant_check
  check (variant is null or variant in ('row', 'tile', 'full', 'poster', 'sprite', 'clean')) not valid;
alter table public.space_objects validate constraint space_objects_variant_check;

-- 2. The queue ------------------------------------------------------------------------------------

create table private.space_share_files (
  object_id uuid primary key,
  team_id uuid not null,
  state text not null default 'queued' check (state in ('queued', 'ready')),
  -- as_is: nothing to remove; copy: the clean copy is what a link gives; refused: a picture or a
  -- video that cannot be cleaned; foreign: a container only FFmpeg cleans; unknown: neither.
  verdict text check (verdict in ('as_is', 'copy', 'refused', 'foreign', 'unknown')),
  -- 0: a person or a reader is waiting; 1: stands in an ad; 2: an old link.
  priority smallint not null default 0 check (priority between 0 and 2),
  claim_id uuid,
  claimed_at timestamptz,
  lease_until timestamptz,
  upload_id text check (char_length(upload_id) between 1 and 1024),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  error_code text check (error_code ~ '^[A-Z][A-Z0-9_]{0,95}$'),
  queued_at timestamptz not null default now(),
  ready_at timestamptz,
  constraint space_share_files_ready_check check ((state = 'ready') = (verdict is not null)),
  foreign key (object_id, team_id) references public.space_objects(id, team_id) on delete cascade
);
create index space_share_files_queue_idx on private.space_share_files (priority, queued_at)
  where state = 'queued';
alter table private.space_share_files enable row level security;
revoke all on private.space_share_files from public, anon, authenticated, service_role;

-- Spaces whose old links were not yet looked up in ads. Empty once all were.
create table private.space_share_unranked (
  team_id uuid primary key references public.teams(id) on delete cascade
);
alter table private.space_share_unranked enable row level security;
revoke all on private.space_share_unranked from public, anon, authenticated, service_role;

-- The content a link gave before its file was replaced; null once the new one is ready.
alter table public.space_share_links
  add column if not exists previous_object_id uuid references public.space_objects(id) on delete set null;
create index if not exists space_share_links_previous_idx
  on public.space_share_links (previous_object_id) where previous_object_id is not null;

-- 3. Asking and letting go ------------------------------------------------------------------------
--
-- Everything below takes the object first, then its row in the queue, then the links. Whoever comes
-- with a link already locked, as closing does, never waits for an object: trash, delete forever and
-- an exchange hold objects in the order of their files. What was busy is left to the minute's tick.

-- An open link needs this object: it is the file's content, or what the link gives meanwhile. A file
-- in the trash counts, because it may come back.
create function private.space_share_held(p_object uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.team_materials material
      join public.space_share_links link on link.material_id = material.id and link.revoked_at is null
      where material.space_object_id = p_object)
    or exists (select 1 from public.space_share_links link
      where link.previous_object_id = p_object and link.revoked_at is null);
$$;

-- A copy whose bytes are certainly there: stored, or queued for deletion that nobody began.
create function private.space_share_copy(p_object uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select copy.id from public.space_objects copy
  left join public.space_object_purges purge on purge.object_id = copy.id
  where copy.derivative_of = p_object and copy.variant = 'clean'
    and (copy.state = 'committed' or (copy.state = 'purge_pending' and purge.attempts = 0));
$$;

create function private.space_share_wake() returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.invoke_space_storage_sweeper('share');
exception when others then null; -- the minute's cron comes anyway
end;
$$;

-- Makes sure the object is checked, or in the queue for it. Repeating it changes nothing but the
-- priority. The caller made sure that a link needs the object.
create function private.space_share_ask(p_object uuid, p_priority integer) returns void
language plpgsql security definer set search_path = '' as $$
declare
  o public.space_objects%rowtype;
  f private.space_share_files%rowtype;
  v_copy uuid;
begin
  -- The purge queue decides about the copy under the same row lock.
  select * into o from public.space_objects where id = p_object and kind = 'original' for no key update;
  if not found or o.state = 'purged' then return; end if;
  select * into f from private.space_share_files where object_id = p_object for update;
  if f.state = 'ready' and f.verdict <> 'copy' then return; end if;

  perform 1 from public.space_objects where derivative_of = p_object and variant = 'clean' for update;
  v_copy := private.space_share_copy(p_object);
  if v_copy is not null then
    if o.state = 'committed' then
      update public.space_objects set state = 'committed' where id = v_copy and state <> 'committed';
      delete from public.space_object_purges where object_id = v_copy;
    end if;
    if f.state is distinct from 'ready' then
      insert into private.space_share_files (object_id, team_id, state, verdict, ready_at)
      values (o.id, o.team_id, 'ready', 'copy', now())
      on conflict (object_id) do update set state = 'ready', verdict = 'copy', ready_at = now(),
        claim_id = null, lease_until = null, upload_id = null, error_code = null;
    end if;
    return;
  end if;

  -- A deletion that was given up would block a new copy for ever.
  update public.space_object_purges purge set state = 'due', attempts = 1, next_attempt_at = now()
    from public.space_objects copy
   where copy.derivative_of = p_object and copy.variant = 'clean' and copy.state = 'purge_pending'
     and purge.object_id = copy.id and purge.state = 'failed';
  if f.state = 'queued' and f.priority <= p_priority then return; end if;
  insert into private.space_share_files (object_id, team_id, priority)
  values (o.id, o.team_id, p_priority)
  on conflict (object_id) do update set state = 'queued', verdict = null, ready_at = null,
    priority = least(private.space_share_files.priority, excluded.priority);
  perform private.space_share_wake();
end;
$$;

-- The copies no link needs any more go with the next pass of the sweeper.
create function private.space_share_release(p_objects uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
declare v_mine uuid[]; v_idle uuid[];
begin
  -- Whoever closes a link holds it already, so an object somebody has is left to the minute's tick.
  v_mine := array(select object.id from public.space_objects object
    where object.id = any (p_objects)
      and exists (select 1 from private.space_share_files f where f.object_id = object.id)
    order by object.id for no key update skip locked);
  select array_agg(f.object_id) into v_idle from private.space_share_files f
  where f.object_id = any (v_mine) and not private.space_share_held(f.object_id);
  if v_idle is null then return; end if;
  delete from private.space_share_files where object_id = any (v_idle);
  with released as (
    update public.space_objects set state = 'purge_pending'
    where derivative_of = any (v_idle) and variant = 'clean' and state = 'committed'
    returning id, team_id, r2_key
  )
  insert into public.space_object_purges (object_id, team_id, r2_key, due_at, reason)
  select id, team_id, r2_key, now(), 'orphan' from released
  on conflict (object_id) do update set due_at = excluded.due_at, reason = excluded.reason,
    state = 'due', deleted_at = null, next_attempt_at = now(), attempts = 0;
end;
$$;

create function private.space_share_link_issued() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.space_share_ask(material.space_object_id, 0)
  from public.team_materials material where material.id = new.material_id;
  return null;
end;
$$;
create trigger space_share_link_issued after insert on public.space_share_links
  for each row when (new.revoked_at is null) execute function private.space_share_link_issued();

create function private.space_share_links_closed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.space_share_release(array(
    select material.space_object_id from changed
    join public.space_share_links link on link.id = changed.id and link.revoked_at is not null
    join public.team_materials material on material.id = link.material_id
    where changed.revoked_at is null
    union
    select changed.previous_object_id from changed));
  return null;
end;
$$;
create trigger space_share_links_closed after update on public.space_share_links
  referencing old table as changed for each statement execute function private.space_share_links_closed();
create trigger space_share_links_gone after delete on public.space_share_links
  referencing old table as changed for each statement execute function private.space_share_links_closed();

-- The file got other content, or is gone for good.
create function private.space_share_content_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_linked boolean := false;
begin
  if tg_op = 'UPDATE' and exists (
    select 1 from public.space_share_links where material_id = new.id and revoked_at is null) then
    -- The worker that finishes the former content holds the object: wait for it, then look.
    perform 1 from public.space_objects where id in (old.space_object_id, new.space_object_id)
     order by id for no key update;
    perform 1 from public.space_share_links where material_id = new.id and revoked_at is null
     order by id for no key update;
    v_linked := found;
  end if;
  if v_linked then
    -- Only a content that was ready is worth giving meanwhile; else what was given before it stays.
    update public.space_share_links set previous_object_id = old.space_object_id
     where material_id = new.id and revoked_at is null
       and exists (select 1 from private.space_share_files f
         where f.object_id = old.space_object_id and f.state = 'ready');
    perform private.space_share_ask(new.space_object_id, 0);
    perform private.space_share_settled(new.space_object_id);
  end if;
  perform private.space_share_release(array[old.space_object_id]);
  return null;
end;
$$;
create trigger space_share_content_changed after update of space_object_id on public.team_materials
  for each row when (old.space_object_id is not null and new.space_object_id is distinct from old.space_object_id)
  execute function private.space_share_content_changed();
create trigger space_share_content_gone after delete on public.team_materials
  for each row when (old.space_object_id is not null)
  execute function private.space_share_content_changed();

-- Back from the trash: the queue let go of a file that was not ready when it went there.
-- Nobody waits for it yet, so it does not stand before the files somebody waits for.
create function private.space_share_file_restored() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.space_share_links where material_id = new.id and revoked_at is null) then
    perform private.space_share_ask(new.space_object_id, 1);
  end if;
  return null;
end;
$$;
create trigger space_share_file_restored after update of lifecycle on public.team_materials
  for each row when (new.space_object_id is not null and new.lifecycle = 'active'
    and old.lifecycle is distinct from new.lifecycle)
  execute function private.space_share_file_restored();

-- The content is ready: its links need nothing from before.
create function private.space_share_settled(p_object uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from private.space_share_files where object_id = p_object and state = 'ready') then
    return;
  end if;
  update public.space_share_links set previous_object_id = null
   where id in (select link.id from public.space_share_links link
     join public.team_materials material on material.id = link.material_id
     where material.space_object_id = p_object and link.previous_object_id is not null
     for no key update of link skip locked);
end;
$$;

-- 4. What a link gives ----------------------------------------------------------------------------

-- The files host (Worker, or space-storage on beta) and «Copy link», with the service key. No row:
-- no such link. `preparing` and `later` give no key; `later` is a file that failed again and again.
-- `former` is the content the file had before: the new one is not checked yet.
create function public.service_space_share_open(p_token text)
returns table (team_id uuid, state text, verdict text, r2_key text, file_name text, content_type text, byte_size bigint,
  former boolean)
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_team uuid;
  v_name text;
  v_type text;
  v_current uuid;
  v_previous uuid;
  v_attempts integer;
begin
  select link.team_id, material.name, object.content_type, object.id, link.previous_object_id
    into v_team, v_name, v_type, v_current, v_previous
  from public.space_share_links link
  join public.teams team on team.id = link.team_id and team.status = 'active' and team.storage_backend = 'r2'
  join public.team_materials material on material.id = link.material_id and material.team_id = link.team_id
  join public.space_objects object on object.id = material.space_object_id and object.team_id = link.team_id
  where link.token = p_token and link.revoked_at is null
    and material.kind <> 'folder' and material.lifecycle = 'active'
    and object.kind = 'original' and object.state = 'committed';
  if not found then return; end if;

  if not exists (select 1 from private.space_share_files f
      where f.object_id = v_current and (f.state = 'queued' and f.priority = 0
        or f.state = 'ready' and (f.verdict <> 'copy' or exists (
          select 1 from public.space_objects copy
          where copy.derivative_of = v_current and copy.variant = 'clean' and copy.state = 'committed')))) then
    perform private.space_share_ask(v_current, 0);
  end if;

  return query
  select v_team, 'ready'::text, f.verdict, coalesce(copy.r2_key, object.r2_key), v_name,
    object.content_type, coalesce(copy.byte_size, object.byte_size), wanted.place = 2
  from unnest(array[v_current, v_previous]) with ordinality wanted(id, place)
  join private.space_share_files f on f.object_id = wanted.id and f.state = 'ready'
  join public.space_objects object on object.id = wanted.id
  left join public.space_object_purges purge on purge.object_id = object.id
  left join public.space_objects copy on f.verdict = 'copy' and copy.id = private.space_share_copy(wanted.id)
  where case when f.verdict = 'copy' then copy.id is not null
    else object.state = 'committed' or (object.state = 'purge_pending' and purge.attempts = 0) end
    -- A former content nobody could open says nothing about the new one.
    and (wanted.place = 1 or f.verdict in ('as_is', 'copy')
      or f.verdict <> 'refused' and object.content_type !~ '^(video|image)/')
  order by wanted.place
  limit 1;
  if found then return; end if;

  select f.attempts into v_attempts from private.space_share_files f where f.object_id = v_current;
  return query select v_team, case when v_attempts >= 5 then 'later' else 'preparing' end, null::text,
    null::text, v_name, v_type, null::bigint, false;
end;
$$;

-- 5. The work -------------------------------------------------------------------------------------

create function private.space_share_has_work() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.space_share_files f
    where f.state = 'queued' and f.next_attempt_at <= now()
      and (f.lease_until is null or f.lease_until <= now())
      and (f.priority < 2 or not exists (select 1 from private.space_share_unranked)));
$$;

-- One file, or null. At most four at once; of the links nobody is waiting for, two at once and ten
-- starts a minute.
create function public.service_claim_space_share_file() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  f private.space_share_files%rowtype;
  o public.space_objects%rowtype;
  v_at timestamptz := clock_timestamp();
  v_busy integer;
  v_old_busy integer;
  v_old_minute integer;
  v_worst integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('space-share-files', 0));
  select count(*) filter (where lease_until > v_at),
    count(*) filter (where lease_until > v_at and priority > 0),
    count(*) filter (where claimed_at > v_at - interval '1 minute' and priority > 0)
    into v_busy, v_old_busy, v_old_minute
  from private.space_share_files where lease_until > v_at or claimed_at > v_at - interval '1 minute';
  if v_busy >= 4 then return null; end if;
  v_worst := case when v_old_busy >= 2 or v_old_minute >= 10 then 0
    when exists (select 1 from private.space_share_unranked) then 1 else 2 end;

  for f in
    select * from private.space_share_files
    where state = 'queued' and priority <= v_worst and next_attempt_at <= v_at
      and (lease_until is null or lease_until <= v_at)
    order by priority, queued_at, object_id
    limit 50
    for update skip locked
  loop
    select * into o from public.space_objects where id = f.object_id;
    -- Deleted, closed or in the trash meanwhile. Opened again, it is asked for again.
    if o.state <> 'committed' or not exists (
      select 1 from public.team_materials material
      join public.teams team on team.id = material.team_id and team.status = 'active'
      join public.space_share_links link on link.material_id = material.id and link.revoked_at is null
      where material.space_object_id = o.id and material.lifecycle = 'active') then
      delete from private.space_share_files where object_id = f.object_id;
      continue;
    end if;
    -- The copy that stood at this key is not deleted yet: that deletion would take the new one.
    if exists (select 1 from public.space_objects copy
        where copy.derivative_of = o.id and copy.variant = 'clean' and copy.state <> 'purged') then
      update private.space_share_files set next_attempt_at = v_at + interval '15 seconds'
       where object_id = f.object_id;
      -- The queue row is held already, so the object is taken only if nobody has it.
      perform 1 from public.space_objects where id = o.id for no key update skip locked;
      if not found then continue; end if;
      perform private.space_share_ask(o.id, f.priority);
      continue;
    end if;
    -- A worker that dies says nothing: the pause for the next try is set now.
    update private.space_share_files set claim_id = gen_random_uuid(), claimed_at = v_at,
        lease_until = v_at + interval '120 seconds', attempts = attempts + 1,
        next_attempt_at = v_at + interval '120 seconds' + private.space_share_pause(attempts + 1)
     where object_id = f.object_id returning * into f;
    return jsonb_build_object('objectId', o.id, 'claimId', f.claim_id, 'teamId', o.team_id,
      'contentId', o.content_id, 'key', o.r2_key, 'bytes', o.byte_size::text,
      'contentType', o.content_type, 'uploadId', f.upload_id);
  end loop;
  return null;
end;
$$;

create function private.space_share_pause(p_attempts integer) returns interval
language sql immutable set search_path = '' as $$
  select least(interval '1 hour', interval '10 seconds' * power(2, least(p_attempts, 10)));
$$;

-- The unfinished copy of a large file. False: nobody needs it any more, the worker drops it. `p_more`
-- hands the rest to the next call.
create function public.service_space_share_file_progress(
  p_object uuid, p_claim uuid, p_upload text, p_more boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update private.space_share_files set upload_id = p_upload,
      attempts = case when p_more then 0 else attempts end,
      error_code = case when p_more then null else error_code end,
      lease_until = case when p_more then null else clock_timestamp() + interval '120 seconds' end,
      claim_id = case when p_more then null else claim_id end,
      next_attempt_at = case when p_more then clock_timestamp() else next_attempt_at end
   where object_id = p_object and claim_id = p_claim and state = 'queued';
  if not found then return false; end if;
  if p_more then perform private.space_share_wake(); end if;
  return true;
end;
$$;

-- The verdict, or what went wrong. A copy that was stored after its last link was closed goes at once.
create function public.service_finish_space_share_file(
  p_object uuid, p_claim uuid, p_verdict text, p_bytes bigint default null, p_error text default null)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  o public.space_objects%rowtype;
  f private.space_share_files%rowtype;
  v_copy uuid;
  v_wanted boolean;
begin
  if (p_verdict is null) = (p_error is null)
     or p_verdict not in ('as_is', 'copy', 'refused', 'foreign', 'unknown')
     or (p_verdict = 'copy') <> (p_bytes is not null) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select * into o from public.space_objects where id = p_object and kind = 'original' for no key update;
  if not found then return false; end if;
  select * into f from private.space_share_files where object_id = p_object for update;
  v_wanted := found and f.state = 'queued' and f.claim_id = p_claim and o.state = 'committed';

  if p_error is not null then
    update private.space_share_files set claim_id = null, lease_until = null,
        next_attempt_at = clock_timestamp() + private.space_share_pause(attempts),
        error_code = case when p_error ~ '^[A-Z][A-Z0-9_]{0,95}$' then p_error else 'STORAGE_UNAVAILABLE' end
     where object_id = p_object and claim_id = p_claim and state = 'queued';
    return v_wanted;
  end if;

  -- Another worker has the file now: the same bytes at the same key are its business.
  if p_verdict = 'copy' and (v_wanted or f.object_id is null or o.state <> 'committed') then
    insert into public.space_objects (team_id, kind, content_id, byte_size, content_type, r2_key,
      derivative_of, recipe_version, variant, state)
    values (o.team_id, 'derivative', o.content_id, p_bytes, o.content_type,
      't/' || o.team_id::text || '/d/' || o.content_id || '/9001/clean', o.id, 9001, 'clean',
      case when v_wanted then 'committed' else 'purge_pending' end)
    on conflict (r2_key) where state <> 'purged' do nothing
    returning id into v_copy;
    if v_copy is not null and not v_wanted then
      insert into public.space_object_purges (object_id, team_id, r2_key, due_at, reason, attempts)
      select id, team_id, r2_key, now(), 'orphan', 1 from public.space_objects where id = v_copy;
    end if;
  end if;
  if not v_wanted then return false; end if;
  update private.space_share_files set state = 'ready', verdict = p_verdict, ready_at = clock_timestamp(),
      claim_id = null, lease_until = null, upload_id = null, error_code = null, attempts = 0
   where object_id = p_object;
  perform private.space_share_settled(p_object);
  return true;
end;
$$;

-- 6. The purge queue and the wake -----------------------------------------------------------------

-- The body of 20261226380000 with two rules about public links.
create or replace function public.service_claim_space_object_purges(p_worker text, p_limit integer default 50)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  q public.space_object_purges%rowtype;
  o public.space_objects%rowtype;
  v_original text;
  v_at timestamptz := clock_timestamp();
  v_out jsonb := '[]'::jsonb;
begin
  if p_worker is null or length(p_worker) not between 8 and 200 or p_limit is null or p_limit not between 1 and 200 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  for q in
    select * from public.space_object_purges
     where state = 'due' and due_at <= v_at and next_attempt_at <= v_at and (lease_until is null or lease_until <= v_at)
     order by due_at, object_id
     limit p_limit
     for update skip locked
  loop
    select * into o from public.space_objects where id = q.object_id for update skip locked;
    if not found then continue; end if;
    -- Came back meanwhile (revived, or referenced again without a revive): keep it.
    if o.state = 'committed' or exists (select 1 from public.space_object_refs r where r.object_id = o.id) then
      update public.space_objects set state = 'committed' where id = o.id and state = 'purge_pending';
      delete from public.space_object_purges where object_id = o.id;
      continue;
    end if;
    if o.state = 'purged' then
      update public.space_object_purges set state = 'deleted', deleted_at = coalesce(deleted_at, v_at), lease_until = null
       where object_id = o.id;
      continue;
    end if;
    -- A derivative of an original that was revived lives on with it (the revive takes only the
    -- original back, 20261226150000).
    -- A public link's clean copy lives on only while a link needs it, and only if no deletion of it
    -- was ever tried: a delete whose answer was lost may have taken the bytes.
    if o.kind = 'derivative' and exists (
      select 1 from public.space_objects original where original.id = o.derivative_of and original.state = 'committed')
      and (o.variant <> 'clean' or (q.attempts = 0 and private.space_share_held(o.derivative_of))) then
      update public.space_objects set state = 'committed' where id = o.id;
      delete from public.space_object_purges where object_id = o.id;
      continue;
    end if;
    -- What a public link still gives while the clean copy of the file's new content is made; a day at
    -- most, so a file that cannot be prepared does not hold the old bytes for ever.
    if q.attempts = 0 and q.due_at > v_at - interval '1 day' and (o.kind = 'original' or o.variant = 'clean')
       and exists (select 1 from public.space_share_links link
         where link.previous_object_id = coalesce(o.derivative_of, o.id) and link.revoked_at is null) then
      update public.space_object_purges set next_attempt_at = v_at + interval '5 minutes' where object_id = o.id;
      continue;
    end if;
    -- An open upload of the same content writes this very key: wait for it (gap noted in T021).
    v_original := split_part(o.r2_key, '/', 4);
    if exists (
      select 1 from public.space_uploads u
       where u.team_id = o.team_id and u.state in ('open', 'completing')
         and coalesce(u.verified_content_id, u.declared_content_id) = v_original) then
      update public.space_object_purges set next_attempt_at = v_at + interval '5 minutes' where object_id = o.id;
      continue;
    end if;
    update public.space_object_purges
       set attempts = least(attempts + 1, 1000), fence = fence + 1, lease_until = v_at + interval '5 minutes'
     where object_id = o.id
     returning * into q;
    v_out := v_out || jsonb_build_object('objectId', q.object_id, 'teamId', q.team_id, 'key', q.r2_key,
      'fence', q.fence, 'attempt', q.attempts, 'bytes', o.byte_size::text, 'reason', q.reason);
  end loop;
  return v_out;
end;
$$;

-- The body of 20261226380000 with the `share` route.
create or replace function private.invoke_space_storage_sweeper(p_route text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare endpoint text; secret text; rid bigint;
begin
  if p_route not in ('sweep', 'reconcile', 'share') then raise exception 'INVALID_INPUT'; end if;
  -- Once per transaction: a delete of a hundred rows wakes it once.
  if pg_catalog.current_setting('soty.space_sweeper_woken', true) = p_route then return null; end if;
  -- Every caller queues its work before it wakes, so the first look in a transaction is the one.
  perform pg_catalog.set_config('soty.space_sweeper_woken', p_route, true);
  endpoint := private.space_storage_sweeper_endpoint();
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'wishly_catalog_sync_secret'
   order by created_at desc limit 1;
  if endpoint is null or secret is null or length(secret) < 32 then return null; end if;
  -- Work queued by this very transaction is visible here; nothing to do means no call.
  if p_route = 'sweep' and not private.space_storage_sweeper_has_work() then return null; end if;
  if p_route = 'share' and not private.space_share_has_work() then return null; end if;
  select net.http_post(url := endpoint,
    headers := jsonb_build_object('content-type', 'application/json', 'x-catalog-sync-secret', secret),
    body := jsonb_build_object('route', p_route), timeout_milliseconds := 65000) into rid;
  return rid;
end;
$$;

-- 7. Links given before ---------------------------------------------------------------------------

insert into private.space_share_files (object_id, team_id, priority)
select distinct object.id, object.team_id, 2
from public.space_share_links link
join public.teams team on team.id = link.team_id and team.status = 'active' and team.storage_backend = 'r2'
join public.team_materials material on material.id = link.material_id and material.lifecycle = 'active'
join public.space_objects object on object.id = material.space_object_id and object.state = 'committed'
where link.revoked_at is null
on conflict (object_id) do nothing;
insert into private.space_share_unranked (team_id)
select distinct team_id from private.space_share_files where priority = 2
on conflict (team_id) do nothing;

-- Every minute: one space's links are looked up in ads (that search reads the catalogs of all spaces,
-- so one at a time), then the function is woken if there is work.
create function private.space_share_tick() returns void
language plpgsql security definer set search_path = '' as $$
declare v_team uuid;
begin
  select team_id into v_team from private.space_share_unranked order by team_id limit 1
    for update skip locked;
  if v_team is not null then
    begin
      update private.space_share_files f set priority = 1
      from private.space_share_tokens_in_ads(v_team) ads
      join public.space_share_links link on link.token = ads.token and link.revoked_at is null
      join public.team_materials material on material.id = link.material_id
      where f.object_id = material.space_object_id and f.state = 'queued' and f.priority = 2;
    exception when query_canceled or others then
      raise warning 'space_share_tick: % was not ranked: %', v_team, sqlstate;
    end;
    delete from private.space_share_unranked where team_id = v_team;
  end if;
  perform private.space_share_settled(material.space_object_id)
    from public.space_share_links link join public.team_materials material on material.id = link.material_id
   where link.previous_object_id is not null and link.revoked_at is null;
  -- The same question as space_share_held, asked about all rows at once.
  perform private.space_share_release(array(select f.object_id from private.space_share_files f
    where f.state = 'ready'
      and not exists (select 1 from public.team_materials material
        join public.space_share_links link on link.material_id = material.id and link.revoked_at is null
        where material.space_object_id = f.object_id)
      and not exists (select 1 from public.space_share_links link
        where link.previous_object_id = f.object_id and link.revoked_at is null)
    limit 500));
  perform private.space_share_wake();
end;
$$;

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('soty-space-share-copies', '* * * * *', $cron$select private.space_share_tick()$cron$);
  end if;
end $$;

-- 8. What an agent reads ---------------------------------------------------------------------------

-- One row, counts and bytes only: is the queue empty, what fails, how much the copies take.
create view public.analytics_space_share_files with (security_invoker = false) as
select
  count(*) filter (where f.state = 'queued') as queued,
  count(*) filter (where f.state = 'queued' and f.priority = 0) as queued_waited_for,
  count(*) filter (where f.state = 'queued' and f.priority = 1) as queued_in_ads,
  count(*) filter (where f.state = 'queued' and f.error_code is not null) as queued_failing,
  min(f.queued_at) filter (where f.state = 'queued') as oldest_queued_at,
  max(f.error_code) filter (where f.state = 'queued') as error_code,
  (select count(*) from private.space_share_unranked) as unranked_spaces,
  count(*) filter (where f.verdict = 'as_is') as ready_as_is,
  count(*) filter (where f.verdict = 'copy') as ready_copy,
  count(*) filter (where f.verdict in ('refused', 'foreign')) as ready_refused,
  count(*) filter (where f.verdict = 'unknown') as ready_unknown,
  (select count(*) from public.space_objects o where o.variant = 'clean' and o.state <> 'purged') as copies,
  (select coalesce(sum(o.byte_size), 0) from public.space_objects o
    where o.variant = 'clean' and o.state <> 'purged')::bigint as copy_bytes
from private.space_share_files f;
revoke all on public.analytics_space_share_files from public, anon, authenticated, service_role;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'wishly_analytics_ro') then
    grant select on public.analytics_space_share_files to wishly_analytics_ro;
  end if;
end $$;

-- 9. Grants ----------------------------------------------------------------------------------------

do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure::text as signature, n.nspname
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where (n.nspname = 'private' and p.proname in ('space_share_held', 'space_share_copy', 'space_share_wake',
         'space_share_ask', 'space_share_release', 'space_share_link_issued', 'space_share_links_closed',
         'space_share_content_changed', 'space_share_file_restored', 'space_share_settled',
         'space_share_has_work', 'space_share_pause', 'space_share_tick'))
        or (n.nspname = 'public' and p.proname in ('service_space_share_open', 'service_claim_space_share_file',
         'service_space_share_file_progress', 'service_finish_space_share_file'))
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f.signature);
    if f.nspname = 'public' then
      execute format('grant execute on function %s to service_role', f.signature);
    end if;
  end loop;
end $$;

commit;
