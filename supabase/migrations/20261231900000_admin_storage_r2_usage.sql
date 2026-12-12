-- The admin card «Сховище Soty — особливі ліміти» (owner, 2026-12-09): everyone who owns a space
-- on Soty storage, or has a special limit, in one list, with how much they hold; a limit is changed
-- in its row.
--
-- * admin_list_storage_r2_pilots_v2(): one row per person with an active override or at least one
--   active R2 space. The limit answered is the one in force (the override, else 1 space of 25 GB,
--   as private.r2_space_limit and private.space_capacity_bytes say). Usage is the ledger's
--   (private.space_used_bytes, space_storage_usage): the sum over the person's active R2 spaces and
--   the largest of them — the limit holds per space, so the largest says how close one is to it.
--   Nothing is counted from R2 itself.
-- * admin_set_storage_r2_pilot(p_user_id, p_max_bytes, p_max_spaces): admin_add_storage_r2_pilot
--   by account rather than by email, so the row's own person is changed without typing anything.
--   For someone on the usual limit it creates the override.
--
-- admin_list_storage_r2_pilots() and admin_add_storage_r2_pilot(text, bigint, integer) are
-- unchanged: the web already released (1.8.2) calls them.

begin;

create function public.admin_list_storage_r2_pilots_v2()
returns table(user_id uuid, email text, pilot boolean, max_space_bytes text, max_spaces integer,
  owned_spaces integer, used_bytes text, largest_space_bytes text, added_at timestamptz,
  registered_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  return query
  with spaces as (
    select t.owner_id, private.space_used_bytes(t.id) as used
    from public.teams t
    where t.storage_backend = 'r2' and t.status = 'active' and t.owner_id is not null
  ), owners as (
    select s.owner_id, count(*)::integer as owned, sum(s.used)::bigint as used, max(s.used) as largest
    from spaces s group by s.owner_id
  ), people as (
    select p.user_id as id from public.storage_r2_pilots p where p.removed_at is null
    union
    select o.owner_id from owners o
  )
  select people.id, u.email::text, p.user_id is not null,
         coalesce(p.max_space_bytes, 25000000000)::text,
         coalesce(p.max_spaces::integer, 1),
         coalesce(o.owned, 0),
         coalesce(o.used, 0)::text,
         coalesce(o.largest, 0)::text,
         p.added_at,
         profile.created_at
  from people
  join auth.users u on u.id = people.id
  left join public.profiles profile on profile.id = people.id
  left join public.storage_r2_pilots p on p.user_id = people.id and p.removed_at is null
  left join owners o on o.owner_id = people.id
  order by coalesce(o.used, 0) desc, u.email;
end;
$$;
revoke all on function public.admin_list_storage_r2_pilots_v2() from public, anon;
grant execute on function public.admin_list_storage_r2_pilots_v2() to authenticated;

create function public.admin_set_storage_r2_pilot(p_user_id uuid, p_max_bytes bigint, p_max_spaces integer)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_existing public.storage_r2_pilots%rowtype;
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if p_user_id is null or p_max_bytes is null or p_max_bytes <= 0 or p_max_bytes > 10995116277760
     or p_max_spaces is null or p_max_spaces not between 1 and 50 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_user_id) then
    raise exception 'STORAGE_R2_PILOT_UNKNOWN_EMAIL' using errcode = 'P0002';
  end if;
  select * into v_existing from public.storage_r2_pilots where user_id = p_user_id for update;
  insert into public.storage_r2_pilots (user_id, max_space_bytes, max_spaces, added_by)
  values (p_user_id, p_max_bytes, p_max_spaces, auth.uid())
  on conflict (user_id) do update set max_space_bytes = excluded.max_space_bytes,
    max_spaces = excluded.max_spaces, added_by = excluded.added_by, removed_at = null,
    added_at = case when public.storage_r2_pilots.removed_at is null then public.storage_r2_pilots.added_at else now() end;
  insert into private.storage_r2_pilot_events (actor_id, user_id, action, max_space_bytes, max_spaces)
  values (auth.uid(), p_user_id,
    case when v_existing.user_id is null or v_existing.removed_at is not null then 'add' else 'update' end,
    p_max_bytes, p_max_spaces);
  return p_user_id;
end;
$$;
revoke all on function public.admin_set_storage_r2_pilot(uuid, bigint, integer) from public, anon;
grant execute on function public.admin_set_storage_r2_pilot(uuid, bigint, integer) to authenticated;

commit;
