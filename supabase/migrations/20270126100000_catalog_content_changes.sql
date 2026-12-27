-- 091 wave 5: «Change a catalog's content» — one action over a whole R2 catalog.
--
-- The cell editor (081) wrote only the output (the feed); the next update rebuilt it from the
-- records and the edit was gone. A content change writes the RECORDS (`team_product_catalogs`:
-- `source_link`, `settings_snapshot` and its `rows[]`, `_catalogCreatives[].sourceLink`) under the
-- catalog's lock, and drive-ops patches the feed's own columns at once, from those records, with
-- the round's own cell builder. Whatever writes the catalog next keeps the change.
--
-- * One action, three kinds: `link` (this wave's web), `price` and `text` (the next one; the SQL
--   already takes them — a row field from the white list `title|description|price|salePrice|
--   saleWindow`, the flat fields, and switching «refresh texts» off, which is what keeps them).
-- * The journal `private.catalog_content_changes` keeps, per change, only what changed:
--   `before`/`after` = `{sourceLink?, creatives?:[{k,sourceLink}], flat?:{…}, profile?:{refreshTexts},
--   dict:[values], rows:[[i, field, dictIndex]]}` (descriptions repeat across rows: a dictionary
--   keeps 2 500 rows small). 30 days, then deleted.
-- * Undo is a change of its own (`kind = 'undo'`, `undo_of`): `before` of the change written back,
--   refused (SOURCE_CHANGED) unless every field still holds what the change wrote.
-- * The lock order is the editor's (20261228800000) and the variants accept's: the catalog (waited
--   for), then the profile, the updater item and the material — all NOWAIT, so nothing here ever
--   waits behind a lock while holding one another path takes first. A held lock is «busy».
-- * The catalog is leased to the change exactly as the editor leases it (`team_catalog_updater_items`,
--   owner `catalog-content:<id>`, 90 s): rounds do not claim it, 088 sees it as `updating`, the editor
--   (`private.catalog_sheet_busy`) sees it as busy. A catalog with no item row (no schedule and no
--   round open) has no lease to take — the editor's own answer (20261227400000) — and nothing that
--   writes the feed can start without first creating that row.
--
-- No existing function is changed. No begin/commit of its own: a rollback rehearsal stays one
-- (the cron job is created only where pg_cron exists — do not rehearse it with begin…rollback).

set local lock_timeout = '1850ms';

create table private.catalog_content_changes (
  change_id uuid primary key,
  batch_id uuid not null,
  team_id uuid not null,
  catalog_material_id uuid not null
    references public.team_product_catalogs(material_id) on delete cascade,
  actor_id uuid not null,
  kind text not null check (kind in ('link', 'price', 'text', 'undo')),
  undo_of uuid references private.catalog_content_changes(change_id) on delete set null,
  request_digest text not null check (request_digest ~ '^[0-9a-f]{64}$'),
  params jsonb not null check (jsonb_typeof(params) = 'object'),
  before jsonb not null check (jsonb_typeof(before) = 'object'),
  after jsonb not null check (jsonb_typeof(after) = 'object'),
  counts jsonb not null check (jsonb_typeof(counts) = 'object'),
  state text not null check (state in ('accepted', 'applied', 'output_by_round', 'undone', 'failed')),
  lease_owner text,
  lease_until timestamptz,
  attempts integer not null default 0 check (attempts >= 0),
  error_code text check (error_code is null or error_code ~ '^[A-Z_]{2,64}$'),
  created_at timestamptz not null default clock_timestamp(),
  settled_at timestamptz,
  expires_at timestamptz not null default clock_timestamp() + interval '30 days',
  check (pg_column_size(before) + pg_column_size(after) <= 8388608),
  check ((kind = 'undo') = (params ? 'of'))
);
create index catalog_content_changes_catalog
  on private.catalog_content_changes (catalog_material_id, created_at desc);
create index catalog_content_changes_batch on private.catalog_content_changes (batch_id);
create index catalog_content_changes_open
  on private.catalog_content_changes (lease_until) where state = 'accepted';
create index catalog_content_changes_expiry on private.catalog_content_changes (expires_at);
create index catalog_content_changes_undo_of on private.catalog_content_changes (undo_of);
create unique index catalog_content_one_open
  on private.catalog_content_changes (catalog_material_id) where state = 'accepted';
alter table private.catalog_content_changes enable row level security;
alter table private.catalog_content_changes force row level security;
revoke all on table private.catalog_content_changes from public, anon, authenticated;
create trigger task_cleanup_reference_fence
  before insert or update on private.catalog_content_changes
  for each row execute function private.guard_task_cleanup_reference();

-- What a context and a CAS compare: the record's link, its whole snapshot and «refresh texts».
-- A finished round replaces the snapshot, so it moves this too.
create function private.catalog_content_revision(p_link text, p_snapshot jsonb, p_refresh boolean)
returns text language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(
    coalesce(p_link, '') || chr(31) || coalesce(p_snapshot::text, '') || chr(31)
      || coalesce(p_refresh::text, ''), 'UTF8')), 'hex');
$$;

