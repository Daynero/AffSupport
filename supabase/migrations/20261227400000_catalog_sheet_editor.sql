-- 081: the catalog sheet editor.
--
-- A person changes cells of a catalog's products (the feed of an R2 space, the Google sheet of a
-- Drive space). What they change is pinned: every update writes their value into that cell until
-- they give it back. «Remove a row» pins availability to «out of stock» — Meta does not show such
-- a product in ads, and the catalog keeps its rows, IDs and video links.
--
-- Pins are keyed by the product's position: updates mint new IDs, while a position never moves.
--
-- A save is a durable edit: accepted here under the catalog's updater lease (rounds skip a leased
-- catalog), written by drive-ops, settled here. The pins are written when the edit is accepted,
-- so whichever writes the catalog next — the save itself, its recovery or a round — writes them;
-- a definite refusal before any write gives the previous pins back.
--
-- No begin/commit of its own: a rollback rehearsal on the beta database stays a rehearsal.

create table public.team_catalog_sheet_pins (
  catalog_material_id uuid not null
    references public.team_product_catalogs(material_id) on delete cascade,
  team_id uuid not null,
  row_index integer not null check (row_index between 0 and 9999),
  column_key text not null
    check (column_key in ('title', 'description', 'availability', 'price', 'link', 'image_link')),
  value text not null check (char_length(value) <= 9999),
  auto_value text check (auto_value is null or char_length(auto_value) <= 20000),
  pinned_by uuid,
  pinned_at timestamptz not null default clock_timestamp(),
  edit_id uuid not null,
  primary key (catalog_material_id, row_index, column_key),
  check (column_key <> 'availability' or value = 'out of stock')
);
alter table public.team_catalog_sheet_pins enable row level security;
revoke all on table public.team_catalog_sheet_pins from public, anon, authenticated;
create trigger task_cleanup_reference_fence
  before insert or update on public.team_catalog_sheet_pins
  for each row execute function private.guard_task_cleanup_reference();

create table private.catalog_sheet_edits (
  edit_id uuid primary key,
  team_id uuid not null,
  catalog_material_id uuid not null
    references public.team_product_catalogs(material_id) on delete cascade,
  actor_id uuid not null,
  state text not null check (state in ('accepted', 'saved', 'failed', 'abandoned')),
  product_count integer not null check (product_count between 1 and 10000),
  writes jsonb not null check (jsonb_typeof(writes) = 'array'),
  before jsonb not null check (jsonb_typeof(before) = 'array'),
  counts jsonb not null check (jsonb_typeof(counts) = 'object'),
  lease_owner text,
  lease_until timestamptz,
  attempts integer not null default 0,
  error_code text check (error_code is null or error_code ~ '^[A-Z_]{2,64}$'),
  recovered boolean not null default false,
  accepted_at timestamptz not null default clock_timestamp(),
  settled_at timestamptz
);
create index catalog_sheet_edits_catalog on private.catalog_sheet_edits (catalog_material_id, accepted_at desc);
create index catalog_sheet_edits_open on private.catalog_sheet_edits (lease_until) where state = 'accepted';
revoke all on table private.catalog_sheet_edits from public, anon, authenticated;
create trigger task_cleanup_reference_fence
  before insert or update on private.catalog_sheet_edits
  for each row execute function private.guard_task_cleanup_reference();

