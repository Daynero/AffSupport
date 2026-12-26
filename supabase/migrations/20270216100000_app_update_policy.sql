-- 098: how insistently a page reminds people to update Soty on their computer.
--
-- One row, changed by an administrator and read by every signed-in page, so the
-- importance of a release is set without a web deploy and without touching the
-- signed release manifest. Additive only. Two columns, no jsonb.

set local lock_timeout = '1950ms';

create table if not exists public.app_update_settings (
  id boolean primary key default true check (id),
  -- Apps older than this are reminded every day; null: nobody by version.
  remind_below text check (remind_below ~ '^(0|[1-9][0-9]{0,4})[.](0|[1-9][0-9]{0,4})[.](0|[1-9][0-9]{0,4})$'),
  -- An app left behind for this many days is reminded daily; 0: never by days.
  remind_after_days integer not null default 14 check (remind_after_days between 0 and 365),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

insert into public.app_update_settings (id) values (true) on conflict (id) do nothing;

alter table public.app_update_settings enable row level security;
revoke all on table public.app_update_settings from public, anon, authenticated;

create or replace function public.app_update_policy()
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select json_build_object(
    'remindBelow', settings.remind_below,
    'remindAfterDays', settings.remind_after_days
  )
  from public.app_update_settings settings;
$$;

create or replace function public.admin_set_app_update_policy(
  p_remind_below text,
  p_remind_after_days integer
)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  below text := nullif(btrim(coalesce(p_remind_below, '')), '');
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if below !~ '^(0|[1-9][0-9]{0,4})[.](0|[1-9][0-9]{0,4})[.](0|[1-9][0-9]{0,4})$' then
    raise exception 'APP_UPDATE_POLICY_VERSION' using errcode = '22023';
  end if;
  if p_remind_after_days is null or p_remind_after_days not between 0 and 365 then
    raise exception 'APP_UPDATE_POLICY_DAYS' using errcode = '22023';
  end if;
  insert into public.app_update_settings as settings
    (id, remind_below, remind_after_days, updated_by, updated_at)
  values (true, below, p_remind_after_days, auth.uid(), now())
  on conflict (id) do update
    set remind_below = excluded.remind_below,
        remind_after_days = excluded.remind_after_days,
        updated_by = excluded.updated_by,
        updated_at = excluded.updated_at;
  return public.app_update_policy();
end;
$$;

revoke all on function public.app_update_policy() from public, anon;
grant execute on function public.app_update_policy() to authenticated;
revoke all on function public.admin_set_app_update_policy(text, integer) from public, anon;
grant execute on function public.admin_set_app_update_policy(text, integer) to authenticated;
