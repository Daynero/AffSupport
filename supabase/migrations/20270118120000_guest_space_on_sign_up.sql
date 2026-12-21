-- 087. Every person who signs up gets a guest space (owner, 2026-12-18).
--
-- «Кожен новий зареєстрований отримує повністю відкритий гостьовий простір на 300 МБ, і в ньому
-- відкриті Заливи.» Meta's App Review needs a reviewer to reach the Uploads tab without anyone
-- granting them a tariff first.
--
-- The guest space is built only from what already exists:
-- * a storage_r2_pilots row for the person (300 MB, one space) — the space opens through the pilot
--   rule of team_workspace_allowed, no tariff, and private.space_capacity_bytes answers 300 MB.
--   An administrator can raise or remove it in «Сховище Soty — особливі ліміти» as for anyone.
-- * public.service_create_r2_space — the same creation the web makes (owner, root folder, audit).
-- * private.meta_upload_enrollment — Uploads open in that space and in no other.
--
-- Only people who own no space yet and have no pilot row get one. A failure never blocks the
-- sign-up: it is logged as a warning and the person signs in without a guest space.
-- It ships OFF, so test databases and the beta keep making users without spaces. Production turns
-- it on once, after this migration: update private.guest_space_settings set enabled = true;
-- Turn it off the same way with false.
-- Additive only. Reverse steps in ROLLBACK.md.

begin;

create table private.guest_space_settings (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  space_bytes bigint not null default 300000000 check (space_bytes between 1 and 10995116277760),
  space_name text not null default 'Guest space' check (char_length(space_name) between 1 and 120)
);
insert into private.guest_space_settings default values;

create table private.guest_spaces (
  user_id uuid primary key references auth.users on delete cascade,
  team_id uuid references public.teams on delete set null,
  created_at timestamptz not null default now()
);

alter table private.guest_space_settings enable row level security;
alter table private.guest_space_settings force row level security;
alter table private.guest_spaces enable row level security;
alter table private.guest_spaces force row level security;
revoke all on private.guest_space_settings, private.guest_spaces
from public, anon, authenticated, service_role;

create function private.create_guest_space(p_user uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  settings private.guest_space_settings%rowtype;
  created_id uuid;
  key text := 'guest-space-' || replace(p_user::text, '-', '');
begin
  select * into settings from private.guest_space_settings where singleton;
  if not found or not settings.enabled or p_user is null then
    return null;
  end if;
  -- One per person, ever; and never for someone who already has a space or a limit of their own.
  if exists (select 1 from private.guest_spaces where user_id = p_user)
     or exists (select 1 from public.storage_r2_pilots where user_id = p_user)
     or exists (select 1 from public.teams where owner_id = p_user and status = 'active') then
    return null;
  end if;

  insert into public.storage_r2_pilots (user_id, max_space_bytes, max_spaces, added_by)
  values (p_user, settings.space_bytes, 1, null);
  insert into private.storage_r2_pilot_events (actor_id, user_id, action, max_space_bytes, max_spaces)
  values (null, p_user, 'add', settings.space_bytes, 1);

  perform public.service_create_r2_space(p_user, settings.space_name, key);
  select request.team_id into created_id
  from private.space_create_requests request
  where request.actor_id = p_user and request.idempotency_key = key;
  if created_id is null then
    raise exception 'GUEST_SPACE_NOT_CREATED';
  end if;

  insert into private.meta_upload_enrollment (team_id) values (created_id)
  on conflict (team_id) do nothing;
  insert into private.guest_spaces (user_id, team_id) values (p_user, created_id);
  return created_id;
end;
$$;
revoke all on function private.create_guest_space(uuid) from public, anon, authenticated, service_role;

create function private.profile_guest_space() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  begin
    perform private.create_guest_space(new.id);
  exception when others then
    raise warning 'guest space for % not created: %', new.id, sqlerrm;
  end;
  return null;
end;
$$;
revoke all on function private.profile_guest_space() from public, anon, authenticated, service_role;

create trigger profiles_guest_space after insert on public.profiles
for each row execute function private.profile_guest_space();

commit;
