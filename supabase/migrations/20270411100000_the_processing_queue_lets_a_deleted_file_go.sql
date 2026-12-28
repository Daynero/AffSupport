-- A file that was once in the batch window can be deleted for good.
--
-- The window «Transcribe» writes a row of public.team_library_requirements for every video it finds,
-- and that row names the file with `on delete restrict`. Nothing took the row away, so
-- private.space_trash_delete_until met the foreign key, called the file held, and the trash kept it,
-- after «Empty the trash» and after the seven days alike.
--
-- What the queue knows about a file now goes with the file: the requests that name it, their attempts
-- and their results. A transcript or an optimised landing takes the request it answered, so the source
-- can be asked about again. Work under way is not torn: while a computer holds the lease the file is
-- held, as before, and goes the next time.
--
-- Two functions and nothing else: no table is locked, no row is written or deleted here.
begin;
set local lock_timeout = '1900ms';

create or replace function private.release_library_work(p_team uuid, p_material uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_asked uuid[];
begin
  begin
    -- Without waiting: who works on the file holds these rows and may be about to name the file.
    select array_agg(own.id) into v_asked from (
      select requirement.id from public.team_library_requirements requirement
       where requirement.team_id = p_team
         and (requirement.source_material_id = p_material
           or requirement.current_result_id in (
             select result.id from public.team_library_results result
              where result.team_id = p_team and result.material_id = p_material))
       for update nowait) own;
    perform 1 from private.team_library_attempts attempt
      where attempt.team_id = p_team
        and (attempt.requirement_id = any(v_asked) or attempt.result_material_id = p_material)
      for update nowait;
  exception when lock_not_available then
    raise exception 'IN_USE' using errcode = '23503', detail = 'The file is being processed.';
  end;
  if exists (
    select 1 from private.team_library_attempts attempt
     where attempt.requirement_id = any(v_asked) and attempt.state in ('leased', 'running')
       and attempt.lease_expires_at > pg_catalog.clock_timestamp())
  then
    raise exception 'IN_USE' using errcode = '23503', detail = 'The file is being processed.';
  end if;
  -- A result and what asked for it hold each other: only one statement lets both go. A result that is
  -- no longer the current one leaves alone; the request keeps the newer.
  with asked as (
    delete from public.team_library_requirements requirement where requirement.id = any(v_asked)
  ), found as (
    delete from public.team_library_results result
     where result.team_id = p_team and (result.requirement_id = any(v_asked) or result.material_id = p_material)
  )
  delete from private.team_library_attempts attempt
   where attempt.team_id = p_team
     and (attempt.requirement_id = any(v_asked) or attempt.result_material_id = p_material);
end;
$$;
revoke all on function private.release_library_work(uuid, uuid) from public, anon, authenticated, service_role;

do $patch$
declare
  v_function constant regprocedure := 'private.space_trash_delete_until(uuid,uuid[],text,timestamptz)'::regprocedure;
  v_body text := pg_catalog.pg_get_functiondef(v_function);
  v_from constant text := $a$      perform private.retire_catalog_creative_images(v_id);$a$;
  v_to constant text := $a$      perform private.retire_catalog_creative_images(v_id);
      -- What the processing queue knows about the file goes with it (undone if the file stays).
      perform private.release_library_work(p_team, v_id);$a$;
begin
  if position('private.release_library_work(p_team, v_id)' in v_body) > 0 then return; end if;
  if (length(v_body) - length(replace(v_body, v_from, ''))) <> length(v_from) then
    raise exception 'TRASH_DELETE_BODY_MOVED' using errcode = '55000';
  end if;
  execute replace(v_body, v_from, v_to);
end;
$patch$;

commit;
