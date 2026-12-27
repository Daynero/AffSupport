-- What a person does in the folder with a name and a place: a new folder, a rename, a move.
--
-- Every request brings `op`, a key that the program made for this one intent and wrote down before the
-- first try. The answer may be lost, so the same request again gets the answer again and changes nothing.
--
-- The order of the locks is the one of the web: teams, the materials by id, the tree, and the stream row
-- last, inside private.space_folder_finish. Whatever is decided is decided after the first of them.

-- 1. Names -------------------------------------------------------------------------------------

-- A name given on a disk, as Soty keeps it: what the web would make of it, and at most 255 bytes. Null when
-- Soty cannot have such a name. It is judged before it is made shorter and after: `.`, three hundred
-- spaces and a letter are one more way to write `.`.
create function private.space_folder_new_name(p_name text) returns text
language sql immutable strict set search_path = '' as $$
  select case when given.name !~ '[[:cntrl:]/]' and not exists (
      select 1 from (values (given.name), (short.name)) as judged(name)
       where judged.name in ('', '.', '..') or private.is_housekeeping_name(judged.name))
    then short.name end
    from (select pg_catalog.btrim(normalize(p_name, NFC)) as name) given
    cross join lateral (select pg_catalog.btrim(private.space_folder_suffixed(given.name, '')) as name) short;
$$;

-- The two rules by which the web renames what belongs to a video, word for word: `transcriptNameFor` and
-- `renamedCatalogName` in apps/web/src/team/materials/tail.ts. tests/space-folder-db compares them.
create function private.space_folder_transcript_name(p_video text) returns text
language sql immutable strict set search_path = '' as $$
  select pg_catalog.regexp_replace(p_video, '\.[^.]+$', '') || '.txt';
$$;

-- The old name of the video inside the name of its catalog becomes the new one; the rest is the template of
-- the space and stays. The old name itself when there is nothing to replace, or no room for the new one.
create function private.space_folder_catalog_name(p_catalog text, p_before text, p_after text) returns text
language sql immutable strict set search_path = '' as $$
  select case when place.first = 0 or pg_catalog.char_length(renamed.name) > 1024 then p_catalog else renamed.name end
    from (select coalesce(nullif(pg_catalog.regexp_replace(p_before, '\.[^.]+$', ''), ''), p_before) as before,
                 coalesce(nullif(pg_catalog.regexp_replace(p_after, '\.[^.]+$', ''), ''), p_after) as after) stem
    cross join lateral (select pg_catalog.strpos(p_catalog, stem.before) as first) place
    cross join lateral (select pg_catalog.left(p_catalog, greatest(place.first - 1, 0)) || stem.after
      || pg_catalog.substr(p_catalog, place.first + pg_catalog.char_length(stem.before)) as name) renamed;
$$;

-- 2. A place -----------------------------------------------------------------------------------

