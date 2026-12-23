-- A quick catalog that is canceled waits in the trash for seven days, and «Скасувати» leaves what is
-- ready.
--
-- The clean-up after a cancel (`service_clean_canceled_quick_r2_catalogs`) trashed the catalog and
-- erased it in the same transaction: one click on «Скасувати все (готових: N)» or on a row's bin
-- took a catalog whose address was already given to Facebook, and nothing could bring it back.
--
-- * The clean-up only trashes. The week, the address and the way back are those of every other
--   catalog of an R2 space (20270221110000). This makes the old web safe too.
-- * It takes a catalog once per cancel (`quick_catalog_rows.put_away_at`): a catalog the person
--   brought back from the trash is theirs, and would otherwise be trashed again a minute later.
-- * `cancel_quick_catalog_unfinished` stops the rows that have no catalog yet and leaves the ready
--   ones in their batch. `cancel_quick_catalog_attempt` stays what it was: the whole batch goes,
--   which is what deleting a batch in the list asks for.
-- * A ready catalog is deleted only by who may delete. Both cancels asked for `upload` alone, so an
--   editor, whom every other way refuses, took ready catalogs away through them. What is still being
--   made is stopped with `upload`, as before, also by an older web that asks to cancel the batch.
--   Drive spaces keep the old rule: a cancel touches no ready catalog there.
-- * A catalog that lay in the trash before the cancel is put away as well: brought back, it stays.
--   And one brought back can be uploaded to Meta again.
--
-- Additive; reverse steps in ROLLBACK.md.

set lock_timeout = '5s';

alter table private.quick_catalog_rows add column if not exists put_away_at timestamptz;
comment on column private.quick_catalog_rows.put_away_at is
  'When the clean-up after a cancel put the catalog of this row into the trash. Only a later cancel puts it there again.';

CREATE OR REPLACE FUNCTION public.service_clean_canceled_quick_r2_catalogs(p_limit integer DEFAULT 20)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  target record;
  removed integer := 0;
begin
  if p_limit is null or p_limit not between 1 and 20 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  for target in
    select m.id, m.team_id, r.attempt_id, r.ordinal
    from private.quick_catalog_attempts a
    join private.quick_catalog_rows r on r.attempt_id = a.id and r.team_id = a.team_id
    join private.catalog_generation_intents i on i.team_id = a.team_id and i.actor_id = a.actor_id
      and i.request_key = 'product-catalog:' || r.child_key and i.state = 'registered'
    join public.team_product_catalogs c on c.team_id = i.team_id
      and c.material_id = case
        when i.result#>>'{catalog,materialId}' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then (i.result#>>'{catalog,materialId}')::uuid
      end
    join public.team_materials m on m.id = c.material_id and m.team_id = c.team_id
    join public.teams t on t.id = m.team_id and t.storage_backend = 'r2'
    where (a.canceled_at is not null or r.canceled_at is not null)
      and greatest(a.canceled_at, r.canceled_at) > coalesce(r.put_away_at, '-infinity'::timestamptz)
      and m.connection_id is null and m.lifecycle = 'active'
    order by coalesce(a.canceled_at, r.canceled_at), m.id
    for update of m skip locked limit p_limit
  loop
    update public.team_materials
    set lifecycle = 'trashed', trashed_at = clock_timestamp(), placement_state = 'ready'
    where team_id = target.team_id and id = target.id and lifecycle = 'active';

    update private.quick_catalog_rows set put_away_at = clock_timestamp()
    where attempt_id = target.attempt_id and ordinal = target.ordinal;
    removed := removed + 1;
    perform private.space_content_changed(target.team_id, null);
  end loop;
  return removed;
end;
$function$;
revoke all on function public.service_clean_canceled_quick_r2_catalogs(integer) from public, anon, authenticated;
grant execute on function public.service_clean_canceled_quick_r2_catalogs(integer) to service_role;

