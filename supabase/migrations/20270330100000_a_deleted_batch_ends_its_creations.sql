-- Beta 2026-12-25 (Demo): a quick batch that had failed was deleted from the list, and its catalogs
-- were still being made. The delete ended only the creations nobody had opened (reserved, planning,
-- planned). A creation that had failed once is `interrupted`: the recovery lane took it again every
-- five minutes for a day, and while it moved its video could not be replaced («Створюється»).
--
-- 1) Deleting a batch, or one row of it, ends every creation of it that has made nothing yet, the
--    interrupted ones too. One that has made its sheet or its feed is left to finish: it is
--    registered, and the clean-up puts it in the trash (20270221120000). The delete used to cancel
--    such a one while it was still `planning` or `planned`: its file stayed with nobody to clean it.
--    It becomes `interrupted` instead, the one state the guard of a deleted batch lets be resumed.
-- 2) A step a worker holds at that moment cannot make the catalog afterwards. Its next checkpoint
--    is refused (the creation is canceled), and its upload operation, if it has one, is canceled
--    under the lock the commit of the feed takes: either the catalog was there first and is kept
--    for the clean-up, or it is never made.
-- 3) A creation that gets there later — its sheet was refused after the delete — is ended by the
--    recovery's own pass instead of being put off for another five minutes.
-- 4) A sweep every five minutes takes what the delete could not: a creation it met in a deadlock,
--    and one whose worker died after the delete in a state no lane lists.
-- 5) The creations already left behind by deleted batches are ended once, here, by the same sweep.

-- A sheet or a feed of this creation may exist: it is finished and cleaned, never just canceled.
set local lock_timeout = '1900ms';

create or replace function private.quick_creation_made(p_operation uuid, p_checkpoint jsonb)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select coalesce(p_checkpoint ->> 'createStarted' = 'true', false)
      or p_checkpoint ? 'providerFileId' or p_checkpoint ? 'materialId'
      or exists (select 1 from public.team_operations o where o.id = p_operation and o.state = 'succeeded');
$function$;
revoke all on function private.quick_creation_made(uuid, jsonb) from public, anon, authenticated, service_role;

create or replace function private.end_deleted_quick_creation(p_intent uuid)
returns boolean
language plpgsql
security definer
set search_path to ''
as $function$
declare
  i private.catalog_generation_intents%rowtype;
  v_operation public.team_operations%rowtype;
  v_deleted timestamptz;
  v_set uuid;
  v_variant record;
