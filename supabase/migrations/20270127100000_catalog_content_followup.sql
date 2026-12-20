-- 091 wave 5, after the live check on the beta (2026-12-20): a follow-up of 20270126100000
-- (already applied there). Only these functions are replaced; nothing else of it changes.
--
-- 1. A repeat of a settled change or undo answers from the journal before taking any lock: a
--    repeated undo had waited on the catalog's row lock (`catalog_content_hold`, its `for update`)
--    until the request's deadline (71.5 s on the beta). And the hold's wait is bounded (5 s →
--    «updating») for everything else.
-- 2. The receipt's `undoable` is what an undo would do now: false, with `undoBlocked`, when the
--    catalog is gone or a later change replaced what this one wrote.

-- The bodies replaced must be the 20270126100000 ones (a line of each that only they hold).
do $$
begin
  if not exists (select 1 from pg_catalog.pg_proc where proname = 'catalog_content_receipt'
                   and prosrc like '%''undoable'', e.kind <> ''undo''%')
     or not exists (select 1 from pg_catalog.pg_proc where proname = 'catalog_content_hold'
                      and prosrc like '%catalog_content_blocker(p_team, p_catalog, p_self)%')
     or not exists (select 1 from pg_catalog.pg_proc where proname = 'service_begin_catalog_content_change'
                      and prosrc like '%catalog_content_hold(p_team, p_catalog, p_change)%')
     or not exists (select 1 from pg_catalog.pg_proc where proname = 'service_begin_catalog_content_undo'
                      and prosrc like '%catalog_content_hold(p_team, o.catalog_material_id, p_undo)%') then
    raise exception 'CATALOG_CONTENT_BASE_CHANGED';
  end if;
end $$;

