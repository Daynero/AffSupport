-- What the build before made ahead by the wrong length is put aside by itself.
--
-- 20270409100000 left one step to a person: when the functions of its build are out,
-- call private.set_aside_other_choice_restitches with that moment, again and again until nothing is
-- left. A step like that is forgotten, and then a catalog keeps the old length for good.
--
-- The database cannot see a function being deployed, so the functions say it: each of the three that make
-- the updater's videos (team-recovery has space-storage's code inside it) calls
-- service_note_restitch_choice_build once in the life of a process. Only the build that knows the
-- choice has that call, so the first word of each is the proof that it is out. A quarter of an hour
-- after the last of the three no process of the build before is left (one lives under seven minutes):
-- that is the moment.
--
-- Then a job goes, every minute, at most five seconds, five catalogs to a transaction. Whatever stops
-- it, the next minute goes on: what is done no longer matches. Catalogs that were busy are asked
-- again every ten minutes, and after a failure of the whole look an hour passes. When none is left, or two weeks after the moment, it takes itself off the
-- schedule. Until all three have spoken it does nothing, so the migration may be out long before.
--
-- The state has no column that can hold an id: the search for the files of tasks (20270408100000)
-- stops at a table it does not know, and this is none of its business.
--
-- To look: select * from private.restitch_choice_rollout. ROLLBACK.md says how to stop it.
begin;

create table if not exists private.restitch_choice_rollout (
  only_row boolean primary key default true check (only_row),
  -- When a process of the build that knows the choice first spoke.
  drive_ops_at timestamptz,
  space_storage_at timestamptz,
  team_recovery_at timestamptz,
  done integer not null default 0,
  -- Passed over at the last look; null after a look that failed.
  busy integer,
  -- Not looked at again before this.
  next_look_at timestamptz,
  finished_at timestamptz
);
alter table private.restitch_choice_rollout enable row level security;
revoke all on private.restitch_choice_rollout from public, anon, authenticated, service_role;
insert into private.restitch_choice_rollout (only_row) values (true) on conflict do nothing;

create or replace function public.service_note_restitch_choice_build(p_function text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  -- Only the first word is written; every later one finds no row and holds nothing.
  if p_function = 'drive-ops' then
    update private.restitch_choice_rollout set drive_ops_at = clock_timestamp() where drive_ops_at is null;
  elsif p_function = 'space-storage' then
    update private.restitch_choice_rollout set space_storage_at = clock_timestamp() where space_storage_at is null;
  elsif p_function = 'team-recovery' then
    update private.restitch_choice_rollout set team_recovery_at = clock_timestamp() where team_recovery_at is null;
  else
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
end
$$;
revoke all on function public.service_note_restitch_choice_build(text) from public, anon, authenticated;
grant execute on function public.service_note_restitch_choice_build(text) to service_role;

-- One portion, one transaction. 'waiting': not yet, or not again yet; 'more': ask at once;
-- 'busy': the end of the list, some are left; 'finished': nothing more to do, ever.
create or replace function private.restitch_choice_set_aside_step()
returns text language plpgsql security definer set search_path = '' as $$
declare
  r private.restitch_choice_rollout%rowtype;
  v_moment timestamptz;
  v_answer jsonb;
  v_more boolean;
  v_busy integer;
begin
  select * into r from private.restitch_choice_rollout for update skip locked;
  if not found then return 'waiting'; end if;
  if r.finished_at is not null then return 'finished'; end if;
  if r.drive_ops_at is null or r.space_storage_at is null or r.team_recovery_at is null then return 'waiting'; end if;
  v_moment := greatest(r.drive_ops_at, r.space_storage_at, r.team_recovery_at) + interval '15 minutes';
  if v_moment > clock_timestamp() or r.next_look_at > clock_timestamp() then
    return 'waiting';
  end if;

  begin
    v_answer := private.set_aside_other_choice_restitches(v_moment, 5);
    v_more := (v_answer ->> 'more')::boolean;
    v_busy := (v_answer ->> 'busy')::integer;
  exception when query_canceled or others then
    -- Also when it ran out of time: that must be written down, or the next minute would run into
    -- the same again. The portion is undone; what earlier ones did stays.
    raise warning 'the old restitches are looked at again in an hour: % %', sqlstate, sqlerrm;
    v_more := false;
    v_busy := null;
  end;
  update private.restitch_choice_rollout
     set done = done + coalesce((v_answer ->> 'done')::integer, 0),
         busy = v_busy,
         next_look_at = case when v_more then null
           when v_busy is null then clock_timestamp() + interval '1 hour'
           else clock_timestamp() + interval '10 minutes' end,
         finished_at = case when not v_more
           and (v_busy = 0 or v_moment < clock_timestamp() - interval '14 days')
           then clock_timestamp() end
  returning * into r;
  return case when r.finished_at is not null then 'finished' when v_more then 'more' else 'busy' end;
end
$$;
revoke all on function private.restitch_choice_set_aside_step() from public, anon, authenticated, service_role;

-- A procedure that commits can have no settings of its own, so every name in it is spelled out.
create or replace procedure private.run_restitch_choice_set_aside()
language plpgsql as $$
declare
  deadline timestamptz := pg_catalog.clock_timestamp() + interval '5 seconds';
  answer text;
begin
  loop
    answer := private.restitch_choice_set_aside_step();
    commit;
    exit when answer <> 'more' or pg_catalog.clock_timestamp() >= deadline;
  end loop;
  if answer = 'finished' then
    perform cron.unschedule(j.jobid) from cron.job j where j.jobname = 'soty-restitch-choice-set-aside';
  end if;
end
$$;
revoke all on procedure private.run_restitch_choice_set_aside() from public, anon, authenticated, service_role;

do $cron$
begin
  if exists (select 1 from pg_catalog.pg_namespace where nspname = 'cron')
     and exists (select 1 from private.restitch_choice_rollout where finished_at is null) then
    -- One statement and nothing before it: only then may the procedure commit after each portion.
    perform cron.schedule('soty-restitch-choice-set-aside', '* * * * *', 'call private.run_restitch_choice_set_aside()');
  end if;
end
$cron$;

commit;
