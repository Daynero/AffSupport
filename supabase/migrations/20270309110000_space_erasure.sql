-- What a deleted space leaves after its seven days: nothing. Its rows go in portions, each its own
-- transaction, ten seconds each minute at most, and the last step deletes the space itself. That
-- delete is what has always queued the files: the `t/<space>/` prefix, the public videos, the
-- pictures and the catalog tables. The sweepers that exist take them from there; there is no
-- second one.
--
-- Only a space with a row in `private.space_removals` is ever touched. One archived before
-- 20270309100000 has none and stays as it is.

begin;

-- ---------------------------------------------------------------------------------------------
-- 1. The re-stitch ledger lets a space that is being erased go. The fence of 20261207159000 waits
--    for a proof nobody writes yet; seven days after the space closed there is no work to protect.
create or replace function private.guard_restitch_selection_deletion() returns trigger
language plpgsql security definer set search_path='' as $fn$
declare operation_state text;
begin
 if exists(select 1 from private.space_removals r where r.team_ref=old.team_id
  and r.erasing_at is not null and r.restored_at is null) then return old;end if;
 -- Deletion already holds the root row. Do not wait in reverse order behind
 -- an issued-range writer; a failed NOWAIT preserves the entire deletion txn.
 perform 1 from private.restitch_selection_slots where root_operation_id=old.root_operation_id
  order by slot for update nowait;
 if exists(select 1 from private.restitch_selection_slots s,
  lateral jsonb_array_elements(s.budget->'transfers') t
  where s.root_operation_id=old.root_operation_id and t->'settlement'='null'::jsonb) then
  raise exception 'RESTITCH_SCREEN_ACCOUNTING_UNCERTAIN' using errcode='55000';end if;
 select state into operation_state from public.team_operations where id=old.root_operation_id;
 if operation_state is null then
  raise exception 'RESTITCH_SCREEN_ACCOUNTING_UNCERTAIN' using errcode='55000';end if;
 if operation_state in('pending','running') then raise exception 'WRONG_STATE' using errcode='55000';end if;
 -- Protocol1 admission has no wired executor-retirement proof yet. Missing
 -- proof is not quiescence, even if someone marked the parent terminal.
 -- Replace this conservative fence only alongside the verified owned-executor
 -- lifecycle; do not enable a product producer while retirement is incomplete.
 if old.recipe ? 'selectionProtocol' then
  raise exception 'RESTITCH_SCREEN_ACCOUNTING_UNCERTAIN' using errcode='55000';end if;
 return old;
exception when lock_not_available then
 raise exception 'RESTITCH_SCREEN_ACCOUNTING_UNCERTAIN' using errcode='55000';
end $fn$;

-- ---------------------------------------------------------------------------------------------
-- 2. Which rows are a space's own. Read from the schema, so a table added later is erased too:
--    every table a space owns through its foreign keys that names the space in `team_id`, the ones
--    that only point at such a row, and the few that name the space without a key. The least
--    referred to come first.

-- No key leads from these to a space, so no cascade ever takes them.
create function private.space_keyless_tables() returns regclass[]
language sql
stable
security definer
set search_path = ''
as $$
  select array_agg(pg_catalog.to_regclass(x.name)) from unnest(array[
    'private.catalog_settings_journal', 'private.catalog_publication_commands',
    'private.catalog_restitch_operations', 'private.launch_video_absence_observations',
    'private.restitch_tail_tickets', 'private.restitch_tail_copy_demand']) as x(name)
  where pg_catalog.to_regclass(x.name) is not null;
$$;
revoke all on function private.space_keyless_tables() from public, anon, authenticated, service_role;

