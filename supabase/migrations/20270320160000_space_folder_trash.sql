-- What a person throws away in the folder, and how it comes back.
--
-- The folder never erases anything: it puts into the trash of Soty, by the function the web calls, and a file
-- is erased in Soty only. What is decided here and not on the computer:
--   * a live catalog, the files it stands on and the folders above them stay (IN_USE);
--   * a person without the right to delete may take back only their own upload of the last hour (NO_DELETE);
--   * what somebody else changed after the list this person saw stays (CHANGED_SINCE);
--   * many files at once need the number the person has agreed to (CONFIRM_MANY).
-- All of it is judged under the lock of the space and of every row that would go, in the transaction that
-- puts them into the trash. The order of the locks is the one of 20270320130000: teams, the materials by id,
-- and the stream row last.

set local lock_timeout = '600ms';

-- 1. What is remembered ------------------------------------------------------------------------

-- One row for every row of the trash that a gesture made: the files and whole folders on top. What went with
-- them says so itself (folder_trash_root). `trashed_at` is the one of the material: when it has another one
-- today, or none, somebody brought the row back since, and it is not this gesture any more that keeps it there.
create table private.space_folder_trashed (
  team_id uuid not null,
  device text not null,
  -- The number that the computer gave to one gesture of the person. The system hands over 200 chosen files
  -- one after another, so the requests of a gesture add to it. It is for the way back and for the history; how many
  -- files may go without a question does not depend on it.
  gesture text not null,
  material_id uuid not null,
  user_id uuid not null,
  op text not null,
  -- How many files the person sees go with this row; their transcripts are counted when they were chosen too.
  files integer not null check (files >= 0),
  -- The newest number the person had seen, the smallest one in the request.
  seen bigint not null,
  -- The person was asked about the number of files and agreed: these are not counted any more.
  confirmed boolean not null default false,
  -- The one record of the gesture in the history of the space.
  event_id uuid,
  trashed_at timestamptz not null,
  primary key (team_id, device, gesture, material_id)
);
create index space_folder_trashed_material_idx on private.space_folder_trashed (team_id, material_id);
create index space_folder_trashed_age_idx on private.space_folder_trashed (team_id, trashed_at);
alter table private.space_folder_trashed enable row level security;
alter table private.space_folder_trashed force row level security;
revoke all on table private.space_folder_trashed from public, anon, authenticated, service_role;

-- A request about many rows may do one part and refuse another, and a repeat must hear the same. One place in the
-- three lists is one refusal: which row, why, and what stood in the way (a row, a catalog, or nothing to name).
alter table private.space_folder_ops
  add column refused_ids uuid[],
  add column refused_codes text[],
  add column refused_causes uuid[];

-- 2. What stands on a file ---------------------------------------------------------------------

-- Launches and tasks of the space that name these files. The files of a launch are only inside its JSON, and
-- no index knows them there, so without a file to ask about nothing is read. p_open: only what somebody still
-- works on, as it is now; otherwise also what is over, and every earlier version of it.
create function private.space_folder_used_in(p_team uuid, p_ids uuid[], p_open boolean)
returns table (material_id uuid, kind text, id uuid, name text)
language sql stable security definer set search_path = '' as $$
  with asked as materialized (
    select distinct file.id from unnest(p_ids) as file(id)
  ), launch as materialized (
    select l.id, l.draft_config, l.active_revision_id from public.team_launches l
     where l.team_id = p_team and exists (select 1 from asked)
       and (not p_open or l.archived_at is null and l.work_status <> 'done')
  ), named as (
    select 'launch' as kind, launch.id, file.id as material_id
      from launch cross join lateral unnest(private.uuids_in(launch.draft_config)) as file(id)
    union
    select 'launch', launch.id, file.id
      from launch
      join public.team_launch_revisions r on r.launch_id = launch.id and r.team_id = p_team
       and (not p_open or r.id = launch.active_revision_id)
      cross join lateral unnest(
        private.uuids_in(r.config) || private.uuids_in(r.sources) || private.uuids_in(r.result_overrides)) as file(id)
    union
    select 'launch', kept.launch_id, file.id
      from private.launch_draft_snapshots kept
      cross join lateral unnest(private.uuids_in(kept.config)) as file(id)
     where not p_open and kept.team_id = p_team and exists (select 1 from asked)
    union
    select 'launch', null, made.material_id
      from (select image.team_id, image.material_id from private.launch_creative_images image
            union all
            select segment.team_id, segment.material_id from private.launch_catalog_video_segments segment) made
     where not p_open and made.team_id = p_team and made.material_id = any(p_ids)
    union
    select 'task', task.id, attached.material_id
      from public.team_task_attachments attached
      join public.team_tasks task on task.id = attached.task_id and task.team_id = attached.team_id
     where attached.team_id = p_team and attached.material_id = any(p_ids)
       and (not p_open or task.status <> 'done')
  )
  -- A launch has no name of its own; the web shows its offer.
  select named.material_id, named.kind, named.id,
         case named.kind
           when 'task' then (select task.title from public.team_tasks task where task.id = named.id)
           else (
             select coalesce(r.sources ->> 'offer', offer.name, '')
               from public.team_launches l
               left join public.team_launch_revisions r on r.id = l.active_revision_id
               left join public.team_launch_offers offer
                 on offer.team_id = l.team_id and offer.id::text = l.draft_config ->> 'offerId'
              where l.id = named.id) end
    from named join asked on asked.id = named.material_id;
$$;

-- 3. A person without the right to delete ------------------------------------------------------

