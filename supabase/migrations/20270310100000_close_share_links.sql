-- Closing public links ("Close link"): one file, a folder with everything inside it, or several
-- chosen items at once.
--
-- space_share_links had revoked_at since 20270105100000 and nothing ever set it. A closed link is
-- never opened again: its row stays with revoked_at, the token is not reused, and the next "Copy
-- link" on the file issues a new one.
--
--   * Who may close: the member who issued the link, and those who manage the space's files
--     ("edit"). The server decides link by link; a folder closes what the caller may close and says
--     how many are left.
--   * A link a person pasted into a catalog or a launch is counted apart and is closed only when the
--     caller says so. Another space may use it as well: that shows as the number and nothing else.
--     Catalogs and launches never put such a link in by themselves: their videos and pictures have
--     addresses of their own.
--   * Closing goes in portions of 500. Every portion carries the id of the person's one press, so a
--     lost answer can be asked for again and the total stays true.
--   * Files of the folder that lie in the trash are closed along with it: restored later, they do
--     not come back with an old address. They are not in the numbers a person sees.
--
-- Additive; space_share_link_get_or_create and service_space_share_resolve are not touched.
-- Reverse steps are in ROLLBACK.md.
begin;
set local lock_timeout = '950ms';

alter table public.space_share_links
  add column if not exists revoked_by uuid,
  add column if not exists close_request uuid;

create index if not exists space_share_links_open_team_idx
  on public.space_share_links (team_id, material_id) where revoked_at is null;
create index if not exists space_share_links_close_request_idx
  on public.space_share_links (close_request) where close_request is not null;

-- Which of the asked files and folders each open link lies in, at any depth. It climbs from the
-- links to the root instead of walking the folders down: a space has few links and many files.
-- UNION drops what was seen, so a damaged parent chain cannot loop.
create function private.space_share_links_held(p_team uuid, p_materials uuid[])
returns table (holder uuid, link_id uuid)
language sql stable security definer set search_path = '' as $$
  with recursive open_links as materialized (
    select link.id, link.material_id,
      case when material.parent_folder_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        then material.parent_folder_id::uuid end as folder
    from public.space_share_links link
    join public.team_materials material
      on material.id = link.material_id and material.team_id = link.team_id
    where link.team_id = p_team and link.revoked_at is null
  ), climb(origin, node) as (
    select distinct folder, folder from open_links where folder is not null
    union
    select climb.origin, folder.parent_folder_id::uuid
    from climb
    join public.team_materials folder on folder.id = climb.node and folder.team_id = p_team
    where folder.parent_folder_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
  )
  select open_links.material_id, open_links.id from open_links
  where open_links.material_id = any (p_materials)
  union
  select climb.node, open_links.id from climb
  join open_links on open_links.folder = climb.origin
  where climb.node = any (p_materials);
$$;