create function private.space_erasure_targets()
returns table (target regclass, predicate text)
language sql
stable
security definer
set search_path = ''
as $$
  with recursive owned(oid) as (
    select k.conrelid from pg_catalog.pg_constraint k
     where k.contype = 'f' and k.confrelid = 'public.teams'::regclass and k.confdeltype in ('a', 'c', 'r')
    union
    select k.conrelid from owned join pg_catalog.pg_constraint k
      on k.confrelid = owned.oid and k.contype = 'f' and k.confdeltype in ('a', 'c', 'r')
  ), named(oid) as (
    select owned.oid from owned
    join pg_catalog.pg_attribute a on a.attrelid = owned.oid and a.attname = 'team_id'
      and a.atttypid = 'pg_catalog.uuid'::regtype and not a.attisdropped
    union
    select unnest(private.space_keyless_tables())::oid
  ), found(oid, predicate) as (
    select named.oid, 't.team_id = $1' from named
     where named.oid not in ('public.team_materials'::regclass, 'private.team_recovery_delegations'::regclass)
    union all
    -- A receipt has a key in the vault, and its delegation would take it along without one. It goes
    -- by itself, before its delegation: receipt, then key, the way the minute's sweep takes them.
    select x.target::regclass, x.predicate from (values
      ('private.team_recovery_claim_receipts',
       't.delegation_id in (select d.id from private.team_recovery_delegations d where d.team_id = $1)'),
      ('private.team_recovery_delegations',
       't.team_id = $1 and not exists (select 1 from private.team_recovery_claim_receipts c '
       'where c.delegation_id = t.id)')) as x(target, predicate)
    union all
    -- What stands on a file goes before the file, what is in a trashed folder before the folder.
    select 'public.team_materials'::regclass, x.predicate from (values
      ('t.team_id = $1 and t.companion_of is not null'),
      ('t.team_id = $1 and t.companion_of is null and not exists (select 1 from public.team_materials c '
       'where c.folder_trash_root = t.id)')) as x(predicate)
    union all
    -- No `team_id` and no cascade: it would hold the row it points at for ever.
    select k.conrelid, pg_catalog.format('(%s) in (select %s from %s p where p.team_id = $1)',
      (select pg_catalog.string_agg(pg_catalog.format('t.%I', a.attname), ', ' order by x.n)
         from unnest(k.conkey) with ordinality x(num, n)
         join pg_catalog.pg_attribute a on a.attrelid = k.conrelid and a.attnum = x.num),
      (select pg_catalog.string_agg(pg_catalog.format('p.%I', a.attname), ', ' order by x.n)
         from unnest(k.confkey) with ordinality x(num, n)
         join pg_catalog.pg_attribute a on a.attrelid = k.confrelid and a.attnum = x.num),
      k.confrelid::regclass)
    from pg_catalog.pg_constraint k
    join named on named.oid = k.confrelid
    where k.contype = 'f' and k.confdeltype in ('a', 'r')
      and not exists (select 1 from named n where n.oid = k.conrelid)
  )
  select found.oid::regclass, found.predicate from found
  left join (select k.confrelid as oid, count(*) as keys from pg_catalog.pg_constraint k
              where k.contype = 'f' group by k.confrelid) as referred on referred.oid = found.oid
  -- These go with the space itself, in the last step: its owner and accounts (guards that read the
  -- space), the counters its files are subtracted from, the connection whose key goes with it, the
  -- pictures only the space's own delete queues for removal, and its pause: without one the minute's
  -- sweep writes another, and a round would never come out empty.
  where found.oid <> all (array[
    'public.team_members', 'public.team_accounts', 'public.team_account_agents',
    'public.space_storage_usage', 'public.team_drive_connections', 'private.workspace_pauses',
    'private.catalog_image_publications', 'public.team_catalog_image_imports',
    'private.catalog_image_import_entries']::regclass[])
  order by coalesce(referred.keys, 0), found.oid::regclass::text, found.predicate;