begin
  select * into i from private.catalog_generation_intents where id = p_intent for update;
  if i.id is null or i.state not in ('reserved', 'planning', 'planned', 'interrupted')
     or i.request_key !~ '^product-catalog:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  -- Only what the person deleted: the whole batch, or this row of it.
  select max(greatest(a.canceled_at, r.canceled_at)) into v_deleted
    from private.quick_catalog_rows r
    join private.quick_catalog_attempts a on a.id = r.attempt_id
   where r.child_key = substring(i.request_key from 17)::uuid and r.team_id = i.team_id
     and a.team_id = i.team_id and a.actor_id = i.actor_id;
  if v_deleted is null then return false; end if;

  if i.operation_id is not null then
    select * into v_operation from public.team_operations where id = i.operation_id for update;
  end if;
  -- A sheet may exist, or the catalog does: it finishes on its own lane. A worker that holds it
  -- keeps its lease and goes on; otherwise the lane takes it when the lease is over. One the lane
  -- had given up on before the delete is tried once more; a day after the delete, no more.
  if private.quick_creation_made(i.operation_id, i.checkpoint) then
    if i.state <> 'interrupted' or (i.next_attempt_at = 'infinity' and i.updated_at < v_deleted) then
      update private.catalog_generation_intents
         set state = 'interrupted', updated_at = clock_timestamp(),
             next_attempt_at = case when v_deleted > clock_timestamp() - interval '24 hours'
               then clock_timestamp() + interval '30 seconds' else 'infinity' end
       where id = i.id;
    end if;
    return false;
  end if;
  -- The first videos of a Drive space are closed by their own rule (20261226890000).
  if i.state = 'interrupted' and exists (
       select 1 from private.catalog_video_sets s
        where s.catalog_intent_id = i.id and s.team_id = i.team_id) then
    return false;
  end if;
  if v_operation.state in ('pending', 'running') then
    perform public.service_transition_team_operation(
      v_operation.id, 'canceled', 'canceled', v_operation.progress, null, null, false);
  end if;

  -- Its videos, as the person's own Stop ends them (service_cancel_space_catalog_variants): the set
  -- first, then the operations, the order in which the agent's claim and failure take their locks.
  for v_set in
    select s.id from private.space_catalog_variant_sets s
     where s.catalog_intent_id = i.id and s.state = 'preparing' order by s.id for update
  loop
    update private.space_catalog_variant_sets set state = 'canceled', updated_at = clock_timestamp()
     where id = v_set;
    for v_variant in
      select o.id, o.progress from private.space_catalog_variants v
        join public.team_operations o on o.id = v.operation_id
       where v.set_id = v_set and o.state in ('pending', 'running')
       order by o.id for update of o
    loop
      perform public.service_transition_team_operation(
        v_variant.id, 'canceled', 'canceled', v_variant.progress, null, null, false);
    end loop;
  end loop;

  update private.catalog_generation_intents
     set state = 'canceled', lease_owner = null, lease_expires_at = null, next_attempt_at = null,
         updated_at = clock_timestamp()
   where id = i.id;
  -- Videos already made stay as files of the space; they no longer count under catalogs.
  perform private.space_material_ref_sync(v.output_material_id)
     from private.space_catalog_variants v
     join private.space_catalog_variant_sets s on s.id = v.set_id
    where s.catalog_intent_id = i.id and v.output_material_id is not null;
  return true;
end;
$function$;
revoke all on function private.end_deleted_quick_creation(uuid) from public, anon, authenticated, service_role;

-- The creations of a deleted batch (or of one deleted row), in one order. One that cannot be ended
-- now does not bring the delete back: the sweep below ends it.
create or replace function private.end_deleted_quick_creations(p_attempt uuid, p_ordinal integer)
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_intent uuid;
  v_done integer := 0;
begin
  -- All of them before the first is written: a write takes the space's launch lock, and a worker's
  -- checkpoint holds its creation while it waits for that lock.
  begin
    perform 1 from private.catalog_generation_intents i
     where i.id in (
       select x.id
         from private.quick_catalog_attempts a
         join private.quick_catalog_rows r on r.attempt_id = a.id
         join private.catalog_generation_intents x
           on x.team_id = a.team_id and x.actor_id = a.actor_id
          and x.request_key = 'product-catalog:' || r.child_key
        where a.id = p_attempt and (p_ordinal is null or r.ordinal = p_ordinal))
     order by i.id for update;
  exception when others then
    raise warning 'end_deleted_quick_creations %: % %', p_attempt, sqlstate, sqlerrm;
  end;
  for v_intent in
    select i.id
      from private.quick_catalog_attempts a
      join private.quick_catalog_rows r on r.attempt_id = a.id
      join private.catalog_generation_intents i
        on i.team_id = a.team_id and i.actor_id = a.actor_id
       and i.request_key = 'product-catalog:' || r.child_key
     where a.id = p_attempt and (p_ordinal is null or r.ordinal = p_ordinal)
       and i.state in ('reserved', 'planning', 'planned', 'interrupted')
     order by i.id
  loop
    begin
      if private.end_deleted_quick_creation(v_intent) then v_done := v_done + 1; end if;
    exception when others then
      raise warning 'end_deleted_quick_creation %: % %', v_intent, sqlstate, sqlerrm;
    end;
  end loop;
  return v_done;
end;
$function$;
revoke all on function private.end_deleted_quick_creations(uuid, integer) from public, anon, authenticated, service_role;

-- What a delete left behind. A creation a worker holds is left to it; one that must finish, and one
-- the rule of a Drive space closes, are not listed, so they never crowd out the others. No lock is
-- waited for longer than two seconds: the next pass is five minutes away.
create or replace function private.sweep_deleted_quick_creations(p_limit integer default 50)
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_intent uuid;
  v_done integer := 0;
