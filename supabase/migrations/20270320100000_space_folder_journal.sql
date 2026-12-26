-- The change journal of a space opened as a folder on a computer.
--
-- More than fifty functions write public.team_materials, and most of them do not take the lock of
-- the space. So the number of a change is given by the database at commit, never by the writer:
--
--   1. a row trigger compares what the folder should show with what private.space_folder_entries
--      says, and marks the difference (seq = null). It gives no number and no alias.
--   2. private.space_folder_commits gets one mark per transaction and space. Its deferred trigger
--      goes to the end of the queue once (round 0 -> 1), after every other deferred trigger, and
--      then stamps: one lock on the stream row, seq + 1 ... seq + n, the aliases, who made the change,
--      one signal.
--
-- Two more things a computer needs before it may take anything from a disk or from the space:
--   * `epoch`: which history the numbers belong to. A database restored from a copy counts on from the
--     copy, so the same numbers get other changes under them; a new epoch says so to every computer.
--   * `seq_other`: the last change of a row that its last writer did not make. A request of a folder
--     puts the number of its computer into `soty.space_folder_by` for its transaction; a change without
--     one (the web, the catalogs, the cleaner) is somebody else's for every computer.
--
-- The order of numbers is the order of commits, because the lock on the stream row is held to the
-- end of the transaction.
--
-- Additive: team_materials gets triggers and no column. A space nobody opened as a folder has no
-- stream row, and pays one lock-table entry and one key lookup per changed R2 row. Drive rows do not
-- reach the functions at all (WHEN).
--
-- None of the tables here has a foreign key to public.teams, public.team_materials or each other. A
-- foreign key takes a key-share lock on the row it names at the moment of the insert:
--   * on teams it closes a ring between the opening of a stream and a writer that holds
--     `teams ... for update`;
--   * on the stream row it closes a ring between two writers that both reach their stamp;
--   * on team_materials it would remove the tombstone together with the material.
-- The rows of a deleted space are removed by its last stamp, all but its closed computers.

-- A trigger waits for every transaction that is writing the table, and every writer that comes later waits
-- behind it, in all spaces. So: a short wait, or nothing of this file, and the run is repeated.
set local lock_timeout = '1850ms';

-- 1. Names -------------------------------------------------------------------------------------

-- The first p_bytes bytes of a text, cut on a character boundary.
create function private.space_folder_cut(p_text text, p_bytes integer) returns text
language plpgsql immutable strict set search_path = '' as $$
declare
  v text := pg_catalog.left(p_text, greatest(p_bytes, 0));
begin
  while pg_catalog.octet_length(v) > p_bytes loop
    v := pg_catalog.left(v, -greatest(1, (pg_catalog.octet_length(v) - p_bytes) / 4));
  end loop;
  return v;
end;
$$;

-- `Name.ext` -> `Name<suffix>.ext`, at most 255 bytes of UTF-8 (the limit of APFS). The base is what
-- gets shorter: the suffix and the extension stay, or a copy could not be told from its original.
create function private.space_folder_suffixed(p_name text, p_suffix text) returns text
language plpgsql immutable strict set search_path = '' as $$
declare
  v_name text := pg_catalog.replace(normalize(p_name, NFC), '/', ':');
  v_extension text := coalesce(pg_catalog.substring(v_name, '.(\.[^.[:space:]]{1,16})$'), '');
  v_base text := pg_catalog.left(v_name, pg_catalog.char_length(v_name) - pg_catalog.char_length(v_extension));
begin
  if v_name in ('.', '..') then
    v_base := pg_catalog.replace(v_name, '.', '_');
    v_extension := '';
  end if;
  return private.space_folder_cut(v_base,
      255 - pg_catalog.octet_length(p_suffix) - pg_catalog.octet_length(v_extension))
    || p_suffix || v_extension;
end;
$$;

-- What makes two names the same name on a disk that ignores case. The collation is built into
-- Postgres 17, so the answer does not depend on the locale of the database.
create function private.space_folder_key(p_name text) returns text
language sql immutable strict set search_path = '' as $$
  select pg_catalog.lower(private.space_folder_suffixed(p_name, '') collate pg_catalog."pg_c_utf8");
$$;

-- 2. Tables ------------------------------------------------------------------------------------

create function private.space_folder_new_channel() returns text
language sql volatile set search_path = '' as $$
  select 'space-folder:' || pg_catalog.encode(extensions.gen_random_bytes(32), 'hex');
$$;

-- One row per space that was ever opened as a folder. It is never deleted while the space lives, so
-- a number never starts from zero again. `opened_at` is null while nobody has the folder: the
-- triggers then treat the space as not opened.
create table private.space_folder_streams (
  team_id uuid primary key,
  epoch uuid not null default pg_catalog.gen_random_uuid(),
  seq bigint not null default 0,
  min_seq bigint not null default 0,
  channel text not null default private.space_folder_new_channel() unique,
  channel_epoch bigint not null default 1,
  mounts integer not null default 0 check (mounts >= 0),
  opened_at timestamptz,
  -- When the daily cleaning was here last.
  cleaned_at timestamptz not null default now(),
  constraint space_folder_streams_seq_check check (min_seq >= 0 and seq >= min_seq),
  constraint space_folder_streams_channel_check check (channel ~ '^space-folder:[0-9a-f]{64}$')
);