-- Tokens a person pasted into a live catalog or launch of the space: the product link, the image
-- of its settings, a cell of the sheet editor, a launch's address or its draft, and what is being
-- created right now. In the catalogs and launches of other spaces only the short columns are read:
-- the snapshots of every space would be too much for one press.
-- `pasted` is materialized: inlined, every snapshot would be unpacked for the filter and again for
-- the search.
create function private.space_share_tokens_in_ads(p_team uuid)
returns table (token text)
language sql stable security definer set search_path = '' as $$
  with live_catalogs as materialized (
    select record.*
    from public.team_product_catalogs record
    join public.team_materials material on material.id = record.material_id
    where record.team_id = p_team and material.lifecycle = 'active'
  ), pasted(body) as materialized (
    select concat_ws(' ', record.source_link, record.video_link, record.current_video_link,
      record.settings_snapshot ->> 'imageLink', record.settings_snapshot ->> 'image_link',
      record.settings_snapshot ->> '_catalogCreatives')
    from live_catalogs record
    union all
    select concat_ws(' ', record.source_link, record.video_link, record.current_video_link)
    from public.team_product_catalogs record
    join public.team_materials material on material.id = record.material_id
    where record.team_id <> p_team and material.lifecycle = 'active'
    union all
    select edit.writes::text from private.catalog_sheet_edits edit
    join live_catalogs record on record.material_id = edit.catalog_material_id
    where edit.state in ('accepted', 'saved')
    union all
    select change.params::text from private.catalog_content_changes change
    join live_catalogs record on record.material_id = change.catalog_material_id
    where change.state in ('accepted', 'applied', 'output_by_round')
    union all
    select concat_ws(' ', launch.draft_config::text, revision.original_url, revision.generated_url,
      revision.config::text)
    from public.team_launches launch
    left join public.team_launch_revisions revision on revision.id = launch.active_revision_id
    where launch.team_id = p_team and launch.archived_at is null
    union all
    select concat_ws(' ', revision.original_url, revision.generated_url)
    from public.team_launches launch
    join public.team_launch_revisions revision on revision.id = launch.active_revision_id
    where launch.team_id <> p_team and launch.archived_at is null
    union all
    select line.request::text from private.quick_catalog_rows line
    where line.team_id = p_team and line.state in ('pending', 'running')
    union all
    select intent.request_payload ->> 'sourceLink' from private.catalog_generation_intents intent
    where intent.team_id = p_team and intent.state not in ('registered', 'canceled')
  )
  -- `%2F` and `%252F` too: an address often travels inside another one, or inside two. `like` for
  -- each spelling: `ilike` over every space takes several times as long.
  select distinct found[1]
  from pasted,
    lateral regexp_matches(pasted.body, '(?:/|%(?:25)?2[Ff])s(?:/|%(?:25)?2[Ff])([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])', 'g') found
  where pasted.body like any (array['%/s/%', '%\%2Fs\%2F%', '%\%2fs\%2f%', '%\%252Fs\%252F%',
    '%\%252fs\%252f%']);
$$;

-- The checks every function below starts with. Returns whether the caller manages the files.
create function private.space_share_links_caller(p_team uuid, p_materials uuid[])
returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := auth.uid();
begin
  if v_actor is null or not private.team_profile_active(v_actor)
     or not private.can(p_team, 'view', v_actor) then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
  if p_materials is null or cardinality(p_materials) not between 1 and 500
     or array_position(p_materials, null) is not null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.teams team
    where team.id = p_team and team.status = 'active' and team.storage_backend = 'r2'
  ) then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  return private.can(p_team, 'edit', v_actor);
end;
$$;

-- The mark on a file and whether a folder has anything to close: only items with an open link.
create function public.space_share_links_open(p_team uuid, p_materials uuid[])
returns table (material_id uuid, open_count integer, closable_count integer)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_manages boolean := private.space_share_links_caller(p_team, p_materials);
begin
  return query
  select held.holder, count(*)::integer,
    (count(*) filter (where v_manages or link.created_by = auth.uid()))::integer
  from private.space_share_links_held(p_team, p_materials) held
  join public.space_share_links link on link.id = held.link_id
  join public.team_materials material on material.id = link.material_id
  where material.lifecycle = 'active'
  group by held.holder;
end;
$$;

-- What the confirmation says before anything is closed.
create function public.space_share_links_count(p_team uuid, p_materials uuid[])
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_manages boolean := private.space_share_links_caller(p_team, p_materials);
  v_mine text[];
  v_open integer;
  v_ads integer := 0;
begin
  select count(*)::integer,
    coalesce(array_agg(link.token) filter (where v_manages or link.created_by = auth.uid()), '{}')
  into v_open, v_mine
  from public.space_share_links link
  join public.team_materials material on material.id = link.material_id
  where link.id in (select held.link_id from private.space_share_links_held(p_team, p_materials) held)
    and material.lifecycle = 'active';
  if cardinality(v_mine) > 0 then
    select count(*)::integer into v_ads
    from private.space_share_tokens_in_ads(p_team) ads where ads.token = any (v_mine);
  end if;
  return jsonb_build_object(
    'closable', cardinality(v_mine) - v_ads,
    'inAds', v_ads,
    'notYours', v_open - cardinality(v_mine)
  );