-- Which of these rows are this person's own upload of the last hour, and until when they may throw them away. The
-- clock and the author are those of the server:
--   * the hour begins when the row appeared, so a new version, another name, a move and a return from the trash
--     do not begin it again. A file that was there already when a computer brought it is not new;
--   * the author is who made the row, by the request of a folder or by the upload in the web. Nobody is written
--     down as the author of a folder or a copy made in the web, so those are nobody's here;
--   * the last version of the content is the person's too;
--   * nothing stands on it: no catalog, no launch and no task, open or over.
-- What cannot be told is not theirs.
create function private.space_folder_own_until(p_team uuid, p_user uuid, p_ids uuid[])
returns table (material_id uuid, until timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_ids uuid[];
  v_used uuid[];
begin
  with young as (
    select x.id, x.kind, x.created_at, o.content_id as content_v
      from public.team_materials x
      left join public.space_objects o on o.id = x.space_object_id and o.team_id = x.team_id
     where x.team_id = p_team and x.id = any(p_ids) and x.connection_id is null and x.lifecycle = 'active'
       and x.parent_folder_id is not null and x.companion_kind is distinct from 'product_catalog'
       and x.created_at + interval '1 hour' > pg_catalog.clock_timestamp()
  ), born as (
    -- A request of a folder is remembered in the same transaction that made the row.
    select young.id, w.content_v
      from young
      join private.space_folder_ops made on made.team_id = p_team and made.created_at = young.created_at
       and young.id in (made.material_id, made.conflict_id)
      left join private.space_folder_uploads w on w.team_id = p_team and w.device = made.device and w.op = made.op
     where exists (
       select 1 from private.space_folder_mounts computer
        where computer.team_id = p_team and computer.device = made.device and computer.user_id = p_user)
    union all
    select young.id, o.content_id
      from young
      join public.space_uploads u on u.result_material_id = young.id and u.updated_at = young.created_at
       and u.state = 'committed' and u.ingress <> 'folder' and u.actor_id = p_user
      join public.space_objects o on o.id = u.object_id
  )
  select coalesce(array_agg(young.id), '{}') into v_ids
    from young
    join lateral (select born.content_v from born where born.id = young.id limit 1) first on true
    left join lateral (
      select version.user_id, version.content_v from (
        select u.actor_id as user_id, o.content_id as content_v, u.updated_at as at
          from public.space_uploads u join public.space_objects o on o.id = u.object_id
         where u.result_material_id = young.id and u.state = 'committed' and u.ingress <> 'folder'
           and u.updated_at > young.created_at
        union all
        select computer.user_id, w.content_v, w.done_at
          from private.space_folder_uploads w
          join private.space_folder_mounts computer on computer.team_id = w.team_id and computer.device = w.device
         where w.team_id = p_team and w.material_id = young.id and w.replaced_v is not null and w.done_at is not null
      ) version order by version.at desc limit 1) last on true
   where young.kind = 'folder'
      or coalesce(last.user_id, p_user) = p_user and coalesce(last.content_v, first.content_v) = young.content_v;
  if cardinality(v_ids) = 0 then return; end if;

  v_used := array(
    select hold.material_id from private.space_catalog_holds(p_team, v_ids) hold
    union
    select file.id from unnest(v_ids) as file(id) where private.space_material_in_live_catalog(p_team, file.id)
    union
    -- Nothing can name a row that is being made this very moment, and the launches are long to read.
    select used.material_id from private.space_folder_used_in(p_team, array(
      select x.id from public.team_materials x where x.id = any(v_ids) and x.created_at < now()), false) used);
  return query
    select x.id, x.created_at + interval '1 hour' from public.team_materials x
     where x.id = any(v_ids) and x.id <> all(v_used);
end;
$$;

-- An answer to this person, with `mayTrashUntil` on the rows they may throw away without the right to delete, in
-- milliseconds. It is a word for the menu of the folder; the last one is said when they do it. Who has the right
-- hears `mayDelete` and needs nothing on a row. A signal goes to everybody and never brings it.
create function private.space_folder_hints(p_team uuid, p_user uuid, p_answer jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_until jsonb;
begin
  if p_user is null or private.space_folder_permits(p_team, p_user, array['delete']) then return p_answer; end if;
  select jsonb_object_agg(own.material_id, jsonb_build_object(
      'mayTrashUntil', pg_catalog.floor(extract(epoch from own.until) * 1000)::bigint)) into v_until
    from private.space_folder_own_until(p_team, p_user, array(
      select (told.item ->> 'id')::uuid from (
        select value as item from jsonb_array_elements(coalesce(p_answer -> 'items', '[]'::jsonb))
        union all select p_answer -> 'item'
        union all select p_answer -> 'conflict') told
       where told.item ->> 'state' = 'active' and told.item ->> 'kind' in ('file', 'folder'))) own;
  if v_until is null then return p_answer; end if;
  return p_answer
    || case when p_answer ? 'items' then jsonb_build_object('items', (
         select coalesce(jsonb_agg(told.value || coalesce(v_until -> (told.value ->> 'id'), '{}'::jsonb)
             order by told.ordinality), '[]'::jsonb)
           from jsonb_array_elements(p_answer -> 'items') with ordinality told)) else '{}'::jsonb end
    || case when p_answer ? 'item' then jsonb_build_object('item',
         (p_answer -> 'item') || coalesce(v_until -> (p_answer -> 'item' ->> 'id'), '{}'::jsonb)) else '{}'::jsonb end
    || case when p_answer ? 'conflict' then jsonb_build_object('conflict',
         (p_answer -> 'conflict') || coalesce(v_until -> (p_answer -> 'conflict' ->> 'id'), '{}'::jsonb))
       else '{}'::jsonb end;
end;
$$;

-- As in 20270320130000, and with the hints for the person whose request this is.
create or replace function private.space_folder_answer(
  p_team uuid, p_material uuid, p_from bigint, p_to bigint, p_conflict uuid default null
) returns jsonb
language sql volatile security definer set search_path = '' as $$
  select private.space_folder_hints(p_team,
      nullif(pg_catalog.current_setting('soty.space_folder_person', true), '')::uuid,
      jsonb_build_object('kind', 'ok', 'epoch', s.epoch,
      'prev', coalesce(p_from, s.seq), 'seq', coalesce(p_to, s.seq),
      'complete', told.count = coalesce(p_to - p_from, 0), 'items', told.items,
      'item', private.space_folder_item_now(p_team, p_material))
      || case when p_conflict is null then '{}'::jsonb
         else jsonb_build_object('conflict', private.space_folder_item_now(p_team, p_conflict)) end)
    from private.space_folder_streams s
    cross join lateral (
      select count(*) as count, coalesce(jsonb_agg(private.space_folder_item(e) order by e.seq), '[]'::jsonb) as items
        from private.space_folder_entries e
       where e.team_id = p_team and e.seq > p_from and e.seq <= p_to) told
   where s.team_id = p_team;
$$;

-- 4. The files a catalog uses, on its own row --------------------------------------------------

-- What private.space_catalog_holds says of a file, asked from the side of the catalog.
create function private.space_folder_catalog_uses(p_team uuid, p_catalog uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(file.id order by file.id), '[]'::jsonb)
    from public.team_materials file
   where file.team_id = p_team and file.id in (
     select c.video_material_id from public.team_product_catalogs c
      where c.team_id = p_team and c.material_id = p_catalog
     union
     select x.companion_of from public.team_materials x where x.team_id = p_team and x.id = p_catalog
     union
     select link.source_material_id from private.catalog_video_r2_uses link
      where link.team_id = p_team and link.catalog_material_id = p_catalog
     union
     select copy.source_material_id from private.catalog_video_r2_uses link
       join private.catalog_video_r2_copies copy on copy.id = link.copy_id and copy.team_id = p_team
      where link.catalog_material_id = p_catalog);
$$;

-- As in 20270320100000, and `uses` on a catalog: the folder warns before the person throws such a file away.
create or replace function private.space_folder_item(e private.space_folder_entries) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when e.state = 'gone' then
    jsonb_build_object('id', e.material_id, 'state', 'gone', 'seq', e.seq)
  else
    jsonb_build_object('id', e.material_id, 'parentId', e.parent_id, 'kind', e.kind,
      'name', e.alias, 'title', e.name, 'state', e.state,
      'contentV', e.content_v, 'metaV', e.meta_v, 'seq', e.seq,
      'size', (select m.size_bytes from public.team_materials m where m.id = e.material_id),
      'modifiedAt', (select m.modified_at from public.team_materials m where m.id = e.material_id))
    || case when e.kind = 'catalog'
         then jsonb_build_object('uses', private.space_folder_catalog_uses(e.team_id, e.material_id))
         else '{}'::jsonb end
  end;
$$;

-- A link of a catalog changed: its row gets a new number, and nothing else of it is new. The argument is the
-- column with the catalog.
create function private.space_folder_catalog_linked() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_row jsonb;
  v_team uuid;
begin
  if tg_op = 'DELETE' then
    v_row := to_jsonb(old);
  else
    v_row := to_jsonb(new);
    -- The same link, confirmed once more.
    if tg_op = 'UPDATE' and to_jsonb(old) - 'confirmed_at' = v_row - 'confirmed_at' then return null; end if;
  end if;
  v_team := (v_row ->> 'team_id')::uuid;
  if not private.space_folder_watched(v_team) then return null; end if;
  update private.space_folder_entries e set seq = null, was_seq = coalesce(e.was_seq, e.seq)
   where e.team_id = v_team and e.material_id = (v_row ->> tg_argv[0])::uuid
     and e.state <> 'gone' and e.seq is not null;
  if found then perform private.space_folder_mark(v_team); end if;
  return null;
end;
$$;
create trigger space_folder_catalog_video
  after insert or delete or update of video_material_id on public.team_product_catalogs
  for each row execute function private.space_folder_catalog_linked('material_id');
create trigger space_folder_catalog_use
  after insert or delete or update of source_material_id, copy_id on private.catalog_video_r2_uses
  for each row execute function private.space_folder_catalog_linked('catalog_material_id');

-- 5. What a request may throw away -------------------------------------------------------------

-- The live rows with these ids and everything live below them, each under every named row it lies in (`top`).
-- `video` is set for a transcript that lies elsewhere and follows its video: it is not named, but it goes too.
create function private.space_folder_below(p_team uuid, p_ids uuid[])
returns table (top uuid, id uuid, video uuid)
language sql volatile security definer set search_path = '' as $$
  with recursive below as (
    select x.id as top, x.id from public.team_materials x
     where x.team_id = p_team and x.id = any(p_ids) and x.connection_id is null and x.lifecycle = 'active'
    union
    select below.top, child.id from below
      join public.team_materials child on child.parent_folder_id = below.id::text
     where child.team_id = p_team and child.connection_id is null and child.lifecycle = 'active'
  )
  select below.top, below.id, null::uuid from below
  union all
  select below.top, follower.id, below.id from below
    join public.team_materials follower on follower.companion_of = below.id
   where follower.team_id = p_team and follower.connection_id is null and follower.lifecycle = 'active'
     and not exists (select 1 from below beside where beside.top = below.top and beside.id = follower.id);
$$;

-- The request, judged. Everything it is about is locked first, and what stands on a file is asked after that.
--   busy            a published copy of one of the files is being linked at this moment; ask again
--   heads, files    the rows to put into the trash, the largest whole folders, and how many files go with each
--   went            every row that goes, the heads and what follows them too
--   refused_*       as in private.space_folder_ops
--   seen            the smallest `seen` of what goes
--
-- What was named under a folder that was named too is judged with it, and one refused row refuses all of that. So
-- it makes no difference whether a program names the folder alone or everything in it as well. A catalog is
-- the exception: it keeps only itself, its files and the folders above them, and the rest goes.
create function private.space_folder_judge(
  m private.space_folder_mounts, p_epoch uuid, p_items jsonb, p_right boolean,
  out busy boolean, out heads uuid[], out files integer[], out went uuid[],
  out refused_ids uuid[], out refused_codes text[], out refused_causes uuid[], out seen bigint
)
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_ids uuid[] := array(select (value ->> 'id')::uuid from jsonb_array_elements(p_items));
  v_tree uuid[] := '{}';
  v_found uuid[];
  v_copies uuid[];
  v_free integer;
  v_own uuid[] := '{}';
  v_root uuid := (select t.storage_root_material_id from public.teams t where t.id = m.team_id);
begin
  busy := false;
  -- A row may come while the others are waited for, so look again until there is nothing new.
  loop
    v_found := array(
      select distinct below.id from private.space_folder_below(m.team_id, v_ids) below order by below.id);
    exit when v_found = v_tree;
    v_tree := v_found;
    -- Not a lighter lock: a new catalog names its video by a foreign key, and this one stops it. It then finds the
    -- video in the trash; or it was first, and is seen below.
    perform 1 from public.team_materials x where x.id = any(v_tree) order by x.id for update;
  end loop;
  -- A published copy is linked to a file without a foreign key, but never without the row of the copy. To wait for
  -- one here would close a ring with a writer that has it and wants the space.
  v_copies := array(
    select copy.id from private.catalog_video_r2_copies copy
     where copy.team_id = m.team_id and (copy.source_material_id = any(v_tree) or copy.source_version in (
       select o.content_id from public.team_materials x
         join public.space_objects o on o.id = x.space_object_id and o.team_id = x.team_id
        where x.id = any(v_tree))));
  select count(*) into v_free from (
    select 1 from private.catalog_video_r2_copies copy where copy.id = any(v_copies) for update skip locked) free;
  if v_free < cardinality(v_copies) then
    busy := true;
    return;
  end if;

  if not p_right then
    v_own := array(select own.material_id from private.space_folder_own_until(m.team_id, m.user_id, v_tree) own);
  end if;

  with recursive named as (
    select (item.value ->> 'id')::uuid as id, (item.value ->> 'seen')::bigint as seen,
           item.value ->> 'baseContentV' as base, item.ordinality as place
      from jsonb_array_elements(p_items) with ordinality item
  ), reached as materialized (
    select below.top, below.id, below.video from private.space_folder_below(m.team_id, v_ids) below
  ), inside as materialized (
    select reached.top, reached.id from reached where reached.video is null
  ), tops as materialized (
    select named.id from named
     where exists (select 1 from inside where inside.top = named.id)
       and not exists (select 1 from inside where inside.id = named.id and inside.top <> named.id)
  ), chains as materialized (
    -- Every named row that is still there, and the highest named one it lies in.
    select named.id, named.seen, named.base, named.place, inside.top
      from named join inside on inside.id = named.id join tops on tops.id = inside.top
  ), tree as materialized (
    select reached.top, reached.id, reached.video, x.parent_folder_id, x.companion_of, x.companion_kind, e.kind,
           x.kind = 'folder' as folder
      from reached
      join tops on tops.id = reached.top
      join public.team_materials x on x.id = reached.id
      left join private.space_folder_entries e on e.team_id = m.team_id and e.material_id = reached.id
  ), strangers as (
    select distinct on (tree.top) tree.top, tree.id from tree
     where tree.id = v_root or not p_right and tree.id <> all(v_own)
     order by tree.top, tree.id <> tree.top, tree.id
  ), changed as (
    -- Of another epoch, or a number that does not exist yet: this list was not of this space.
    select chains.top from chains
      join private.space_folder_streams s on s.team_id = m.team_id
     where s.epoch is distinct from p_epoch or chains.seen is null or chains.seen > s.seq
    union
    select chains.top from chains
      join inside on inside.top = chains.id
      join private.space_folder_entries e on e.team_id = m.team_id and e.material_id = inside.id
     where private.space_folder_seq_of_others(e, m.device) > chains.seen
    union
    -- The number says what the program was told, and the content says what the person had. They part when the
    -- answer to an upload was lost and somebody else saved the file after it.
    select chains.top from chains
      join private.space_folder_entries e on e.team_id = m.team_id and e.material_id = chains.id
     where e.kind = 'file' and chains.base <> e.content_v
       and not private.space_folder_own_line(m.team_id, m.device, chains.id, e.content_v, chains.base, 'infinity')
  ), no as materialized (
    select strangers.top, 'NO_DELETE' as code, strangers.id as cause from strangers
    union all
    select changed.top, 'CHANGED_SINCE', null from changed
     where not exists (select 1 from strangers where strangers.top = changed.top)
  ), stands as (
    select tree.id, tree.id as catalog_id from tree where tree.companion_kind = 'product_catalog'
    union
    select hold.material_id, hold.catalog_id from private.space_catalog_holds(m.team_id, v_tree) hold
    union
    select tree.id, swap.catalog_material_id from tree
      join private.catalog_video_replacements swap on swap.team_id = m.team_id and swap.state <> 'confirmed'
       and tree.id in (swap.catalog_material_id, swap.source_material_id, swap.old_video_material_id)
    union
    -- One that is only being made has no name yet.
    select tree.id, null from tree
     where tree.kind = 'file' and private.space_material_in_live_catalog(m.team_id, tree.id)
  ), held as materialized (
    select coalesce(tree.video, tree.id) as id, stands.catalog_id from stands
      join tree on tree.id = stands.id
     where not exists (select 1 from no where no.top = tree.top)
  ), kept as (
    select held.id from held
    union
    select above.id from kept
      join tree on tree.id = kept.id and tree.video is null
      join tree above on above.id::text = tree.parent_folder_id and above.video is null and above.folder
  ), free as materialized (
    select tree.id, tree.parent_folder_id, tree.companion_of, tree.kind, tree.folder from tree
     where tree.video is null
       and not exists (select 1 from no where no.top = tree.top)
       and not exists (select 1 from kept where kept.id = tree.id)
  ), folders as materialized (
    -- The planner cannot know how many rows a step has, and may compare every row of one with every row of another:
    -- 25 million times for 5 000 files. So a file is compared with the folders only, which are few.
    select free.id, free.parent_folder_id from free where free.folder
  ), highest as materialized (
    select free.id, free.companion_of, free.kind from free
     where not exists (select 1 from folders above where above.id::text = free.parent_folder_id)
  ), chosen as materialized (
    -- A transcript is not named beside its video: it follows, and comes back with it.
    select highest.id, highest.kind from highest
     where highest.companion_of is null
        or not exists (select 1 from free video where video.id = highest.companion_of)
  ), walk as (
    select chosen.id as head, folders.id from chosen join folders on folders.id = chosen.id
    union all
    select walk.head, folders.id from walk join folders on folders.parent_folder_id = walk.id::text
  ), under as materialized (
    select chosen.id as head, chosen.id, chosen.kind from chosen
    union all
    select walk.head, free.id, free.kind from walk join free on free.parent_folder_id = walk.id::text
  ), going as materialized (
    select under.head, under.id, under.kind from under
    union all
    select under.head, highest.id, highest.kind from highest join under on under.id = highest.companion_of
     where highest.companion_of is not null
  ), counted as (
    select going.head, count(*) filter (where going.kind = 'file')::integer as files,
           (select chains.place from chains where chains.id = going.head) as place
      from going group by going.head
  ), refused as (
    select chains.id, no.code, no.cause, chains.place from chains join no on no.top = chains.top
    union
    select chains.id, 'IN_USE', held.catalog_id, chains.place from chains
      join inside on inside.top = chains.id join held on held.id = inside.id
  )
  select coalesce((select array_agg(counted.head order by counted.place, counted.head) from counted), '{}'),
         coalesce((select array_agg(counted.files order by counted.place, counted.head) from counted), '{}'),
         coalesce((select array_agg(going.id) from going), '{}')
           || coalesce((select array_agg(tree.id) from tree join going on going.id = tree.video
                          where tree.video is not null), '{}'),
         coalesce((select array_agg(refused.id order by refused.place, refused.cause) from refused), '{}'),
         coalesce((select array_agg(refused.code order by refused.place, refused.cause) from refused), '{}'),
         coalesce((select array_agg(refused.cause order by refused.place, refused.cause) from refused), '{}'),
         (select min(chains.seen) from chains where not exists (select 1 from no where no.top = chains.top))
    into heads, files, went, refused_ids, refused_codes, refused_causes, seen;
end;
$$;

-- What a request did not do, for the program: each named row once, in the order of the request. The names of the
-- catalogs and the row as it is are read now, as in every answer to a repeat.
create function private.space_folder_refusals(p_team uuid, p_ids uuid[], p_codes text[], p_causes uuid[]) returns jsonb
language sql volatile security definer set search_path = '' as $$
  select coalesce(jsonb_agg(one.refusal order by one.place), '[]'::jsonb) from (
    select min(refused.place) as place, jsonb_build_object('id', refused.id, 'error', refused.code)
        || case refused.code
             when 'CHANGED_SINCE' then jsonb_build_object('item', private.space_folder_item_now(p_team, refused.id))
             when 'NO_DELETE' then jsonb_build_object('item', (array_agg(refused.cause))[1])
             when 'IN_USE' then jsonb_build_object('catalogs', coalesce(
               jsonb_agg(jsonb_build_object('id', catalog.id, 'name', catalog.name) order by catalog.name, catalog.id)
                 filter (where catalog.id is not null), '[]'::jsonb))
             else '{}'::jsonb end as refusal
      from unnest(p_ids, p_codes, p_causes) with ordinality as refused(id, code, cause, place)
      left join public.team_materials catalog
        on refused.code = 'IN_USE' and catalog.id = refused.cause and catalog.team_id = p_team
     group by refused.id, refused.code) one;
$$;

-- Nothing was done: the first refusal is the answer, and all of them beside it.
create function private.space_folder_all_refused(p_refusals jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select private.space_folder_refused(p_refusals -> 0 ->> 'error') || ((p_refusals -> 0) - 'id' - 'error')
    || jsonb_build_object('refused', p_refusals);
$$;

-- 6. Many files at once ------------------------------------------------------------------------

-- More than fifty, or a third of the space when that is ten or more. Nine files that are all there is are not many.
create function private.space_folder_many(p_files bigint, p_total bigint) returns boolean
language sql immutable strict set search_path = '' as $$
  select p_files > 50 or p_files >= 10 and p_files * 3 >= p_total;
$$;

-- What is counted together with a new request: everything this computer threw away in the last ten minutes without a
-- yes, as far as it still lies in the trash since then. The number of the gesture says nothing here: a busy computer
-- cuts one gesture into several, and a program with a fault gives every file one of its own. Of a folder only the
-- files that nobody has brought back are counted.
create function private.space_folder_party(p_team uuid, p_device text)
returns table (gesture text, material_id uuid, files integer, seen bigint)
language sql stable security definer set search_path = '' as $$
  select t.gesture, t.material_id, least(t.files, still.files), t.seen
    from private.space_folder_trashed t
    join public.team_materials x on x.id = t.material_id and x.team_id = t.team_id
     and x.lifecycle = 'trashed' and x.trashed_at = t.trashed_at
    cross join lateral (
      select count(*)::integer as files from private.space_folder_entries e
       where e.team_id = t.team_id and e.kind = 'file' and e.material_id in (
         select t.material_id
         union all
         select under.id from public.team_materials under
          where under.folder_trash_root = t.material_id and under.trashed_at = t.trashed_at)) still
   where t.team_id = p_team and t.device = p_device and not t.confirmed
     and t.trashed_at > pg_catalog.clock_timestamp() - interval '10 minutes';
$$;

-- 7. Into the trash and back -------------------------------------------------------------------

-- The trash of Soty, by the function the web calls: it leads a transcript after its video and back. It asks for the
-- right to delete, so the exception for the own upload of the last hour takes the same steps here.
create function private.space_folder_mutate(
  m private.space_folder_mounts, p_action text, p_ids uuid[], p_right boolean
) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  if p_right then
    for v_from in 1 .. cardinality(p_ids) by 100 loop
      perform public.service_mutate_space_materials(m.user_id, m.team_id, jsonb_build_object(
        'action', p_action, 'materialIds', to_jsonb(p_ids[v_from : v_from + 99])));
    end loop;
    return;
  end if;
  if p_action = 'trash' then
    update public.team_materials x set lifecycle = 'trashed', trashed_at = now(), placement_state = 'ready'
     where x.team_id = m.team_id and x.id = any(p_ids) and x.lifecycle = 'active';
    perform private.space_trash_companions(m.team_id, p_ids);
  else
    perform private.space_restore_transcripts_apart(m.team_id, p_ids);
    foreach v_id in array p_ids loop
      update public.team_materials x set lifecycle = 'active', trashed_at = null, folder_trash_root = null,
        missing_at = null, placement_state = 'ready',
        parent_folder_id = case when private.space_live_folder(m.team_id, x.parent_folder_id::uuid) is null
          then private.space_live_folder(m.team_id, null)::text else x.parent_folder_id end
       where x.team_id = m.team_id and x.id = v_id and x.lifecycle = 'trashed';
    end loop;
    perform private.space_restore_companions(m.team_id, p_ids);
  end if;
  perform private.space_content_changed(m.team_id, null, true);
end;
$$;

-- What is said about a request to the trash beside the change itself, the first time and to a repeat. `usedIn` names
-- the open launches and tasks with these files, for the notice after it is done; `items` are the files.
create function private.space_folder_trash_told(p_team uuid, p_device text, p_op text, p_group text) returns jsonb
language sql volatile security definer set search_path = '' as $$
  with head as materialized (
    select t.material_id, t.files, t.trashed_at from private.space_folder_trashed t
     where t.team_id = p_team and t.device = p_device and t.gesture = p_group and t.op = p_op
  ), used as (
    select named.kind, named.id, named.name, jsonb_agg(named.material_id order by named.material_id) as items
      from private.space_folder_used_in(p_team, array(
        select x.id from head
          join public.team_materials x on x.id = head.material_id and x.trashed_at = head.trashed_at
        union all
        select x.id from head
          join public.team_materials x on x.folder_trash_root = head.material_id and x.trashed_at = head.trashed_at
         where x.team_id = p_team), true) named
     group by named.kind, named.id, named.name
  )
  select jsonb_build_object('group', p_group,
    'files', (select coalesce(sum(head.files), 0) from head),
    'refused', coalesce((
      select private.space_folder_refusals(p_team, o.refused_ids, o.refused_codes, o.refused_causes)
        from private.space_folder_ops o where o.team_id = p_team and o.device = p_device and o.op = p_op), '[]'::jsonb),
    'usedIn', coalesce((
      select jsonb_agg(jsonb_build_object('kind', used.kind, 'id', used.id, 'name', used.name, 'items', used.items)
        order by used.kind, used.name, used.id) from used), '[]'::jsonb));
$$;

-- Files and folders into the trash. p_items: [{id, seen, baseContentV?}]. Answers:
--   ok           the change, with `group`, `files`, `usedIn`, and `refused` when a part stayed
--   refused      nothing was changed, `refused` has every row:
--                  NO_DELETE {item}, IN_USE {catalogs}, CHANGED_SINCE {item}
--                or CONFIRM_MANY {files}: the same request with `confirmed` = `files` goes through. That number
--                has in it what went without a question in the ten minutes before; after the yes the count begins
--                anew
--   busy         ask again
-- What is in the trash already, or erased, is done.
-- A request of the API has eight seconds, and 5 000 files take half of them on a quick machine, here and in the web.
-- Past that a large folder would never go: each new try would end in the same place. PostgREST gives the request the
-- limit that stands on the function, here and on the way back. What does not fit into it changes nothing.
create function public.service_space_folder_trash(
  p_token_hash text, p_host_hash text, p_op text, p_epoch uuid, p_group text, p_items jsonb,
  p_confirmed integer default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' set statement_timeout = '30s' as $$
declare
  started record;
  judged record;
  m private.space_folder_mounts%rowtype;
  v_right boolean;
  v_refused jsonb;
  v_files bigint;
  v_before bigint;
  v_seen bigint;
  v_total bigint;
  v_agreed boolean := false;
  v_event uuid;
  v_answer jsonb;
begin
  select * into started from private.space_folder_begin(p_token_hash, p_host_hash, p_op,
    jsonb_build_object('do', 'trash', 'epoch', p_epoch, 'group', p_group, 'items', p_items, 'confirmed', p_confirmed));
  m := started.mount;
  if started.answer is not null then
    return started.answer || case when started.answer ->> 'kind' = 'ok'
      then private.space_folder_trash_told(m.team_id, m.device, p_op, p_group) else '{}'::jsonb end;
  end if;

  v_right := private.space_folder_permits(m.team_id, m.user_id, array['delete']);
  select * into judged from private.space_folder_judge(m, p_epoch, p_items, v_right);
  if judged.busy then return jsonb_build_object('kind', 'busy'); end if;
  if cardinality(judged.heads) = 0 then
    v_refused := private.space_folder_refusals(
      m.team_id, judged.refused_ids, judged.refused_codes, judged.refused_causes);
    if v_refused <> '[]'::jsonb then return private.space_folder_all_refused(v_refused); end if;
    return private.space_folder_answer(m.team_id, (p_items -> 0 ->> 'id')::uuid, null, null)
      || private.space_folder_trash_told(m.team_id, m.device, p_op, p_group);
  end if;

  select sum(head.files) into v_files from unnest(judged.files) as head(files);
  if v_files > 0 then
    select coalesce(sum(party.files), 0), least(judged.seen, min(party.seen)) into v_before, v_seen
      from private.space_folder_party(m.team_id, m.device) party;
    v_files := v_files + v_before;
    -- A yes to so few files that nobody is ever asked about them is not one: a program that says `confirmed` with
    -- every single file would never be stopped.
    v_agreed := coalesce(
      p_confirmed >= v_files and private.space_folder_many(p_confirmed, p_confirmed), false);
    if not v_agreed then
      -- The files of the space before the first of these went. What came after the person looked does not make the
      -- space larger: a file of a colleague would otherwise answer the question for them.
      select v_before + count(*) into v_total
        from private.space_folder_entries e
        join public.team_materials x on x.id = e.material_id and x.lifecycle = 'active'
       where e.team_id = m.team_id and e.kind = 'file' and e.state = 'active' and e.seq <= v_seen;
      if private.space_folder_many(v_files, v_total) then
        return private.space_folder_refused('CONFIRM_MANY') || jsonb_build_object('files', v_files);
      end if;
    end if;
  end if;

  begin
    perform private.space_folder_mutate(m, 'trash', judged.heads, v_right);
    -- A row that nobody knew of a moment ago went along with its folder, or a catalog stands on what went.
    if exists (
        select 1 from public.team_materials x
         where x.team_id = m.team_id and x.folder_trash_root = any(judged.heads) and x.trashed_at = now()
           and x.id not in (select known.id from unnest(judged.went) as known(id)))
       or exists (select 1 from private.space_catalog_holds(m.team_id, judged.went)) then
      raise exception 'SPACE_FOLDER_MOVED' using errcode = '55000';
    end if;
  exception when object_not_in_prerequisite_state then
    if sqlerrm not in ('SPACE_FOLDER_MOVED', 'CATALOG_PUBLICATION_PENDING') then raise; end if;
    return jsonb_build_object('kind', 'busy');
  end;

  if v_agreed then
    -- They said yes to all of it, also to what had gone before they were asked.
    update private.space_folder_trashed t set confirmed = true
      from private.space_folder_party(m.team_id, m.device) party
     where t.team_id = m.team_id and t.device = m.device
       and t.gesture = party.gesture and t.material_id = party.material_id;
  end if;
  select max(t.event_id::text)::uuid into v_event from private.space_folder_trashed t
   where t.team_id = m.team_id and t.device = m.device and t.gesture = p_group;
  insert into private.space_folder_trashed (
    team_id, device, gesture, material_id, user_id, op, files, seen, confirmed, event_id, trashed_at)
  select m.team_id, m.device, p_group, head.id, m.user_id, p_op, head.files, judged.seen, v_agreed, v_event, now()
    from unnest(judged.heads, judged.files) as head(id, files)
  on conflict (team_id, device, gesture, material_id) do update set
    user_id = excluded.user_id, op = excluded.op, files = excluded.files, seen = excluded.seen,
    confirmed = excluded.confirmed, trashed_at = excluded.trashed_at;
  -- One record for a gesture, and its number grows with every request.
  select sum(t.files) into v_files from private.space_folder_trashed t
   where t.team_id = m.team_id and t.device = m.device and t.gesture = p_group;
  update public.team_audit_events event
     set target = event.target || jsonb_build_object('note', v_files::text)
   where event.id = v_event and event.team_id = m.team_id;
  if not found then
    v_event := private.record_team_audit(m.team_id, m.user_id, 'material.trash', jsonb_build_object(
      'material_id', judged.heads[1], 'from', 'folder', 'note', v_files::text), 'succeeded');
    update private.space_folder_trashed t set event_id = v_event
     where t.team_id = m.team_id and t.device = m.device and t.gesture = p_group;
  end if;

  v_answer := private.space_folder_end(m, p_op, started.fingerprint, judged.heads[1]);
  update private.space_folder_ops o set refused_ids = judged.refused_ids, refused_codes = judged.refused_codes,
    refused_causes = judged.refused_causes
   where o.team_id = m.team_id and o.device = m.device and o.op = p_op;
  return v_answer || private.space_folder_trash_told(m.team_id, m.device, p_op, p_group);
end;
$$;

-- Back from the trash: a whole gesture of this computer, or rows by their ids. What the person threw away apart
-- from the gesture, before it or after, stays where it is. A person without the right to delete takes back what they
-- threw away themselves. GONE: it was erased in Soty; the answer to a part of a request is in `refused`.
create function public.service_space_folder_restore(
  p_token_hash text, p_host_hash text, p_op text, p_ids jsonb default null, p_group text default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' set statement_timeout = '30s' as $$
declare
  started record;
  m private.space_folder_mounts%rowtype;
  v_right boolean;
  v_ids uuid[];
  v_back uuid[];
  v_no uuid[];
  v_codes text[];
  v_causes uuid[];
  v_refused jsonb;
  v_answer jsonb;
begin
  select * into started from private.space_folder_begin(p_token_hash, p_host_hash, p_op,
    jsonb_build_object('do', 'restore', 'ids', p_ids, 'group', p_group));
  m := started.mount;
  if started.answer is not null then
    return started.answer || case when started.answer ->> 'kind' = 'ok' then (
        select jsonb_build_object('refused',
          private.space_folder_refusals(m.team_id, o.refused_ids, o.refused_codes, o.refused_causes))
          from private.space_folder_ops o
         where o.team_id = m.team_id and o.device = m.device and o.op = p_op) else '{}'::jsonb end;
  end if;

  if p_group is null then
    v_ids := array(select distinct value::uuid from jsonb_array_elements_text(p_ids));
  else
    v_ids := array(
      select t.material_id from private.space_folder_trashed t
       where t.team_id = m.team_id and t.device = m.device and t.gesture = p_group);
    if cardinality(v_ids) = 0 then return private.space_folder_refused('GONE'); end if;
  end if;
  perform 1 from public.team_materials x where x.team_id = m.team_id and x.id = any(v_ids) order by x.id for update;
  if p_group is not null then
    -- Not what somebody has brought back since, and thrown away again by itself.
    v_ids := array(
      select t.material_id from private.space_folder_trashed t
        left join public.team_materials x on x.id = t.material_id and x.team_id = t.team_id
       where t.team_id = m.team_id and t.device = m.device and t.gesture = p_group
         and (x.id is null or x.trashed_at = t.trashed_at and x.folder_trash_root is null));
  end if;

  v_right := private.space_folder_permits(m.team_id, m.user_id, array['delete']);
  with recursive asked as (
    select asked.id, x.lifecycle, x.connection_id is null and x.id is not null as here,
           v_right or exists (
             select 1 from private.space_folder_trashed t
              where t.team_id = m.team_id and t.material_id = coalesce(x.folder_trash_root, x.id)
                and t.trashed_at = x.trashed_at and t.user_id = m.user_id) as may
      from unnest(v_ids) as asked(id)
      left join public.team_materials x on x.id = asked.id and x.team_id = m.team_id
  ), refused as (
    select asked.id, case when not asked.here then 'GONE' else 'NO_DELETE' end as code,
           case when asked.here then asked.id end as cause
      from asked where not asked.here or asked.lifecycle = 'trashed' and not asked.may
  ), up as (
    -- A folder before what lay in it: a file that finds no folder comes back in the root of the space.
    select asked.id, x.parent_folder_id, 0 as depth from asked join public.team_materials x on x.id = asked.id
     where asked.here and asked.lifecycle = 'trashed' and asked.may
    union all
    select up.id, x.parent_folder_id, up.depth + 1 from up
      join public.team_materials x on x.id = nullif(up.parent_folder_id, '')::uuid and x.team_id = m.team_id
     where up.depth < 1000
  )
  select coalesce((select array_agg(coming.id order by coming.depth, coming.id)
           from (select up.id, max(up.depth) as depth from up group by up.id) coming), '{}'),
         coalesce((select array_agg(refused.id order by refused.id) from refused), '{}'),
         coalesce((select array_agg(refused.code order by refused.id) from refused), '{}'),
         coalesce((select array_agg(refused.cause order by refused.id) from refused), '{}')
    into v_back, v_no, v_codes, v_causes;

  v_refused := private.space_folder_refusals(m.team_id, v_no, v_codes, v_causes);
  if cardinality(v_back) = 0 then
    if cardinality(v_no) > 0 then return private.space_folder_all_refused(v_refused); end if;
    -- It is all back already.
    return private.space_folder_answer(m.team_id,
        coalesce(v_ids[1], (select min(t.material_id::text)::uuid from private.space_folder_trashed t
          where t.team_id = m.team_id and t.device = m.device and t.gesture = p_group)), null, null)
      || jsonb_build_object('refused', v_refused);
  end if;

  begin
    perform private.space_folder_mutate(m, 'restore', v_back, v_right);
  exception when object_not_in_prerequisite_state then
    if sqlerrm = 'CATALOG_PUBLICATION_PENDING' then return jsonb_build_object('kind', 'busy'); end if;
    if sqlerrm <> 'STORAGE_QUOTA_EXCEEDED' then raise; end if;
    -- The space is over its limit as it is: `need` is how much has to be freed.
    return private.space_folder_refused('QUOTA') || jsonb_build_object('free', 0,
      'need', greatest(0, private.space_used_bytes(m.team_id) + private.space_reserved_bytes(m.team_id)
        - private.space_capacity_bytes(m.team_id)));
  end;
  perform private.record_team_audit(m.team_id, m.user_id, 'material.restore', jsonb_build_object(
    'material_id', v_back[1], 'from', 'folder', 'note', cardinality(v_back)::text), 'succeeded');

  v_answer := private.space_folder_end(m, p_op, started.fingerprint, v_back[1]);
  update private.space_folder_ops o set refused_ids = v_no, refused_codes = v_codes, refused_causes = v_causes
   where o.team_id = m.team_id and o.device = m.device and o.op = p_op;
  return v_answer || jsonb_build_object('refused', v_refused);
end;
$$;

-- 8. A new version of a file in the trash ------------------------------------------------------

-- Did this very computer throw the file away, by itself or with a folder above it, and may its content change?
create function private.space_folder_threw(p_team uuid, p_device text, p_item uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
      select 1 from public.team_materials x
        join private.space_folder_trashed t on t.team_id = x.team_id
         and t.material_id = coalesce(x.folder_trash_root, x.id) and t.trashed_at = x.trashed_at
       where x.team_id = p_team and x.id = p_item and x.lifecycle = 'trashed' and t.device = p_device)
    and not exists (
      select 1 from private.catalog_video_replacements swap
       where swap.team_id = p_team and swap.state <> 'confirmed'
         and p_item in (swap.catalog_material_id, swap.source_material_id));
$$;

-- 9. The functions of the migrations before this one -------------------------------------------

create function private.patch_function_70320160000(p_function regprocedure, p_find text, p_replace text) returns void
language plpgsql set search_path = '' as $$
declare
  v_body text := pg_catalog.pg_get_functiondef(p_function);
begin
  if (length(v_body) - length(replace(v_body, p_find, ''))) <> length(p_find) then
    raise exception 'SPACE_FOLDER_BODY_MOVED %', p_function using errcode = '55000';
  end if;
  execute replace(v_body, p_find, p_replace);
end;
$$;

-- Whose request this is, for `mayTrashUntil` in its answer, a repeat too.
select private.patch_function_70320160000(
  'private.space_folder_begin(text, text, text, jsonb, text)'::regprocedure,
$find$  -- jsonb has one order of the fields, so the order in the request means nothing.
$find$,
$put$  perform pg_catalog.set_config('soty.space_folder_person', mount.user_id::text, true);
  -- jsonb has one order of the fields, so the order in the request means nothing.
$put$);
select private.patch_function_70320160000(
  'public.service_space_folder_changes(text, text, uuid, bigint, integer, boolean)'::regprocedure,
  'v_changes := private.space_folder_changes(m.team_id, p_epoch, p_since, p_limit);',
  'v_changes := private.space_folder_hints(m.team_id, m.user_id,
    private.space_folder_changes(m.team_id, p_epoch, p_since, p_limit));');
select private.patch_function_70320160000(
  'public.service_space_folder_snapshot(text, text, uuid, bigint, integer)'::regprocedure,
  'v_page := private.space_folder_list(m.team_id, p_after, p_cursor, p_limit);',
  'v_page := private.space_folder_hints(m.team_id, m.user_id,
    private.space_folder_list(m.team_id, p_after, p_cursor, p_limit));');

-- The memory of the gestures lives as long as that of the requests.
select private.patch_function_70320160000('private.space_folder_stamp(uuid)'::regprocedure,
$find$      delete from private.space_folder_uploads u where u.team_id = p_team;
$find$,
$put$      delete from private.space_folder_uploads u where u.team_id = p_team;
      delete from private.space_folder_trashed t where t.team_id = p_team;
$put$);
select private.patch_function_70320160000('private.space_folder_retire(uuid)'::regprocedure,
$find$  delete from private.space_folder_uploads u where u.team_id = p_team;
$find$,
$put$  delete from private.space_folder_uploads u where u.team_id = p_team;
  delete from private.space_folder_trashed t where t.team_id = p_team;
$put$);
select private.patch_function_70320160000('private.space_folder_clean_space(uuid, integer)'::regprocedure,
$find$  v_sent integer;
$find$,
$put$  v_sent integer;
  v_thrown integer;
$put$);
select private.patch_function_70320160000('private.space_folder_clean_space(uuid, integer)'::regprocedure,
$find$  get diagnostics v_sent = row_count;
  if greatest(v_forgotten, v_sent,$find$,
$put$  get diagnostics v_sent = row_count;
  delete from private.space_folder_trashed t where t.team_id = p_team and (t.device, t.gesture, t.material_id) in (
    select old.device, old.gesture, old.material_id from private.space_folder_trashed old
     where old.team_id = p_team and old.trashed_at < now() - interval '30 days'
     order by old.trashed_at limit p_portion);
  get diagnostics v_thrown = row_count;
  if greatest(v_forgotten, v_sent, v_thrown,$put$);

-- A deleted space that comes back (20270309100000) gives its trash the days it was away, by another time in every
-- row. The gestures are found by that time, so they get the same days, and in one step for all rows: otherwise a
-- gesture would say that its files are back while they lie in the trash.
select private.patch_function_70320160000('public.restore_space(uuid)'::regprocedure,
$find$     set trashed_at = material.trashed_at + (clock_timestamp() - removal.removed_at)
   where material.team_id = p_team and material.lifecycle = 'trashed'
     and material.trashed_at <= removal.removed_at;
$find$,
$put$     set trashed_at = material.trashed_at + (statement_timestamp() - removal.removed_at)
   where material.team_id = p_team and material.lifecycle = 'trashed'
     and material.trashed_at <= removal.removed_at;
  update private.space_folder_trashed as thrown
     set trashed_at = thrown.trashed_at + (statement_timestamp() - removal.removed_at)
   where thrown.team_id = p_team and thrown.trashed_at <= removal.removed_at;
$put$);

-- A file this very computer threw away takes the new version where it lies, in the trash: a program saved it once
-- more after the person had thrown it away. Thrown away by somebody else, it comes back into sight beside its
-- place, as before.
select private.patch_function_70320160000(
  'private.space_folder_place(private.space_folder_mounts, private.space_folder_uploads)'::regprocedure,
$find$    elsif v_live
       and (e.content_v = w.base_v$find$,
$put$    elsif (e.content_v = w.base_v$put$);
select private.patch_function_70320160000(
  'private.space_folder_place(private.space_folder_mounts, private.space_folder_uploads)'::regprocedure,
$find$       and private.space_replacement_refusal(m.team_id, w.item_id, e.content_v) is null
$find$,
$put$       and (case when v_live then private.space_replacement_refusal(m.team_id, w.item_id, e.content_v) is null
              else private.space_folder_threw(m.team_id, m.device, w.item_id) end)
$put$);
select private.patch_function_70320160000(
  'private.space_folder_place(private.space_folder_mounts, private.space_folder_uploads)'::regprocedure,
$find$      -- TRASH (3b): a file this very computer threw away takes the new version where it lies, in the trash.
      -- Until a folder can throw something away, only somebody else did, and the work of a person comes back
      -- into sight.
$find$,
$put$      -- Also what somebody else threw away meanwhile: the work of a person comes back into sight.
$put$);

-- The answer to a file that has just landed is written before the record of the upload, and the author of a version
-- is read from that record.
select private.patch_function_70320160000(
  'private.space_folder_land(private.space_folder_mounts, private.space_folder_uploads, private.space_folder_spot, uuid, jsonb)'::regprocedure,
$find$  return v_answer || jsonb_build_object('done', true)
$find$,
$put$  return private.space_folder_hints(m.team_id, m.user_id, v_answer) || jsonb_build_object('done', true)
$put$);

-- The two new triggers are watched like the seven before them.
select private.patch_function_70320160000('private.vady_check_storage_folder_audit()'::regprocedure,
$find$    ('public.profiles', 'space_folder_profile_rights')
$find$,
$put$    ('public.profiles', 'space_folder_profile_rights'),
    ('public.team_product_catalogs', 'space_folder_catalog_video'),
    ('private.catalog_video_r2_uses', 'space_folder_catalog_use')
$put$);

drop function private.patch_function_70320160000(regprocedure, text, text);

revoke all on function
  private.space_folder_used_in(uuid, uuid[], boolean),
  private.space_folder_own_until(uuid, uuid, uuid[]),
  private.space_folder_hints(uuid, uuid, jsonb),
  private.space_folder_catalog_uses(uuid, uuid),
  private.space_folder_catalog_linked(),
  private.space_folder_below(uuid, uuid[]),
  private.space_folder_judge(private.space_folder_mounts, uuid, jsonb, boolean),
  private.space_folder_refusals(uuid, uuid[], text[], uuid[]),
  private.space_folder_all_refused(jsonb),
  private.space_folder_many(bigint, bigint),
  private.space_folder_party(uuid, text),
  private.space_folder_mutate(private.space_folder_mounts, text, uuid[], boolean),
  private.space_folder_trash_told(uuid, text, text, text),
  private.space_folder_threw(uuid, text, uuid),
  public.service_space_folder_trash(text, text, text, uuid, text, jsonb, integer),
  public.service_space_folder_restore(text, text, text, jsonb, text)
from public, anon, authenticated, service_role;
grant execute on function
  public.service_space_folder_trash(text, text, text, uuid, text, jsonb, integer),
  public.service_space_folder_restore(text, text, text, jsonb, text)
to service_role;
