-- «Запам'ятати час» for a catalog's deferred video link (owner, 2026-12-20).
--
-- The time of day (never the day) a person wants their deferred links at, and whether they asked
-- Soty to remember it. Kept per person, not per space or browser, so it is the same on every
-- computer. No row means «not remembered»: the form starts an hour from now.
--
-- Additive: one table, two functions, a one-time fill from the person's own scheduled
-- publications so that nobody who already picked a time loses it.

set local lock_timeout = '1850ms';

create table public.user_catalog_publication_time (
  user_id uuid primary key references auth.users(id) on delete cascade,
  remember boolean not null,
  time_of_day text check (time_of_day ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  updated_at timestamptz not null default clock_timestamp(),
  check (not remember or time_of_day is not null)
);

alter table public.user_catalog_publication_time enable row level security;
alter table public.user_catalog_publication_time force row level security;
revoke all on public.user_catalog_publication_time from public, anon, authenticated;

create or replace function public.get_catalog_publication_time()
returns jsonb language plpgsql security definer set search_path = '' stable as $$
declare
  row_ public.user_catalog_publication_time;
begin
  if auth.uid() is null then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  select * into row_ from public.user_catalog_publication_time where user_id = auth.uid();
  if not found then
    return null;
  end if;
  return jsonb_build_object('remember', row_.remember, 'time', row_.time_of_day);
end;
$$;

create or replace function public.set_catalog_publication_time(p_remember boolean, p_time text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_remember is null
     or (p_time is not null and p_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
     or (p_remember and p_time is null) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  insert into public.user_catalog_publication_time (user_id, remember, time_of_day)
  values (auth.uid(), p_remember, p_time)
  on conflict (user_id) do update
    set remember = excluded.remember,
        -- Switching «remember» off keeps the last time: switching it back on finds it.
        time_of_day = coalesce(excluded.time_of_day, public.user_catalog_publication_time.time_of_day),
        updated_at = clock_timestamp();
  return public.get_catalog_publication_time();
end;
$$;

revoke all on function public.get_catalog_publication_time() from public, anon;
revoke all on function public.set_catalog_publication_time(boolean, text) from public, anon;
grant execute on function public.get_catalog_publication_time() to authenticated;
grant execute on function public.set_catalog_publication_time(boolean, text) to authenticated;

-- Everyone who already deferred a link keeps the time of their latest one, remembered.
insert into public.user_catalog_publication_time (user_id, remember, time_of_day)
select distinct on (command.actor_id)
       command.actor_id,
       true,
       to_char((command.payload ->> 'dueAt')::timestamptz at time zone (command.payload ->> 'timeZone'),
               'HH24:MI')
  from private.catalog_publication_commands as command
  join pg_catalog.pg_timezone_names as zone on zone.name = command.payload ->> 'timeZone'
  join auth.users as account on account.id = command.actor_id
 where command.payload ->> 'mode' = 'scheduled'
   and jsonb_typeof(command.payload -> 'dueAt') = 'string'
 order by command.actor_id, command.created_at desc
on conflict (user_id) do nothing;
