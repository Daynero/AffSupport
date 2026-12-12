-- How long a quick catalog batch took, for everyone who opens it (owner, 2026-12-05: «додай
-- таймер при створенні швидких каталогів, щоб всім було видно за скільки створюються»).
--
-- The receipt and the launch list's entry carry `createdAt` (the batch was admitted) and
-- `finishedAt`: the moment its last catalog settled (ready or failed), null while any is still
-- pending or running. A canceled row does not count. The page counts up from `createdAt` while
-- the batch works and shows `finishedAt − createdAt` once it is done.

create function private.patch_function_0293(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_0293_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

create function private.quick_catalog_finished_at(p_attempt uuid)
returns timestamptz language sql stable set search_path = '' as $$
  select case
    when count(*) filter (where r.state <> 'canceled') > 0
     and count(*) filter (where r.state in ('pending', 'running')) = 0
    then max(r.updated_at) filter (where r.state in ('ready', 'failed')) end
  from private.quick_catalog_rows r where r.attempt_id = p_attempt
$$;
revoke all on function private.quick_catalog_finished_at(uuid) from public, anon, authenticated, service_role;

select private.patch_function_0293(
  'private.quick_catalog_receipt(uuid)'::regprocedure,
  $f$'id', a.id, 'attemptKey', a.attempt_key, 'canceled', a.canceled_at is not null,$f$,
  $r$'id', a.id, 'attemptKey', a.attempt_key, 'canceled', a.canceled_at is not null,
    'createdAt', a.created_at, 'finishedAt', private.quick_catalog_finished_at(a.id),$r$);

select private.patch_function_0293(
  'public.list_quick_catalog_attempts(uuid,integer,timestamptz,uuid)'::regprocedure,
  $f$'total', total, 'ready', ready, 'failed', failed, 'active', active, 'names', names$f$,
  $r$'total', total, 'ready', ready, 'failed', failed, 'active', active, 'names', names,
      'finishedAt', private.quick_catalog_finished_at(id)$r$);

drop function private.patch_function_0293(regprocedure, text, text);