create or replace function private.catalog_content_receipt(p_change uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  -- 20270127100000: undoable says what an undo would do now — the same test it makes
  -- (`catalog_content_holds(after)`); `undoBlocked` names why not.
  with e as (
    select e.*,
      (e.kind <> 'undo' and e.state in ('applied', 'output_by_round', 'failed')
       and e.expires_at > clock_timestamp()) as open_to_undo
    from private.catalog_content_changes e where e.change_id = p_change),
  v as (
    select e.*,
      case when not e.open_to_undo then null
           when not exists (select 1 from public.team_materials m
                            where m.id = e.catalog_material_id and m.team_id = e.team_id
                              and m.lifecycle = 'active') then 'gone'
           when not private.catalog_content_holds(e.catalog_material_id, e.after) then 'changed_later'
      end as blocked
    from e)
  select jsonb_build_object(
    'changeId', e.change_id, 'catalogId', e.catalog_material_id, 'batchId', e.batch_id,
    'kind', e.kind, 'undoOf', e.undo_of,
    'state', case e.state when 'accepted' then 'output_pending' when 'failed' then 'refused' else e.state end,
    'code', e.error_code,
    'rows', coalesce((e.counts ->> 'changed')::integer, 0),
    'undoable', e.open_to_undo and e.blocked is null,
    'undoUntil', case when e.open_to_undo and e.blocked is null then e.expires_at end,
    'createdAt', e.created_at)
    || case when e.blocked is not null then jsonb_build_object('undoBlocked', e.blocked) else '{}'::jsonb end
  from v e;
$$;

create or replace function private.catalog_content_hold(p_team uuid, p_catalog uuid, p_self uuid default null)
returns text language plpgsql security definer set search_path = '' as $$
declare c public.team_product_catalogs%rowtype; m public.team_materials%rowtype;
begin
  -- 20270127100000: the catalog is waited for, but not without end — a long holder (a round's
  -- write, another session) answers «updating» after five seconds instead of hanging the request
  -- to its deadline. The setting is this transaction's only.
  perform pg_catalog.set_config('lock_timeout', '5s', true);
  begin
    select * into c from public.team_product_catalogs
    where material_id = p_catalog and team_id = p_team for update;
  exception when lock_not_available then
    return 'updating';
  end;
  if c.material_id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  select * into m from public.team_materials where id = p_catalog and team_id = p_team;
  if m.id is null or m.lifecycle <> 'active' then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if m.connection_id is not null then raise exception 'WRONG_STATE' using errcode = 'PT409'; end if;
  if c.feed_id is null then return 'creating'; end if;
  if not private.team_workspace_allowed(p_team) then
    raise exception 'SPACE_BLOCKED' using errcode = '42501';
  end if;
  begin
    perform 1 from public.team_catalog_update_profiles where catalog_material_id = p_catalog for update nowait;
    perform 1 from public.team_catalog_updater_items where catalog_material_id = p_catalog for update nowait;
    perform 1 from public.team_materials where id = p_catalog for update nowait;
  exception when lock_not_available then
    return 'updating';
  end;
  if exists (select 1 from public.team_catalog_updater_items
             where catalog_material_id = p_catalog and tariff_pause_id is not null) then
    raise exception 'SPACE_BLOCKED' using errcode = '42501';
  end if;
  return private.catalog_content_blocker(p_team, p_catalog, p_self);
end $$;

create or replace function public.service_begin_catalog_content_change(
  p_team uuid, p_actor uuid, p_catalog uuid, p_change uuid, p_batch uuid, p_owner text, p_request jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  e private.catalog_content_changes%rowtype;
  c public.team_product_catalogs%rowtype;
  refresh boolean;
  reason text;
  digest text;
  written jsonb;
  lease timestamptz;
begin
  perform private.catalog_content_require(p_team, p_actor);
  if p_catalog is null or p_change is null or p_batch is null
     or p_owner is null or p_owner !~ '^[A-Za-z0-9:_-]{1,128}$'
     or jsonb_typeof(p_request) is distinct from 'object'
     or p_request ->> 'kind' is null or p_request ->> 'kind' not in ('link', 'price', 'text')
     or jsonb_typeof(p_request -> 'params') is distinct from 'object'
     or jsonb_typeof(p_request -> 'patch') is distinct from 'object'
     or coalesce(p_request ->> 'revision', '') !~ '^[0-9a-f]{64}$' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  digest := encode(sha256(convert_to(jsonb_build_object(
    'catalog', p_catalog, 'batch', p_batch, 'kind', p_request -> 'kind',
    'params', p_request -> 'params', 'revision', p_request -> 'revision')::text, 'UTF8')), 'hex');

  -- 20270127100000: a settled change answers at once — no lock, no wait, no write.
  select * into e from private.catalog_content_changes where change_id = p_change;
  if e.change_id is not null and e.state <> 'accepted' then
    if e.team_id <> p_team or e.actor_id <> p_actor then
      raise exception 'PERMISSION_DENIED' using errcode = '42501';
    end if;
    if e.catalog_material_id <> p_catalog or e.kind = 'undo' or e.request_digest <> digest then
      raise exception 'REQUEST_REUSE_CONFLICT' using errcode = 'PT409';
    end if;
    return jsonb_build_object('state', 'done', 'receipt', private.catalog_content_receipt(p_change));
  end if;

  reason := private.catalog_content_hold(p_team, p_catalog, p_change);

  -- The same change again.
  select * into e from private.catalog_content_changes where change_id = p_change;
  if e.change_id is not null then
    if e.team_id <> p_team or e.actor_id <> p_actor then
      raise exception 'PERMISSION_DENIED' using errcode = '42501';
    end if;
    if e.catalog_material_id <> p_catalog or e.kind = 'undo' or e.request_digest <> digest then
      raise exception 'REQUEST_REUSE_CONFLICT' using errcode = 'PT409';
    end if;
    begin
      perform 1 from private.catalog_content_changes where change_id = p_change for update nowait;
      -- Taken over only when nothing else holds the catalog now (a round, a publication, a
      -- variants pass…): else the plan comes back unleased and the background pass tries later.
      if e.state = 'accepted' and (e.lease_until is null or e.lease_until <= clock_timestamp())
         and reason is null
         and private.catalog_content_take_lease(p_change, p_catalog) then
        update private.catalog_content_changes
        set lease_owner = p_owner, lease_until = clock_timestamp() + interval '90 seconds',
            attempts = attempts + 1
        where change_id = p_change;
      end if;
    exception when others then null;  -- busy (NOWAIT) or the item's guard: not taken now
    end;
    return private.catalog_content_plan(p_change);
  end if;

  if reason is not null then
    return jsonb_build_object('state', 'busy', 'reason', reason);
  end if;
  select * into c from public.team_product_catalogs where material_id = p_catalog;
  select profile.refresh_texts into refresh from public.team_catalog_update_profiles profile
  where profile.catalog_material_id = p_catalog;
  if private.catalog_content_revision(c.source_link, c.settings_snapshot, refresh)
     <> p_request ->> 'revision' then
    raise exception 'SOURCE_CHANGED' using errcode = 'PT409';
  end if;

  written := private.catalog_content_write(p_catalog, p_request ->> 'kind', p_request -> 'patch', p_actor, true);
  if written -> 'before' = '{}'::jsonb then
    return jsonb_build_object('state', 'nothing');
  end if;

  update public.team_catalog_updater_items
  set lease_owner = 'catalog-content:' || p_change::text,
      lease_expires_at = clock_timestamp() + interval '90 seconds'
  where catalog_material_id = p_catalog
  returning lease_expires_at into lease;
  -- The launch guard clears the lease of a catalog still being created: never write unleased then.
  if found and lease is null then raise exception 'WRONG_STATE' using errcode = 'PT409'; end if;

  begin
    insert into private.catalog_content_changes
      (change_id, batch_id, team_id, catalog_material_id, actor_id, kind, request_digest, params,
       before, after, counts, state, lease_owner, lease_until, attempts)
    values (p_change, p_batch, p_team, p_catalog, p_actor, p_request ->> 'kind', digest,
      p_request -> 'params', written -> 'before', written -> 'after',
      jsonb_build_object('rows', c.product_count, 'changed', (written ->> 'changed')::integer,
        'refreshTextsOff', coalesce(written -> 'after' -> 'profile' ->> 'refreshTexts' = 'false', false)),
      'accepted', p_owner, clock_timestamp() + interval '90 seconds', 1);
  exception
    when check_violation then raise exception 'INVALID_INPUT' using errcode = '22023';
    when unique_violation then raise exception 'REQUEST_REUSE_CONFLICT' using errcode = 'PT409';
  end;
  return private.catalog_content_plan(p_change);
end $$;

create or replace function public.service_begin_catalog_content_undo(
  p_team uuid, p_actor uuid, p_change uuid, p_undo uuid, p_owner text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  o private.catalog_content_changes%rowtype;
  e private.catalog_content_changes%rowtype;
  reason text;
  written jsonb;
  lease timestamptz;
  c public.team_product_catalogs%rowtype;
begin
  perform private.catalog_content_require(p_team, p_actor);
  if p_change is null or p_undo is null or p_undo = p_change
     or p_owner is null or p_owner !~ '^[A-Za-z0-9:_-]{1,128}$' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select * into o from private.catalog_content_changes where change_id = p_change and team_id = p_team;
  if o.change_id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if o.kind = 'undo' then raise exception 'INVALID_INPUT' using errcode = '22023'; end if;

  -- 20270127100000: a settled undo, or a change already given back, answers at once.
  select * into e from private.catalog_content_changes where change_id = p_undo;
  if e.change_id is not null and e.state <> 'accepted' then
    if e.team_id <> p_team or e.actor_id <> p_actor then
      raise exception 'PERMISSION_DENIED' using errcode = '42501';
    end if;
    if e.undo_of is distinct from p_change then
      raise exception 'REQUEST_REUSE_CONFLICT' using errcode = 'PT409';
    end if;
    return jsonb_build_object('state', 'done', 'receipt', private.catalog_content_receipt(p_undo));
  end if;
  if e.change_id is null and o.state = 'undone' then
    return jsonb_build_object('state', 'undone', 'receipt', private.catalog_content_receipt(p_change));
  end if;

  reason := private.catalog_content_hold(p_team, o.catalog_material_id, p_undo);

  select * into e from private.catalog_content_changes where change_id = p_undo;
  if e.change_id is not null then
    if e.team_id <> p_team or e.actor_id <> p_actor then
      raise exception 'PERMISSION_DENIED' using errcode = '42501';
    end if;
    if e.undo_of is distinct from p_change then
      raise exception 'REQUEST_REUSE_CONFLICT' using errcode = 'PT409';
    end if;
    begin
      perform 1 from private.catalog_content_changes where change_id = p_undo for update nowait;
      if e.state = 'accepted' and (e.lease_until is null or e.lease_until <= clock_timestamp())
         and reason is null
         and private.catalog_content_take_lease(p_undo, e.catalog_material_id) then
        update private.catalog_content_changes
        set lease_owner = p_owner, lease_until = clock_timestamp() + interval '90 seconds',
            attempts = attempts + 1
        where change_id = p_undo;
      end if;
    exception when others then null;
    end;
    return private.catalog_content_plan(p_undo);
  end if;

  if o.state = 'undone' then
    return jsonb_build_object('state', 'undone', 'receipt', private.catalog_content_receipt(p_change));
  end if;
  if o.expires_at <= clock_timestamp() then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if o.state = 'accepted' then return jsonb_build_object('state', 'busy', 'reason', 'editing'); end if;
  -- A failed change (two days without its output) still sits in the records: it may be given back.
  if o.state not in ('applied', 'output_by_round', 'failed') then
    raise exception 'WRONG_STATE' using errcode = 'PT409';
  end if;
  if reason is not null then return jsonb_build_object('state', 'busy', 'reason', reason); end if;
  begin
    perform 1 from private.catalog_content_changes where change_id = p_change for update nowait;
  exception when lock_not_available then
    return jsonb_build_object('state', 'busy', 'reason', 'editing');
  end;
  if not private.catalog_content_holds(o.catalog_material_id, o.after) then
    raise exception 'SOURCE_CHANGED' using errcode = 'PT409';
  end if;

  written := private.catalog_content_write(o.catalog_material_id, 'undo',
    private.catalog_content_patch_of(o.before), p_actor, false);
  select * into c from public.team_product_catalogs where material_id = o.catalog_material_id;
  update private.catalog_content_changes set state = 'undone' where change_id = p_change;
  update public.team_catalog_updater_items
  set lease_owner = 'catalog-content:' || p_undo::text,
      lease_expires_at = clock_timestamp() + interval '90 seconds'
  where catalog_material_id = o.catalog_material_id
  returning lease_expires_at into lease;
  if found and lease is null then raise exception 'WRONG_STATE' using errcode = 'PT409'; end if;
  begin
    insert into private.catalog_content_changes
      (change_id, batch_id, team_id, catalog_material_id, actor_id, kind, undo_of, request_digest,
       params, before, after, counts, state, lease_owner, lease_until, attempts)
    values (p_undo, o.batch_id, p_team, o.catalog_material_id, p_actor, 'undo', p_change,
      encode(sha256(convert_to('undo:' || p_change::text, 'UTF8')), 'hex'),
      jsonb_build_object('of', o.kind), written -> 'before', written -> 'after',
      jsonb_build_object('rows', c.product_count, 'changed', (written ->> 'changed')::integer,
        'refreshTextsOff', false),
      'accepted', p_owner, clock_timestamp() + interval '90 seconds', 1);
  exception
    when check_violation then raise exception 'INVALID_INPUT' using errcode = '22023';
    when unique_violation then raise exception 'REQUEST_REUSE_CONFLICT' using errcode = 'PT409';
  end;
  return private.catalog_content_plan(p_undo);
end $$;