-- Where the catalog's sheet lives, or a refusal: NOT_FOUND (gone, trashed), DRIVE_UNAVAILABLE
-- (its Drive connection is not connected).
create function private.catalog_sheet_location(p_team uuid, p_catalog uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  c public.team_product_catalogs%rowtype;
  m public.team_materials%rowtype;
  d public.team_drive_connections%rowtype;
begin
  select * into c from public.team_product_catalogs where material_id = p_catalog and team_id = p_team;
  select * into m from public.team_materials where id = p_catalog and team_id = p_team;
  if c.material_id is null or m.id is null or m.lifecycle <> 'active' then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if m.connection_id is null then
    if c.feed_id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
    return jsonb_build_object(
      'backend', 'r2', 'feedId', c.feed_id, 'productCount', c.product_count,
      'kind', case when c.settings_snapshot ->> '_catalogCreativeKind' = 'image' then 'image' else 'video' end);
  end if;
  select * into d from public.team_drive_connections where id = m.connection_id and team_id = p_team;
  if d.id is null or d.state <> 'connected' or m.drive_file_id is null then
    raise exception 'DRIVE_UNAVAILABLE' using errcode = 'PT409';
  end if;
  return jsonb_build_object(
    'backend', 'drive', 'fileId', m.drive_file_id, 'resourceKey', m.resource_key,
    'credentialId', d.credential_id, 'rootFolderId', d.root_folder_id,
    'productCount', c.product_count,
    'kind', case when c.settings_snapshot ->> '_catalogCreativeKind' = 'image' then 'image' else 'video' end);
end $$;

-- Something else may write the catalog's sheet now: a round or a variants pass holds the lease,
-- the catalog awaits reconciliation, a video publication is writing, or another save is open.
create function private.catalog_sheet_busy(p_catalog uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
      select 1 from public.team_catalog_updater_items i
      where i.catalog_material_id = p_catalog
        and (i.reconciliation_required
          or (i.lease_expires_at > clock_timestamp()
              and coalesce(i.lease_owner, '') not like 'catalog-sheet-edit:%')))
    or exists (select 1 from private.catalog_update_reconciliations r where r.catalog_material_id = p_catalog)
    or exists (
      select 1 from private.catalog_video_publication_jobs j
      where j.catalog_material_id = p_catalog
        and j.state in ('preparing', 'applying', 'verifying', 'unknown', 'cancel_requested'))
    or exists (
      select 1 from private.catalog_sheet_edits e
      where e.catalog_material_id = p_catalog and e.state = 'accepted');
$$;

create function private.catalog_sheet_revision(p_catalog uuid)
returns text language sql stable security definer set search_path = '' as $$
  select coalesce((
    select e.edit_id::text from private.catalog_sheet_edits e
    where e.catalog_material_id = p_catalog and e.state = 'saved'
    order by e.settled_at desc, e.edit_id desc limit 1), '');
$$;

create function private.catalog_sheet_receipt(p_edit uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'editId', e.edit_id, 'state', case when e.state = 'abandoned' then 'failed' else e.state end,
    'errorCode', case when e.state = 'saved' then null
                      when e.state = 'abandoned' then coalesce(e.error_code, 'PROCESS_RESULT_UNCERTAIN')
                      when e.state = 'failed' then coalesce(e.error_code, 'PROCESS_RESULT_UNCERTAIN')
                      else e.error_code end,
    'revision', private.catalog_sheet_revision(e.catalog_material_id))
  from private.catalog_sheet_edits e where e.edit_id = p_edit;
$$;

-- The plan a writer carries: the cells to write and where the sheet lives.
create function private.catalog_sheet_plan(p_edit uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'editId', e.edit_id, 'teamId', e.team_id, 'catalogId', e.catalog_material_id,
    'actorId', e.actor_id, 'state', e.state, 'productCount', e.product_count,
    'writes', e.writes, 'leaseOwner', e.lease_owner)
  from private.catalog_sheet_edits e where e.edit_id = p_edit;
$$;

-- The previous pins of an edit back in place (a refusal before any write, or an abandoned edit).
create function private.restore_catalog_sheet_pins(p_edit uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare e private.catalog_sheet_edits%rowtype; entry jsonb;
begin
  select * into e from private.catalog_sheet_edits where edit_id = p_edit;
  for entry in select value from jsonb_array_elements(e.before) loop
    delete from public.team_catalog_sheet_pins
    where catalog_material_id = e.catalog_material_id
      and row_index = (entry ->> 'row')::integer and column_key = entry ->> 'column';
    if jsonb_typeof(entry -> 'pin') = 'object' then
      insert into public.team_catalog_sheet_pins
        (catalog_material_id, team_id, row_index, column_key, value, auto_value, pinned_by, pinned_at, edit_id)
      values (e.catalog_material_id, e.team_id, (entry ->> 'row')::integer, entry ->> 'column',
        entry -> 'pin' ->> 'value', entry -> 'pin' ->> 'auto', (entry -> 'pin' ->> 'by')::uuid,
        (entry -> 'pin' ->> 'at')::timestamptz, (entry -> 'pin' ->> 'edit')::uuid);
    end if;
  end loop;
end $$;

create function private.release_catalog_sheet_lease(p_edit uuid, p_catalog uuid)
returns void language sql security definer set search_path = '' as $$
  update public.team_catalog_updater_items
  set lease_owner = null, lease_expires_at = null
  where catalog_material_id = p_catalog and lease_owner = 'catalog-sheet-edit:' || p_edit::text;
$$;

-- The value a cell may hold, or a refusal (the editor applies the same rules first).
create function private.catalog_sheet_value_ok(p_column text, p_value text)
returns boolean language sql immutable set search_path = '' as $$
  select case p_column
    when 'title' then char_length(p_value) between 1 and 200 and btrim(p_value) <> '' and p_value !~ '[[:cntrl:]]'
    when 'description' then char_length(p_value) <= 9999 and p_value !~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]'
    when 'price' then p_value ~ '^[0-9]{1,9}([.,][0-9]{1,2})? [A-Z]{3}$'
    when 'link' then char_length(p_value) <= 2000 and p_value ~* '^https?://[^[:space:]]+$'
    when 'image_link' then char_length(p_value) <= 2000 and p_value ~* '^https?://[^[:space:]]+$'
    when 'availability' then p_value = 'out of stock'
    else false end;
$$;

create function public.service_catalog_sheet_context(p_team uuid, p_catalog uuid, p_actor uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if p_actor is null or private.can(p_team, 'edit', p_actor) is not true then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  return private.catalog_sheet_location(p_team, p_catalog) || jsonb_build_object(
    'catalogId', p_catalog,
    'busy', private.catalog_sheet_busy(p_catalog),
    'revision', private.catalog_sheet_revision(p_catalog),
    'pins', coalesce((
      select jsonb_agg(jsonb_build_object('row', p.row_index, 'column', p.column_key, 'auto', p.auto_value)
        order by p.row_index, p.column_key)
      from public.team_catalog_sheet_pins p where p.catalog_material_id = p_catalog), '[]'::jsonb));
end $$;

-- Accept one save: check it, pin its cells, take the catalog's lease, record what to write.
-- A repeated edit id answers with the edit it already is (a resumed attempt takes the lease
-- again once the previous attempt's has run out).
create function public.service_begin_catalog_sheet_edit(
  p_team uuid, p_catalog uuid, p_actor uuid, p_edit uuid, p_owner text, p_request jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  e private.catalog_sheet_edits%rowtype;
  c public.team_product_catalogs%rowtype;
  location jsonb;
  change jsonb;
  existing public.team_catalog_sheet_pins%rowtype;
  current_value text;
  target text;
  auto text;
  r integer;
  col text;
  writes jsonb := '[]'::jsonb;
  before jsonb := '[]'::jsonb;
  changed integer := 0; reverted integer := 0; removed integer := 0; restored integer := 0;
  live integer;
begin
  if p_actor is null or private.can(p_team, 'edit', p_actor) is not true then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_edit is null or p_owner is null or p_owner !~ '^[A-Za-z0-9:_-]{1,128}$'
     or jsonb_typeof(p_request) <> 'object' or jsonb_typeof(p_request -> 'changes') <> 'array'
     or jsonb_array_length(p_request -> 'changes') not between 1 and 400 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- One save of a catalog at a time; a round's claim does not wait on this lock.
  select * into c from public.team_product_catalogs
  where material_id = p_catalog and team_id = p_team for update;
  if c.material_id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;

  select * into e from private.catalog_sheet_edits where edit_id = p_edit for update;
  if e.edit_id is not null then
    if e.team_id <> p_team or e.catalog_material_id <> p_catalog or e.actor_id <> p_actor then
      raise exception 'PERMISSION_DENIED' using errcode = '42501';
    end if;
    if e.state = 'accepted' and (e.lease_until is null or e.lease_until <= clock_timestamp()) then
      update public.team_catalog_updater_items
      set lease_owner = 'catalog-sheet-edit:' || p_edit::text,
          lease_expires_at = clock_timestamp() + interval '90 seconds'
      where catalog_material_id = p_catalog
        and (lease_expires_at is null or lease_expires_at <= clock_timestamp()
             or lease_owner = 'catalog-sheet-edit:' || p_edit::text);
      update private.catalog_sheet_edits
      set lease_owner = p_owner, lease_until = clock_timestamp() + interval '90 seconds',
          attempts = attempts + 1
      where edit_id = p_edit;
    end if;
    return private.catalog_sheet_plan(p_edit) || private.catalog_sheet_location(p_team, p_catalog)
      || jsonb_build_object('receipt', private.catalog_sheet_receipt(p_edit));
  end if;

  location := private.catalog_sheet_location(p_team, p_catalog);
  if private.catalog_sheet_busy(p_catalog) then
    raise exception 'WRONG_STATE' using errcode = 'PT409';
  end if;
  if coalesce(p_request ->> 'revision', '') <> private.catalog_sheet_revision(p_catalog) then
    raise exception 'SOURCE_CHANGED' using errcode = 'PT409';
  end if;
  -- Rows are only ever added at the end, so positions read before a round are still the same
  -- products after it.
  if (p_request ->> 'productCount') !~ '^[0-9]{1,5}$'
     or (p_request ->> 'productCount')::integer not between 1 and c.product_count then
    raise exception 'SOURCE_CHANGED' using errcode = 'PT409';
  end if;

  for change in select value from jsonb_array_elements(p_request -> 'changes') loop
    if jsonb_typeof(change -> 'row') <> 'number' or (change ->> 'row') !~ '^[0-9]{1,4}$' then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
    r := (change ->> 'row')::integer;
    col := change ->> 'column';
    if r >= (p_request ->> 'productCount')::integer
       or col not in ('title', 'description', 'availability', 'price', 'link', 'image_link')
       or (col = 'image_link' and location ->> 'kind' = 'image')
       or before @> jsonb_build_array(jsonb_build_object('row', r, 'column', col)) then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
    select * into existing from public.team_catalog_sheet_pins
    where catalog_material_id = p_catalog and row_index = r and column_key = col;
    before := before || jsonb_build_array(jsonb_build_object('row', r, 'column', col, 'pin',
      case when existing.row_index is null then null else jsonb_build_object(
        'value', existing.value, 'auto', existing.auto_value, 'by', existing.pinned_by,
        'at', existing.pinned_at, 'edit', existing.edit_id) end));
    select x ->> 'value' into current_value
    from jsonb_array_elements(coalesce(p_request -> 'current', '[]'::jsonb)) x
    where (x ->> 'row') = r::text and x ->> 'column' = col limit 1;
    if current_value is not null and char_length(current_value) > 20000 then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
    auto := case when existing.row_index is not null then existing.auto_value else current_value end;

    if (change -> 'revert') = 'true'::jsonb then
      if existing.row_index is null then continue; end if;
      delete from public.team_catalog_sheet_pins
      where catalog_material_id = p_catalog and row_index = r and column_key = col;
      -- An unknown automatic value is left to the next round; availability's is «in stock».
      target := coalesce(auto, case when col = 'availability' then 'in stock' end);
      if target is not null then
        writes := writes || jsonb_build_array(jsonb_build_object('row', r, 'column', col, 'value', target));
      end if;
      if col = 'availability' then restored := restored + 1; else reverted := reverted + 1; end if;
      continue;
    end if;

    target := change ->> 'value';
    if target is null or not private.catalog_sheet_value_ok(col, target) then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
    if auto is not null and target = auto then
      -- The automatic value typed back is no pin.
      delete from public.team_catalog_sheet_pins
      where catalog_material_id = p_catalog and row_index = r and column_key = col;
      if existing.row_index is not null then reverted := reverted + 1; end if;
    else
      insert into public.team_catalog_sheet_pins
        (catalog_material_id, team_id, row_index, column_key, value, auto_value, pinned_by, edit_id)
      values (p_catalog, p_team, r, col, target, auto, p_actor, p_edit)
      on conflict (catalog_material_id, row_index, column_key) do update
      set value = excluded.value, pinned_by = excluded.pinned_by,
          pinned_at = clock_timestamp(), edit_id = excluded.edit_id;
      if col = 'availability' then removed := removed + 1; else changed := changed + 1; end if;
    end if;
    writes := writes || jsonb_build_array(jsonb_build_object('row', r, 'column', col, 'value', target));
  end loop;

  -- At least one product stays shown.
  select count(*) into live from public.team_catalog_sheet_pins
  where catalog_material_id = p_catalog and column_key = 'availability' and row_index < c.product_count;
  if live >= c.product_count then raise exception 'INVALID_INPUT' using errcode = '22023'; end if;

  insert into private.catalog_sheet_edits
    (edit_id, team_id, catalog_material_id, actor_id, state, product_count, writes, before, counts,
     lease_owner, lease_until, attempts, settled_at)
  values (p_edit, p_team, p_catalog, p_actor,
    case when jsonb_array_length(writes) = 0 then 'saved' else 'accepted' end,
    (p_request ->> 'productCount')::integer, writes, before,
    jsonb_build_object('changed', changed, 'reverted', reverted, 'removed', removed, 'restored', restored),
    case when jsonb_array_length(writes) = 0 then null else p_owner end,
    case when jsonb_array_length(writes) = 0 then null else clock_timestamp() + interval '90 seconds' end,
    1,
    case when jsonb_array_length(writes) = 0 then clock_timestamp() end);
  if jsonb_array_length(writes) > 0 then
    update public.team_catalog_updater_items
    set lease_owner = 'catalog-sheet-edit:' || p_edit::text,
        lease_expires_at = clock_timestamp() + interval '90 seconds'
    where catalog_material_id = p_catalog;
  end if;
  return private.catalog_sheet_plan(p_edit) || location
    || jsonb_build_object('receipt', private.catalog_sheet_receipt(p_edit));
end $$;

-- p_outcome: 'saved' (written and read back), 'failed' (refused before anything was written:
-- the previous pins come back), 'retry' (the outcome is not known: the background pass resumes).
create function public.service_settle_catalog_sheet_edit(
  p_edit uuid, p_owner text, p_outcome text, p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare e private.catalog_sheet_edits%rowtype;
begin
  if p_outcome not in ('saved', 'failed', 'retry')
     or (p_code is not null and p_code !~ '^[A-Z_]{2,64}$') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select * into e from private.catalog_sheet_edits where edit_id = p_edit for update;
  if e.edit_id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if e.state <> 'accepted' then return private.catalog_sheet_receipt(p_edit); end if;
  if e.lease_owner is distinct from p_owner then
    raise exception 'WRONG_STATE' using errcode = 'PT409';
  end if;
  if p_outcome = 'saved' then
    update private.catalog_sheet_edits
    set state = 'saved', error_code = null, settled_at = clock_timestamp(),
        lease_owner = null, lease_until = null
    where edit_id = p_edit;
    perform private.release_catalog_sheet_lease(p_edit, e.catalog_material_id);
  elsif p_outcome = 'failed' then
    perform private.restore_catalog_sheet_pins(p_edit);
    update private.catalog_sheet_edits
    set state = 'failed', error_code = coalesce(p_code, 'PROCESS_RESULT_UNCERTAIN'),
        settled_at = clock_timestamp(), lease_owner = null, lease_until = null
    where edit_id = p_edit;
    perform private.release_catalog_sheet_lease(p_edit, e.catalog_material_id);
  else
    -- The catalog stays leased to this edit until the lease runs out; the background pass
    -- takes it from there. Rounds never write half a save meanwhile.
    update private.catalog_sheet_edits
    set error_code = p_code, lease_owner = null, lease_until = clock_timestamp()
    where edit_id = p_edit;
  end if;
  return private.catalog_sheet_receipt(p_edit);
end $$;

create function public.service_catalog_sheet_edit_status(
  p_team uuid, p_catalog uuid, p_actor uuid, p_edit uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare e private.catalog_sheet_edits%rowtype;
begin
  if p_actor is null or private.can(p_team, 'edit', p_actor) is not true then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  select * into e from private.catalog_sheet_edits
  where edit_id = p_edit and team_id = p_team and catalog_material_id = p_catalog;
  if e.edit_id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  return private.catalog_sheet_receipt(p_edit);
end $$;

-- The background pass: edits whose writer went away. Each one comes back with the catalog
-- leased to the pass; one that cannot be located any more is settled as failed here. A save
-- still open after a day is given up and its previous pins come back.
create function public.service_due_catalog_sheet_edits(p_owner text, p_limit integer default 3)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare e private.catalog_sheet_edits%rowtype; result jsonb := '[]'::jsonb; location jsonb; taken integer;
begin
  if p_owner is null or p_owner !~ '^[A-Za-z0-9:_-]{1,128}$' or p_limit not between 1 and 10 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  for e in
    select * from private.catalog_sheet_edits
    where state = 'accepted' and accepted_at < clock_timestamp() - interval '24 hours'
    for update skip locked
  loop
    perform private.restore_catalog_sheet_pins(e.edit_id);
    update private.catalog_sheet_edits
    set state = 'abandoned', settled_at = clock_timestamp(), lease_owner = null, lease_until = null,
        error_code = coalesce(error_code, 'PROCESS_RESULT_UNCERTAIN')
    where edit_id = e.edit_id;
    perform private.release_catalog_sheet_lease(e.edit_id, e.catalog_material_id);
  end loop;
  for e in
    select * from private.catalog_sheet_edits
    where state = 'accepted' and (lease_until is null or lease_until <= clock_timestamp())
    order by accepted_at limit p_limit
    for update skip locked
  loop
    begin
      location := private.catalog_sheet_location(e.team_id, e.catalog_material_id);
    exception when others then
      perform private.restore_catalog_sheet_pins(e.edit_id);
      update private.catalog_sheet_edits
      set state = 'failed', error_code = case when sqlerrm ~ '^[A-Z_]{2,64}$' then sqlerrm else 'NOT_FOUND' end,
          settled_at = clock_timestamp(), lease_owner = null, lease_until = null
      where edit_id = e.edit_id;
      perform private.release_catalog_sheet_lease(e.edit_id, e.catalog_material_id);
      continue;
    end;
    update public.team_catalog_updater_items
    set lease_owner = 'catalog-sheet-edit:' || e.edit_id::text,
        lease_expires_at = clock_timestamp() + interval '90 seconds'
    where catalog_material_id = e.catalog_material_id
      and (lease_expires_at is null or lease_expires_at <= clock_timestamp()
           or lease_owner = 'catalog-sheet-edit:' || e.edit_id::text);
    get diagnostics taken = row_count;
    -- Someone else (a round) holds the catalog: it writes the pins anyway; try again later.
    if taken = 0 and exists (select 1 from public.team_catalog_updater_items
                             where catalog_material_id = e.catalog_material_id) then
      continue;
    end if;
    update private.catalog_sheet_edits
    set lease_owner = p_owner, lease_until = clock_timestamp() + interval '90 seconds',
        attempts = attempts + 1, recovered = true
    where edit_id = e.edit_id;
    result := result || jsonb_build_array(private.catalog_sheet_plan(e.edit_id) || location);
  end loop;
  return result;
end $$;

-- What a round writes over its rebuilt rows.
create function public.service_catalog_sheet_pins(p_catalog uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('row', p.row_index, 'column', p.column_key, 'value', p.value)
    order by p.row_index, p.column_key), '[]'::jsonb)
  from public.team_catalog_sheet_pins p where p.catalog_material_id = p_catalog;
$$;

-- What the round built for its pinned cells: the value a pin given back restores.
create function public.service_record_catalog_sheet_autos(p_catalog uuid, p_autos jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if jsonb_typeof(p_autos) <> 'array' or jsonb_array_length(p_autos) > 20000 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  update public.team_catalog_sheet_pins p
  set auto_value = a.value ->> 'value'
  from jsonb_array_elements(p_autos) a
  where p.catalog_material_id = p_catalog
    and p.row_index::text = a.value ->> 'row' and p.column_key = a.value ->> 'column'
    and jsonb_typeof(a.value -> 'value') = 'string'
    and char_length(a.value ->> 'value') <= 20000
    and p.auto_value is distinct from a.value ->> 'value';
end $$;

revoke all on function
  private.catalog_sheet_location(uuid, uuid), private.catalog_sheet_busy(uuid),
  private.catalog_sheet_revision(uuid), private.catalog_sheet_receipt(uuid),
  private.catalog_sheet_plan(uuid), private.restore_catalog_sheet_pins(uuid),
  private.release_catalog_sheet_lease(uuid, uuid), private.catalog_sheet_value_ok(text, text)
  from public, anon, authenticated, service_role;
revoke all on function
  public.service_catalog_sheet_context(uuid, uuid, uuid),
  public.service_begin_catalog_sheet_edit(uuid, uuid, uuid, uuid, text, jsonb),
  public.service_settle_catalog_sheet_edit(uuid, text, text, text),
  public.service_catalog_sheet_edit_status(uuid, uuid, uuid, uuid),
  public.service_due_catalog_sheet_edits(text, integer),
  public.service_catalog_sheet_pins(uuid),
  public.service_record_catalog_sheet_autos(uuid, jsonb)
  from public, anon, authenticated;
grant execute on function
  public.service_catalog_sheet_context(uuid, uuid, uuid),
  public.service_begin_catalog_sheet_edit(uuid, uuid, uuid, uuid, text, jsonb),
  public.service_settle_catalog_sheet_edit(uuid, text, text, text),
  public.service_catalog_sheet_edit_status(uuid, uuid, uuid, uuid),
  public.service_due_catalog_sheet_edits(text, integer),
  public.service_catalog_sheet_pins(uuid),
  public.service_record_catalog_sheet_autos(uuid, jsonb)
  to service_role;

-- 031: what an agent reads to explain a save; never a cell's value.
create view public.analytics_catalog_sheet_edits with (security_barrier = true) as
  select e.edit_id, e.team_id, e.catalog_material_id, e.actor_id, e.state, e.error_code, e.counts,
         e.attempts, e.recovered, e.product_count, jsonb_array_length(e.writes) cells_written,
         e.accepted_at, e.settled_at
  from private.catalog_sheet_edits e;
revoke all on public.analytics_catalog_sheet_edits from public, anon, authenticated, service_role;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'wishly_analytics_ro') then
    grant select on public.analytics_catalog_sheet_edits to wishly_analytics_ro;
  end if;
end $$;
