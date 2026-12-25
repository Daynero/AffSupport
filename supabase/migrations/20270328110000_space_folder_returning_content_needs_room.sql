-- A file that comes back from a folder within the week of 20270328100000 needs room in the plan.
--
-- The bytes of an erased file wait a week in storage and take no room meanwhile. Put back from the
-- trash of a Mac, such a file was let into a full space unasked. Now it is refused as any other file is
-- (QUOTA with `need` and `free`), stays on the computer and says why.
--
-- Only this piece goes into the function: what other migrations have changed there stays.
do $patch$
declare
  c_function constant regprocedure :=
    'public.service_space_folder_upload(text,text,text,uuid,text,bigint,text,text,timestamp,jsonb,uuid,text,boolean)'::regprocedure;
  c_before constant text :=
    $before$    if not private.space_object_revive(o.id) then return jsonb_build_object('kind', 'busy'); end if;$before$;
  v_body constant text := pg_catalog.pg_get_functiondef(c_function);
begin
  -- Run once more, it changes nothing.
  if pg_catalog.strpos(v_body, '-- 20270328110000:') > 0 then return; end if;
  if length(v_body) - length(replace(v_body, c_before, '')) <> length(c_before) then
    raise exception 'RETURNING_CONTENT_PATCH_MISSING %', c_function using errcode = '55000';
  end if;
  execute replace(v_body, c_before, $piece$    -- 20270328110000: content that waits to be erased has given its room back, and needs it again.
    if o.state <> 'committed' then
      declare
        v_room constant bigint := greatest(0, private.space_capacity_bytes(m.team_id)
          - private.space_used_bytes(m.team_id) - private.space_reserved_bytes(m.team_id)
          + case when spot.how = 'replace' then private.space_replacement_credit(m.team_id, spot.item, spot.current_v)
            else 0 end);
      begin
        if p_bytes > v_room then
          return private.space_folder_refused('QUOTA') || jsonb_build_object('need', p_bytes, 'free', v_room);
        end if;
      end;
    end if;
$piece$ || c_before);
end;
$patch$;

-- The storage pool of a team has a piece of its own for this function. Where the pool came first, it puts
-- the piece in now; where it comes later, it does so by itself.
do $pool$
begin
  if to_regprocedure('private.pool_patch_folder_upload()') is not null then
    perform private.pool_patch_folder_upload();
  end if;
end;
$pool$;