end;
$$;

-- One portion. `closed` is everything this press has closed so far, so a repeated call after a lost
-- answer says the same; `closedNow` is this portion alone, files in the trash included, and tells
-- whether going on helps; `remaining` is what the next portion will take. What the folder holds is
-- read again every time: a file added meanwhile is closed, one moved out is not.
create function public.space_share_links_close(
  p_team uuid,
  p_materials uuid[],
  p_request uuid,
  p_include_ads boolean default false
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := auth.uid();
  v_manages boolean := private.space_share_links_caller(p_team, p_materials);
  v_due uuid[];
  v_ads text[] := '{}';
  v_now integer;
  v_closed integer;
  v_remaining integer;
  v_left_ads integer;
  v_not_yours integer;
begin
  if p_request is null or p_include_ads is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select coalesce(array_agg(link.id), '{}') into v_due
  from public.space_share_links link
  where link.id in (select held.link_id from private.space_share_links_held(p_team, p_materials) held)
    and (v_manages or link.created_by = v_actor);
  -- Nothing to set apart when the person closes those as well.
  if cardinality(v_due) > 0 and not p_include_ads then
    v_ads := array(
      select ads.token from private.space_share_tokens_in_ads(p_team) ads
      join public.space_share_links link on link.token = ads.token
      where link.id = any (v_due)
    );
  end if;
  with portion as (
    select link.id from public.space_share_links link
    where link.id = any (v_due) and link.revoked_at is null
      and (p_include_ads or link.token <> all (v_ads))
    order by link.id
    limit 500
    for update
  )
  update public.space_share_links link
     set revoked_at = clock_timestamp(), revoked_by = v_actor, close_request = p_request
    from portion
   where link.id = portion.id;
  get diagnostics v_now = row_count;

  select count(*)::integer into v_closed
  from public.space_share_links link
  join public.team_materials material on material.id = link.material_id
  where link.close_request = p_request and link.team_id = p_team and link.revoked_by = v_actor
    and material.lifecycle = 'active';
  select
    (count(*) filter (where (v_manages or link.created_by = v_actor)
      and (p_include_ads or link.token <> all (v_ads))))::integer,
    (count(*) filter (where material.lifecycle = 'active'
      and (v_manages or link.created_by = v_actor)
      and not p_include_ads and link.token = any (v_ads)))::integer,
    (count(*) filter (where material.lifecycle = 'active'
      and not (v_manages or link.created_by is not distinct from v_actor)))::integer
  into v_remaining, v_left_ads, v_not_yours
  from public.space_share_links link
  join public.team_materials material on material.id = link.material_id
  where link.id in (select held.link_id from private.space_share_links_held(p_team, p_materials) held);
  return jsonb_build_object(
    'closed', v_closed, 'closedNow', v_now, 'remaining', v_remaining, 'inAds', v_left_ads, 'notYours', v_not_yours
  );
end;
$$;

revoke all on function private.space_share_links_held(uuid, uuid[])
  from public, anon, authenticated, service_role;
revoke all on function private.space_share_tokens_in_ads(uuid)
  from public, anon, authenticated, service_role;
revoke all on function private.space_share_links_caller(uuid, uuid[])
  from public, anon, authenticated, service_role;
revoke all on function public.space_share_links_open(uuid, uuid[]) from public, anon, authenticated;
revoke all on function public.space_share_links_count(uuid, uuid[]) from public, anon, authenticated;
revoke all on function public.space_share_links_close(uuid, uuid[], uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.space_share_links_open(uuid, uuid[]) to authenticated;
grant execute on function public.space_share_links_count(uuid, uuid[]) to authenticated;
grant execute on function public.space_share_links_close(uuid, uuid[], uuid, boolean) to authenticated;

commit;