begin
  perform pg_catalog.set_config('lock_timeout', '2s', true);
  for v_intent in
    select i.id
      -- From the open creations, a handful, by their own index: from the deleted batches it read every
      -- row of the history each time (300 000 rows: 91 ms against 4).
      from private.catalog_generation_intents i
      join private.quick_catalog_rows r
        on r.child_key = case
             when i.request_key ~ '^product-catalog:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
             then substring(i.request_key from 17)::uuid end
      join private.quick_catalog_attempts a
        on a.id = r.attempt_id and a.team_id = i.team_id and a.actor_id = i.actor_id
     where (a.canceled_at is not null or r.canceled_at is not null)
       and i.state not in ('registered', 'canceled') -- the predicate of catalog_generation_intents_open_idx
       and i.state in ('reserved', 'planning', 'planned', 'interrupted')
       and (i.lease_expires_at is null or i.lease_expires_at <= clock_timestamp())
       and (i.state <> 'interrupted'
         or (i.next_attempt_at = 'infinity' and i.updated_at < greatest(a.canceled_at, r.canceled_at))
         or not (private.quick_creation_made(i.operation_id, i.checkpoint)
           or exists (select 1 from private.catalog_video_sets s
                       where s.catalog_intent_id = i.id and s.team_id = i.team_id)))
     order by i.id
     limit greatest(1, least(coalesce(p_limit, 50), 1000))
  loop
    begin
      if private.end_deleted_quick_creation(v_intent) then v_done := v_done + 1; end if;
    exception when others then
      raise warning 'end_deleted_quick_creation %: % %', v_intent, sqlstate, sqlerrm;
    end;
  end loop;
  return v_done;
end;
$function$;
revoke all on function private.sweep_deleted_quick_creations(integer) from public, anon, authenticated, service_role;

do $patch$
declare
  d text;
  piece record;
begin
  for piece in
    select * from (values
      ('public.cancel_quick_catalog_attempt(uuid,uuid,uuid)',
$old$  update private.catalog_generation_intents i
    set state = 'canceled'
    from private.quick_catalog_rows r
    where r.attempt_id = attempt.id
      and i.team_id = attempt.team_id and i.actor_id = attempt.actor_id
      and i.request_key = 'product-catalog:' || r.child_key
      and i.state in ('reserved', 'planning', 'planned');
$old$,
$new$  -- 20270330100000: and the ones that failed once, with whatever a worker holds of them.
  perform private.end_deleted_quick_creations(attempt.id, null);
$new$),
      ('public.cancel_quick_catalog_row(uuid,uuid,integer,uuid)',
$old$  update private.catalog_generation_intents
    set state = 'canceled'
    where team_id = attempt.team_id and actor_id = attempt.actor_id
      and request_key = 'product-catalog:' || target.child_key
      and state in ('reserved', 'planning', 'planned');
$old$,
$new$  -- 20270330100000: the one that failed once too, with whatever a worker holds of it.
  perform private.end_deleted_quick_creations(attempt.id, p_ordinal);
$new$),
      ('public.service_defer_initial_catalog_recovery(uuid,uuid,text,text)',
$old$ if i.id is null then return 'missing';end if;
$old$,
$new$ if i.id is null then return 'missing';end if;
 -- 20270330100000: its batch was deleted and it has made nothing: it ends instead of waiting.
 if private.end_deleted_quick_creation(i.id) then return 'canceled';end if;
$new$)) as p(signature, old, new)
  loop
    select pg_get_functiondef(piece.signature::regprocedure) into d;
    if strpos(d, '20270330100000') > 0 then continue; end if;
    if strpos(d, piece.old) = 0 then
      raise exception 'DELETED_BATCH_PATCH_MISSING: %', piece.signature;
    end if;
    execute replace(d, piece.old, piece.new);
  end loop;
end
$patch$;

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('soty-deleted-quick-creations', '2-57/5 * * * *', $cron$select private.sweep_deleted_quick_creations()$cron$);
  end if;
end $$;

-- Those already left behind. Every other creation is refused by the function itself.
select private.sweep_deleted_quick_creations(1000);
