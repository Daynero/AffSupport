-- «Пам'ять простору» for a buyer among buyers: their own files and a soft word when they take
-- noticeably more than the others, instead of the whole space's numbers.
--
-- * Whose a file is, and whose helper a person is, is what auto-expansion counts by (20270324200000):
--   the two screens never disagree.
-- * The answer holds the caller's own bytes, how far above the others' average they are, and whether
--   something is about to stop them. Never another person's bytes, a sum they could be taken from, or
--   who else is in the space. Where there are only two buyers the average is the other one, so what is
--   sent is not the average but the share above it, in steps of ten, and only from 20 %.
-- * The owner, and everybody in a space with one buyer, gets the whole space as before.

-- Whether this person sees their own files rather than the whole space.
create function private.space_storage_is_own(p_team uuid, p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not exists (select 1 from public.teams as tm where tm.id = p_team and tm.owner_id = p_user)
    and (select count(*) from public.team_members as m
         where m.team_id = p_team and m.status = 'active'
           and private.expansion_is_buyer(p_team, m.user_id)) >= 2;
$$;

-- Whose files are this person's: a buyer's with their helpers', a helper's only their own.
create function private.space_storage_group(p_team uuid, p_user uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select array[p_user] || coalesce(array_agg(g.user_id), '{}')
  from private.billing_expansion_groups as g
  where g.team_id = p_team and g.buyer_id = p_user
    and private.expansion_head(p_team, g.user_id) = p_user;
$$;

-- The files somebody's own, one row each: the rule of private.expansion_authors, file by file.
create function private.space_authored_files(p_team uuid)
returns table (object_id uuid, author uuid, category text, bytes bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select o.id, who.author, o.usage_category, o.byte_size
  from public.space_objects as o
  cross join lateral (
    select case when count(distinct u.actor_id) = 1 and count(*) = count(u.actor_id)
      then min(u.actor_id::text)::uuid end as author
    from public.space_uploads as u where u.object_id = o.id and u.state = 'committed') as who
  where o.team_id = p_team and o.kind = 'original' and o.usage_category is not null and who.author is not null;
$$;

-- {"scope": "space"} with the whole summary, or {"scope": "own"} with nothing but the caller's.
create function public.get_space_storage_view(p_team uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  mine uuid[];
  buyer boolean;
  answer jsonb;
  own bigint;
  others bigint;
  count_others integer;
  over_percent integer;
  capacity bigint;
  free bigint;
  team_room text;
  limit_bytes bigint;
  room bigint;
  own_limit text;
begin
  perform private.require_space_actor(p_team, me, 'view');

  if not private.space_storage_is_own(p_team, me) then
    return public.get_space_storage_summary(p_team) || jsonb_build_object(
      'scope', 'space',
      -- «Хто скільки займає» is there to be opened: the owner's list, with more than one buyer in it.
      'people', private.expansion_active(p_team, 'people')
        and exists (select 1 from public.teams as tm where tm.id = p_team and tm.owner_id = me)
        and (select count(*) from public.team_members as m
             where m.team_id = p_team and m.status = 'active'
               and private.expansion_is_buyer(p_team, m.user_id)) >= 2);
  end if;

  mine := private.space_storage_group(p_team, me);
  buyer := private.expansion_is_buyer(p_team, me);

  with files as materialized (
    select f.* from private.space_authored_files(p_team) as f
  ), kinds as (
    select f.category, sum(f.bytes)::bigint as bytes, count(*)::integer as objects
    from files as f where f.author = any (mine) group by f.category
  ), authors as (
    select f.author, sum(f.bytes)::bigint as bytes from files as f where f.author <> all (mine) group by f.author
  ), heads as (
    -- Who has hardly begun says nothing about how much a buyer usually takes.
    select x.head, sum(x.bytes) as bytes
    from (select private.expansion_head(p_team, a.author) as head, a.bytes from authors as a) as x
    where private.expansion_is_buyer(p_team, x.head)
    group by x.head having sum(x.bytes) >= 1000000000
  )
  select
    (select jsonb_agg(jsonb_build_object(
        'category', c.name, 'bytes', coalesce(k.bytes, 0)::text,
        'objects', coalesce(k.objects, 0), 'sharedBytes', '0') order by c.ordinal)
     from unnest(array['materials', 'catalogs', 'process', 'attachments', 'versions', 'trash'])
       with ordinality as c(name, ordinal)
     left join kinds as k on k.category = c.name),
    coalesce((select sum(k.bytes) from kinds as k), 0)::bigint,
    coalesce((select sum(h.bytes) from heads as h), 0)::bigint,
    (select count(*) from heads as h)::integer
    into answer, own, others, count_others;

  if buyer and own >= 1000000000 and count_others > 0 then
    over_percent := least(300, 10 * floor(10 * own::numeric * count_others / others - 10));
    if over_percent < 20 then
      over_percent := null;
    end if;
  end if;

  -- The limit the owner set for the buyer, together with the helpers. A helper learns only that it is near.
  room := private.expansion_group_room(p_team, me, null, false);
  if room is not null then
    select l.limit_gb * 1000000000::bigint into limit_bytes from private.billing_expansion_limits as l
    where l.team_id = p_team and l.buyer_id = private.expansion_head(p_team, me);
    own_limit := case when room <= 0 then 'reached' when room * 10 <= limit_bytes then 'near' end;
  end if;

  -- The room of the whole team, in a word. A team that grows by itself is always nearly full: there it
  -- is said only once the growing has stopped at the owner's budget.
  capacity := private.space_capacity_bytes(p_team);
  free := private.space_free_bytes(p_team);
  if not private.expansion_active(p_team, 'storage') or exists (
    select 1 from private.expansion_live(p_team, 'open') as n
    where n.resource = 'storage' and n.state = 'refused' and n.reason is distinct from 'group_limit') then
    team_room := case when free <= 0 then 'full' when free::numeric * 20 <= capacity then 'low' end;
  end if;

  return jsonb_build_object(
    'scope', 'own',
    'teamId', p_team,
    'usedBytes', own::text,
    'segments', answer,
    'overPercent', over_percent,
    'limit', own_limit,
    'limitRoomBytes', case when buyer and room is not null then greatest(0, room)::text end,
    'teamRoom', team_room);
end;
$$;

-- The caller's own files, the biggest first: what `list_space_storage_items` is for the whole space.
-- Without a category, all of them. No authors: a buyer's list holds their helpers' files as theirs.
create function public.list_own_space_storage_items(
  p_team uuid, p_category text default null, p_sort text default 'size', p_search text default null,
  p_cursor text default null, p_limit integer default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  mine uuid[];
  v_offset integer;
  v_search text;
  v_rows jsonb;
  v_total integer;
begin
  perform private.require_space_actor(p_team, me, 'view');
  if (p_category is not null and p_category not in ('materials', 'catalogs', 'process', 'attachments', 'versions', 'trash'))
     or coalesce(p_sort, '') not in ('size', 'date')
     or p_limit is null or p_limit not between 1 and 100
     or (p_cursor is not null and p_cursor !~ '^[0-9]{1,6}$')
     or char_length(coalesce(p_search, '')) > 200 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  mine := private.space_storage_group(p_team, me);
  v_offset := coalesce(p_cursor, '0')::integer;
  v_search := nullif(btrim(coalesce(p_search, '')), '');
  if v_search is not null then
    v_search := '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;

  with items as (
    select holder.id, holder.name, f.category, f.bytes, object.usage_shared as shared,
      case when f.category = 'trash' then coalesce(holder.trashed_at, object.created_at) else object.created_at end as at,
      holder.parent_folder_id, holder.category as material_kind, holder.mime_type, holder.lifecycle
    from private.space_authored_files(p_team) as f
    join public.space_objects as object on object.id = f.object_id
    -- As in list_space_storage_items: the material that holds the file where it is counted.
    cross join lateral (
      select material.id, material.name, material.parent_folder_id, material.category, material.mime_type,
        material.lifecycle, material.trashed_at
      from public.team_materials as material
      where material.space_object_id = object.id and material.team_id = p_team
      order by (private.space_material_category(material.id) = f.category) desc, material.created_at, material.id
      limit 1) as holder
    where f.author = any (mine) and (p_category is null or f.category = p_category)
      and object.state = 'committed'
      and (v_search is null or holder.name ilike v_search)
  ),
  ordered as (
    select items.*, row_number() over (order by
      case when p_sort = 'date' then items.at end desc nulls last, items.bytes desc, items.id) as position,
      count(*) over () as total
    from items
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'kind', 'file', 'id', ordered.id, 'name', ordered.name, 'category', ordered.category,
      'bytes', ordered.bytes::text,
      'sharedBytes', case when ordered.shared then ordered.bytes else 0 end::text,
      'freedBytes', case when ordered.shared then 0 else ordered.bytes end::text,
      'at', ordered.at, 'parentFolderId', ordered.parent_folder_id,
      'materialKind', ordered.material_kind, 'mimeType', ordered.mime_type,
      'trashed', ordered.lifecycle is not null and ordered.lifecycle <> 'active') order by ordered.position)
      filter (where ordered.position > v_offset and ordered.position <= v_offset + p_limit), '[]'::jsonb),
    coalesce(max(ordered.total), 0)
    into v_rows, v_total
  from ordered;

  return jsonb_build_object(
    'category', p_category,
    'items', v_rows,
    'total', v_total,
    'nextCursor', case when v_offset + p_limit < v_total then (v_offset + p_limit)::text end);
end;
$$;

revoke all on function private.space_storage_is_own(uuid, uuid) from public, anon, authenticated;
revoke all on function private.space_storage_group(uuid, uuid) from public, anon, authenticated;
revoke all on function private.space_authored_files(uuid) from public, anon, authenticated;
revoke all on function public.get_space_storage_view(uuid) from public, anon;
revoke all on function public.list_own_space_storage_items(uuid, text, text, text, text, integer) from public, anon;
grant execute on function public.get_space_storage_view(uuid) to authenticated;
grant execute on function public.list_own_space_storage_items(uuid, text, text, text, text, integer) to authenticated;