-- A link a change may write: the editor's rule, https only, at most 2 000 characters.
create function private.catalog_content_link_ok(p_value text)
returns boolean language sql immutable set search_path = '' as $$
  select p_value is not null and char_length(p_value) <= 2000
    and p_value ~* '^https://' and private.catalog_sheet_value_ok('link', p_value)
    -- No control character (as the preview's rule): [[:cntrl:]] for 0–31, chr(127) by name.
    and p_value !~ '[[:cntrl:]]' and strpos(p_value, chr(127)) = 0;
$$;

-- What the action reads of one catalog. Always the link part (cheap); the rows only for the kind
-- that needs them. `rowsUsable` is the round's own test (`parseSnapshotRows`): a catalog whose
-- rows are missing or damaged is rebuilt from the flat fields, so those are what a change edits.
create function private.catalog_content_projection(p_catalog uuid, p_fields text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare c public.team_product_catalogs%rowtype; snap jsonb; usable boolean;
begin
  select * into c from public.team_product_catalogs where material_id = p_catalog;
  snap := coalesce(c.settings_snapshot, '{}'::jsonb);
  -- coalesce: with no rows at all the test is null, not false.
  usable := coalesce(jsonb_typeof(snap -> 'rows') = 'array'
    and jsonb_array_length(snap -> 'rows') = c.product_count
    and not exists (
      select 1 from jsonb_array_elements(snap -> 'rows') r
      where jsonb_typeof(r) <> 'object'
         or jsonb_typeof(r -> 'title') is distinct from 'string'
         or jsonb_typeof(r -> 'description') is distinct from 'string'
         or jsonb_typeof(r -> 'imageLink') is distinct from 'string'
         or jsonb_typeof(r -> 'price') is distinct from 'number'
         or (r ->> 'price') !~ '^-?[0-9]+$'), false);
  return jsonb_build_object(
    'sourceLink', c.source_link,
    'creatives', case when jsonb_typeof(snap -> '_catalogCreatives') = 'array' then (
        select jsonb_agg(jsonb_build_object('k', n - 1, 'sourceLink', cr -> 'sourceLink') order by n)
        from jsonb_array_elements(snap -> '_catalogCreatives') with ordinality x(cr, n)) end,
    'rowCreatives', case when jsonb_typeof(snap -> '_catalogRowCreatives') = 'array'
        then snap -> '_catalogRowCreatives' end,
    'rowsUsable', usable,
    'flat', case when p_fields in ('price', 'text') then jsonb_strip_nulls(jsonb_build_object(
        'title', snap -> 'title', 'description', snap -> 'description', 'price', snap -> 'price')) end,
    'rows', case
      when p_fields = 'price' and usable then (
        select jsonb_agg(jsonb_build_object('price', r -> 'price', 'salePrice', r -> 'salePrice',
          'saleWindow', r -> 'saleWindow') order by n)
        from jsonb_array_elements(snap -> 'rows') with ordinality x(r, n))
      when p_fields = 'text' and usable then (
        select jsonb_agg(jsonb_build_object('title', r -> 'title', 'description', r -> 'description') order by n)
        from jsonb_array_elements(snap -> 'rows') with ordinality x(r, n))
      end);
end $$;

-- Why the catalog cannot take a change now, or null. Existing checks are called, never changed:
-- `private.catalog_sheet_busy` (a round's or a variants pass's lease, a reconciliation, a video
-- publication writing, an open editor save) and the catalog conditions of 088's
-- `private.catalog_reinsert_targets`. `creating` is the predicate of `guard_launch_catalog_updater`
-- (20261206145000) plus an open creation that replaces the catalog: that trigger clears a lease
-- of a catalog still being created, so a lease taken now would vanish without a word.
-- `p_self`: the change asking (its own open change and its own lease are not a blocker), so a
-- repeat and the background pass see every other reason a fresh change would.
create function private.catalog_content_blocker(p_team uuid, p_catalog uuid, p_self uuid default null)
returns text language sql stable security definer set search_path = '' as $$
  select case
    when exists (
        select 1 from private.catalog_generation_intents intent
        where intent.team_id = p_team
          and (intent.replaces_material_id = p_catalog or intent.checkpoint ->> 'materialId' = p_catalog::text)
          and intent.state not in ('registered', 'canceled', 'cleanup_pending'))
      or exists (
        select 1 from private.catalog_generation_intents intent
        join public.team_launch_generations generation
          on intent.request_key = 'launch:' || generation.id::text || ':catalog'
         and intent.team_id = generation.team_id and intent.actor_id = generation.actor_id
        where intent.checkpoint ->> 'materialId' = p_catalog::text
          and generation.state not in ('succeeded', 'canceled'))
      then 'creating'
    when exists (select 1 from private.catalog_rename_requests rename
                 where rename.team_id = p_team and rename.material_id = p_catalog and rename.state = 'pending')
      then 'renaming'
    when exists (select 1 from private.catalog_content_changes change
                 where change.catalog_material_id = p_catalog and change.state = 'accepted'
                   and change.change_id is distinct from p_self)
      then 'editing'
    -- A variants pass keeps its lease past its expiry while its request lives; taking the item
    -- over it would cancel the request (private.cancel_displaced_catalog_variants).
    when exists (select 1 from public.team_catalog_updater_items item
                 where item.catalog_material_id = p_catalog
                   and coalesce(item.lease_owner, '') like 'catalog-variants:%')
      then 'restitch'
    when exists (select 1 from public.team_catalog_updater_items item
                 where item.catalog_material_id = p_catalog
                   and (item.reconciliation_required
                        or (item.lease_expires_at > clock_timestamp()
                            and item.lease_owner is distinct from 'catalog-content:' || p_self::text)))
      or exists (select 1 from private.catalog_update_reconciliations reconciliation
                 where reconciliation.catalog_material_id = p_catalog)
      then 'updating'
    when exists (select 1 from private.catalog_video_publication_jobs job
                 where job.catalog_material_id = p_catalog
                   and job.state in ('preparing', 'applying', 'verifying', 'unknown', 'cancel_requested'))
      then 'publication'
    when exists (select 1 from private.catalog_sheet_edits edit
                 where edit.catalog_material_id = p_catalog and edit.state = 'accepted')
      then 'editing'
    -- A round is open: its claim froze the profile and the recipe it will write.
    when exists (select 1 from public.team_catalog_updater_items item
                 where item.catalog_material_id = p_catalog and item.round_due_at is not null)
      then 'queued'
    when exists (select 1 from public.team_operations operation
                 where operation.team_id = p_team and operation.source_material_id = p_catalog
                   and operation.state in ('pending', 'running'))
      or exists (select 1 from private.catalog_r2_slot_swaps swap
                 where swap.catalog_material_id = p_catalog and swap.state <> 'confirmed')
      or exists (select 1 from private.catalog_video_replacements replacement
                 where replacement.team_id = p_team and replacement.catalog_material_id = p_catalog
                   and replacement.state <> 'confirmed')
      -- 20270125100000: a video swap in progress (its accept rewrote the record; a round or a
      -- publication has not brought its output yet).
      or exists (select 1 from private.catalog_video_swaps swap
                 where swap.catalog_material_id = p_catalog and swap.state = 'accepted')
      -- 088: an accepted reinsert naming this catalog (a round about to rewrite it on the new copy).
      -- `targets` is always an array (its check).
      or exists (select 1 from private.catalog_reinsert_candidates candidate
                 where candidate.team_id = p_team and candidate.state = 'accepted'
                   and exists (select 1 from jsonb_array_elements(candidate.targets) target
                               where target ->> 'catalogId' = p_catalog::text))
      then 'updating'
    when exists (select 1 from private.catalog_restitch_jobs job
                 where job.catalog_material_id = p_catalog and job.state = 'leased'
                   and job.lease_expires_at > clock_timestamp())
      or exists (select 1 from private.catalog_restitch_operations held
                 join public.team_operations operation on operation.id = held.operation_id
                 where held.catalog_material_id = p_catalog and operation.state in ('pending', 'running'))
      or exists (select 1 from private.space_catalog_variant_sets variant_set
                 where variant_set.round_catalog_id = p_catalog and variant_set.state = 'preparing')
      then 'restitch'
    -- Whatever the editor's own test sees that the cases above do not name.
    -- (Every part of it is named above; asked only without `p_self`, as it sees the own lease.)
    when p_self is null and private.catalog_sheet_busy(p_catalog) then 'updating'
    else null end;
$$;

-- Edit and process, both: the change rewrites what the next update publishes.
create function private.catalog_content_require(p_team uuid, p_actor uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if p_team is null or p_actor is null
     or private.can(p_team, 'edit', p_actor) is not true
     or private.can(p_team, 'process', p_actor) is not true then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
end $$;

create function private.catalog_content_receipt(p_change uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'changeId', e.change_id, 'catalogId', e.catalog_material_id, 'batchId', e.batch_id,
    'kind', e.kind, 'undoOf', e.undo_of,
    'state', case e.state when 'accepted' then 'output_pending' when 'failed' then 'refused' else e.state end,
    'code', e.error_code,
    'rows', coalesce((e.counts ->> 'changed')::integer, 0),
    'undoable', e.kind <> 'undo' and e.state in ('applied', 'output_by_round', 'failed') and e.expires_at > clock_timestamp(),
    'undoUntil', case when e.kind <> 'undo' and e.state in ('applied', 'output_by_round', 'failed')
                      and e.expires_at > clock_timestamp() then e.expires_at end,
    'createdAt', e.created_at)
  from private.catalog_content_changes e where e.change_id = p_change;
$$;

-- What a writer carries: the receipt, where the feed is, and the record as it is now (the output
-- columns are rebuilt from it, never from the journal).
create function private.catalog_content_plan(p_change uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare e private.catalog_content_changes%rowtype; c public.team_product_catalogs%rowtype; output text;
begin
  select * into e from private.catalog_content_changes where change_id = p_change;
  select * into c from public.team_product_catalogs where material_id = e.catalog_material_id;
  output := case when e.kind = 'undo' then e.params ->> 'of' else e.kind end;
  return jsonb_build_object(
    'changeId', e.change_id, 'teamId', e.team_id, 'catalogId', e.catalog_material_id,
    'actorId', e.actor_id, 'changeKind', e.kind, 'outputKind', output, 'state', e.state,
    'attempts', e.attempts, 'leaseOwner', e.lease_owner,
    'backend', 'r2', 'feedId', c.feed_id, 'productCount', c.product_count,
    'kind', case when c.settings_snapshot ->> '_catalogCreativeKind' = 'image' then 'image' else 'video' end,
    'record', private.catalog_content_projection(e.catalog_material_id, output),
    'receipt', private.catalog_content_receipt(p_change));
end $$;

-- The catalog's lease, taken for a change: only a free one (or the change's own), never a
-- variants pass's. False when the item is held; true when it was taken or there is no item.
create function private.catalog_content_take_lease(p_change uuid, p_catalog uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare taken integer;
begin
  update public.team_catalog_updater_items
  set lease_owner = 'catalog-content:' || p_change::text,
      lease_expires_at = clock_timestamp() + interval '90 seconds'
  where catalog_material_id = p_catalog
    and (lease_owner = 'catalog-content:' || p_change::text
         or ((lease_expires_at is null or lease_expires_at <= clock_timestamp())
             and coalesce(lease_owner, '') not like 'catalog-variants:%'));
  get diagnostics taken = row_count;
  return taken > 0 or not exists (
    select 1 from public.team_catalog_updater_items where catalog_material_id = p_catalog);
end $$;

-- Never fails its caller: the item's guards (a paused space, a video replacement) may refuse the
-- update; the lease then simply runs out (90 s) and the change's own state is still settled.
create function private.catalog_content_release_lease(p_change uuid, p_catalog uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.team_catalog_updater_items
  set lease_owner = null, lease_expires_at = null
  where catalog_material_id = p_catalog and lease_owner = 'catalog-content:' || p_change::text;
exception when others then
  null;
end $$;

-- Holds one catalog for a change, in the editor's order: the catalog (waited for), then the
-- profile, the item and the material NOWAIT. Raises NOT_FOUND (gone, trashed, another space),
-- WRONG_STATE (a Drive space: the action is R2-only), SPACE_BLOCKED (a paused space: the item's
-- own guard would refuse the lease); returns a busy reason, or null when the catalog is held.
create function private.catalog_content_hold(p_team uuid, p_catalog uuid, p_self uuid default null)
returns text language plpgsql security definer set search_path = '' as $$
declare c public.team_product_catalogs%rowtype; m public.team_materials%rowtype;
begin
  select * into c from public.team_product_catalogs
  where material_id = p_catalog and team_id = p_team for update;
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

-- The record's current value of every field `p_after` names equals it (what an undo requires).
create function private.catalog_content_holds(p_catalog uuid, p_after jsonb)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare c public.team_product_catalogs%rowtype; snap jsonb; refresh boolean;
begin
  select * into c from public.team_product_catalogs where material_id = p_catalog;
  snap := coalesce(c.settings_snapshot, '{}'::jsonb);
  select profile.refresh_texts into refresh from public.team_catalog_update_profiles profile
  where profile.catalog_material_id = p_catalog;
  return (not (p_after ? 'sourceLink') or c.source_link is not distinct from p_after ->> 'sourceLink')
    and not exists (
      select 1 from jsonb_array_elements(coalesce(p_after -> 'creatives', '[]'::jsonb)) x
      where coalesce(snap -> '_catalogCreatives' -> ((x ->> 'k')::integer) -> 'sourceLink', 'null'::jsonb)
            is distinct from coalesce(x -> 'sourceLink', 'null'::jsonb))
    and not exists (
      select 1 from jsonb_each(coalesce(p_after -> 'flat', '{}'::jsonb)) f
      where coalesce(snap -> f.key, 'null'::jsonb) is distinct from f.value)
    and not exists (
      select 1 from jsonb_array_elements(coalesce(p_after -> 'rows', '[]'::jsonb)) x
      where coalesce(snap -> 'rows' -> ((x ->> 0)::integer) -> (x ->> 1), 'null'::jsonb)
            is distinct from coalesce(p_after -> 'dict' -> ((x ->> 2)::integer), 'null'::jsonb))
    and (not (p_after ? 'profile')
         or refresh is not distinct from ((p_after -> 'profile' ->> 'refreshTexts')::boolean));
end $$;

-- A journal side (`before`/`after`) as a patch, rows grouped by position.
create function private.catalog_content_patch_of(p_side jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select case when p_side ? 'sourceLink' then jsonb_build_object('sourceLink', p_side -> 'sourceLink') else '{}'::jsonb end
    || case when p_side ? 'flat' then jsonb_build_object('flat', p_side -> 'flat') else '{}'::jsonb end
    || case when p_side ? 'profile' then jsonb_build_object('profile', p_side -> 'profile') else '{}'::jsonb end
    || case when p_side ? 'creatives' then jsonb_build_object('creatives', p_side -> 'creatives') else '{}'::jsonb end
    || jsonb_build_object('rows', coalesce((
      select jsonb_agg(jsonb_build_array(i, fields) order by i) from (
        select (x ->> 0)::integer i,
               jsonb_object_agg(x ->> 1, coalesce(p_side -> 'dict' -> ((x ->> 2)::integer), 'null'::jsonb)) fields
        from jsonb_array_elements(coalesce(p_side -> 'rows', '[]'::jsonb)) x
        group by 1) grouped), '[]'::jsonb));
$$;

-- Writes a patch into the held record and answers `{before, after, changed}` — only the fields
-- that really change. `p_validate` applies the value rules (an undo writes back what was there).
-- Patch: `{sourceLink?, creatives?:[{k, sourceLink|null}], flat?:{title?,description?,price?},
-- rows?:[[i, {field: value|null}]], profile?:{refreshTexts}}`; null removes the key.
-- Kinds `price` and `text` switch «refresh texts» off: a round would draw the texts again.
create function private.catalog_content_write(
  p_catalog uuid, p_kind text, p_patch jsonb, p_actor uuid, p_validate boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  c public.team_product_catalogs%rowtype;
  snap jsonb;
  new_snap jsonb;
  refresh boolean;
  target_refresh boolean;
  new_link text;
  n integer;
  b jsonb := '{}'::jsonb;
  a jsonb := '{}'::jsonb;
  bc jsonb; ac jsonb;
  bf jsonb := '{}'::jsonb; af jsonb := '{}'::jsonb;
  changes jsonb;
  new_rows jsonb;
  new_creatives jsonb;
  changed integer := 0;
  key text; value jsonb;
begin
  select * into c from public.team_product_catalogs where material_id = p_catalog;
  snap := coalesce(c.settings_snapshot, '{}'::jsonb);
  new_snap := snap;
  new_link := c.source_link;
  select profile.refresh_texts into refresh from public.team_catalog_update_profiles profile
  where profile.catalog_material_id = p_catalog;
  if jsonb_typeof(p_patch) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_patch) k
                where k not in ('sourceLink', 'creatives', 'flat', 'rows', 'profile'))
     -- A change touches only its own kind's fields; only an undo restores the profile.
     or (p_kind = 'link' and (p_patch ?| array['flat', 'rows', 'profile']))
     or (p_kind in ('price', 'text') and (p_patch ?| array['sourceLink', 'creatives', 'profile']))
     or (p_kind in ('price', 'text') and exists (
           select 1
           from (select case when jsonb_typeof(p_patch -> 'flat') = 'object' then p_patch -> 'flat'
                             else '{}'::jsonb end v
                 union all
                 select case when jsonb_typeof(e -> 1) = 'object' then e -> 1 else '{}'::jsonb end
                 from jsonb_array_elements(case when jsonb_typeof(p_patch -> 'rows') = 'array'
                                                then p_patch -> 'rows' else '[]'::jsonb end) e) f,
                jsonb_object_keys(f.v) k
           where (p_kind = 'price' and k in ('title', 'description'))
              or (p_kind = 'text' and k in ('price', 'salePrice', 'saleWindow')))) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;

  -- The catalog's link.
  -- Only an undo writes a missing link back (a change «null → X» undone).
  if p_patch -> 'sourceLink' = 'null'::jsonb then
    if p_kind <> 'undo' then raise exception 'INVALID_INPUT' using errcode = '22023'; end if;
    if c.source_link is not null then
      new_link := null;
      b := b || jsonb_build_object('sourceLink', c.source_link);
      a := a || jsonb_build_object('sourceLink', null);
    end if;
  elsif p_patch ? 'sourceLink' then
    if jsonb_typeof(p_patch -> 'sourceLink') <> 'string'
       or (p_validate and not private.catalog_content_link_ok(p_patch ->> 'sourceLink')) then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
    if p_patch ->> 'sourceLink' is distinct from c.source_link then
      new_link := p_patch ->> 'sourceLink';
      b := b || jsonb_build_object('sourceLink', c.source_link);
      a := a || jsonb_build_object('sourceLink', new_link);
    end if;
  end if;

  -- Each creative's own link (SUB «Креатив» per block).
  if jsonb_typeof(p_patch -> 'creatives') = 'array' and jsonb_array_length(p_patch -> 'creatives') > 0 then
    if jsonb_typeof(snap -> '_catalogCreatives') is distinct from 'array'
       or exists (
         select 1 from jsonb_array_elements(p_patch -> 'creatives') x
         where coalesce(jsonb_typeof(x) <> 'object' or jsonb_typeof(x -> 'k') <> 'number'
            or (x ->> 'k') !~ '^[0-9]{1,3}$'
            or (x ->> 'k')::integer >= jsonb_array_length(snap -> '_catalogCreatives')
            or coalesce(jsonb_typeof(x -> 'sourceLink'), 'missing') not in ('string', 'null')
            or (p_validate and jsonb_typeof(x -> 'sourceLink') = 'string'
                and not private.catalog_content_link_ok(x ->> 'sourceLink')), true))
       or (select count(distinct x ->> 'k') from jsonb_array_elements(p_patch -> 'creatives') x)
          <> jsonb_array_length(p_patch -> 'creatives') then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
    select jsonb_agg(jsonb_build_object('k', (x ->> 'k')::integer,
             'sourceLink', coalesce(snap -> '_catalogCreatives' -> ((x ->> 'k')::integer) -> 'sourceLink', 'null'::jsonb))
             order by (x ->> 'k')::integer),
           jsonb_agg(jsonb_build_object('k', (x ->> 'k')::integer, 'sourceLink', x -> 'sourceLink')
             order by (x ->> 'k')::integer)
      into bc, ac
      from jsonb_array_elements(p_patch -> 'creatives') x
      where coalesce(snap -> '_catalogCreatives' -> ((x ->> 'k')::integer) -> 'sourceLink', 'null'::jsonb)
            is distinct from x -> 'sourceLink';
    if bc is not null then
      select jsonb_agg(case
               when x.v is null then cr
               when x.v -> 'sourceLink' = 'null'::jsonb then cr - 'sourceLink'
               else cr || jsonb_build_object('sourceLink', x.v -> 'sourceLink') end order by s.n)
        into new_creatives
        from jsonb_array_elements(snap -> '_catalogCreatives') with ordinality s(cr, n)
        left join lateral (
          select p.value v from jsonb_array_elements(ac) p where (p.value ->> 'k')::integer = s.n - 1
        ) x on true;
      new_snap := new_snap || jsonb_build_object('_catalogCreatives', new_creatives);
      b := b || jsonb_build_object('creatives', bc);
      a := a || jsonb_build_object('creatives', ac);
    end if;
  end if;

  -- The flat fields (what a catalog without usable rows repeats; the first row's otherwise).
  if jsonb_typeof(p_patch -> 'flat') = 'object' then
    for key, value in select * from jsonb_each(p_patch -> 'flat') loop
      if key not in ('title', 'description', 'price')
         or (p_validate and not (
           (key in ('title', 'description') and jsonb_typeof(value) = 'string'
              and private.catalog_sheet_value_ok(key, value #>> '{}'))
           or (key = 'price' and jsonb_typeof(value) = 'number' and (value #>> '{}') ~ '^[0-9]{1,9}$'
              and (value #>> '{}')::bigint between 1 and 999999999))) then
        raise exception 'INVALID_INPUT' using errcode = '22023';
      end if;
      if coalesce(snap -> key, 'null'::jsonb) is distinct from value then
        bf := bf || jsonb_build_object(key, coalesce(snap -> key, 'null'::jsonb));
        af := af || jsonb_build_object(key, value);
        new_snap := case when value = 'null'::jsonb then new_snap - key
                         else new_snap || jsonb_build_object(key, value) end;
      end if;
    end loop;
    if bf <> '{}'::jsonb then
      b := b || jsonb_build_object('flat', bf);
      a := a || jsonb_build_object('flat', af);
    end if;
  end if;

  -- Row fields, white-listed, rewritten in one pass (no jsonb_set loop: 4 MB × n would be n²).
  if jsonb_typeof(p_patch -> 'rows') = 'array' and jsonb_array_length(p_patch -> 'rows') > 0 then
    if jsonb_typeof(snap -> 'rows') is distinct from 'array' then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
    n := jsonb_array_length(snap -> 'rows');
    if exists (
         select 1 from jsonb_array_elements(p_patch -> 'rows') e
         where coalesce(jsonb_typeof(e) <> 'array' or jsonb_array_length(e) <> 2
            or jsonb_typeof(e -> 0) <> 'number' or (e ->> 0) !~ '^[0-9]{1,5}$'
            or (e ->> 0)::integer >= n or jsonb_typeof(e -> 1) <> 'object'
            or exists (select 1 from jsonb_object_keys(e -> 1) k
                       where k not in ('title', 'description', 'price', 'salePrice', 'saleWindow')), true))
       or (select count(distinct e ->> 0) from jsonb_array_elements(p_patch -> 'rows') e)
          <> jsonb_array_length(p_patch -> 'rows') then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
    select jsonb_agg(jsonb_build_array(f.i, f.field, f.bv, f.av) order by f.i, f.field)
      into changes
      from (
        select (e ->> 0)::integer i, kv.key field,
               coalesce(snap -> 'rows' -> ((e ->> 0)::integer) -> kv.key, 'null'::jsonb) bv, kv.value av
        from jsonb_array_elements(p_patch -> 'rows') e, jsonb_each(e -> 1) kv) f
      where f.bv is distinct from f.av;
    if changes is not null then
      if p_validate and exists (
           select 1 from jsonb_array_elements(changes) x
           where not coalesce(case x ->> 1
             when 'title' then jsonb_typeof(x -> 3) = 'string' and private.catalog_sheet_value_ok('title', x -> 3 #>> '{}')
             when 'description' then jsonb_typeof(x -> 3) = 'string' and private.catalog_sheet_value_ok('description', x -> 3 #>> '{}')
             when 'price' then jsonb_typeof(x -> 3) = 'number' and (x -> 3 #>> '{}') ~ '^[0-9]{1,9}$'
               and (x -> 3 #>> '{}')::bigint between 1 and 999999999
             when 'salePrice' then x -> 3 = 'null'::jsonb or (jsonb_typeof(x -> 3) = 'number'
               and (x -> 3 #>> '{}') ~ '^[0-9]{1,9}$' and (x -> 3 #>> '{}')::bigint >= 1)
             when 'saleWindow' then x -> 3 = 'null'::jsonb or (jsonb_typeof(x -> 3) = 'string'
               and (x -> 3 #>> '{}') ~ '^[0-9T:+/-]{0,64}$')
             else false end, false)) then
        raise exception 'INVALID_INPUT' using errcode = '22023';
      end if;
      select jsonb_agg(case when p.v is null then r.v
               else (r.v - coalesce((select array_agg(kv.key) from jsonb_each(p.v) kv where kv.value = 'null'::jsonb),
                                    '{}'::text[]))
                    || jsonb_strip_nulls(p.v) end order by r.n)
        into new_rows
        from jsonb_array_elements(snap -> 'rows') with ordinality r(v, n)
        left join (select (e ->> 0)::integer i, e -> 1 v from jsonb_array_elements(p_patch -> 'rows') e) p
          on p.i = r.n - 1;
      -- A sale stays under its price.
      if p_validate and exists (
           select 1 from jsonb_array_elements(new_rows) with ordinality r(v, n)
           where (r.n - 1) in (select (x ->> 0)::integer from jsonb_array_elements(changes) x)
             and jsonb_typeof(r.v -> 'salePrice') = 'number'
             and (jsonb_typeof(r.v -> 'price') <> 'number'
                  or (r.v ->> 'salePrice')::numeric >= (r.v ->> 'price')::numeric)) then
        raise exception 'INVALID_INPUT' using errcode = '22023';
      end if;
      new_snap := new_snap || jsonb_build_object('rows', new_rows);
      select count(distinct (x ->> 0)::integer) into changed from jsonb_array_elements(changes) x;
      -- Before and after, each with its own dictionary of distinct values.
      with ch as (
             select (x ->> 0)::integer i, x ->> 1 field, x -> 2 bv, x -> 3 av from jsonb_array_elements(changes) x),
           bd as (select v, (row_number() over (order by v::text) - 1)::integer idx from (select distinct bv v from ch) s),
           ad as (select v, (row_number() over (order by v::text) - 1)::integer idx from (select distinct av v from ch) s)
      select
        jsonb_build_object(
          'dict', (select jsonb_agg(v order by idx) from bd),
          'rows', (select jsonb_agg(jsonb_build_array(ch.i, ch.field, bd.idx) order by ch.i, ch.field)
                   from ch join bd on bd.v = ch.bv)),
        jsonb_build_object(
          'dict', (select jsonb_agg(v order by idx) from ad),
          'rows', (select jsonb_agg(jsonb_build_array(ch.i, ch.field, ad.idx) order by ch.i, ch.field)
                   from ch join ad on ad.v = ch.av))
        into bc, ac;
      b := b || bc;
      a := a || ac;
    end if;
  end if;

  -- «Refresh texts» off for price and text (and back, for their undo).
  target_refresh := case
    when p_kind in ('price', 'text') and refresh then false
    when jsonb_typeof(p_patch -> 'profile' -> 'refreshTexts') = 'boolean'
      then (p_patch -> 'profile' ->> 'refreshTexts')::boolean
    else null end;
  if target_refresh is not null and refresh is not null and target_refresh is distinct from refresh then
    update public.team_catalog_update_profiles
    set refresh_texts = target_refresh, version = version + 1,
        updated_at = clock_timestamp(), updated_by = p_actor
    where catalog_material_id = p_catalog;
    b := b || jsonb_build_object('profile', jsonb_build_object('refreshTexts', refresh));
    a := a || jsonb_build_object('profile', jsonb_build_object('refreshTexts', target_refresh));
  end if;

  -- Rows whose cells change: per row, the link its block takes; else the rows patched; flat
  -- fields of a catalog without usable rows reach every row.
  if b ? 'sourceLink' or b ? 'creatives' then
    if jsonb_typeof(snap -> '_catalogRowCreatives') = 'array' then
      select count(*)::integer into changed
      from jsonb_array_elements_text(snap -> '_catalogRowCreatives') rc(k)
      where coalesce(snap -> '_catalogCreatives' -> (rc.k::integer) ->> 'sourceLink', c.source_link)
            is distinct from coalesce(new_snap -> '_catalogCreatives' -> (rc.k::integer) ->> 'sourceLink', new_link);
    else
      changed := case when new_link is distinct from c.source_link then c.product_count else 0 end;
    end if;
  elsif b ? 'flat' and not (private.catalog_content_projection(p_catalog, 'link') ->> 'rowsUsable')::boolean then
    changed := c.product_count;
  end if;

  if new_snap is distinct from snap or new_link is distinct from c.source_link then
    update public.team_product_catalogs
    set source_link = new_link, settings_snapshot = new_snap
    where material_id = p_catalog;
  end if;
  return jsonb_build_object('before', b, 'after', a, 'changed', changed);
end $$;

-- What one catalog holds for the action, for each catalog asked (a preview, a fresh apply).
-- `state`: ok | gone (deleted, trashed, another space) | drive (the action is R2-only).
create function public.service_catalog_content_context(
  p_team uuid, p_actor uuid, p_catalogs uuid[], p_fields text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_id uuid;
  c public.team_product_catalogs%rowtype;
  m public.team_materials%rowtype;
  refresh boolean;
  result jsonb := '[]'::jsonb;
begin
  perform private.catalog_content_require(p_team, p_actor);
  if p_fields is null or p_fields not in ('link', 'price', 'text') or p_catalogs is null
     or array_position(p_catalogs, null) is not null
     or cardinality(p_catalogs) < 1
     or cardinality(p_catalogs) > (case p_fields when 'link' then 50 when 'price' then 20 else 5 end) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  for v_id in select distinct x from unnest(p_catalogs) x order by x loop
    c := null; m := null; refresh := null;
    select * into c from public.team_product_catalogs where material_id = v_id and team_id = p_team;
    select * into m from public.team_materials where id = c.material_id and team_id = p_team;
    if c.material_id is null or m.id is null or m.lifecycle <> 'active' then
      result := result || jsonb_build_array(jsonb_build_object('catalogId', v_id, 'state', 'gone'));
      continue;
    end if;
    if m.connection_id is not null then
      result := result || jsonb_build_array(jsonb_build_object('catalogId', v_id, 'state', 'drive'));
      continue;
    end if;
    select profile.refresh_texts into refresh from public.team_catalog_update_profiles profile
    where profile.catalog_material_id = v_id;
    result := result || jsonb_build_array(jsonb_build_object(
      'catalogId', v_id, 'state', 'ok',
      'revision', private.catalog_content_revision(c.source_link, c.settings_snapshot, refresh),
      'busy', case when c.feed_id is null then 'creating' else private.catalog_content_blocker(p_team, v_id) end,
      'kind', case when c.settings_snapshot ->> '_catalogCreativeKind' = 'image' then 'image' else 'video' end,
      'productCount', c.product_count,
      'refreshTexts', coalesce(refresh, true),
      'record', private.catalog_content_projection(v_id, p_fields)));
  end loop;
  return jsonb_build_object('catalogs', result);
end $$;

-- Accept one change of one catalog: hold it, check the revision, write the records, lease the
-- catalog to the writer, record the change. `p_request = {kind, params, revision, patch}`.
-- Busy is an answer (`{state:'busy', reason}`), not an error: an error carries only its code.
-- A repeated change id answers with the change it already is; an `accepted` one whose writer went
-- away is taken over once its lease ran out.
create function public.service_begin_catalog_content_change(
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

-- Undo one change: a change of its own that writes the change's `before` back, by the same path.
-- Refused (SOURCE_CHANGED) when any field it wrote holds something else now. An undone change
-- answers with its receipt; 30 days on, NOT_FOUND.
create function public.service_begin_catalog_content_undo(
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

-- The records are written; their output is left to a round: «Update now» for the person who
-- made the change (088's `private.catalog_reinsert_open_round` — the command itself, their
-- rights). A round already open rebuilds from the changed records as well. Neither → stays
-- accepted and is asked again in five minutes.
create function private.catalog_content_to_round(p_change uuid, p_code text)
returns void language plpgsql security definer set search_path = '' as $$
declare e private.catalog_content_changes%rowtype; opened boolean;
begin
  select * into e from private.catalog_content_changes where change_id = p_change;
  -- Opened first (its order: updater → item → material), then the lease given back.
  opened := private.catalog_reinsert_open_round(e.team_id, e.actor_id, e.catalog_material_id);
  perform private.catalog_content_release_lease(p_change, e.catalog_material_id);
  if opened or exists (select 1 from public.team_catalog_updater_items item
                       where item.catalog_material_id = e.catalog_material_id and item.round_due_at is not null) then
    update private.catalog_content_changes
    set state = 'output_by_round', error_code = p_code, settled_at = clock_timestamp(),
        lease_owner = null, lease_until = null
    where change_id = p_change;
  else
    update private.catalog_content_changes
    set error_code = coalesce(p_code, 'ROUND_NOT_OPENED'), lease_owner = null,
        lease_until = clock_timestamp() + interval '5 minutes'
    where change_id = p_change;
  end if;
end $$;

-- p_outcome: 'applied' (the feed holds the record's cells, read back), 'retry' (the outcome is
-- unknown: the background pass resumes), 'round' (the feed cannot be patched: a round rebuilds it).
create function public.service_settle_catalog_content_change(
  p_change uuid, p_owner text, p_outcome text, p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare e private.catalog_content_changes%rowtype;
begin
  if p_change is null or p_outcome is null or p_outcome not in ('applied', 'retry', 'round')
     or (p_code is not null and p_code !~ '^[A-Z_]{2,64}$') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select * into e from private.catalog_content_changes where change_id = p_change for update;
  if e.change_id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if e.state <> 'accepted' then return private.catalog_content_receipt(p_change); end if;
  if e.lease_owner is distinct from p_owner then
    raise exception 'WRONG_STATE' using errcode = 'PT409';
  end if;
  if p_outcome = 'applied' then
    update private.catalog_content_changes
    set state = 'applied', error_code = null, settled_at = clock_timestamp(),
        lease_owner = null, lease_until = null
    where change_id = p_change;
    perform private.catalog_content_release_lease(p_change, e.catalog_material_id);
  elsif p_outcome = 'round' then
    perform private.catalog_content_to_round(p_change, p_code);
  else
    -- The catalog stays leased to the change until its lease runs out; rounds never write
    -- around a half-written feed meanwhile.
    update private.catalog_content_changes
    set error_code = p_code, lease_owner = null, lease_until = clock_timestamp()
    where change_id = p_change;
  end if;
  return private.catalog_content_receipt(p_change);
end $$;

-- Receipts: the changes named (≤ 50), or a catalog's latest 50 («History»).
create function public.service_catalog_content_status(
  p_team uuid, p_actor uuid, p_changes uuid[], p_catalog uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if p_team is null or p_actor is null or private.can(p_team, 'edit', p_actor) is not true then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if (p_changes is null) = (p_catalog is null)
     or (p_changes is not null and (cardinality(p_changes) not between 1 and 50
                                    or array_position(p_changes, null) is not null)) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  return jsonb_build_object('receipts', coalesce((
    select jsonb_agg(private.catalog_content_receipt(e.change_id) order by e.created_at desc, e.change_id)
    from (
      select change_id, created_at from private.catalog_content_changes
      where team_id = p_team
        and (case when p_changes is not null then change_id = any(p_changes)
                  else catalog_material_id = p_catalog end)
      order by created_at desc limit 50) e), '[]'::jsonb));
end $$;

-- Changes past their 30 days go, a batch at a time (the due pass and a nightly job).
create function private.expire_catalog_content_changes(p_limit integer default 500)
returns integer language plpgsql security definer set search_path = '' as $$
declare gone integer;
begin
  delete from private.catalog_content_changes
  where change_id in (
    select change_id from private.catalog_content_changes
    where expires_at < clock_timestamp() and state <> 'accepted'
    order by expires_at limit greatest(1, least(coalesce(p_limit, 500), 5000))
    for update skip locked);
  get diagnostics gone = row_count;
  return gone;
end $$;

-- The background pass: changes whose writer went away. Each comes back with the catalog leased
-- to the pass (a catalog someone else holds is tried again later). One whose catalog is gone is
-- failed here; one open for a day is left to a round.
create function public.service_due_catalog_content_changes(p_owner text, p_limit integer default 3)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  e private.catalog_content_changes%rowtype;
  result jsonb := '[]'::jsonb;
  code text;
  wait interval;
begin
  if p_owner is null or p_owner !~ '^[A-Za-z0-9:_-]{1,128}$' or p_limit is null or p_limit not between 1 and 10 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- Each step and each row on its own: one bad change never stops the pass for the others.
  begin
    perform private.expire_catalog_content_changes(500);
  exception when others then null;
  end;
  for e in
    select * from private.catalog_content_changes
    where state = 'accepted' and created_at < clock_timestamp() - interval '24 hours'
      and (lease_until is null or lease_until <= clock_timestamp())
    order by created_at limit 10
    for update skip locked
  loop
    begin
      -- The day's outcome, not the last attempt's word (a wait for a paused space, say): its feed
      -- was never confirmed, so a round writes it.
      perform private.catalog_content_to_round(e.change_id, 'PROCESS_RESULT_UNCERTAIN');
    exception when others then
      update private.catalog_content_changes
      set lease_until = clock_timestamp() + interval '5 minutes', attempts = attempts + 1,
          error_code = case when sqlerrm ~ '^[A-Z_]{2,64}$' then sqlerrm else 'INTERNAL_ERROR' end
      where change_id = e.change_id;
    end;
    -- Two days without a round: the change stops holding the catalog (the records keep it; the
    -- next round writes it). Whatever the round step did.
    update private.catalog_content_changes
    set state = 'failed', error_code = coalesce(error_code, 'PROCESS_RESULT_UNCERTAIN'),
        settled_at = clock_timestamp(), lease_owner = null, lease_until = null
    where change_id = e.change_id and state = 'accepted' and created_at < clock_timestamp() - interval '48 hours';
  end loop;
  for e in
    select * from private.catalog_content_changes
    where state = 'accepted' and (lease_until is null or lease_until <= clock_timestamp())
    order by lease_until nulls first, created_at limit p_limit
    for update skip locked
  loop
    begin
      code := null;
      if not exists (select 1 from public.team_materials m join public.team_product_catalogs c on c.material_id = m.id
                     where m.id = e.catalog_material_id and m.lifecycle = 'active'
                       and m.connection_id is null and c.feed_id is not null) then
        update private.catalog_content_changes
        set state = 'failed', error_code = 'NOT_FOUND', settled_at = clock_timestamp(),
            lease_owner = null, lease_until = null
        where change_id = e.change_id;
        perform private.catalog_content_release_lease(e.change_id, e.catalog_material_id);
        continue;
      end if;
      -- Not now: a paused or closed space, a video replacement, anything that holds the catalog.
      -- The row waits (it does not starve the others: the oldest wait goes last).
      if not private.team_workspace_allowed(e.team_id)
         or exists (select 1 from public.team_catalog_updater_items item
                    where item.catalog_material_id = e.catalog_material_id and item.tariff_pause_id is not null) then
        code := 'SPACE_BLOCKED'; wait := interval '5 minutes';
      elsif exists (select 1 from private.catalog_video_replacements replacement
                    where replacement.catalog_material_id = e.catalog_material_id and replacement.state <> 'confirmed')
         or exists (select 1 from private.catalog_video_swaps swap
                    where swap.catalog_material_id = e.catalog_material_id and swap.state = 'accepted')
         or exists (select 1 from private.catalog_reinsert_candidates candidate
                    where candidate.team_id = e.team_id and candidate.state = 'accepted'
                      and exists (select 1 from jsonb_array_elements(candidate.targets) target
                                  where target ->> 'catalogId' = e.catalog_material_id::text))
         or private.catalog_content_blocker(e.team_id, e.catalog_material_id, e.change_id) is not null
         or not private.catalog_content_take_lease(e.change_id, e.catalog_material_id) then
        wait := interval '1 minute';
      end if;
      if wait is not null then
        update private.catalog_content_changes
        set lease_until = clock_timestamp() + wait, error_code = coalesce(code, error_code)
        where change_id = e.change_id;
        wait := null;
        continue;
      end if;
      update private.catalog_content_changes
      set lease_owner = p_owner, lease_until = clock_timestamp() + interval '90 seconds',
          attempts = attempts + 1
      where change_id = e.change_id;
      result := result || jsonb_build_array(private.catalog_content_plan(e.change_id));
    exception when others then
      wait := null;
      update private.catalog_content_changes
      set lease_until = clock_timestamp() + interval '5 minutes', attempts = attempts + 1,
          error_code = case when sqlerrm ~ '^[A-Z_]{2,64}$' then sqlerrm else 'INTERNAL_ERROR' end
      where change_id = e.change_id;
    end;
  end loop;
  return result;
end $$;

revoke all on function
  private.catalog_content_revision(text, jsonb, boolean), private.catalog_content_link_ok(text),
  private.catalog_content_projection(uuid, text), private.catalog_content_blocker(uuid, uuid, uuid),
  private.catalog_content_require(uuid, uuid), private.catalog_content_receipt(uuid),
  private.catalog_content_plan(uuid), private.catalog_content_take_lease(uuid, uuid),
  private.catalog_content_release_lease(uuid, uuid), private.catalog_content_hold(uuid, uuid, uuid),
  private.catalog_content_holds(uuid, jsonb), private.catalog_content_patch_of(jsonb),
  private.catalog_content_write(uuid, text, jsonb, uuid, boolean),
  private.catalog_content_to_round(uuid, text), private.expire_catalog_content_changes(integer)
  from public, anon, authenticated, service_role;
revoke all on function
  public.service_catalog_content_context(uuid, uuid, uuid[], text),
  public.service_begin_catalog_content_change(uuid, uuid, uuid, uuid, uuid, text, jsonb),
  public.service_begin_catalog_content_undo(uuid, uuid, uuid, uuid, text),
  public.service_settle_catalog_content_change(uuid, text, text, text),
  public.service_catalog_content_status(uuid, uuid, uuid[], uuid),
  public.service_due_catalog_content_changes(text, integer)
  from public, anon, authenticated;
grant execute on function
  public.service_catalog_content_context(uuid, uuid, uuid[], text),
  public.service_begin_catalog_content_change(uuid, uuid, uuid, uuid, uuid, text, jsonb),
  public.service_begin_catalog_content_undo(uuid, uuid, uuid, uuid, text),
  public.service_settle_catalog_content_change(uuid, text, text, text),
  public.service_catalog_content_status(uuid, uuid, uuid[], uuid),
  public.service_due_catalog_content_changes(text, integer)
  to service_role;

-- 031: what an agent reads to explain a change; never a value, a link or a parameter.
create view public.analytics_catalog_content_changes with (security_barrier = true) as
  select e.change_id, e.batch_id, e.team_id, e.catalog_material_id, e.actor_id, e.kind,
         e.params ->> 'of' as undo_of_kind, e.params ->> 'mode' as link_mode,
         e.undo_of, e.state, e.error_code, e.counts, e.attempts,
         e.created_at, e.settled_at, e.expires_at
  from private.catalog_content_changes e;
revoke all on public.analytics_catalog_content_changes from public, anon, authenticated, service_role;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'wishly_analytics_ro') then
    grant select on public.analytics_catalog_content_changes to wishly_analytics_ro;
  end if;
end $$;

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('soty-catalog-content-expire', '17 3 * * *',
      'select private.expire_catalog_content_changes(5000)');
  end if;
end $$;
