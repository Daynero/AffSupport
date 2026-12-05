-- 081, owner 2026-12-05: «Змінене вручну оновлення не перезаписує — прибери це з таблиці і логіку
-- цю прибери, і щоб можна було змінювати айді вручну, але при автооновленні все перезаписується.»
--
-- An edit in the catalog sheet editor is one-off now. The save still writes its cells into the
-- feed or the sheet at once; it no longer pins them, and the next update rebuilds every cell as
-- it did before the editor existed. The ID column can be typed into like the others.
--
-- * The pins already taken are deleted. The table stays (dropping it would break a worker still
--   on the previous build for the minutes a release takes); nothing writes it any more.
-- * service_catalog_sheet_pins answers no pins and service_record_catalog_sheet_autos does
--   nothing: a round on the previous build reads none and records none.
-- * «Restore a row» writes `in stock` itself, where it used to give a pin back.
-- * What needs the catalog's rows — IDs told apart, one product still shown — is checked by the
--   writer (drive-ops), which reads them; this function cannot.
--
-- No begin/commit of its own: a rollback rehearsal on the beta database stays a rehearsal.

delete from public.team_catalog_sheet_pins;

create or replace function private.catalog_sheet_value_ok(p_column text, p_value text)
returns boolean language sql immutable set search_path = '' as $$
  select case p_column
    when 'id' then char_length(p_value) between 1 and 100 and btrim(p_value) <> '' and p_value !~ '[[:cntrl:]]'
    when 'title' then char_length(p_value) between 1 and 200 and btrim(p_value) <> '' and p_value !~ '[[:cntrl:]]'
    when 'description' then char_length(p_value) <= 9999 and p_value !~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]'
    when 'price' then p_value ~ '^[0-9]{1,9}([.,][0-9]{1,2})? [A-Z]{3}$'
    when 'link' then char_length(p_value) <= 2000 and p_value ~* '^https?://[^[:space:]]+$'
    when 'image_link' then char_length(p_value) <= 2000 and p_value ~* '^https?://[^[:space:]]+$'
    when 'availability' then p_value in ('out of stock', 'in stock')
    else false end;
$$;

-- Edits carry no previous pins any more (`before` is empty); a failed edit has nothing to restore.
create or replace function private.restore_catalog_sheet_pins(p_edit uuid)
returns void language sql security definer set search_path = '' as $$
  select null::void;
$$;

create or replace function public.service_catalog_sheet_context(p_team uuid, p_catalog uuid, p_actor uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if p_actor is null or private.can(p_team, 'edit', p_actor) is not true then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  return private.catalog_sheet_location(p_team, p_catalog) || jsonb_build_object(
    'catalogId', p_catalog,
    'busy', private.catalog_sheet_busy(p_catalog),
    'revision', private.catalog_sheet_revision(p_catalog),
    'pins', '[]'::jsonb);
end $$;

-- Accept one save: check it, take the catalog's lease, record what to write. A repeated edit id
-- answers with the edit it already is (a resumed attempt takes the lease again once the previous
-- attempt's has run out).
create or replace function public.service_begin_catalog_sheet_edit(
  p_team uuid, p_catalog uuid, p_actor uuid, p_edit uuid, p_owner text, p_request jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  e private.catalog_sheet_edits%rowtype;
  c public.team_product_catalogs%rowtype;
  location jsonb;
  change jsonb;
  target text;
  r integer;
  col text;
  seen jsonb := '[]'::jsonb;
  writes jsonb := '[]'::jsonb;
  changed integer := 0; removed integer := 0; restored integer := 0;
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
  -- Rows are only ever added at the end, so positions read before a round are still the same
  -- products after it; the revision moves with saves.
  if coalesce(p_request ->> 'revision', '') <> private.catalog_sheet_revision(p_catalog) then
    raise exception 'SOURCE_CHANGED' using errcode = 'PT409';
  end if;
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
    target := change ->> 'value';
    -- A missing column or value makes the test NULL, never a pass: NULL is a refusal here.
    if coalesce(
         r >= (p_request ->> 'productCount')::integer
         or col not in ('id', 'title', 'description', 'availability', 'price', 'link', 'image_link')
         or (col = 'image_link' and location ->> 'kind' = 'image')
         or seen @> jsonb_build_array(jsonb_build_object('row', r, 'column', col))
         or jsonb_typeof(change -> 'value') is distinct from 'string'
         or not private.catalog_sheet_value_ok(col, target),
       true) then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
    seen := seen || jsonb_build_array(jsonb_build_object('row', r, 'column', col));
    if col = 'availability' and target = 'out of stock' then removed := removed + 1;
    elsif col = 'availability' then restored := restored + 1;
    else changed := changed + 1; end if;
    writes := writes || jsonb_build_array(jsonb_build_object('row', r, 'column', col, 'value', target));
  end loop;

  insert into private.catalog_sheet_edits
    (edit_id, team_id, catalog_material_id, actor_id, state, product_count, writes, before, counts,
     lease_owner, lease_until, attempts, settled_at)
  values (p_edit, p_team, p_catalog, p_actor, 'accepted',
    (p_request ->> 'productCount')::integer, writes, '[]'::jsonb,
    jsonb_build_object('changed', changed, 'reverted', 0, 'removed', removed, 'restored', restored),
    p_owner, clock_timestamp() + interval '90 seconds', 1, null);
  update public.team_catalog_updater_items
  set lease_owner = 'catalog-sheet-edit:' || p_edit::text,
      lease_expires_at = clock_timestamp() + interval '90 seconds'
  where catalog_material_id = p_catalog;
  return private.catalog_sheet_plan(p_edit) || location
    || jsonb_build_object('receipt', private.catalog_sheet_receipt(p_edit));
end $$;

-- A round on the previous build asks for pins and records what it built for them: none, nothing.
create or replace function public.service_catalog_sheet_pins(p_catalog uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select '[]'::jsonb;
$$;

create or replace function public.service_record_catalog_sheet_autos(p_catalog uuid, p_autos jsonb)
returns void language sql security definer set search_path = '' as $$
  select null::void;
$$;
