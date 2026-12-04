-- The manager row is told whether the person looking at it may stop a catalog's first videos.
--
-- 20261226890000 gave the row a stop for first videos, and the server lets only the person who
-- created the catalog use it (the cancel acts in their name). The row could not know who that
-- was: every member saw a live stop, and everyone but the creator was answered «no permission»
-- after pressing it. The registry now adds `canStop: true` to the set's progress for the creator
-- of a set that can still be stopped, and nothing for anyone else; the row offers the stop only
-- with it and says who can stop the videos otherwise.
--
-- The rule is the one public.cancel_team_catalog_initial_video_as_actor applies; that function is
-- unchanged and stays the authority. No table, column or index.
-- Rollback: see ROLLBACK.md.
begin;

create function private.catalog_initial_video_stoppable_by(p_team uuid, p_set uuid, p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from private.catalog_video_sets s
    join private.catalog_generation_intents i
      on i.id = s.catalog_intent_id and i.team_id = s.team_id
    where s.id = p_set and s.team_id = p_team and p_user is not null
      and s.state in ('accepted', 'preparing', 'unknown')
      and i.state = 'registered'
      and i.actor_id = p_user
      and not exists (
        select 1 from private.launch_catalog_video_contexts l where l.catalog_intent_id = i.id));
$$;
revoke all on function private.catalog_initial_video_stoppable_by(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

create function private.patch_function_090s(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_090S_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

select private.patch_function_090s(
  'private.catalog_registry_video_generation(uuid,uuid)'::regprocedure,
  $find$'cancelCode',case when st='canceled' then private.catalog_initial_video_auto_cancel_code(p_team,sid) end)$find$,
  $repl$'cancelCode',case when st='canceled' then private.catalog_initial_video_auto_cancel_code(p_team,sid) end,'canStop',case when private.catalog_initial_video_stoppable_by(p_team,sid,auth.uid()) then true end)$repl$);

drop function private.patch_function_090s(regprocedure, text, text);
commit;