CREATE OR REPLACE FUNCTION private.quick_catalog_cleanup_due()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  -- 20270220110000: the canceled rows come from the two partial indexes of canceled work
  -- (quick_catalog_attempts_canceled, quick_catalog_rows_canceled), not from every row there is.
  with canceled as (
    select r.team_id, a.actor_id, r.child_key
      from private.quick_catalog_attempts a
      join private.quick_catalog_rows r on r.attempt_id = a.id and r.team_id = a.team_id
     where a.canceled_at is not null
       and greatest(a.canceled_at, r.canceled_at) > coalesce(r.put_away_at, '-infinity'::timestamptz)
    union all
    select r.team_id, a.actor_id, r.child_key
      from private.quick_catalog_rows r
      join private.quick_catalog_attempts a on a.id = r.attempt_id and a.team_id = r.team_id
     where r.canceled_at is not null and a.canceled_at is null
       and r.canceled_at > coalesce(r.put_away_at, '-infinity'::timestamptz)
  )
  select exists (
    select 1
    from canceled q
    join private.catalog_generation_intents i on i.team_id = q.team_id and i.actor_id = q.actor_id
      and i.request_key = 'product-catalog:' || q.child_key and i.state = 'registered'
    join public.team_product_catalogs c on c.team_id = i.team_id
      and c.material_id = case
        when i.result#>>'{catalog,materialId}' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then (i.result#>>'{catalog,materialId}')::uuid
      end
    join public.team_materials m on m.id = c.material_id and m.team_id = c.team_id
    join public.teams t on t.id = m.team_id and t.storage_backend = 'r2'
    where m.connection_id is null and m.lifecycle = 'active'
  )
$function$;

create or replace function public.cancel_quick_catalog_unfinished(p_team uuid, p_attempt_key uuid, p_expected_actor uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_attempt uuid;
  v_ordinal integer;
begin
  perform private.launch_access(p_team, 'upload');
  if actor is distinct from p_expected_actor then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_attempt_key is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- The lock both cancels take.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_team::text || actor::text || p_attempt_key::text || 'quick-catalog', 0)
  );
  -- Locked first, as the settle of a row does: a row is ready before this cancel or canceled by it.
  select a.id into v_attempt from private.quick_catalog_attempts a
   where a.team_id = p_team and a.actor_id = actor and a.attempt_key = p_attempt_key and a.canceled_at is null
     for update;
  if v_attempt is null
     or not exists (select 1 from private.quick_catalog_rows r where r.attempt_id = v_attempt and r.state = 'ready') then
    -- Nothing ready to keep (or not admitted yet): the whole batch is canceled, a late admission too.
    return public.cancel_quick_catalog_attempt(p_team, p_attempt_key, p_expected_actor);
  end if;
  for v_ordinal in
    select r.ordinal from private.quick_catalog_rows r
     where r.attempt_id = v_attempt and r.state in ('pending', 'running') order by r.ordinal
     for update
  loop
    perform public.cancel_quick_catalog_row(p_team, p_attempt_key, v_ordinal, p_expected_actor);
  end loop;
  return private.quick_catalog_receipt(v_attempt);
end;
$$;
revoke all on function public.cancel_quick_catalog_unfinished(uuid, uuid, uuid) from public, anon;
grant execute on function public.cancel_quick_catalog_unfinished(uuid, uuid, uuid) to authenticated;

-- A ready catalog needs the right to delete ------------------------------------------------------

create or replace function private.quick_catalog_delete_refused(p_attempt uuid, p_ordinal integer) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.quick_catalog_rows r
      join public.team_materials m on m.team_id = r.team_id and m.id = r.catalog_id and m.lifecycle = 'active'
     where r.attempt_id = p_attempt and (p_ordinal is null or r.ordinal = p_ordinal)
       and r.state = 'ready' and r.canceled_at is null
       and private.space_is_r2(r.team_id) and not private.can(r.team_id, 'delete', auth.uid()));
$$;
revoke all on function private.quick_catalog_delete_refused(uuid, integer) from public, anon, authenticated, service_role;