-- "This transaction changed something in this space." Lives from the first change to the stamp.
create table private.space_folder_commits (
  team_id uuid not null,
  txid xid8 not null,
  round smallint not null default 0 check (round in (0, 1)),
  rights boolean not null default false,
  primary key (team_id, txid)
);

create table private.space_folder_entries (
  team_id uuid not null,
  material_id uuid not null,
  parent_id uuid not null,
  kind text not null check (kind in ('folder', 'file', 'catalog')),
  -- The name in Soty, and the name in the folder. `alias_key` is what must be unique in a folder.
  name text not null,
  name_key text not null generated always as (private.space_folder_key(name)) stored,
  alias text,
  alias_key text,
  -- `active` under a folder that is in the trash is hidden by that folder, not by itself.
  state text not null check (state in ('active', 'trashed', 'gone')),
  content_v text,
  meta_v bigint not null default 1,
  born_at timestamptz not null,
  -- null: changed by a transaction that has not reached its stamp. No committed row has null here.
  seq bigint,
  changed_at timestamptz not null default now(),
  -- The computer that made the last change, as its request named itself; null for everybody else.
  changed_by_installation text,
  -- The last change that was not made by `changed_by_installation`; 0 when there was none. Read it with
  -- private.space_folder_seq_of_others.
  seq_other bigint not null default 0,
  -- Only between a change and its stamp: the number this row had before, and the name it let go. The
  -- stamp needs the first for `seq_other` and offers the second to a neighbour.
  was_seq bigint,
  freed_parent_id uuid,
  freed_key text,
  primary key (team_id, material_id),
  constraint space_folder_entries_key_check check (alias_key is null or state = 'active')
);
create unique index space_folder_entries_seq_idx on private.space_folder_entries (team_id, seq)
  where seq is not null;
create index space_folder_entries_dirty_idx on private.space_folder_entries (team_id)
  where seq is null;
create unique index space_folder_entries_alias_idx on private.space_folder_entries (team_id, parent_id, alias_key)
  where state = 'active' and alias_key is not null;
-- Who may take a plain name when it is free again. All the active rows, not only the few shown as
-- `name 2`: every renamed row passes through such an index before it gets its alias, so a partial one keeps
-- the pages of whole folders with three rows in them, looks dear to the planner and is left for the primary
-- key, which reads the space for every name let go. The name comes first so that no search by folder
-- can take this index for its own.
create index space_folder_entries_name_idx on private.space_folder_entries (name_key, parent_id, team_id)
  where state = 'active';
create index space_folder_entries_gone_idx on private.space_folder_entries (team_id, changed_at)
  where state = 'gone';

-- The requests of the computers that changed something, for the ones whose answer was lost: the same `op`
-- again must not change anything a second time. Only the numbers of the change are kept and no names: what
-- the repeat hears is read from the journal, because an old name would go back onto the disk.
create table private.space_folder_ops (
  team_id uuid not null,
  device text not null,
  op text not null,
  -- Of the whole request without its `op`: another request under the same one is a fault of the program.
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  material_id uuid not null,
  -- The copy that was put beside `material_id`, when the change could not go into it.
  conflict_id uuid,
  from_seq bigint not null,
  to_seq bigint not null,
  created_at timestamptz not null default now(),
  primary key (team_id, device, op),
  constraint space_folder_ops_seq_check check (to_seq > from_seq)
);
create index space_folder_ops_age_idx on private.space_folder_ops (team_id, created_at);

-- A file on its way from a computer, and what became of it. While its bytes are awaited there is a row of
-- public.space_uploads under the same id: it holds the room and the open upload of R2, and the sweeper of
-- the spaces closes it like any other. This one says what the person wanted. Once it is done it stays, to
-- answer a repeat and to know the own work of a computer again (private.space_folder_own_line).
create table private.space_folder_uploads (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null,
  device text not null,
  op text not null,
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  parent_id uuid not null,
  name text not null,
  content_v text not null check (content_v ~ '^[0-9a-f]{64}$'),
  -- A new version of this file, made from that one. Without a base the computer does not know what it had.
  item_id uuid,
  base_v text,
  -- The system gave the whole disk as new: a file with this name may be there already.
  may_exist boolean not null default false,
  -- When the person saved it, by the clock on the wall beside them: it goes into the name of a copy.
  saved_at timestamp not null,
  -- The most parts R2 has ever had for it: each new one gives the upload another day.
  parts_have integer not null default 0,
  started_at timestamptz not null default now(),
  done_at timestamptz,
  material_id uuid,
  conflict_id uuid,
  -- The content that this one took the place of.
  replaced_v text,
  unique (team_id, device, op),
  constraint space_folder_uploads_done_check check ((done_at is null) = (material_id is null))
);
create index space_folder_uploads_line_idx on private.space_folder_uploads (team_id, material_id, device)
  where done_at is not null;
