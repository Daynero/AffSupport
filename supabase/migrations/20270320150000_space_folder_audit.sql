-- Once a night: does the journal of the folder still say what the space is?
--
-- private.space_folder_entries is a copy that three triggers keep. A trigger that somebody switched off, a
-- TRUNCATE, or a row put back with `session_replication_role = replica` passes them by, and from then on the
-- computers show something else than Soty and nobody hears of it. So the copy is compared with
-- public.team_materials, whole, for every space that has the folder:
--
--   1. private.space_folder_compare  one portion of one space, in one statement, so both sides are of the
--                                    same moment and nobody has to stand still for it;
--   2. private.space_folder_audit    the nightly run: a second at most, no lock that a writer could meet;
--   3. storage.folder_audit          the class of Vady that tells: a trigger that is off, a difference, an
--                                    audit that has not come to its end for three days, signals that got lost.
--
-- A difference is written down and never repaired here: whoever made it may be making the next one, and a
-- silent repair would hide that. How to build the journal of a space anew is in the dossier of the class.
--
-- Additive: two private tables, one job, one class of Vady. Rollback: ROLLBACK.md.

-- 1. Where the audit stands, and what it has found ---------------------------------------------

set local lock_timeout = '1950ms';

create table private.space_folder_audits (
  team_id uuid primary key,
  -- The last row of the portion before; null: the next pass begins from the first one.
  after_id uuid,
  looked_at timestamptz not null default now(),
  -- When a whole pass came to its end last; null: none has yet.
  finished_at timestamptz
);

-- What is wrong now. A row leaves when the same place is compared again and nothing is wrong any more.
create table private.space_folder_drift (
  team_id uuid not null,
  material_id uuid not null,
  -- `missing`: in Soty and not in the folder; `extra`: the other way round; `differs`: in both, not the same.
  problem text not null check (problem in ('missing', 'extra', 'differs')),
  found_at timestamptz not null default now(),
  primary key (team_id, material_id)
);

alter table private.space_folder_audits enable row level security;
alter table private.space_folder_audits force row level security;
alter table private.space_folder_drift enable row level security;
alter table private.space_folder_drift force row level security;
revoke all on table private.space_folder_audits, private.space_folder_drift
  from public, anon, authenticated, service_role;

-- 2. One portion of one space ------------------------------------------------------------------

-- The materials after p_after, as far as p_portion rows of the journal reach. `next_id` is where the next
-- portion begins, null after the last one; `differences` is what is wrong in this one. The rows that should
-- be there are chosen as private.space_folder_open chooses them. A space that is not opened has no journal,
-- so nothing is wrong in it.
create function private.space_folder_compare(
  p_team uuid, p_after uuid default null, p_portion integer default 5000,
  out next_id uuid, out differences integer
)
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_from uuid := coalesce(p_after, '00000000-0000-0000-0000-000000000000');
  v_to uuid;
