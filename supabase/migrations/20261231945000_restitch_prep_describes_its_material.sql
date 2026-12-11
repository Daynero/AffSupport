-- catalog-flow (2026-12-10): a preparation record is kept only when it describes its own video.
--
-- Production, read only (2026-12-10): eight rows of public.team_material_restitch_prep carry the
-- profile of ANOTHER video of the same space under the version of their own -- seven in one R2
-- space (2026-12-08..09, agent 1.8.1), one in a second (2026-12-06, agent 1.8.0). In each, the
-- stored profile's `path` and `modifiedAtMs` are those of the neighbour's own record: one reading,
-- reported by two or three re-stitches that ran at the same time on one computer.
--
-- Why: an agent before 1.8.2 kept what a re-stitch found about its source in ONE slot for all its
-- runs (fixed in the agent by ae638f59, released as 1.8.2). A run that overlapped another handed
-- back the other video's findings; `process/output/finalize` stored them through
-- public.service_record_material_restitch_prep under the version of the bytes the run really
-- downloaded. The key was right, the profile was a neighbour's. Every later background re-stitch
-- of that video took the record as it was and cut the video by another file's shape: 89
-- STITCH_AUDIO_MISMATCH and runs that hang until AGENT_STALLED in that space since 2026-12-08.
--
-- Agents before 1.8.2 are still installed, and no released agent checks a record against the file
-- in its hands (the agent of this branch does). So the database stops keeping such a record,
-- whoever writes it:
--
-- * a profile says how many bytes the file it was read from has (`sizeBytes`);
-- * the material says how many bytes it has (its committed R2 object, else its own `size_bytes`);
-- * when both are known and differ, the row is not written and a warning names the material.
--
-- One place, before insert and before an update of the profile or the version, so the three
-- writers are covered at once: the background recorder, `set_material_restitch_prep` (through
-- `private.write_material_restitch_prep`) and `r2_restitch_preparation_lease`. A writer whose row
-- was refused still answers as it did; to its caller the record is an optimisation, and a missing
-- one only means the next re-stitch reads the file itself.
--
-- What stays: a refusal record (no profile), a profile without `sizeBytes`, a material whose size
-- is unknown -- all written as before. On production 0 of 285 Drive records and 0 R2 records
-- other than the eight differ in size, so nothing a member prepared is refused.
--
-- The eight rows are not touched here: they are removed by hand, on the owner's word (package
-- `prep-invalidate`). Until then an agent with this branch's check skips them.
--
-- Additive (a function and a trigger) and idempotent. Rollback: ROLLBACK.md.
begin;

create or replace function private.restitch_prep_describes_material()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  profile_bytes numeric;
  material_bytes bigint;
begin
  if new.source_profile is null
     or jsonb_typeof(new.source_profile -> 'sizeBytes') is distinct from 'number' then
    return new;
  end if;
  profile_bytes := (new.source_profile ->> 'sizeBytes')::numeric;
  select coalesce(object.byte_size, material.size_bytes) into material_bytes
    from public.team_materials as material
    left join public.space_objects as object
      on object.id = material.space_object_id and object.team_id = material.team_id
     and object.kind = 'original' and object.state = 'committed'
   where material.id = new.material_id;
  if material_bytes is null or material_bytes < 1 or profile_bytes = material_bytes then
    return new;
  end if;
  -- Not an error: the run that reported it has succeeded, and its caller must not fail for it.
  raise warning 'RESTITCH_PREP_OTHER_FILE material=% profile_bytes=% material_bytes=%',
    new.material_id, profile_bytes, material_bytes;
  return null;
end;
$$;
revoke all on function private.restitch_prep_describes_material()
  from public, anon, authenticated, service_role;

drop trigger if exists restitch_prep_describes_material on public.team_material_restitch_prep;
create trigger restitch_prep_describes_material
  before insert or update of source_profile, drive_version
  on public.team_material_restitch_prep
  for each row execute function private.restitch_prep_describes_material();

commit;