create index space_folder_uploads_age_idx on private.space_folder_uploads (team_id, started_at);

alter table private.space_folder_streams enable row level security;
alter table private.space_folder_streams force row level security;
alter table private.space_folder_commits enable row level security;
alter table private.space_folder_commits force row level security;
alter table private.space_folder_entries enable row level security;
alter table private.space_folder_entries force row level security;
alter table private.space_folder_ops enable row level security;
alter table private.space_folder_ops force row level security;
alter table private.space_folder_uploads enable row level security;
alter table private.space_folder_uploads force row level security;
revoke all on table private.space_folder_streams, private.space_folder_commits, private.space_folder_entries,
  private.space_folder_ops, private.space_folder_uploads
  from public, anon, authenticated, service_role;

-- 3. Who may open a stream while others write --------------------------------------------------

-- A writer holds the slot of its space shared, the opening holds it alone. 64 slots and not one per
-- space: a migration that touches every space takes 64 locks at most.
create function private.space_folder_slot(p_team uuid) returns integer
language sql immutable strict set search_path = '' as $$
  select ((pg_catalog.hashtextextended(p_team::text, 0) % 64 + 64) % 64)::integer;
$$;

-- True when the space is opened. Takes the shared slot first, so an opening that has not committed
-- is waited for, and one that has not started waits for this transaction.
create function private.space_folder_watched(p_team uuid) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock_shared(20270320, private.space_folder_slot(p_team));
  return exists (
    select 1 from private.space_folder_streams s where s.team_id = p_team and s.opened_at is not null);
end;
$$;

-- 4. What the folder should show ---------------------------------------------------------------