-- At most 64 levels under the root of the space, or the path does not fit on a disk. p_folder is what
-- moves, with everything below it, the trash included: it may come back. Null for a file or something new.
create function private.space_folder_fits(p_team uuid, p_parent uuid, p_folder uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  with recursive above as (
    select m.parent_folder_id, 0 as depth from public.team_materials m
     where m.id = p_parent and m.team_id = p_team and m.connection_id is null
    union all
    select m.parent_folder_id, above.depth + 1 from above
      join public.team_materials m on m.id = nullif(above.parent_folder_id, '')::uuid
     where m.team_id = p_team and m.connection_id is null and above.depth <= 64
  ), below as (
    select p_folder as id, 1 as height
    union all
    select child.id, below.height + 1 from below
      join public.team_materials child on child.parent_folder_id = below.id::text
     where child.team_id = p_team and child.connection_id is null and below.height <= 64
  )
  select (select max(above.depth) from above) + (select max(below.height) from below) <= 64;
$$;

-- 3. The two halves of a request ---------------------------------------------------------------

-- One row by its number, also when nothing is left of it.
create function private.space_folder_item_now(p_team uuid, p_material uuid) returns jsonb
language sql volatile security definer set search_path = '' as $$
  select coalesce(
    (select private.space_folder_item(e) from private.space_folder_entries e
      where e.team_id = p_team and e.material_id = p_material),
    jsonb_build_object('id', p_material, 'state', 'gone'));
$$;

-- What a computer hears after a change: the rows with the numbers prev+1 ... seq, as they are now, and
-- `item`, the row it asked about; `conflict` is the copy that was put beside it. `complete`: these are all
-- of them, so a cursor that has reached `prev` may go to `seq`. A repeat that comes after somebody else's
-- change of the same rows is not complete: their numbers are newer, and /changes brings them. Without
-- numbers nothing was changed.
create function private.space_folder_answer(
  p_team uuid, p_material uuid, p_from bigint, p_to bigint, p_conflict uuid default null
) returns jsonb
language sql volatile security definer set search_path = '' as $$
  select jsonb_build_object('kind', 'ok', 'epoch', s.epoch,
      'prev', coalesce(p_from, s.seq), 'seq', coalesce(p_to, s.seq),
      'complete', told.count = coalesce(p_to - p_from, 0), 'items', told.items,
      'item', private.space_folder_item_now(p_team, p_material))
      || case when p_conflict is null then '{}'::jsonb
         else jsonb_build_object('conflict', private.space_folder_item_now(p_team, p_conflict)) end
    from private.space_folder_streams s
    cross join lateral (
      select count(*) as count, coalesce(jsonb_agg(private.space_folder_item(e) order by e.seq), '[]'::jsonb) as items
        from private.space_folder_entries e
       where e.team_id = p_team and e.seq > p_from and e.seq <= p_to) told
   where s.team_id = p_team;
$$;

create function private.space_folder_refused(p_reason text) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object('kind', 'refused', 'reason', p_reason);
$$;

-- The first half: the pass, the lock of the space, and whether this was already done. `answer` is the whole
-- answer when there is one. The pass and the right are judged again under the lock, and only there is it
-- certain that the same request is not running at this moment on another connection. The second request of an
-- upload has the fingerprint of the first one instead of a request.
create function private.space_folder_begin(
  p_token_hash text, p_host_hash text, p_op text, p_request jsonb, p_fingerprint text default null,
  out answer jsonb, out mount private.space_folder_mounts, out fingerprint text
)
language plpgsql volatile security definer set search_path = '' as $$
declare
  entered record;
  o private.space_folder_ops%rowtype;
begin
  select * into entered from private.space_folder_enter(p_token_hash, p_host_hash);
  if entered.refusal is null then
    mount := entered.mount;
    perform 1 from public.teams t where t.id = mount.team_id for no key update;
    select * into entered from private.space_folder_enter(p_token_hash, p_host_hash);
  end if;
  answer := entered.refusal;
  if answer is not null then return; end if;
  mount := entered.mount;
  if not exists (
    select 1 from private.space_folder_streams s where s.team_id = mount.team_id and s.opened_at is not null) then
    answer := private.space_folder_closed_meanwhile(mount.id);
    return;
  end if;

  -- jsonb has one order of the fields, so the order in the request means nothing.
  fingerprint := coalesce(p_fingerprint,
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_request::text, 'UTF8')), 'hex'));
  select * into o from private.space_folder_ops x
   where x.team_id = mount.team_id and x.device = mount.device and x.op = p_op;
  if found then
    answer := case when o.request_hash = fingerprint
      then private.space_folder_answer(o.team_id, o.material_id, o.from_seq, o.to_seq, o.conflict_id)
        || jsonb_build_object('repeat', true)
      else private.space_folder_refused('OP_REUSED') end;
    return;
  end if;
  -- `by` of the signal, and whose change this is for private.space_folder_seq_of_others.
  perform pg_catalog.set_config('soty.space_folder_by', mount.device, true);
end;
$$;