begin
  -- Only how far to go. What is written meanwhile makes the portion a little longer, never wrong.
  select e.material_id into next_id from private.space_folder_entries e
   where e.team_id = p_team and e.material_id > v_from
   order by e.material_id offset greatest(p_portion, 1) - 1 limit 1;
  v_to := coalesce(next_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff');

  -- One statement from here: a change and its row in the journal are committed together, so one snapshot
  -- sees both or neither.
  with opened as materialized (
    select s.team_id from private.space_folder_streams s where s.team_id = p_team and s.opened_at is not null
  ), shown as (
    select m.id, m.parent_folder_id::uuid as parent_id, place.kind, m.name,
           private.space_folder_own_state(p_team, m.parent_folder_id::uuid, m.lifecycle, m.folder_trash_root) as state,
           o.content_id as content_v
      from public.team_materials m
      cross join lateral (select private.space_folder_kind(
        m.kind, m.parent_folder_id, m.name, m.space_object_id, m.companion_kind) as kind) place
      left join public.space_objects o on o.id = m.space_object_id and o.team_id = m.team_id
     where m.team_id = p_team and m.connection_id is null and m.id > v_from and m.id <= v_to
       and place.kind is not null and exists (select 1 from opened)
  ), kept as (
    select e.material_id, e.parent_id, e.kind, e.name, e.state, e.content_v, e.seq
      from private.space_folder_entries e
     where e.team_id = p_team and e.material_id > v_from and e.material_id <= v_to and exists (select 1 from opened)
  ), judged as (
    select coalesce(shown.id, kept.material_id) as material_id,
           case
             when shown.id is not null and (kept.material_id is null or kept.state = 'gone') then 'missing'
             when shown.id is null and kept.state <> 'gone' then 'extra'
             -- A committed row without a number was never stamped: no computer hears of it.
             when kept.seq is null then 'differs'
             when shown.id is not null
               and (shown.kind, shown.name, shown.parent_id, shown.state, shown.content_v)
                 is distinct from (kept.kind, kept.name, kept.parent_id, kept.state, kept.content_v) then 'differs'
           end as problem
      from shown full join kept on kept.material_id = shown.id
  ), wrong as materialized (
    select judged.material_id, judged.problem from judged where judged.problem is not null
  ), settled as (
    delete from private.space_folder_drift d
     where d.team_id = p_team and d.material_id > v_from and d.material_id <= v_to
       and not exists (select 1 from wrong where wrong.material_id = d.material_id)
  ), noted as (
    insert into private.space_folder_drift as known (team_id, material_id, problem)
    select p_team, wrong.material_id, wrong.problem from wrong
    on conflict (team_id, material_id) do update set problem = excluded.problem
      where known.problem <> excluded.problem
  )
  select count(*) into differences from wrong;
end;
$$;

-- 3. The nightly run ---------------------------------------------------------------------------

-- One run: the opened spaces whose last whole pass is older than 20 hours, the one longest not looked at
-- first, for a second or so. It takes no lock of the journal, so nobody waits for it, and slot 64 is beside
-- the 64 of the spaces. A space with a fault keeps its place and goes to the end of the line; if that goes on
-- for three days, Vady says that its audit is late. Answers how many spaces it has finished with.
create function private.space_folder_audit(p_portion integer default 5000) returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_space record;
  v_after uuid;
  v_ended boolean;
  v_failed boolean;
  v_count integer := 0;
begin
  if not pg_catalog.pg_try_advisory_xact_lock(20270320, 64) then return 0; end if;

  -- Of a journal that is not there any more, or was built anew since.
  delete from private.space_folder_audits a where not exists (
    select 1 from private.space_folder_streams s where s.team_id = a.team_id and s.opened_at is not null);
  delete from private.space_folder_drift d where not exists (
    select 1 from private.space_folder_streams s where s.team_id = d.team_id and s.opened_at <= d.found_at);

  for v_space in
    select s.team_id, case when a.looked_at >= s.opened_at then a.after_id end as after_id
      from private.space_folder_streams s
      left join private.space_folder_audits a on a.team_id = s.team_id
     where s.opened_at is not null
       and (a.finished_at is null or a.finished_at < greatest(now() - interval '20 hours', s.opened_at))
     order by a.looked_at nulls first, s.team_id limit 50
  loop
    v_after := v_space.after_id;
    loop
      v_failed := false;
      begin
        select compared.next_id, compared.next_id is null into v_after, v_ended
          from private.space_folder_compare(v_space.team_id, v_after, p_portion) compared;
      exception when others then
        raise warning 'space folder audit of %: % %', v_space.team_id, sqlstate, sqlerrm;
        v_failed := true;
        v_ended := false;
      end;
      insert into private.space_folder_audits as known (team_id, after_id, looked_at, finished_at)
      values (v_space.team_id, v_after, pg_catalog.clock_timestamp(), case when v_ended then now() end)
      on conflict (team_id) do update set after_id = excluded.after_id, looked_at = excluded.looked_at,
        finished_at = coalesce(excluded.finished_at, known.finished_at);
      exit when v_ended or v_failed or pg_catalog.clock_timestamp() > now() + interval '1 second';
    end loop;
    if v_ended then v_count := v_count + 1; end if;
    exit when pg_catalog.clock_timestamp() > now() + interval '1 second';
  end loop;
  return v_count;
end;
$$;

-- 4. Who is told -------------------------------------------------------------------------------

-- A number that Vady may keep as evidence: it changes when the size does, not with every row.
create function private.space_folder_band(p_count bigint) returns text
language sql immutable set search_path = '' as $$
  select case when p_count >= 1000 then '1000+' when p_count >= 100 then '100+' when p_count >= 10 then '10+'
    when p_count >= 1 then '1+' else '0' end;
$$;

-- Four causes, all of them read and none of them mended:
--   trigger_off      subject 'trigger:<name>': one of the seven that keep the journal and the rights is not
--                    there or does not run. The journal lies from that moment, in every space at once
--   journal_differs  subject 'space:<id>': the audit has found rows that are not what the space is
--   audit_late       subject 'space:<id>': no whole pass for three days, so "nothing found" means nothing
--   signal_missed    subject 'space:<id>': a computer found changes that no signal had told it of, within a
--                    day. The rare check has caught them; many of these mean that the channel is not reliable
-- Identifiers only: no names of files, spaces or people, and nothing of a token or a channel.
create function private.vady_check_storage_folder_audit()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  with expected (table_name, trigger_name) as (values
    ('public.team_materials', 'space_folder_track_insert'),
    ('public.team_materials', 'space_folder_track_update'),
    ('public.team_materials', 'space_folder_track_delete'),
    ('private.space_folder_commits', 'space_folder_commit_due'),
    ('public.team_members', 'space_folder_member_rights'),
    ('public.teams', 'space_folder_team_rights'),
    ('public.profiles', 'space_folder_profile_rights')
  ), opened as (
    select s.team_id, s.opened_at, greatest(a.finished_at, s.opened_at) as sure_at
      from private.space_folder_streams s
      left join private.space_folder_audits a on a.team_id = s.team_id
     where s.opened_at is not null
  )
  select 'trigger_off', 'trigger:' || expected.trigger_name, null::uuid,
         jsonb_build_object('table', expected.table_name, 'state', case when t.oid is null then 'absent' else 'off' end),
         null::timestamptz
    from expected
    left join pg_catalog.pg_trigger t
      on t.tgrelid = pg_catalog.to_regclass(expected.table_name) and t.tgname = expected.trigger_name
   where t.oid is null or t.tgenabled not in ('O', 'A')
  union all
  select 'journal_differs', 'space:' || opened.team_id, opened.team_id,
         jsonb_build_object(
           'missing', private.space_folder_band(count(*) filter (where d.problem = 'missing')),
           'extra', private.space_folder_band(count(*) filter (where d.problem = 'extra')),
           'differs', private.space_folder_band(count(*) filter (where d.problem = 'differs')),
           'sample', to_jsonb((array_agg(d.material_id order by d.material_id))[1:5])),
         min(d.found_at)
    from opened
    join private.space_folder_drift d on d.team_id = opened.team_id and d.found_at >= opened.opened_at
   group by opened.team_id
  union all
  select 'audit_late', 'space:' || opened.team_id, opened.team_id,
         jsonb_build_object('last_whole_pass', opened.sure_at), opened.sure_at + interval '3 days'
    from opened
   where opened.sure_at < pg_catalog.clock_timestamp() - interval '3 days'
  union all
  select 'signal_missed', 'space:' || m.team_id, m.team_id,
         jsonb_build_object(
           'computers', private.space_folder_band(count(*)), 'missed', private.space_folder_band(sum(m.missed_signals)::bigint)),
         min(m.last_missed_at)
    from private.space_folder_mounts m
   where m.last_missed_at > pg_catalog.clock_timestamp() - interval '1 day'
   group by m.team_id
$$;

revoke all on function
  private.space_folder_compare(uuid, uuid, integer),
  private.space_folder_audit(integer),
  private.space_folder_band(bigint),
  private.vady_check_storage_folder_audit()
from public, anon, authenticated, service_role;

insert into private.vady_classes (class, area, title_uk, check_fn, severity) values
  ('storage.folder_audit', 'storage', 'Папка на комп''ютері показує не те, що є в просторі',
   'vady_check_storage_folder_audit', 2);

-- The hour after the cleaning, in short runs as well.
do $cron$
begin
  if exists (select 1 from pg_catalog.pg_namespace where nspname = 'cron') then
    perform cron.schedule('soty-space-folder-audit', '* 3 * * *', 'select private.space_folder_audit()');
  end if;
end;
$cron$;
