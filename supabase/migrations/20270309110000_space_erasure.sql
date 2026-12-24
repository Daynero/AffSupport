-- What a deleted space leaves after its seven days: nothing. Its rows go in portions, ten seconds
-- each minute at most, and the last step deletes the space itself. That delete is what has always queued
-- the files: the `t/<space>/` prefix, the public videos, the pictures and the catalog tables. The
-- sweepers that exist take them from there; there is no second one.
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
    select pg_catalog.to_regclass(x.name) from unnest(array[
      'private.catalog_settings_journal', 'private.catalog_publication_commands',
      'private.catalog_restitch_operations', 'private.launch_video_absence_observations',
      'private.restitch_tail_tickets', 'private.restitch_tail_copy_demand']) as x(name)
    where pg_catalog.to_regclass(x.name) is not null
  ), found(oid, predicate) as (
    select named.oid, 't.team_id = $1' from named where named.oid <> 'public.team_materials'::regclass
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
  -- These go with the space itself, in the last step: its owner and accounts (guards that read the
  -- space), the counters its files are subtracted from, the connection whose key goes with it, and
  -- the pictures only the space's own delete queues for removal.
  where found.oid <> all (array[
    'public.team_members', 'public.team_accounts', 'public.team_account_agents',
    'public.space_storage_usage', 'public.team_drive_connections',
    'private.catalog_image_publications', 'public.team_catalog_image_imports',
    'private.catalog_image_import_entries']::regclass[])
  order by (select count(*) from pg_catalog.pg_constraint k where k.contype = 'f' and k.confrelid = found.oid),
           found.oid::regclass::text, found.predicate;
$$;
revoke all on function private.space_erasure_targets() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 3. One space, as far as the deadline allows. True when nothing of it is left.
--
-- Every portion is its own subtransaction: one that fails takes nothing back but itself. A table
-- whose rows are still held by another is met again on the next round, after that other one. Where the
-- time ran out is written down, so a round longer than one turn still ends.
create function private.erase_removed_space(p_team uuid, p_deadline timestamptz)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  space_status text;
  item private.space_removals;
  targets regclass[];
  predicates text[];
  nth integer;
  quiet integer;
  taken boolean;
  todo_table regclass;
  portion integer;
  gone integer;
  total bigint := 0;
  refused text;
  credentials uuid[];
  credential uuid;
begin
  select team.status into space_status from public.teams as team where team.id = p_team for update skip locked;
  if not found and exists (select 1 from public.teams as team where team.id = p_team) then
    return false; -- Somebody holds it, perhaps bringing it back.
  end if;
  select * into item from private.space_removals as r where r.team_ref = p_team for update;
  if item.team_ref is null or item.restored_at is not null or item.erased_at is not null
     or item.purge_after > clock_timestamp() then
    return false;
  end if;
  if space_status is not null and space_status <> 'archived' then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;
  update private.space_removals as r set erasing_at = coalesce(r.erasing_at, clock_timestamp())
   where r.team_ref = p_team;
  if space_status is null then
    update private.space_removals as r set erased_at = clock_timestamp() where r.team_ref = p_team;
    return true;
  end if;

  -- A check left for the commit would undo every portion at once: each answers for itself.
  set constraints all immediate;

  -- Keys in the vault that no trigger takes away with their row.
  delete from vault.secrets as s where s.id in (
    select d.rotation_secret_id from private.team_recovery_delegations as d where d.team_id = p_team
    union all
    select c.response_secret_id from private.team_recovery_claim_receipts as c
      join private.team_recovery_delegations as d on d.id = c.delegation_id where d.team_id = p_team
    union all
    select o.pkce_verifier_secret_id from private.drive_oauth_transactions as o where o.team_id = p_team);

  -- A result and what asked for it hold each other: only one statement lets both go.
  begin
    with asked as (delete from public.team_library_requirements as q where q.team_id = p_team),
         tried as (delete from private.team_library_attempts as a where a.team_id = p_team)
    delete from public.team_library_results as r where r.team_id = p_team;
  exception when others then null; -- Met again below, table by table.
  end;

  -- A portion that ran out of time last time is halved each time it does.
  select greatest(1, 100 >> least(f.attempts, 6)) into portion
    from private.settle_row_failures as f where f.scope = 'space_erase' and f.row_id = p_team;
  portion := coalesce(portion, 100);

  select array_agg(t.target order by t.n), array_agg(t.predicate order by t.n) into targets, predicates
    from private.space_erasure_targets() with ordinality as t(target, predicate, n);

  -- Table after table, round after round, until a whole round takes nothing: a row's removal may
  -- write another, or free one that was held.
  nth := item.next_target;
  quiet := item.quiet_targets;
  refused := case when quiet > 0 then item.last_refusal end;
  while quiet < cardinality(targets) loop
    if nth > cardinality(targets) then nth := 1; end if;
    todo_table := targets[nth];
    taken := false;
    loop
      if clock_timestamp() >= p_deadline then
        update private.space_removals as r set erased_rows = r.erased_rows + total, last_refusal = refused,
          next_target = nth, quiet_targets = case when taken then 0 else quiet end where r.team_ref = p_team;
        return false;
      end if;
      begin
        execute pg_catalog.format(
          'with doomed as materialized (select t.ctid as at from %1$s t where %2$s limit %3$s), '
          'gone as (delete from %1$s t where t.ctid = any(array(select doomed.at from doomed)) returning t.*)%4$s '
          'select count(*) from gone',
          todo_table, predicates[nth], portion,
          -- Pictures of launches lie in the public bucket under names only their rows know.
          case when todo_table = 'private.launch_creative_images'::regclass then
            ', queued as (insert into private.catalog_image_purges (scope_id, bucket_kind, object_key, reason) '
            'select gone.team_id, ''public'', gone.object_key, ''team_deleted'' from gone '
            'where gone.state <> ''purged'' on conflict (bucket_kind, object_key) do nothing)' else '' end)
          into gone using p_team;
        total := total + gone;
        taken := taken or gone > 0;
        exit when gone < portion;
      exception
        when query_canceled then
          perform private.note_settle_row_failure('space_erase', p_team, sqlstate, sqlerrm);
          update private.space_removals as r set erased_rows = r.erased_rows + total, last_refusal = refused,
            next_target = nth, quiet_targets = case when taken then 0 else quiet end where r.team_ref = p_team;
          return false;
        when others then
          refused := pg_catalog.left(pg_catalog.concat_ws(', ', refused, todo_table::text || ' ' || sqlstate), 500);
          exit;
      end;
    end loop;
    if taken then
      quiet := 0;
      refused := null;
    else
      quiet := quiet + 1;
    end if;
    nth := nth + 1;
  end loop;
  -- The last step is one statement that cannot stop halfway: what the round left of this turn may be
  -- too little for it, so it waits for a turn of its own.
  if clock_timestamp() > p_deadline - interval '5 seconds' then
    update private.space_removals as r set erased_rows = r.erased_rows + total, last_refusal = refused,
      next_target = 1, quiet_targets = quiet where r.team_ref = p_team;
    return false;
  end if;
  -- If the last step fails, the next turn begins a new round.
  update private.space_removals as r set erased_rows = r.erased_rows + total, next_target = 1, quiet_targets = 0
   where r.team_ref = p_team;

  -- Only what goes with the space itself is left.
  begin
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
    delete from public.teams as team where team.id = p_team and team.status = 'archived';
    if exists (select 1 from public.teams as team where team.id = p_team) then
      raise exception 'WRONG_STATE' using errcode = '55000';
    end if;
    update private.space_removals as r set erased_at = clock_timestamp(), last_refusal = null
     where r.team_ref = p_team;
    perform private.clear_settle_row_failure('space_erase', p_team);
  exception when query_canceled or others then
    perform private.note_settle_row_failure('space_erase', p_team, sqlstate, sqlerrm);
    update private.space_removals as r set last_refusal = coalesce(refused, 'public.teams ' || sqlstate)
     where r.team_ref = p_team;
    return false;
  end;
  return true;
end;
$$;
revoke all on function private.erase_removed_space(uuid, timestamptz) from public, anon, authenticated, service_role;

create function private.erase_removed_spaces() returns integer
language plpgsql
security definer
set search_path = ''
set lock_timeout = '2s'
as $$
declare
  deadline timestamptz := clock_timestamp() + interval '10 seconds';
  space uuid;
  finished integer := 0;
begin
  for space in
    select r.team_ref from private.space_removals as r
     where r.restored_at is null and r.erased_at is null and r.purge_after <= clock_timestamp()
       -- A space whose turn failed waits longer each time, so it never stands before the others.
       and not private.settle_row_deferred('space_erase', r.team_ref)
     order by r.purge_after limit 20
  loop
    exit when clock_timestamp() >= deadline;
    begin
      if private.erase_removed_space(space, deadline) then finished := finished + 1; end if;
    exception when query_canceled or others then
      perform private.note_settle_row_failure('space_erase', space, sqlstate, sqlerrm);
    end;
  end loop;
  return finished;
end;
$$;
revoke all on function private.erase_removed_spaces() from public, anon, authenticated, service_role;

-- What an agent reads to say where a deleted space stands. No name, no person.
create view public.analytics_space_removals with (security_invoker = false) as
select r.team_ref as team_id, r.removed_at, r.purge_after, r.restored_at, r.erasing_at, r.erased_at,
       r.erased_rows, r.last_refusal, f.last_code as last_error, f.attempts, f.retry_after,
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
    perform cron.schedule('soty-space-erasure', '* * * * *',
      'set statement_timeout = ''30s''; select private.erase_removed_spaces()');
  end if;
end;
$cron$;

commit;
