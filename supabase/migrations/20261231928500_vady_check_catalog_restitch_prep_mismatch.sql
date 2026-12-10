-- Vady: a re-stitch preparation record that describes another file (catalog.restitch_prep_mismatch).
--
-- On 08.12 a crossed row of public.team_material_restitch_prep in one space (a profile read from
-- a neighbour's file stored under this material) made every later background re-stitch of the
-- material cut it by the wrong shape: 101 STITCH_AUDIO_MISMATCH, then PROCESS_FAILED hangs and
-- AGENT_STALLED. Eight such rows were removed by hand. Two signals, one class, severity 3:
--
--   size_mismatch  subject 'material:<id>': the record's source_profile.sizeBytes is a number
--                  and is not the material's own size — the committed original in an R2 space
--                  (space_objects.byte_size), team_materials.size_bytes in a Drive one. The
--                  condition of fleur/catalog-flow/prep-invalidate/find-all.sql. A sizeBytes
--                  that is not a number is not judged. Evidence: both sizes, when and by whom it
--                  was prepared, and the ids of the same space's materials of the profile's size
--                  (whose profile it likely is) — ids only, never names or paths.
--   prep_rejected  subject 'space:<id>': since 23e062c7 the agent compares a stored record with
--                  the file it downloaded and journals stitcher/restitch_prep_rejected when they
--                  differ. Three or more in a space in 24 hours, the last within 6 hours, means
--                  records about other files still arrive (or a content mismatch the size check
--                  cannot see). The journal has no space; it is read per installation of the
--                  space's background delegations, through the (installation_id, recorded_at)
--                  index — rejections of a run not started by a delegated desktop are not seen.
--                  No event at all is silence.
--
-- Read-only, no healer (removing a record is the operator's step: prep-invalidate/apply.sql).
-- Not dependent on 20261231945000 (another branch's trigger). No index. Rollback: ROLLBACK.md.
begin;

create function private.vady_check_catalog_restitch_prep_mismatch()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  with crossed as (
    select p.material_id, p.team_id, p.prepared_at, p.prepared_by,
           coalesce(o.byte_size, m.size_bytes) as own_bytes,
           (p.source_profile ->> 'sizeBytes')::numeric as profile_bytes
    from public.team_material_restitch_prep as p
    join public.team_materials as m on m.id = p.material_id
    left join public.space_objects as o
      on o.id = m.space_object_id and o.team_id = m.team_id
     and o.kind = 'original' and o.state = 'committed'
    where pg_catalog.jsonb_typeof(p.source_profile -> 'sizeBytes') = 'number'
      and (p.source_profile ->> 'sizeBytes')::numeric
          is distinct from coalesce(o.byte_size, m.size_bytes)::numeric
  ), rejected as (
    select d.team_id, j.id, j.recorded_at, j.props ->> 'reason' as reason, j.props ->> 'runId' as run
    from (select distinct dd.team_id, dd.installation_id
          from private.team_recovery_delegations as dd
          where dd.installation_id is not null) as d
    cross join lateral (
      select r.id, r.recorded_at, r.props
      from public.agent_journal_records as r
      where r.installation_id = d.installation_id
        and r.recorded_at > pg_catalog.clock_timestamp() - interval '24 hours'
        and r.category = 'stitcher' and r.code = 'restitch_prep_rejected'
    ) as j
  ), rejected_space as (
    select r.team_id, count(distinct r.id) as events, count(distinct r.run) as runs,
           min(r.recorded_at) as first_at, max(r.recorded_at) as last_at,
           (select jsonb_agg(distinct coalesce(private.vady_key(x.reason), 'none'))
            from rejected as x where x.team_id = r.team_id) as reasons
    from rejected as r
    group by r.team_id
  )
  select 'size_mismatch', 'material:' || c.material_id, c.team_id,
         jsonb_build_object(
           'own_bytes', c.own_bytes,
           'profile_bytes', c.profile_bytes,
           'prepared_at', c.prepared_at,
           'prepared_by', c.prepared_by,
           'donors', coalesce((
             select jsonb_agg(d.id order by d.id)
             from (select dm.id
                   from public.team_materials as dm
                   left join public.space_objects as dob
                     on dob.id = dm.space_object_id and dob.team_id = dm.team_id
                    and dob.kind = 'original' and dob.state = 'committed'
                   where dm.team_id = c.team_id and dm.id <> c.material_id
                     and coalesce(dob.byte_size, dm.size_bytes)::numeric = c.profile_bytes
                   order by dm.id limit 10) as d), '[]'::jsonb)),
         c.prepared_at
  from crossed as c
  union all
  select 'prep_rejected', 'space:' || s.team_id, s.team_id,
         jsonb_build_object(
           'events_band', case when s.events >= 100 then '100+' when s.events >= 30 then '30+'
                               when s.events >= 10 then '10+' else '3+' end,
           'runs_band', case when s.runs >= 10 then '10+' when s.runs >= 3 then '3+' else '1+' end,
           'reasons', s.reasons),
         s.first_at
  from rejected_space as s
  where s.events >= 3
    and s.last_at > pg_catalog.clock_timestamp() - interval '6 hours'
$$;

revoke all on function private.vady_check_catalog_restitch_prep_mismatch()
  from public, anon, authenticated, service_role;

insert into private.vady_classes (class, area, title_uk, check_fn, severity) values
  ('catalog.restitch_prep_mismatch', 'restitch',
   'Підготовка перезашивки описує інший файл', 'vady_check_catalog_restitch_prep_mismatch', 3);

commit;