-- The second half: the numbers, and the memory of the request. What changed nothing is not remembered: the
-- same wish may have a meaning tomorrow, when the name is free. The last statement of a request.
create function private.space_folder_end(
  m private.space_folder_mounts, p_op text, p_fingerprint text, p_material uuid, p_conflict uuid default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_from bigint;
  v_to bigint;
begin
  select done.from_seq, done.to_seq into v_from, v_to from private.space_folder_finish(m.team_id) done;
  if v_from is not null then
    insert into private.space_folder_ops (
      team_id, device, op, request_hash, material_id, conflict_id, from_seq, to_seq)
    values (m.team_id, m.device, p_op, p_fingerprint, p_material, p_conflict, v_from, v_to);
  end if;
  return private.space_folder_answer(m.team_id, p_material, v_from, v_to, p_conflict);
end;
$$;

-- 4. What the edge function calls --------------------------------------------------------------

-- A new folder. A folder that is already there under this name is the answer itself, `existing`: two
-- computers that got the same tree of folders must not make two of each.
create function public.service_space_folder_create(
  p_token_hash text, p_host_hash text, p_op text, p_parent uuid, p_name text
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  started record;
  m private.space_folder_mounts%rowtype;
  v_name text := private.space_folder_new_name(p_name);
  v_id uuid;
begin
  select * into started from private.space_folder_begin(p_token_hash, p_host_hash, p_op,
    jsonb_build_object('do', 'create', 'parent', p_parent, 'name', normalize(p_name, NFC)));
  if started.answer is not null then return started.answer; end if;
  m := started.mount;

  if v_name is null then return private.space_folder_refused('BAD_NAME'); end if;
  perform 1 from public.team_materials x where x.id = p_parent and x.team_id = m.team_id for share;
  if p_parent is null or private.space_live_folder(m.team_id, p_parent) is null then
    return private.space_folder_refused('PARENT_GONE');
  end if;
  select e.material_id into v_id from private.space_folder_entries e
   where e.team_id = m.team_id and e.parent_id = p_parent and e.kind = 'folder' and e.state = 'active'
     and private.space_folder_key(v_name) in (e.alias_key, e.name_key)
   order by e.alias_key is distinct from private.space_folder_key(v_name), e.born_at, e.material_id limit 1;
  if found then
    return private.space_folder_answer(m.team_id, v_id, null, null) || jsonb_build_object('existing', true);
  end if;
  if not private.space_folder_fits(m.team_id, p_parent, null) then
    return private.space_folder_refused('TOO_DEEP');
  end if;

  insert into public.team_materials (team_id, parent_folder_id, name, kind, placement_state)
  values (m.team_id, p_parent::text, v_name, 'folder', 'ready') returning id into v_id;
  perform private.space_content_changed(m.team_id, p_parent, false);
  return private.space_folder_end(m, p_op, started.fingerprint, v_id);
end;
$$;

-- Another name, another place, or both; null leaves it as it is. The program takes both from `item` in the
-- answer and not from what it asked for:
--   * the name shown in the folder is not always the name in Soty: `a 2.txt` may be the second `a.txt`. To
--     ask for the name shown changes nothing, and to ask for the name in Soty asks for it to be shown;
--   * a video takes its transcript and its catalogs along, and they get their new names as in the web;
--   * a catalog stays where its video is;
--   * a row in the trash changes neither.
-- p_base_meta_v is the version of the row the person saw. When it is another one by now, VERSION_CHANGED
-- brings the row as it is; but only if there is something left to change.
create function public.service_space_folder_update(
  p_token_hash text, p_host_hash text, p_op text, p_id uuid,
  p_name text default null, p_parent uuid default null, p_base_meta_v bigint default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  started record;
  m private.space_folder_mounts%rowtype;
  e private.space_folder_entries%rowtype;
  item public.team_materials%rowtype;
  v_name text;
  v_parent uuid;
  v_plain boolean := false;
begin
  select * into started from private.space_folder_begin(p_token_hash, p_host_hash, p_op,
    jsonb_build_object('do', 'update', 'id', p_id, 'name', normalize(p_name, NFC), 'parent', p_parent,
      'base', p_base_meta_v));
  if started.answer is not null then return started.answer; end if;
  m := started.mount;

  perform 1 from public.team_materials x
   where x.team_id = m.team_id and (x.id in (p_id, p_parent) or x.companion_of = p_id)
   order by x.id for no key update;
  select * into e from private.space_folder_entries x
   where x.team_id = m.team_id and x.material_id = p_id for update;
  if not found or e.state = 'gone' then return private.space_folder_refused('GONE'); end if;
  select * into item from public.team_materials x where x.id = p_id;
  if item.lifecycle <> 'active' then return private.space_folder_answer(m.team_id, p_id, null, null); end if;

  v_name := e.name;
  if p_name is not null then
    v_name := private.space_folder_new_name(p_name);
    if v_name is null then return private.space_folder_refused('BAD_NAME'); end if;
    if v_name = e.alias then
      v_name := e.name;
    elsif v_name = private.space_folder_suffixed(e.name, '') then
      v_name := e.name;
      v_plain := not exists (
        select 1 from private.space_folder_entries taken
         where taken.team_id = m.team_id and taken.parent_id = e.parent_id
           and taken.alias_key = e.name_key and taken.state = 'active');
    end if;
  end if;
  v_parent := coalesce(p_parent, e.parent_id);
  if e.kind = 'catalog' and exists (
    select 1 from public.team_materials video
     where video.id = item.companion_of and video.team_id = m.team_id and video.lifecycle = 'active'
       and video.parent_folder_id is distinct from v_parent::text) then
    v_parent := e.parent_id;
  end if;

  if (v_name, v_parent) is not distinct from (e.name, e.parent_id) and not v_plain then
    return private.space_folder_answer(m.team_id, p_id, null, null);
  end if;
  if p_base_meta_v <> e.meta_v then
    return private.space_folder_refused('VERSION_CHANGED')
      || jsonb_build_object('item', private.space_folder_item(e));
  end if;

  if v_parent <> e.parent_id then
    if private.space_folder_above(m.team_id, v_parent, p_id) then
      return private.space_folder_refused('CYCLE');
    end if;
    if private.space_live_folder(m.team_id, v_parent) is null then
      return private.space_folder_refused('PARENT_GONE');
    end if;
    if not private.space_folder_fits(m.team_id, v_parent, case when e.kind = 'folder' then p_id end) then
      return private.space_folder_refused('TOO_DEEP');
    end if;
  end if;

  if (v_name, v_parent) is distinct from (e.name, e.parent_id) then
    -- The same rows as in the web: the newest transcript, and every catalog that has a record.
    with tail as (
      select x.id,
             case when v_parent = e.parent_id then x.parent_folder_id else v_parent::text end as parent,
             case when v_name = e.name then x.name
               when x.companion_kind = 'transcript' then private.space_folder_transcript_name(v_name)
               else pg_catalog.btrim(private.space_folder_catalog_name(x.name, e.name, v_name)) end as name
        from public.team_materials x
       where item.category = 'video' and x.team_id = m.team_id and x.companion_of = p_id and x.lifecycle = 'active'
         and (x.companion_kind = 'product_catalog' and exists (
             select 1 from public.team_product_catalogs c where c.material_id = x.id)
           or x.id = (
             select newest.id from public.team_materials newest
              where newest.team_id = m.team_id and newest.companion_of = p_id
                and newest.companion_kind = 'transcript' and newest.lifecycle = 'active'
              order by newest.created_at desc, newest.id limit 1))
      union all
      select p_id, v_parent::text, v_name
    )
    update public.team_materials x set name = tail.name, parent_folder_id = tail.parent,
      placement_state = case when tail.parent is distinct from x.parent_folder_id then 'ready' else x.placement_state end
      from tail
     where x.id = tail.id and (x.name, x.parent_folder_id) is distinct from (tail.name, tail.parent);
    -- No folder named: a move is seen in two of them.
    perform private.space_content_changed(m.team_id, case when v_parent = e.parent_id then v_parent end, false);
  else
    update private.space_folder_entries x set
      seq = null, was_seq = coalesce(x.was_seq, x.seq), meta_v = x.meta_v + 1,
      freed_parent_id = x.parent_id, freed_key = x.alias_key, alias = null, alias_key = null
     where x.team_id = m.team_id and x.material_id = p_id;
    perform private.space_folder_mark(m.team_id);
  end if;
  return private.space_folder_end(m, p_op, started.fingerprint, p_id);
end;
$$;

revoke all on function
  private.space_folder_new_name(text),
  private.space_folder_transcript_name(text),
  private.space_folder_catalog_name(text, text, text),
  private.space_folder_fits(uuid, uuid, uuid),
  private.space_folder_item_now(uuid, uuid),
  private.space_folder_answer(uuid, uuid, bigint, bigint, uuid),
  private.space_folder_refused(text),
  private.space_folder_begin(text, text, text, jsonb, text),
  private.space_folder_end(private.space_folder_mounts, text, text, uuid, uuid),
  public.service_space_folder_create(text, text, text, uuid, text),
  public.service_space_folder_update(text, text, text, uuid, text, uuid, bigint)
from public, anon, authenticated, service_role;
grant execute on function
  public.service_space_folder_create(text, text, text, uuid, text),
  public.service_space_folder_update(text, text, text, uuid, text, uuid, bigint)
to service_role;