$$;
revoke all on function private.space_erasure_targets() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 3. The rows of one table, with what only they can name: a key in the vault, a public picture.
--    With a limit, that many of those nobody holds. Without one, all of them: a row somebody holds
--    is waited for, and `lock_timeout` ends the waiting.
create function private.erase_space_rows(p_team uuid, p_table regclass, p_predicate text, p_limit integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  gone integer;
begin
  execute pg_catalog.format(
    case when p_limit is null then 'with gone as (delete from %1$s t where %2$s returning t.*)'
         else 'with doomed as materialized (select t.ctid as at from %1$s t where %2$s limit %3$s for update of t skip locked), '
              'gone as (delete from %1$s t where t.ctid = any(array(select doomed.at from doomed)) returning t.*)' end
    || case p_table::text
      -- Pictures of launches lie in the public bucket under names only their rows know.
      when 'private.launch_creative_images' then
        ', queued as (insert into private.catalog_image_purges (scope_id, bucket_kind, object_key, reason) '
        'select gone.team_id, ''public'', gone.object_key, ''team_deleted'' from gone '
        'where gone.state <> ''purged'' on conflict (bucket_kind, object_key) do nothing)'
      -- Keys in the vault that no trigger takes away with their row.
      when 'private.team_recovery_claim_receipts' then
        ', keys as (delete from vault.secrets s where s.id in (select gone.response_secret_id from gone))'
      when 'private.team_recovery_delegations' then
        ', keys as (delete from vault.secrets s where s.id in (select gone.rotation_secret_id from gone))'
      when 'private.drive_oauth_transactions' then
        ', keys as (delete from vault.secrets s where s.id in (select gone.pkce_verifier_secret_id from gone))'
      else '' end
    || ' select count(*) from gone', p_table, p_predicate, p_limit)
    into gone using p_team;
  return gone;
end;
$$;
revoke all on function private.erase_space_rows(uuid, regclass, text, integer) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 4. One portion of one space. The answer: `more` (a portion went, or the time did), `erased`,
--    `failed` (noted, waits longer each time) or `held` (somebody has the space, or it is not due).
--
-- Whoever calls commits after each answer, so nothing is held longer than one portion takes. The
-- first draft kept every lock for a whole turn of ten seconds, the space's row first, and took keys
-- out of the vault before the rows that name them, while everyone else goes the other way round:
-- `prune_empty_recovery_claims`, every minute, held a receipt and waited for its key, while the
-- erasing held the key and waited for the receipt (40P01, 2026-12-24). So here:
--   * the space's row is only shared: a late worker may still write a row that names the space;
--   * a row somebody holds is passed by and met on the next round; only the last step, which leaves
--     nothing to meet again, waits for it;
--   * a key goes after the row that names it, as everywhere else;
--   * what a removal touches further on is waited for a quarter of a second, and a portion is about
--     half of one. Postgres looks for a deadlock after a whole second, so it is nearly always this
--     side that gives way. A portion that turned out slow, or the last step, can still cost the
--     other side one attempt.
-- What stops a portion that hangs is the server's own `statement_timeout`: a call that commits can
-- have none of its own.
create function private.erase_removed_space(p_team uuid, p_deadline timestamptz)
returns text
language plpgsql
security definer
set search_path = ''
set lock_timeout = '250ms'
as $$
declare
  space_status text;
  item private.space_removals;
  targets regclass[];
  predicates text[];
  nth integer;
  quiet integer;
  todo_table regclass;
  began timestamptz;
  size integer;
  gone integer;
  refused text;
  credentials uuid[];
  credential uuid;
begin
  select team.status into space_status from public.teams as team where team.id = p_team for share skip locked;
  if not found and exists (select 1 from public.teams as team where team.id = p_team) then
    return 'held'; -- Perhaps its owner is bringing it back.
  end if;
  select * into item from private.space_removals as r where r.team_ref = p_team for update skip locked;
  if item.team_ref is null or item.restored_at is not null or item.erased_at is not null
     or item.purge_after > clock_timestamp() then
    return 'held';
  end if;
  if space_status is not null and space_status <> 'archived' then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;
  update private.space_removals as r
     set erasing_at = coalesce(r.erasing_at, clock_timestamp()),
         erased_at = case when space_status is null then clock_timestamp() end
   where r.team_ref = p_team;
  if space_status is null then
    perform private.erase_space_rows(p_team, t.name, 't.team_id = $1', null) from unnest(private.space_keyless_tables()) as t(name);
    return 'erased';
  end if;

  -- A check left for the commit would fail there, where nobody can say which row it was.
  set constraints all immediate;

  select array_agg(t.target order by t.n), array_agg(t.predicate order by t.n) into targets, predicates
    from private.space_erasure_targets() with ordinality as t(target, predicate, n);
  nth := item.next_target;
  quiet := item.quiet_targets;
  size := item.portion;
  refused := case when quiet > 0 then item.last_refusal end;

  -- A result and what asked for it hold each other: only one statement lets both go.
  if nth = 1 and quiet = 0 then
    begin
      with asked as (delete from public.team_library_requirements as q where q.team_id = p_team returning 1),
           tried as (delete from private.team_library_attempts as a where a.team_id = p_team returning 1),
           found as (delete from public.team_library_results as r where r.team_id = p_team returning 1)
      select (select count(*) from asked) + (select count(*) from tried) + (select count(*) from found) into gone;
      if gone > 0 then
        update private.space_removals as r set erased_rows = r.erased_rows + gone where r.team_ref = p_team;
        perform private.clear_settle_row_failure('space_erase', p_team);
        return 'more';
      end if;
    exception when others then null; -- Met again below, table by table.
    end;
  end if;

  -- Table after table, round after round, until a whole round takes nothing: a row's removal may
  -- write another, or free one that was held. Where it stopped is written down.
  while quiet < cardinality(targets) loop
    if clock_timestamp() >= p_deadline then
      update private.space_removals as r set next_target = nth, quiet_targets = quiet, last_refusal = refused,
        portion = size where r.team_ref = p_team;
      return 'more';
    end if;
    if nth > cardinality(targets) then nth := 1; end if;
    todo_table := targets[nth];
    gone := 0;
    began := clock_timestamp();
    begin
      gone := private.erase_space_rows(p_team, todo_table, predicates[nth], size);
    exception
      when query_canceled then
        perform private.note_settle_row_failure('space_erase', p_team, sqlstate, sqlerrm);
        update private.space_removals as r set next_target = nth, quiet_targets = quiet, last_refusal = refused,
          portion = greatest(1, size / 4) where r.team_ref = p_team;
        return 'failed';
      when others then
        refused := pg_catalog.left(pg_catalog.concat_ws(', ', refused, todo_table::text || ' ' || sqlstate), 500);
    end;
    if gone > 0 then
      -- Its rows are held until the commit: the next portion is one that takes about half a second,
      -- and a table not met yet begins with a few.
      update private.space_removals as r set erased_rows = r.erased_rows + gone, last_refusal = null, quiet_targets = 0,
        next_target = case when gone < size then nth + 1 else nth end,
        portion = case when clock_timestamp() - began > interval '500 milliseconds' then greatest(1, size / 2)
                       when gone < size then least(10, size)
                       when clock_timestamp() - began < interval '200 milliseconds' then least(100, size * 2)
                       else size end
       where r.team_ref = p_team;
      -- It moves again: the next failure is the first one, not one more.
      perform private.clear_settle_row_failure('space_erase', p_team);
      return 'more';
    end if;
    quiet := quiet + 1;
    nth := nth + 1;
    size := least(10, size);
  end loop;

  -- Only what goes with the space itself is left. One statement that cannot stop halfway, so it has
  -- a transaction to itself.
  if item.quiet_targets < cardinality(targets) then
    update private.space_removals as r set next_target = 1, quiet_targets = quiet, last_refusal = refused, portion = size
     where r.team_ref = p_team;
    return 'more';
  end if;
  -- If it fails, a new round begins: something of the space may have come meanwhile.
  update private.space_removals as r set next_target = 1, quiet_targets = 0 where r.team_ref = p_team;
  begin
    perform 1 from public.teams as team where team.id = p_team for update;
    select array_agg(distinct c.credential_id) into credentials
      from public.team_drive_connections as c where c.team_id = p_team and c.credential_id is not null;
    delete from public.team_drive_connections as c where c.team_id = p_team;
    foreach credential in array coalesce(credentials, '{}') loop
      -- The same Google account may serve another space, or be about to.
      if not exists (select 1 from public.team_drive_connections as c where c.credential_id = credential)
         and not exists (select 1 from private.process_upload_ownership as o where o.credential_id = credential)
         and not exists (select 1 from private.drive_credential_references as ref
                          where ref.credential_id = credential and ref.team_id <> p_team
                            and ref.expires_at > clock_timestamp()) then
        perform private.delete_google_drive_credential(credential);
      end if;
    end loop;
    -- A row the last round passed by would go with the space and leave what only it names.
    for nth in 1..cardinality(targets) loop
      if targets[nth]::text in ('private.launch_creative_images', 'private.team_recovery_claim_receipts',
                                'private.team_recovery_delegations', 'private.drive_oauth_transactions') then
        perform private.erase_space_rows(p_team, targets[nth], predicates[nth], null);
      end if;
    end loop;
    delete from public.teams as team where team.id = p_team and team.status = 'archived';
    if exists (select 1 from public.teams as team where team.id = p_team) then
      raise exception 'WRONG_STATE' using errcode = '55000';
    end if;
    -- And these stay behind for good. After the space: catalogs that went with it wrote journal rows.
    perform private.erase_space_rows(p_team, t.name, 't.team_id = $1', null) from unnest(private.space_keyless_tables()) as t(name);
    update private.space_removals as r set erased_at = clock_timestamp(), last_refusal = null
     where r.team_ref = p_team;
    perform private.clear_settle_row_failure('space_erase', p_team);
  exception
    when lock_not_available then
      -- Somebody still works with what is left. It stands aside for the others and looks again.
      update private.space_removals as r set held_at = clock_timestamp() where r.team_ref = p_team;
      return 'held';
    when query_canceled or others then
      perform private.note_settle_row_failure('space_erase', p_team, sqlstate, sqlerrm);
      update private.space_removals as r set last_refusal = coalesce(refused, 'public.teams ' || sqlstate)
       where r.team_ref = p_team;
      return 'failed';
  end;
  return 'erased';
end;
$$;
revoke all on function private.erase_removed_space(uuid, timestamptz) from public, anon, authenticated, service_role;

-- The next portion of whichever space is due first; null when there is nothing to do now.
create function private.erase_next_portion(p_deadline timestamptz) returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  space uuid;
  answer text;
begin
  for space in
    select r.team_ref from private.space_removals as r
     where r.restored_at is null and r.erased_at is null and r.purge_after <= clock_timestamp()
       -- A space whose turn failed waits longer each time, so it never stands before the others.
       and not private.settle_row_deferred('space_erase', r.team_ref)
       and (r.held_at is null or r.held_at < clock_timestamp() - interval '30 seconds')
     order by r.purge_after limit 20
  loop
    begin
      answer := private.erase_removed_space(space, p_deadline);
    exception when query_canceled or others then
      perform private.note_settle_row_failure('space_erase', space, sqlstate, sqlerrm);
      answer := 'failed';
    end;
    if answer <> 'held' then return answer; end if;
  end loop;
  return null;
end;
$$;
revoke all on function private.erase_next_portion(timestamptz) from public, anon, authenticated, service_role;

-- A turn: portions, each committed, for ten seconds. Looking through empty tables is a portion too.
-- A procedure that commits can have no settings of its own, so every name in it is spelled out.
create procedure private.run_space_erasure()
language plpgsql
as $$
declare
  deadline timestamptz := pg_catalog.clock_timestamp() + interval '10 seconds';
  answer text;
begin
  loop
    answer := private.erase_next_portion(least(deadline, pg_catalog.clock_timestamp() + interval '500 milliseconds'));
    commit;
    exit when answer is null or pg_catalog.clock_timestamp() >= deadline;
  end loop;
end;
$$;
revoke all on procedure private.run_space_erasure() from public, anon, authenticated, service_role;

-- What an agent reads to say where a deleted space stands. No name, no person.
create view public.analytics_space_removals with (security_invoker = false) as
select r.team_ref as team_id, r.removed_at, r.purge_after, r.restored_at, r.erasing_at, r.erased_at,
       r.erased_rows, r.last_refusal, r.held_at, f.last_code as last_error, f.attempts, f.retry_after,
       case when r.restored_at is not null then 'restored'
            when r.erased_at is not null then 'erased'
            when r.erasing_at is not null then 'erasing'
            when r.purge_after <= statement_timestamp() then 'due'
            else 'waiting' end as state
  from private.space_removals as r
  left join private.settle_row_failures as f on f.scope = 'space_erase' and f.row_id = r.team_ref;
revoke all on public.analytics_space_removals from public, anon, authenticated, service_role;
do $grant$
begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'wishly_analytics_ro') then
    grant select on public.analytics_space_removals to wishly_analytics_ro;
  end if;
end;
$grant$;

do $cron$
begin
  if exists (select 1 from pg_catalog.pg_namespace where nspname = 'cron') then
    -- One statement and nothing before it: only then may the procedure commit after each portion.
    perform cron.schedule('soty-space-erasure', '* * * * *', 'call private.run_space_erasure()');
  end if;
end;
$cron$;

commit;