-- Is p_folder at or above p_parent?
create function private.space_folder_above(p_team uuid, p_parent uuid, p_folder uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  v_cursor uuid := p_parent;
  v_depth integer := 0;
begin
  while v_cursor is not null and v_depth <= 1000 loop
    if v_cursor = p_folder then return true; end if;
    v_depth := v_depth + 1;
    select nullif(m.parent_folder_id, '')::uuid into v_cursor from public.team_materials m
     where m.id = v_cursor and m.team_id = p_team and m.connection_id is null;
    if not found then return false; end if;
  end loop;
  return false;
end;
$$;

-- The state of one row by itself. A row trashed together with a folder above it stays `active`: that
-- folder hides it, so a folder with 5 000 files goes to the trash as one change. It is `trashed` when
-- nothing above hides it: its own trashing, a root that is a file (a catalog that follows its video),
-- or a root it no longer lies under.
create function private.space_folder_own_state(
  p_team uuid, p_parent uuid, p_lifecycle text, p_root uuid
) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when p_lifecycle = 'active' then 'active'
    when p_root is null then 'trashed'
    when private.space_folder_above(p_team, p_parent, p_root) then 'active'
    else 'trashed' end;
$$;

-- What a material is in the folder; null when it is not there at all. The root of the space is the
-- folder itself, and the names the web hides are hidden here too.
create function private.space_folder_kind(
  p_kind text, p_parent text, p_name text, p_object uuid, p_companion text
) returns text
language sql immutable set search_path = '' as $$
  select case
    when p_parent is null or private.is_housekeeping_name(p_name) then null
    when p_kind = 'folder' then 'folder'
    when p_companion = 'product_catalog' then 'catalog'
    when p_kind = 'file' and p_object is not null then 'file' end;
$$;

-- 5. The row trigger ---------------------------------------------------------------------------

create function private.space_folder_mark(p_team uuid, p_rights boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into private.space_folder_commits as mark (team_id, txid, rights)
  values (p_team, pg_catalog.pg_current_xact_id(), p_rights)
  on conflict (team_id, txid) do update set rights = true
  where excluded.rights and not mark.rights;
end;
$$;

-- A folder left the trashed folder that hid it, or was deleted from under it. What stays below it
-- with the old root is still in the trash in Soty, and now nothing above says so: say it on the rows.
create function private.space_folder_restate(p_team uuid, p_folder uuid, p_root uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from public.team_materials m
     where m.folder_trash_root = p_root and m.team_id = p_team and m.lifecycle <> 'active') then
    return;
  end if;
  with recursive below as (
    select child.id from public.team_materials child
     where child.team_id = p_team and child.connection_id is null and child.parent_folder_id = p_folder::text
    union
    select child.id from public.team_materials child
      join below on child.parent_folder_id = below.id::text
     where child.team_id = p_team and child.connection_id is null
  ), left_behind as (
    select m.id from public.team_materials m join below on below.id = m.id
     where m.folder_trash_root = p_root and m.lifecycle <> 'active'
  )
  update private.space_folder_entries e set
    state = 'trashed', seq = null, was_seq = coalesce(e.was_seq, e.seq), meta_v = e.meta_v + 1,
    freed_parent_id = coalesce(e.freed_parent_id, case when e.alias_key is not null then e.parent_id end),
    freed_key = coalesce(e.freed_key, e.alias_key),
    alias_key = null
  from left_behind
  where e.team_id = p_team and e.material_id = left_behind.id and e.state = 'active';
  if found then perform private.space_folder_mark(p_team); end if;
end;
$$;

create function private.space_folder_track() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_team uuid := case when tg_op = 'DELETE' then old.team_id else new.team_id end;
  v_id uuid := case when tg_op = 'DELETE' then old.id else new.id end;
  e private.space_folder_entries%rowtype;
  v_known boolean;
  v_kind text;
  v_parent uuid;
  v_state text;
  v_content text;
  v_moved boolean;
begin
  if not private.space_folder_watched(v_team) then return null; end if;

  -- Locked: the stamp of another transaction may be giving this row the plain name right now.
  select * into e from private.space_folder_entries x
   where x.team_id = v_team and x.material_id = v_id for update;
  v_known := found;

  if tg_op <> 'DELETE' then
    v_kind := private.space_folder_kind(new.kind, new.parent_folder_id, new.name, new.space_object_id, new.companion_kind);
  end if;

  if v_kind is null then
    -- Deleted for good, or no longer something the folder shows. Also under a folder in the trash:
    -- that folder may come back, and this row will not.
    if v_known and e.state <> 'gone' then
      update private.space_folder_entries x set
        state = 'gone', content_v = null, seq = null, was_seq = coalesce(x.was_seq, x.seq),
        meta_v = x.meta_v + 1,
        freed_parent_id = coalesce(x.freed_parent_id, case when x.alias_key is not null then x.parent_id end),
        freed_key = coalesce(x.freed_key, x.alias_key),
        alias_key = null
      where x.team_id = v_team and x.material_id = v_id;
      perform private.space_folder_mark(v_team);
    end if;
    if tg_op = 'DELETE' and old.kind = 'folder' and old.folder_trash_root is not null then
      perform private.space_folder_restate(v_team, v_id, old.folder_trash_root);
    end if;
    return null;
  end if;

  v_parent := new.parent_folder_id::uuid;
  v_state := private.space_folder_own_state(v_team, v_parent, new.lifecycle, new.folder_trash_root);
  if v_known and tg_op = 'UPDATE' and new.space_object_id is not distinct from old.space_object_id
     and e.state <> 'gone' then
    v_content := e.content_v;
  elsif new.space_object_id is not null then
    select o.content_id into v_content from public.space_objects o
     where o.id = new.space_object_id and o.team_id = v_team;
  end if;

  if not v_known then
    insert into private.space_folder_entries (team_id, material_id, parent_id, kind, name, state, content_v, born_at)
    values (v_team, v_id, v_parent, v_kind, new.name, v_state, v_content, coalesce(new.created_at, now()));
    perform private.space_folder_mark(v_team);
  else
    v_moved := (e.name, e.parent_id, e.state, e.kind) is distinct from (new.name, v_parent, v_state, v_kind);
    if v_moved or e.content_v is distinct from v_content then
      update private.space_folder_entries x set
        name = new.name, parent_id = v_parent, kind = v_kind, state = v_state, content_v = v_content,
        seq = null, was_seq = coalesce(x.was_seq, x.seq),
        meta_v = x.meta_v + case when v_moved then 1 else 0 end,
        -- The alias stays as a wish while the name is the same. The key is given by the stamp only, so
        -- the unique index cannot refuse a rename, a move or a restore made in the web.
        alias = case when x.name is distinct from new.name then null else x.alias end,
        freed_parent_id = coalesce(x.freed_parent_id, case when v_moved and x.alias_key is not null then x.parent_id end),
        freed_key = coalesce(x.freed_key, case when v_moved then x.alias_key end),
        alias_key = case when v_moved then null else x.alias_key end
      where x.team_id = v_team and x.material_id = v_id;
      perform private.space_folder_mark(v_team);
    end if;
  end if;

  if tg_op = 'UPDATE' and new.kind = 'folder' and old.folder_trash_root is not null
     and new.folder_trash_root is distinct from old.folder_trash_root then
    perform private.space_folder_restate(v_team, v_id, old.folder_trash_root);
  end if;
  return null;
end;
$$;

-- Three triggers, because WHEN cannot name `old` for an insert. The update one looks at the row and
-- not at the column list: a BEFORE trigger may change a column the statement never named.
create trigger space_folder_track_insert after insert on public.team_materials
  for each row when (new.connection_id is null)
  execute function private.space_folder_track();
create trigger space_folder_track_update after update on public.team_materials
  for each row when (new.connection_id is null and (
    old.connection_id is not null
    or old.name is distinct from new.name
    or old.parent_folder_id is distinct from new.parent_folder_id
    or old.lifecycle is distinct from new.lifecycle
    or old.folder_trash_root is distinct from new.folder_trash_root
    or old.space_object_id is distinct from new.space_object_id
    or old.kind is distinct from new.kind
    or old.companion_kind is distinct from new.companion_kind))
  execute function private.space_folder_track();
create trigger space_folder_track_delete after delete on public.team_materials
  for each row when (old.connection_id is null)
  execute function private.space_folder_track();

-- 6. The stamp ---------------------------------------------------------------------------------

-- One entry as a computer receives it. A tombstone carries nothing but its id.
create function private.space_folder_item(e private.space_folder_entries) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when e.state = 'gone' then
    jsonb_build_object('id', e.material_id, 'state', 'gone', 'seq', e.seq)
  else
    jsonb_build_object('id', e.material_id, 'parentId', e.parent_id, 'kind', e.kind,
      'name', e.alias, 'title', e.name, 'state', e.state,
      'contentV', e.content_v, 'metaV', e.meta_v, 'seq', e.seq,
      'size', (select m.size_bytes from public.team_materials m where m.id = e.material_id),
      'modifiedAt', (select m.modified_at from public.team_materials m where m.id = e.material_id))
  end;
$$;

-- The last change of a row that this computer did not make: what a person had not seen when it is newer
-- than their list. 0 when nobody else ever touched the row.
create function private.space_folder_seq_of_others(e private.space_folder_entries, p_device text) returns bigint
language sql immutable set search_path = '' as $$
  select case when e.changed_by_installation = p_device then e.seq_other else e.seq end;
$$;

-- Aliases and numbers for every changed row of this transaction, all of them made by p_by (null: not by
-- a folder); how many rows got a number. The caller holds the stream row: nobody else gives a name or a
-- number in this space meanwhile.
create function private.space_folder_number(p_team uuid, p_from bigint, p_by text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  r record;
  v_parent uuid;
  v_key text;
  v_place integer;
  v_alias text;
  v_count bigint;
begin
  -- The plain name goes to the oldest row that asks for it, when nobody holds it. A changed row shown as
  -- `name 2` asks too: see `skip locked` below.
  with asking as (
    select e.material_id,
           row_number() over (partition by e.parent_id, e.name_key order by e.born_at, e.material_id) as place
      from private.space_folder_entries e
     where e.team_id = p_team and e.seq is null and e.state = 'active'
       and e.alias_key is distinct from e.name_key
  )
  update private.space_folder_entries e
     set alias = private.space_folder_suffixed(e.name, ''), alias_key = e.name_key,
         meta_v = e.meta_v + case when e.alias_key is null then 0 else 1 end,
         freed_parent_id = coalesce(e.freed_parent_id, case when e.alias_key is not null then e.parent_id end),
         freed_key = coalesce(e.freed_key, e.alias_key)
    from asking
   where e.team_id = p_team and e.material_id = asking.material_id and asking.place = 1
     and not exists (
       select 1 from private.space_folder_entries taken
        where taken.team_id = p_team and taken.parent_id = e.parent_id
          and taken.alias_key = e.name_key and taken.state = 'active');

  -- The rest are `name 2`, `name 3` ... A row that already had such an alias asks for it first.
  for r in
    select e.material_id, e.parent_id, e.name, e.name_key, e.alias from private.space_folder_entries e
     where e.team_id = p_team and e.seq is null and e.state = 'active' and e.alias_key is null
     order by e.parent_id, e.name_key, e.born_at, e.material_id
  loop
    if (r.parent_id, r.name_key) is distinct from (v_parent, v_key) then
      v_parent := r.parent_id;
      v_key := r.name_key;
      v_place := 2;
    end if;
    v_alias := r.alias;
    while v_alias is null or exists (
      select 1 from private.space_folder_entries taken
       where taken.team_id = p_team and taken.parent_id = r.parent_id
         and taken.alias_key = private.space_folder_key(v_alias) and taken.state = 'active')
    loop
      v_alias := private.space_folder_suffixed(r.name, ' ' || v_place);
      v_place := v_place + 1;
    end loop;
    update private.space_folder_entries e set alias = v_alias, alias_key = private.space_folder_key(v_alias)
     where e.team_id = p_team and e.material_id = r.material_id;
  end loop;

  -- A name that was let go goes to the oldest neighbour with the same true name, or the only `a.txt`
  -- of a folder would stay `a 2.txt` for ever. `skip locked`: a neighbour that another transaction has
  -- already changed waits for this very stream row, and waiting for it here would close a ring. It
  -- asks for its plain name itself, in its own stamp (above). If that transaction rolls back, the
  -- neighbour stays `name 2` until the next change of either.
  -- Do not add `alias_key is not null` to the search of a neighbour: it is always true here, and it lets a
  -- generic plan take the index of the aliases, which reads the whole folder for every name let go.
  loop
    with freed as materialized (
      select distinct e.freed_parent_id as parent_id, e.freed_key as key from private.space_folder_entries e
       where e.team_id = p_team and e.seq is null and e.freed_key is not null
    ), heir as (
      select neighbour.material_id from freed cross join lateral (
        select n.material_id from private.space_folder_entries n
         where n.team_id = p_team and n.parent_id = freed.parent_id and n.name_key = freed.key
           and n.state = 'active' and n.alias_key is distinct from n.name_key
         order by n.born_at, n.material_id limit 1
         for update skip locked) neighbour
      where not exists (
        select 1 from private.space_folder_entries taken
         where taken.team_id = p_team and taken.parent_id = freed.parent_id
           and taken.alias_key = freed.key and taken.state = 'active')
    )
    update private.space_folder_entries e
       set alias = private.space_folder_suffixed(e.name, ''), alias_key = e.name_key,
           freed_parent_id = e.parent_id, freed_key = e.alias_key,
           seq = null, was_seq = coalesce(e.was_seq, e.seq), meta_v = e.meta_v + 1
      from heir where e.team_id = p_team and e.material_id = heir.material_id;
    exit when not found;
  end loop;

  -- Folders first, so that a page rarely names a parent the reader has not seen. A computer that changes
  -- a row again keeps what it knew of the others; one that takes the row over leaves them the number the
  -- row had. A change of its own must never hide a change of somebody else.
  with numbered as (
    select e.material_id,
           row_number() over (order by e.kind <> 'folder', e.born_at, e.material_id) as place
      from private.space_folder_entries e where e.team_id = p_team and e.seq is null
  )
  update private.space_folder_entries e
     set seq = p_from + numbered.place, changed_at = now(), changed_by_installation = p_by,
         seq_other = case when p_by is null then p_from + numbered.place
           when e.changed_by_installation = p_by then e.seq_other
           else coalesce(e.was_seq, 0) end,
         was_seq = null, freed_parent_id = null, freed_key = null
    from numbered where e.team_id = p_team and e.material_id = numbered.material_id;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- A signal must never hold somebody else's commit: 200 ms for a lock, and any failure is a warning.
-- A signal lost here is found by the rare check (private.space_folder_check in the next migration).
create function private.space_folder_send(p_channel text, p_event text, p_payload jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_before text := pg_catalog.current_setting('lock_timeout');
begin
  perform pg_catalog.set_config('lock_timeout', '200ms', true);
  perform realtime.send(p_payload, p_event, p_channel, true);
  perform pg_catalog.set_config('lock_timeout', v_before, true);
exception when others then
  raise warning 'space folder signal: %', sqlerrm;
end;
$$;

-- Everything the current transaction did to this space, as one step of the stream. The computers and
-- the switch (space_folder_mounts, space_folder_flags) come with the next migration; no stream can be
-- opened before it. Answers the
-- numbers before and after, or nulls when there was nothing to do.
create function private.space_folder_stamp(p_team uuid, out from_seq bigint, out to_seq bigint)
language plpgsql security definer set search_path = '' as $$
declare
  s private.space_folder_streams%rowtype;
  v_rights boolean;
  v_count bigint;
  -- After a transaction that set it, the same connection reads an empty text and not null.
  v_by text := nullif(pg_catalog.current_setting('soty.space_folder_by', true), '');
begin
  delete from private.space_folder_commits mark
   where mark.team_id = p_team and mark.txid = pg_catalog.pg_current_xact_id()
  returning mark.rights into v_rights;
  if not found then return; end if;

  -- The lock, the number and the name of the channel in one statement. Read before the lock, the name
  -- could be the one a lost right has just retired.
  select * into s from private.space_folder_streams x where x.team_id = p_team for update;
  if not found or s.opened_at is null then return; end if;

  if v_rights then
    perform private.space_folder_settle_rights(p_team);
    if not exists (select 1 from public.teams t where t.id = p_team) then
      -- Its computers stay, closed: one that wakes up later must hear why, or it would keep the files.
      delete from private.space_folder_entries e where e.team_id = p_team;
      delete from private.space_folder_ops o where o.team_id = p_team;
      delete from private.space_folder_uploads u where u.team_id = p_team;
      delete from private.space_folder_flags f where f.team_id = p_team;
      delete from private.space_folder_streams x where x.team_id = p_team;
      return;
    end if;
    select * into s from private.space_folder_streams x where x.team_id = p_team;
  end if;

  v_count := private.space_folder_number(p_team, s.seq, v_by);
  if v_count = 0 then return; end if;
  from_seq := s.seq;
  to_seq := s.seq + v_count;
  update private.space_folder_streams x set seq = to_seq where x.team_id = p_team;

  -- A blocked space is silent: who has the folder open may read only what is already there.
  if s.mounts > 0 and private.team_workspace_allowed(p_team) then
    perform private.space_folder_send(s.channel, 'change', jsonb_build_object(
      'epoch', s.epoch, 'prev', from_seq, 'seq', to_seq, 'by', v_by,
      'items', case when v_count <= 20 then (
        select jsonb_agg(private.space_folder_item(e) order by e.seq) from private.space_folder_entries e
         where e.team_id = p_team and e.seq > from_seq) end));
  end if;
end;
$$;

create function private.space_folder_commit_due() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_round smallint;
  v_team uuid;
  v_held text := pg_catalog.current_setting('soty.space_folder_hold', true);
begin
  if new.team_id::text = v_held then return null; end if;
  select mark.round into v_round from private.space_folder_commits mark
   where mark.team_id = new.team_id and mark.txid = new.txid;
  if not found then return null; end if;
  if new.round = 1 then
    -- Several spaces in one transaction: always in the same order, or two such transactions would
    -- wait for each other's stream row.
    for v_team in
      select mark.team_id from private.space_folder_commits mark
       where mark.txid = new.txid and mark.team_id::text is distinct from v_held order by mark.team_id
    loop
      perform private.space_folder_stamp(v_team);
    end loop;
  elsif v_round = 0 then
    -- To the end of the queue: every deferred trigger already waiting takes its locks first.
    update private.space_folder_commits mark set round = 1
     where mark.team_id = new.team_id and mark.txid = new.txid;
  end if;
  return null;
end;
$$;
create constraint trigger space_folder_commit_due
  after insert or update on private.space_folder_commits
  deferrable initially deferred for each row
  execute function private.space_folder_commit_due();

-- The stamp inside a request of the folder itself, which has to answer with the numbers. The other
-- deferred triggers run first; ours stands aside for the direct call. The last statement of a request:
-- constraints stay immediate after it.
create function private.space_folder_finish(p_team uuid, out from_seq bigint, out to_seq bigint)
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_catalog.set_config('soty.space_folder_hold', p_team::text, true);
  set constraints all immediate;
  perform pg_catalog.set_config('soty.space_folder_hold', '', true);
  select stamp.from_seq, stamp.to_seq into from_seq, to_seq from private.space_folder_stamp(p_team) stamp;
end;
$$;

-- 7. Opening, retiring, reading, cleaning ------------------------------------------------------

-- `open`: the stream is there. `busy`: somebody is changing this space; ask again in 100-300 ms, in a
-- new transaction. It never waits: a waiting exclusive request would stop every writer of the space
-- behind it. It does not touch public.teams, and the caller must not either.
create function private.space_folder_open(p_team uuid) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_seq bigint;
begin
  if not private.space_is_r2(p_team) then
    raise exception 'STORAGE_BACKEND_MISMATCH' using errcode = '55000';
  end if;
  if exists (select 1 from private.space_folder_streams s where s.team_id = p_team and s.opened_at is not null) then
    return 'open';
  end if;
  if not pg_catalog.pg_try_advisory_xact_lock(20270320, private.space_folder_slot(p_team)) then
    return 'busy';
  end if;
  insert into private.space_folder_streams (team_id) values (p_team) on conflict (team_id) do nothing;
  select s.seq into v_seq from private.space_folder_streams s
   where s.team_id = p_team and s.opened_at is null for update;
  if not found then return 'open'; end if;

  delete from private.space_folder_entries e where e.team_id = p_team;
  insert into private.space_folder_entries (team_id, material_id, parent_id, kind, name, state, content_v, born_at)
  select p_team, m.id, m.parent_folder_id::uuid, shown.kind, m.name,
         private.space_folder_own_state(p_team, m.parent_folder_id::uuid, m.lifecycle, m.folder_trash_root),
         o.content_id, coalesce(m.created_at, now())
    from public.team_materials m
    cross join lateral (select private.space_folder_kind(
      m.kind, m.parent_folder_id, m.name, m.space_object_id, m.companion_kind) as kind) shown
    left join public.space_objects o on o.id = m.space_object_id and o.team_id = m.team_id
   where m.team_id = p_team and m.connection_id is null and shown.kind is not null;

  -- min_seq goes to the new number, not to the old one: a cursor from before the pause must get 410,
  -- because nothing here can tell it what was deleted during the pause.
  -- Nobody is named as the writer: who changed what before the opening is not known.
  v_seq := v_seq + greatest(private.space_folder_number(p_team, v_seq, null), 1);
  update private.space_folder_streams s set seq = v_seq, min_seq = v_seq, opened_at = now()
   where s.team_id = p_team;
  return 'open';
end;
$$;

-- Nobody has the folder any more: the copy of the tree goes, the number stays. The channel gets a new name:
-- while the space is closed nobody watches its rights, so whoever loses one meanwhile and knows the old
-- name would hear the space again as soon as somebody opens it.
create function private.space_folder_retire(p_team uuid) returns text
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not pg_catalog.pg_try_advisory_xact_lock(20270320, private.space_folder_slot(p_team)) then
    return 'busy';
  end if;
  update private.space_folder_streams s set opened_at = null, min_seq = s.seq,
    channel = private.space_folder_new_channel(), channel_epoch = s.channel_epoch + 1
   where s.team_id = p_team and s.opened_at is not null and s.mounts = 0;
  if not found then return 'kept'; end if;
  delete from private.space_folder_entries e where e.team_id = p_team;
  delete from private.space_folder_ops o where o.team_id = p_team;
  delete from private.space_folder_uploads u where u.team_id = p_team;
  return 'retired';
end;
$$;

-- One request of a person, after the database was restored from a copy and before anybody asks it again
-- (supabase/migrations/ROLLBACK.md). Every computer then gets 410 with an epoch it does not know, puts
-- aside what it has and builds the folder anew. The channels get new names as well: who was told a name after
-- the copy was made is not written down any more, so a right lost later would not retire that name.
create function private.space_folder_new_epoch() returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_count integer;
begin
  -- In the order of the stamps, so that it closes no ring with one of them.
  perform 1 from private.space_folder_streams s order by s.team_id for update;
  update private.space_folder_streams s set epoch = pg_catalog.gen_random_uuid(),
    channel = private.space_folder_new_channel(), channel_epoch = s.channel_epoch + 1;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- What changed after p_since. One statement, so the bounds and the rows come from one snapshot:
-- between two statements a cleaning could remove a tombstone the reader then never hears of.
--   closed   the space is not opened
--   expired  410: the cursor is older than the oldest tombstone kept, newer than the stream, or of
--            another epoch (none named is another one too). It carries the epoch and no change at all:
--            the same epoch -> a new list, what is not in it was deleted; another one -> the files on
--            that disk may be nowhere else, so the computer deletes nothing.
--   ok       every change in (prev, seq]; `more` when there is a next page from `seq`
create function private.space_folder_changes(
  p_team uuid, p_epoch uuid, p_since bigint, p_limit integer default 1000
) returns jsonb
language sql volatile security definer set search_path = '' as $$
  with stream as (
    select s.epoch, s.seq, s.min_seq,
           s.epoch = p_epoch and p_since between s.min_seq and s.seq as reachable
      from private.space_folder_streams s where s.team_id = p_team and s.opened_at is not null
  ), page as (
    select e.seq, private.space_folder_item(e) as item,
           row_number() over (order by e.seq) as place
      from private.space_folder_entries e
     where e.team_id = p_team and e.seq > p_since and (select reachable from stream)
     order by e.seq limit least(greatest(p_limit, 1), 1000) + 1
  ), bounds as (
    select count(*) > least(greatest(p_limit, 1), 1000) as more,
           max(page.seq) filter (where page.place <= least(greatest(p_limit, 1), 1000)) as last_seq
      from page
  )
  select case
    when stream.seq is null then jsonb_build_object('kind', 'closed')
    when stream.reachable is not true then
      jsonb_build_object('kind', 'expired', 'epoch', stream.epoch, 'seq', stream.seq, 'minSeq', stream.min_seq)
    else jsonb_build_object('kind', 'ok', 'epoch', stream.epoch, 'prev', p_since,
      'seq', case when bounds.more then bounds.last_seq else stream.seq end,
      'more', bounds.more, 'complete', true,
      'items', coalesce((select jsonb_agg(page.item order by page.seq) from page
        where page.place <= least(greatest(p_limit, 1), 1000)), '[]'::jsonb)) end
    from bounds left join stream on true;
$$;

-- Tombstones older than p_before leave, p_limit of them at most, and the cursors that have not read them
-- get 410. A tombstone that a transaction is changing right now stays for the next time: that transaction
-- waits for the stream row at its commit, and waiting for it here would close a ring.
create function private.space_folder_purge(
  p_team uuid, p_before timestamptz default now() - interval '30 days', p_limit integer default 5000
) returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_deleted integer;
  v_seq bigint;
begin
  perform 1 from private.space_folder_streams s where s.team_id = p_team for update;
  with old as (
    select e.material_id from private.space_folder_entries e
     where e.team_id = p_team and e.state = 'gone' and e.seq is not null and e.changed_at < p_before
     order by e.changed_at limit p_limit for update skip locked
  ), erased as (
    delete from private.space_folder_entries e using old
     where e.team_id = p_team and e.material_id = old.material_id
    returning e.seq
  )
  select count(*), max(erased.seq) into v_deleted, v_seq from erased;
  if v_deleted > 0 then
    update private.space_folder_streams s set min_seq = greatest(s.min_seq, v_seq) where s.team_id = p_team;
  end if;
  return v_deleted;
end;
$$;

revoke all on function
  private.space_folder_cut(text, integer),
  private.space_folder_suffixed(text, text),
  private.space_folder_key(text),
  private.space_folder_new_channel(),
  private.space_folder_slot(uuid),
  private.space_folder_watched(uuid),
  private.space_folder_above(uuid, uuid, uuid),
  private.space_folder_own_state(uuid, uuid, text, uuid),
  private.space_folder_kind(text, text, text, uuid, text),
  private.space_folder_mark(uuid, boolean),
  private.space_folder_restate(uuid, uuid, uuid),
  private.space_folder_track(),
  private.space_folder_item(private.space_folder_entries),
  private.space_folder_seq_of_others(private.space_folder_entries, text),
  private.space_folder_number(uuid, bigint, text),
  private.space_folder_send(text, text, jsonb),
  private.space_folder_stamp(uuid),
  private.space_folder_commit_due(),
  private.space_folder_finish(uuid),
  private.space_folder_open(uuid),
  private.space_folder_retire(uuid),
  private.space_folder_new_epoch(),
  private.space_folder_changes(uuid, uuid, bigint, integer),
  private.space_folder_purge(uuid, timestamptz, integer)
from public, anon, authenticated, service_role;