-- A catalog of a canceled row that is in the trash already needs no clean-up.
create or replace function private.quick_catalogs_in_trash_are_away(p_attempt uuid, p_ordinal integer) returns void
language sql security definer set search_path = '' as $$
  update private.quick_catalog_rows r set put_away_at = clock_timestamp()
   where r.attempt_id = p_attempt and (p_ordinal is null or r.ordinal = p_ordinal)
     and exists (select 1 from public.team_materials m where m.team_id = r.team_id and m.id = r.catalog_id
                   and m.connection_id is null and m.lifecycle = 'trashed');
$$;
revoke all on function private.quick_catalogs_in_trash_are_away(uuid, integer) from public, anon, authenticated, service_role;

create function private.patch_body_0221120000(p_function regprocedure, p_from text, p_to text) returns void
language plpgsql set search_path = '' as $$
declare v_body text := pg_catalog.pg_get_functiondef(p_function);
begin
  if position(p_to in v_body) > 0 then return; end if;
  if (length(v_body) - length(replace(v_body, p_from, ''))) <> length(p_from) then
    raise exception 'QUICK_CANCEL_BODY_MOVED %', p_function using errcode = '55000';
  end if;
  execute replace(v_body, p_from, p_to);
end;
$$;

select private.patch_body_0221120000('public.cancel_quick_catalog_row(uuid,uuid,integer,uuid)'::regprocedure,
$a$  -- A running row finishes its step first; its settle (or the expired lease) ends it canceled.
$a$,
$a$  if private.quick_catalog_delete_refused(attempt.id, p_ordinal) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  -- A running row finishes its step first; its settle (or the expired lease) ends it canceled.
$a$);
select private.patch_body_0221120000('public.cancel_quick_catalog_row(uuid,uuid,integer,uuid)'::regprocedure,
$a$  return private.quick_catalog_receipt(attempt.id);$a$,
$a$  perform private.quick_catalogs_in_trash_are_away(attempt.id, p_ordinal);
  return private.quick_catalog_receipt(attempt.id);$a$);
select private.patch_body_0221120000('public.cancel_quick_catalog_attempt(uuid,uuid,uuid)'::regprocedure,
$a$  insert into private.quick_catalog_attempts(team_id, actor_id, attempt_key, canceled_at)$a$,
$a$  -- 20270221120000: who may not delete stops what is not made yet; the ready catalogs stay.
  select * into attempt from private.quick_catalog_attempts
    where team_id = p_team and actor_id = actor and attempt_key = p_attempt_key for update;
  if attempt.id is not null and attempt.canceled_at is null and private.quick_catalog_delete_refused(attempt.id, null) then
    if not exists (select 1 from private.quick_catalog_rows r where r.attempt_id = attempt.id
                     and r.canceled_at is null and r.state in ('pending', 'running')) then
      raise exception 'PERMISSION_DENIED' using errcode = '42501';
    end if;
    return public.cancel_quick_catalog_unfinished(p_team, p_attempt_key, p_expected_actor);
  end if;
  insert into private.quick_catalog_attempts(team_id, actor_id, attempt_key, canceled_at)$a$);
select private.patch_body_0221120000('public.cancel_quick_catalog_attempt(uuid,uuid,uuid)'::regprocedure,
$a$  return private.quick_catalog_receipt(attempt.id);$a$,
$a$  perform private.quick_catalogs_in_trash_are_away(attempt.id, null);
  return private.quick_catalog_receipt(attempt.id);$a$);

drop function private.patch_body_0221120000(regprocedure, text, text);

-- A canceled row hides its catalog from the upload to Meta until the clean-up has put it away; one
-- that lives after that was brought back by a person.
do $view$
declare
  v_body text := pg_catalog.pg_get_viewdef('private.meta_ready_catalogs'::regclass);
  v_from constant text := '(r.state <> ''ready''::text)';
begin
  if position('put_away_at' in v_body) > 0 then return; end if;
  if (length(v_body) - length(replace(v_body, v_from, ''))) <> length(v_from) then
    raise exception 'META_READY_VIEW_MOVED' using errcode = '55000';
  end if;
  execute 'create or replace view private.meta_ready_catalogs with (security_invoker = true) as '
    || replace(v_body, v_from, v_from || ' AND (r.put_away_at IS NULL)');
end;
$view$;

reset lock_timeout;
