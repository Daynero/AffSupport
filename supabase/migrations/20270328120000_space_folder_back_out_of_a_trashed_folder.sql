-- What the person takes out of a folder in the trash of a Mac comes back with all that is in it.
--
-- A folder in the trash is one row that was thrown away, and everything in it names that row as its root
-- (`folder_trash_root`). Asked for a folder out of the middle, the space gave back that row alone: it came back empty,
-- and its files went with the outer folder a week later.
--
-- What was thrown away by itself before that has no root and stays in the trash, as it does when the outer folder
-- comes back. The transcript of a video goes with it wherever it lies, into the trash and out of it.
--
-- Only this piece goes into the function: what other migrations have changed there stays.
do $patch$
declare
  c_function constant regprocedure :=
    'public.service_space_folder_restore(text,text,text,jsonb,text)'::regprocedure;
  c_before constant text :=
    $before$    v_ids := array(select distinct value::uuid from jsonb_array_elements_text(p_ids));$before$;
  v_body constant text := pg_catalog.pg_get_functiondef(c_function);
begin
  -- Run once more, it changes nothing.
  if pg_catalog.strpos(v_body, '-- 20270328120000:') > 0 then return; end if;
  if length(v_body) - length(replace(v_body, c_before, '')) <> length(c_before) then
    raise exception 'BACK_OUT_OF_FOLDER_PATCH_MISSING %', c_function using errcode = '55000';
  end if;
  execute replace(v_body, c_before, $piece$    -- 20270328120000: and what went into the trash inside them, when the folder above stays there.
    v_ids := array(
      with recursive coming as (
        select asked.id, x.folder_trash_root as root
          from (select distinct value::uuid as id from jsonb_array_elements_text(p_ids)) asked
          left join public.team_materials x
            on x.id = asked.id and x.team_id = m.team_id and x.lifecycle = 'trashed'
        union
        select x.id, coming.root from coming
          join public.team_materials x on x.team_id = m.team_id
           and (x.parent_folder_id = coming.id::text or x.companion_of = coming.id)
           and x.lifecycle = 'trashed' and x.folder_trash_root = coming.root
      )
      select distinct coming.id from coming);$piece$);
end;
$patch$;
