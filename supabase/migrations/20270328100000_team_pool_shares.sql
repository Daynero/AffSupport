-- The pool of a team (owner, 2026-12-24): what the plan of a space gives is one pool, every buyer has
-- a share of it, and whoever runs the pool moves the shares. The pool never grows by itself.
--
-- * Whose a file is: a file has one payer (`space_objects.charged_to`): who brought it, for the output
--   of a job who started the job, and for what a catalog makes for itself who made the catalog. The
--   same content brought by two people is the first one's while a file of theirs holds it, then the
--   next one's. A public copy of a catalog's video and a catalog's feed are the catalog's maker's; a
--   launch's picture is whoever asked for it first. What has no payer, or a payer who left, is the
--   space's own: it takes room from the pool and from nobody's share.
-- * A helper's bytes are in the share of their buyer; a helper without one is the owner's.
-- * Shares are not stored until somebody moves one. Until then they are even, and even for the new
--   people and the new gigabytes too. A share is never below what its people already hold, with the
--   uploads on their way, so a team that is there already loses nothing: whoever holds more than an
--   even part keeps it and the others divide the rest.
-- * Moved by hand, a share stays where it was put. When less is paid for than was given, the shares
--   shrink together, in proportion, down to what is held; the numbers given are kept, so they are
--   back with the plan.
-- * So the shares and the space's own files are never more than what is paid for, by construction.
--
-- It holds only for the team's plan and only while paying is open. Every other space keeps its one
-- limit and every answer it had.

set local lock_timeout = '10s';

-- 1. What is written down ------------------------------------------------------------------------

create table private.space_pools (
  team_id uuid primary key references public.teams(id) on delete cascade,
  -- Whoever the owner let run the pool. Another owner starts without one.
  manager_id uuid,
  owner_id uuid,
  storage_by_hand boolean not null default false,
  seats_by_hand boolean not null default false,
  updated_at timestamptz not null default now(),
  constraint space_pools_manager_check check (manager_id is null or owner_id is not null)
);

create table private.space_pool_shares (
  team_id uuid not null references public.teams(id) on delete cascade,
  buyer_id uuid not null,
  gb integer check (gb >= 0),
  helper_seats integer check (helper_seats >= 0),
  updated_at timestamptz not null default now(),
  primary key (team_id, buyer_id)
);

create table private.space_pool_helpers (
  team_id uuid not null references public.teams(id) on delete cascade,
  user_id uuid not null,
  buyer_id uuid not null,
  updated_at timestamptz not null default now(),
  primary key (team_id, user_id)
);

-- What each person's files take, kept as the files change: a sum over all files of a space on every
-- upload would be a scan of all of them.
create table private.space_author_usage (
  team_id uuid not null references public.teams(id) on delete cascade,
  user_id uuid not null,
  category text not null check (category in
    ('materials', 'catalogs', 'process', 'attachments', 'versions', 'trash')),
  bytes bigint not null default 0 check (bytes >= 0),
  objects bigint not null default 0 check (objects >= 0),
  primary key (team_id, user_id, category)
);

do $private$
declare t text;
begin
  foreach t in array array['space_pools', 'space_pool_shares', 'space_pool_helpers', 'space_author_usage'] loop
    execute format('alter table private.%I enable row level security', t);
    execute format('alter table private.%I force row level security', t);
    execute format('revoke all on table private.%I from public, anon, authenticated, service_role', t);
  end loop;
end
$private$;

-- Whose helper an invited person will be.
alter table public.team_invitations add column helper_of uuid;
alter table public.space_objects add column charged_to uuid;
alter table public.space_storage_reservations add column charged_to uuid;
alter table private.catalog_video_r2_copies add column charged_to uuid;
alter table private.launch_creative_images add column charged_to uuid;

create index space_uploads_object_idx on public.space_uploads (object_id) where state = 'committed';

-- 2. Whose a file is -----------------------------------------------------------------------------

create function private.space_upload_payer(p_team uuid, p_actor uuid, p_ingress text, p_key text)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  run uuid;
begin
  if p_ingress is distinct from 'agent_output'
     or p_key !~ '^process_output_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return p_actor;
  end if;
  run := substr(p_key, 16)::uuid;
  return coalesce(
    -- The updater's spare, and a variation a round of a catalog asked for: the computer that makes it
    -- may be anybody's.
    (select c.created_by from private.catalog_restitch_operations as o
       join public.team_product_catalogs as c on c.material_id = o.catalog_material_id
      where o.operation_id = run and o.team_id = p_team),
    (select coalesce(c.created_by, s.actor_id) from private.space_catalog_variants as v
       join private.space_catalog_variant_sets as s on s.id = v.set_id
       left join public.team_product_catalogs as c on c.material_id = s.round_catalog_id
      where v.operation_id = run and v.team_id = p_team limit 1),
    (select o.actor_id from public.team_operations as o where o.id = run and o.team_id = p_team),
    p_actor);
end;
$$;

-- The payer of a file: the first upload whose own file still holds these bytes. Only copies of it
-- are left: whoever paid before.
create function private.space_object_recharge(p_object uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  payer uuid;
begin
  select coalesce(r.charged_to, private.space_upload_payer(u.team_id, u.actor_id, u.ingress, u.idempotency_key))
    into payer
  from public.space_uploads as u
  left join public.space_storage_reservations as r on r.id = u.reservation_id
  where u.object_id = p_object and u.state = 'committed' and u.actor_id is not null
  order by exists (
      select 1 from public.space_object_refs as held
      where held.object_id = p_object and held.owner_kind = 'material' and held.counted
        and held.owner_id = u.result_material_id) desc,
    u.created_at, u.id
  limit 1;
  if payer is null then
    return;
  end if;
  update public.space_objects as o set charged_to = payer
   where o.id = p_object and o.kind = 'original' and o.charged_to is distinct from payer
     and (o.charged_to is null or exists (
       select 1 from public.space_uploads as u
       join public.space_object_refs as held on held.object_id = p_object and held.owner_kind = 'material'
         and held.counted and held.owner_id = u.result_material_id
       where u.object_id = p_object and u.state = 'committed'));
end;
$$;

create function private.space_author_add(
  p_team uuid, p_user uuid, p_category text, p_bytes bigint, p_objects integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update private.space_author_usage as a
     set bytes = greatest(0, a.bytes + p_bytes), objects = greatest(0, a.objects + p_objects)
   where a.team_id = p_team and a.user_id = p_user and a.category = p_category;
  -- Only ever lowers what is there: a space being removed has no row to make again.
  if found or p_objects <= 0 then
    return;
  end if;
  insert into private.space_author_usage as a (team_id, user_id, category, bytes, objects)
  values (p_team, p_user, p_category, p_bytes, p_objects)
  on conflict (team_id, user_id, category) do update
    set bytes = a.bytes + excluded.bytes, objects = a.objects + excluded.objects;
end;
$$;

create function private.space_object_author_ledger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.usage_category is not distinct from new.usage_category
     and old.charged_to is not distinct from new.charged_to and old.byte_size = new.byte_size then
    return null;
  end if;
  if tg_op <> 'INSERT' and old.kind = 'original' and old.usage_category is not null and old.charged_to is not null then
    perform private.space_author_add(old.team_id, old.charged_to, old.usage_category, -old.byte_size, -1);
  end if;
  if tg_op <> 'DELETE' and new.kind = 'original' and new.usage_category is not null and new.charged_to is not null then
    perform private.space_author_add(new.team_id, new.charged_to, new.usage_category, new.byte_size, 1);
  end if;
  return null;
end;
$$;

create function private.space_payer_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.space_object_recharge(case when tg_op = 'DELETE' then old.object_id else new.object_id end);
  return null;
end;
$$;

-- A copy is the catalog's maker's; asked for before there is a catalog, the file's payer's.
create function private.catalog_copy_payer(p_team uuid, p_catalog uuid, p_source uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select c.created_by from public.team_product_catalogs as c where c.material_id = p_catalog and c.team_id = p_team),
    (select o.charged_to from public.team_materials as m join public.space_objects as o on o.id = m.space_object_id
      where m.id = p_source and m.team_id = p_team));
$$;

create function private.space_catalog_copy_payer()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.space_is_r2(new.team_id) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.charged_to := coalesce(new.charged_to,
      private.catalog_copy_payer(new.team_id, new.requested_by_catalog, new.source_material_id));
  elsif old.requested_by_catalog is null and new.requested_by_catalog is not null then
    -- The catalog came after its copy.
    new.charged_to := private.catalog_copy_payer(new.team_id, new.requested_by_catalog, new.source_material_id);
    update public.space_storage_reservations as r set charged_to = new.charged_to
     where r.operation_id = new.id and r.state in ('reserved', 'uncertain');
  end if;
  return new;
end;
$$;
-- Before `space_catalog_copy_ledger_insert`, which reserves the bytes: triggers run by name.
create trigger space_catalog_copy_a_payer before insert or update of requested_by_catalog on private.catalog_video_r2_copies
  for each row execute function private.space_catalog_copy_payer();

create function private.space_catalog_copy_author_ledger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.space_counted = new.space_counted
     and old.charged_to is not distinct from new.charged_to and old.size_bytes = new.size_bytes then
    return null;
  end if;
  if tg_op <> 'INSERT' and old.space_counted and old.charged_to is not null then
    perform private.space_author_add(old.team_id, old.charged_to, 'catalogs', -old.size_bytes, -1);
  end if;
  if tg_op <> 'DELETE' and new.space_counted and new.charged_to is not null then
    perform private.space_author_add(new.team_id, new.charged_to, 'catalogs', new.size_bytes, 1);
  end if;
  return null;
end;
$$;

create function private.space_launch_image_author_ledger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.space_counted = new.space_counted
     and old.charged_to is not distinct from new.charged_to then
    return null;
  end if;
  if tg_op <> 'INSERT' and old.space_counted and old.charged_to is not null then
    perform private.space_author_add(old.team_id, old.charged_to, 'catalogs', -old.size_bytes, -1);
  end if;
  if tg_op <> 'DELETE' and new.space_counted and new.charged_to is not null then
    perform private.space_author_add(new.team_id, new.charged_to, 'catalogs', new.size_bytes, 1);
  end if;
  return null;
end;
$$;

-- A feed is never refused for a share: a catalog whose feed cannot be written stops selling.
create function private.catalog_feed_author_ledger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.feed_bytes = new.feed_bytes
     and old.created_by is not distinct from new.created_by then
    return null;
  end if;
  if old.feed_bytes > 0 and old.created_by is not null then
    perform private.space_author_add(old.team_id, old.created_by, 'catalogs', -old.feed_bytes, -1);
  end if;
  if tg_op = 'UPDATE' and new.feed_bytes > 0 and new.created_by is not null then
    perform private.space_author_add(new.team_id, new.created_by, 'catalogs', new.feed_bytes, 1);
  end if;
  return null;
end;
$$;

-- What is there already, before the triggers: once, in one pass.
update private.catalog_video_r2_copies as c
   set charged_to = private.catalog_copy_payer(c.team_id, c.requested_by_catalog, c.source_material_id)
 where c.state not in ('deleted', 'failed')
   and exists (select 1 from public.teams as t where t.id = c.team_id and t.storage_backend = 'r2');

update public.space_storage_reservations as r
   set charged_to = coalesce(
     (select private.space_upload_payer(u.team_id, u.actor_id, u.ingress, u.idempotency_key)
        from public.space_uploads as u where u.id = r.operation_id),
     (select c.charged_to from private.catalog_video_r2_copies as c where c.id = r.operation_id),
     r.created_by)
 where r.state in ('reserved', 'uncertain');

do $files$
declare f record;
begin
  for f in select o.id from public.space_objects as o where o.kind = 'original' and o.state <> 'purged' loop
    perform private.space_object_recharge(f.id);
  end loop;
end
$files$;
-- A copy asked for before its file had a payer.
update private.catalog_video_r2_copies as c
   set charged_to = private.catalog_copy_payer(c.team_id, c.requested_by_catalog, c.source_material_id)
 where c.charged_to is null and c.state not in ('deleted', 'failed')
   and exists (select 1 from public.teams as t where t.id = c.team_id and t.storage_backend = 'r2');

-- Nobody wrote down who asked for a picture: whoever pays for the file it is made of.
update private.launch_creative_images as i
   set charged_to = o.charged_to
  from public.team_materials as m
  join public.space_objects as o on o.id = m.space_object_id
 where m.id = i.material_id and m.team_id = i.team_id and i.state in ('reserved', 'ready', 'retiring');

insert into private.space_author_usage (team_id, user_id, category, bytes, objects)
select x.team_id, x.charged_to, x.category, sum(x.bytes), count(*)
from (
  select o.team_id, o.charged_to, o.usage_category as category, o.byte_size as bytes
  from public.space_objects as o
  where o.kind = 'original' and o.usage_category is not null and o.charged_to is not null
  union all
  select c.team_id, c.charged_to, 'catalogs', c.size_bytes
  from private.catalog_video_r2_copies as c where c.space_counted and c.charged_to is not null
  union all
  select i.team_id, i.charged_to, 'catalogs', i.size_bytes
  from private.launch_creative_images as i where i.space_counted and i.charged_to is not null
  union all
  select p.team_id, p.created_by, 'catalogs', p.feed_bytes
  from public.team_product_catalogs as p where p.feed_bytes > 0 and p.created_by is not null) as x
group by x.team_id, x.charged_to, x.category;

create trigger space_objects_author_ledger after insert or delete or update of usage_category, charged_to, byte_size
  on public.space_objects for each row execute function private.space_object_author_ledger();
create trigger space_uploads_payer_insert after insert on public.space_uploads
  for each row when (new.state = 'committed' and new.object_id is not null)
  execute function private.space_payer_changed();
create trigger space_uploads_payer_update after update of state, object_id, result_material_id on public.space_uploads
  for each row when (new.state = 'committed' and new.object_id is not null)
  execute function private.space_payer_changed();
create trigger space_object_refs_payer after delete on public.space_object_refs
  for each row when (old.owner_kind = 'material') execute function private.space_payer_changed();
create trigger space_catalog_copy_author_ledger after insert or delete
  or update of space_counted, charged_to, size_bytes, state, requested_by_catalog
  on private.catalog_video_r2_copies for each row execute function private.space_catalog_copy_author_ledger();
-- `state`: what the statement writes. Whether it is counted is decided by the space's own ledger before.
create trigger space_launch_image_author_ledger after insert or delete or update of state, space_counted, charged_to
  on private.launch_creative_images for each row execute function private.space_launch_image_author_ledger();
create trigger catalog_feed_author_ledger after delete or update of feed_bytes, created_by
  on public.team_product_catalogs for each row execute function private.catalog_feed_author_ledger();

-- 3. Who has a share -----------------------------------------------------------------------------

-- Every function here that returns rows says how many: a team is a few dozen people at most. Unsaid,
-- the server counts on a thousand from each, takes a read of the pool for work worth compiling (jit),
-- and spends more on that than on the read.
--
-- The team's plan a space lives on now, with the seats of helpers it gives. No row: no pool.
create function private.pool_plan(p_team uuid)
returns table (tariff_id uuid, seat_gb integer, helper_seats integer)
language sql
stable
rows 1
security definer
set search_path = ''
as $$
  select live.id, live.seat_gb,
    greatest(0, coalesce(private.team_seat_limit(p_team) - private.team_buyer_limit(p_team), 0))
  from (
    select tariff.id, plan.code, plan.storage_gb_per_seat::integer as seat_gb
    from public.space_tariffs as tariff
    join public.tariff_plans as plan on plan.code = tariff.plan_code
    join public.teams as team on team.id = tariff.team_id and team.storage_backend = 'r2'
    where tariff.team_id = p_team
      and (tariff.revoked_at is null or tariff.revoked_at > private.tariff_now())
      and private.tariff_now() < private.kyiv_day_end(tariff.ends_on + 3)
    order by tariff.ends_on desc, tariff.created_at desc
    limit 1) as live
  where live.code = 'lead' and private.billing_is_open();
$$;

-- Everybody in the space and whose share they use. `helper`: they sit in a helper's seat. Soty's own
-- people sit in no seat: in another's space their files are the owner's.
create function private.pool_people(p_team uuid)
returns table (user_id uuid, head uuid, helper boolean)
language sql
stable
rows 20
security definer
set search_path = ''
as $$
  with split as (
    select private.team_buyer_limit(p_team) is not null as seats
  ), people as (
    select m.user_id, t.owner_id, staff.user_id is not null as staff,
      m.user_id = t.owner_id or (staff.user_id is null
        and (m.base_role = 'admin' or m.seat_kind = 'buyer' or not split.seats)) as buyer
    from public.team_members as m
    join public.teams as t on t.id = m.team_id
    cross join split
    left join public.admin_users as staff on staff.user_id = m.user_id
    where m.team_id = p_team and m.status = 'active')
  select p.user_id, case when p.buyer then p.user_id else coalesce(boss.user_id, p.owner_id) end,
    not p.buyer and not p.staff
  from people as p
  left join private.space_pool_helpers as h on h.team_id = p_team and h.user_id = p.user_id
  left join people as boss on boss.user_id = h.buyer_id and boss.buyer;
$$;

create function private.pool_head(p_team uuid, p_user uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.head from private.pool_people(p_team) as p where p.user_id = p_user;
$$;

-- 4. How the pool is divided ---------------------------------------------------------------------

-- Whole parts of `p_total` by weight, none below its floor. With `p_cap` nobody gets more than their
-- weight: weights are then what was given, and what is left stays free.
create function private.pool_fit(p_weights bigint[], p_floors bigint[], p_total bigint, p_cap boolean)
returns bigint[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  n integer := coalesce(array_length(p_weights, 1), 0);
  held boolean[] := array_fill(false, array[greatest(n, 1)]);
  parts bigint[] := '{}';
  room bigint;
  weight bigint;
  again boolean := true;
begin
  while again loop
    again := false;
    room := p_total;
    weight := 0;
    for i in 1 .. n loop
      if held[i] then room := room - p_floors[i]; else weight := weight + p_weights[i]; end if;
    end loop;
    for i in 1 .. n loop
      if not held[i] then
        parts[i] := case
          when weight = 0 or room <= 0 then 0
          when p_cap and room >= weight then p_weights[i]
          else floor(p_weights[i]::numeric * room / weight)::bigint end;
        if parts[i] < p_floors[i] then
          held[i] := true;
          again := true;
        end if;
      end if;
    end loop;
  end loop;
  for i in 1 .. n loop
    if held[i] then parts[i] := p_floors[i]; end if;
  end loop;
  return parts;
end;
$$;

-- Every buyer's share as it stands: gigabytes (1 GB = 10^9 bytes) and seats of helpers, with what is
-- taken of each. `used` counts the uploads on their way; a seat is taken by a person or a live
-- invitation. `free_gb` and `free_seats`, the same in every row, are what the pool has left to give.
create function private.pool_now(p_team uuid)
returns table (
  buyer uuid, used bigint, share_gb bigint, seats_used bigint, seats bigint, free_gb bigint, free_seats bigint
)
language plpgsql
stable
rows 20
security definer
set search_path = ''
as $$
declare
  plan record;
  pool private.space_pools%rowtype;
  buyers uuid[];
  bytes bigint[];
  floors bigint[];
  given bigint[];
  sitting bigint[];
  given_seats bigint[];
  total bigint;
  left_gb bigint;
  fresh integer := 0;
  gbs bigint[];
  places bigint[];
  total_seats bigint;
begin
  select * into plan from private.pool_plan(p_team);
  if not found then
    return;
  end if;
  select * into pool from private.space_pools as x where x.team_id = p_team;

  with people as materialized (
    select p.* from private.pool_people(p_team) as p
  ), bytes_of as (
    select p.head, sum(x.bytes)::bigint as bytes
    from people as p
    join (
      select a.user_id, a.bytes from private.space_author_usage as a where a.team_id = p_team
      union all
      select r.charged_to, r.bytes from public.space_storage_reservations as r
      where r.team_id = p_team and r.state in ('reserved', 'uncertain') and r.charged_to is not null
    ) as x on x.user_id = p.user_id
    group by p.head
  ), seats_of as (
    select x.head, count(*) as seats from (
      select p.head from people as p where p.helper
      union all
      select coalesce(boss.user_id, t.owner_id)
      from public.team_invitations as i
      join public.teams as t on t.id = i.team_id
      left join people as boss on boss.user_id = i.helper_of and boss.head = boss.user_id
      where i.team_id = p_team and i.state = 'pending' and i.expires_at > now()
        and i.initial_role <> 'admin' and i.seat_kind = 'helper'
        and private.team_buyer_limit(p_team) is not null) as x
    group by x.head
  )
  select array_agg(p.user_id order by p.user_id),
    array_agg(coalesce(b.bytes, 0) order by p.user_id),
    array_agg(ceil(coalesce(b.bytes, 0)::numeric / 1000000000)::bigint order by p.user_id),
    array_agg(s.gb::bigint order by p.user_id),
    array_agg(coalesce(k.seats, 0) order by p.user_id),
    array_agg(coalesce(s.helper_seats, 0)::bigint order by p.user_id)
    into buyers, bytes, floors, given, sitting, given_seats
  from people as p
  left join bytes_of as b on b.head = p.user_id
  left join seats_of as k on k.head = p.user_id
  left join private.space_pool_shares as s on s.team_id = p_team and s.buyer_id = p.user_id
  where p.head = p.user_id;
  if buyers is null then
    return;
  end if;

  -- What is paid for, without the space's own files.
  total := floor((private.space_capacity_bytes(p_team) - private.space_used_bytes(p_team)
    - private.space_reserved_bytes(p_team) + (select sum(x) from unnest(bytes) as x))::numeric / 1000000000)::bigint;
  if coalesce(pool.storage_by_hand, false) then
    -- Someone new brings what their seat gives, or what is free.
    left_gb := total;
    for i in 1 .. array_length(buyers, 1) loop
      left_gb := left_gb - greatest(floors[i], coalesce(given[i], 0));
      if given[i] is null then fresh := fresh + 1; end if;
    end loop;
    for i in 1 .. array_length(buyers, 1) loop
      if given[i] is null then
        given[i] := greatest(floors[i], least(plan.seat_gb, floors[i] + greatest(0, left_gb) / fresh));
      end if;
    end loop;
    gbs := private.pool_fit(given, floors, total, true);
  else
    gbs := private.pool_fit(array_fill(1::bigint, array[array_length(buyers, 1)]), floors, total, false);
  end if;
  if not coalesce(pool.seats_by_hand, false) then
    given_seats := array_fill(0::bigint, array[array_length(buyers, 1)]);
  end if;
  -- A helper may sit in a buyer's seat nobody has taken: it is one more, and takes none from anyone.
  total_seats := plan.helper_seats + least(
    greatest(0, coalesce(private.team_buyer_limit(p_team) - private.team_buyers(p_team), 0)),
    greatest(0, (select sum(greatest(s, g)) from unnest(sitting, given_seats) as x(s, g)) - plan.helper_seats));
  if coalesce(pool.seats_by_hand, false) then
    places := private.pool_fit(given_seats, sitting, total_seats, true);
  else
    places := private.pool_fit(array_fill(1::bigint, array[array_length(buyers, 1)]), sitting, total_seats, false);
  end if;
  return query select buyers[i], bytes[i], gbs[i], sitting[i], places[i],
      greatest(0, total - (select sum(x) from unnest(gbs) as x))::bigint,
      greatest(0, total_seats - (select sum(x) from unnest(places) as x))::bigint
    from generate_subscripts(buyers, 1) as i;
end;
$$;

-- What a person may still add: their share less what its people hold. Null: no share holds them, only
-- the space's own limit.
create function private.pool_room(p_team uuid, p_user uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select greatest(0, n.share_gb * 1000000000 - n.used)
  from private.pool_now(p_team) as n
  where p_user is not null and n.buyer = private.pool_head(p_team, p_user);
$$;

-- The room of the space for a file of this person.
create function private.space_free_bytes_for(p_team uuid, p_user uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select least(private.space_free_bytes(p_team), private.pool_room(p_team, p_user));
$$;

-- The refusal of an upload, or null when it fits. An overwrite gives the original's bytes back when
-- it commits, to the space and to the share that held them. `share`: the space has room and the
-- person's share has not.
create function private.space_upload_refusal(
  p_team uuid, p_payer uuid, p_bytes bigint, p_replaces uuid, p_expected text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  credit bigint := case
    when p_replaces is null or private.space_material_in_live_catalog(p_team, p_replaces) then 0
    else private.space_replacement_credit(p_team, p_replaces, p_expected) end;
  room bigint := private.pool_room(p_team, p_payer);
  space_room bigint := greatest(0, private.space_capacity_bytes(p_team) - private.space_used_bytes(p_team)
    - private.space_reserved_bytes(p_team) + credit);
begin
  if room is not null and credit > 0 and private.pool_head(p_team, p_payer) = (
    select private.pool_head(p_team, o.charged_to) from public.team_materials as m
      join public.space_objects as o on o.id = m.space_object_id where m.id = p_replaces) then
    room := room + credit;
  end if;
  if p_bytes <= least(space_room, room) then
    return null;
  end if;
  return jsonb_build_object('kind', 'quota', 'needBytes', p_bytes::text, 'freeBytes', least(space_room, room)::text)
    || case when room < space_room then jsonb_build_object('share', true) else '{}'::jsonb end;
end;
$$;

-- 5. Where the share stops a file ------------------------------------------------------------------

-- Every file of a space reserves its bytes first. Whoever reserves them for a person and says whose
-- they are has looked at the share already and can say how much is free; a way in that does not know
-- of shares is held here. A copy of a catalog's video is held where it is planned.
create function private.space_reservation_payer()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.charged_to is not null then
    return new;
  end if;
  if new.purpose = 'catalog_video' then
    new.charged_to := (select c.charged_to from private.catalog_video_r2_copies as c where c.id = new.operation_id);
    return new;
  end if;
  new.charged_to := new.created_by;
  if new.state = 'reserved' and new.bytes > coalesce(private.pool_room(new.team_id, new.charged_to), new.bytes) then
    raise exception 'STORAGE_QUOTA_EXCEEDED' using errcode = '55000';
  end if;
  return new;
end;
$$;
create trigger space_storage_reservations_payer before insert on public.space_storage_reservations
  for each row execute function private.space_reservation_payer();

create or replace function pg_temp.edit(p_function regprocedure, variadic p_pairs text[])
returns void
language plpgsql
as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  for i in 1 .. array_length(p_pairs, 1) by 2 loop
    if (length(body) - length(replace(body, p_pairs[i], ''))) <> length(p_pairs[i]) then
      raise exception 'TEAM_POOL_PATCH_MISSING: % in %', left(p_pairs[i], 80), p_function;
    end if;
    body := replace(body, p_pairs[i], p_pairs[i + 1]);
  end loop;
  execute body;
end;
$$;

-- The copy's own reservation is written before the copy is: it says whose it is.
select pg_temp.edit('private.space_catalog_copy_ledger()'::regprocedure,
  'insert into public.space_storage_reservations (team_id, operation_id, bytes, purpose, expires_at)',
  'insert into public.space_storage_reservations (team_id, operation_id, bytes, purpose, charged_to, expires_at)',
  $a$values (new.team_id, new.id, new.size_bytes, 'catalog_video', clock_timestamp() + interval '7 days')$a$,
  $b$values (new.team_id, new.id, new.size_bytes, 'catalog_video', new.charged_to, clock_timestamp() + interval '7 days')$b$);

select pg_temp.edit(
  'public.service_catalog_video_r2_resolve(uuid,uuid,text,bigint,text,text,uuid,uuid,boolean)'::regprocedure,
  'p_size_bytes>private.space_free_bytes(pref.team_id)',
  'p_size_bytes>private.space_free_bytes_for(pref.team_id,private.catalog_copy_payer(pref.team_id,v_catalog,p_source_material))');

-- The picture of a launch. The space's own ledger counts it once it is published.
select pg_temp.edit('public.service_reserve_space_creative_image(uuid,uuid,uuid,text,uuid)'::regprocedure,
  'if least(o.byte_size, 8388608) > private.space_free_bytes(p_team) then',
  'if least(o.byte_size, 8388608) > private.space_free_bytes_for(p_team, p_actor) then',
  $a$source_checksum, object_key, attempt_id)
    values (p_team, p_material, v_version, v_checksum, 'c1/' || gen_random_uuid()::text, p_attempt)$a$,
  $b$source_checksum, object_key, attempt_id, charged_to)
    values (p_team, p_material, v_version, v_checksum, 'c1/' || gen_random_uuid()::text, p_attempt, p_actor)$b$);

-- An upload from the page, a phone, the agent; the output of a job.
select pg_temp.edit('public.service_admit_space_upload(uuid,jsonb)'::regprocedure,
  '  v_capacity bigint;' || chr(10) || '  v_free bigint;' || chr(10),
  '  v_payer uuid;' || chr(10) || '  v_refused jsonb;' || chr(10),
  $a$  if found and not private.space_object_revive(v_object.id) then$a$,
  $b$  -- team_pool (20270328100000): content whose last file is gone waits for its deletion and counts for
  -- nobody; used again, its bytes are new ones. Asked before it is woken. (An assignment leaves FOUND.)
  v_payer := private.space_upload_payer(v_team, p_actor, v_ingress, v_key);
  if found and v_object.byte_size = v_bytes and v_object.usage_category is null
     and private.pool_room(v_team, v_payer) is not null then
    v_refused := private.space_upload_refusal(v_team, v_payer, v_bytes, v_replace.material_id, v_replace.expected_content_id);
    if v_refused is not null then
      return v_refused;
    end if;
  end if;
  if found and not private.space_object_revive(v_object.id) then$b$,
  $a$  v_capacity := private.space_capacity_bytes(v_team);
  -- An overwrite gives the original's bytes back when it commits: a full space can still be made
  -- smaller.
  v_free := greatest(0, v_capacity - private.space_used_bytes(v_team) - private.space_reserved_bytes(v_team)
    + case when v_replace.material_id is null
                or private.space_material_in_live_catalog(v_team, v_replace.material_id) then 0
           else private.space_replacement_credit(v_team, v_replace.material_id, v_replace.expected_content_id) end);
  if v_bytes > v_free then
    return jsonb_build_object('kind', 'quota', 'needBytes', v_bytes::text, 'freeBytes', v_free::text);
  end if;$a$,
  $b$  -- An overwrite gives the original's bytes back when it commits: a full space can still be made
  -- smaller.
  v_refused := private.space_upload_refusal(v_team, v_payer, v_bytes, v_replace.material_id, v_replace.expected_content_id);
  if v_refused is not null then
    return v_refused;
  end if;$b$,
  $a$purpose, state, expires_at, created_by, settled_at)
    values (v_team, v_upload, 0, 'upload', 'committed', now(), p_actor, now())$a$,
  $b$purpose, state, expires_at, created_by, charged_to, settled_at)
    values (v_team, v_upload, 0, 'upload', 'committed', now(), p_actor, v_payer, now())$b$,
  $a$purpose, expires_at, created_by)
  values (v_team, v_upload, v_bytes, 'upload', now() + interval '24 hours', p_actor)$a$,
  $b$purpose, expires_at, created_by, charged_to)
  values (v_team, v_upload, v_bytes, 'upload', now() + interval '24 hours', p_actor, v_payer)$b$);

-- A re-stitch on a schedule is not started for a catalog whose maker's share is nearly full.
create function private.pool_nearly_full(p_team uuid, p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from private.pool_now(p_team) as n
    where n.buyer = private.pool_head(p_team, p_user) and n.used::numeric > n.share_gb::numeric * 850000000);
$$;
select pg_temp.edit('private.scheduled_restitch_stays(uuid,text)'::regprocedure,
  $a$private.space_used_bytes(attempt.team_id) * 100 > private.space_capacity_bytes(attempt.team_id) * 85$a$,
  $b$(private.space_used_bytes(attempt.team_id) * 100 > private.space_capacity_bytes(attempt.team_id) * 85
              or private.pool_nearly_full(attempt.team_id, catalog.created_by))$b$);

-- 6. People come and go --------------------------------------------------------------------------

-- Whose helper a person who comes will be, if a helper: the invitation says, and `live` is whether it
-- still holds their seat. It is theirs by account or by address, as `accept_invitation` reads it: an
-- address changed since the invitation still holds the seat. Whoever is added without one is helped by
-- the buyer of who adds them (`soty.pool_added_by`, 20270328110000).
create function private.pool_asked(p_team uuid, p_user uuid)
returns table (buyer uuid, live boolean)
language sql
stable
rows 1
security definer
set search_path = ''
as $$
  select case when coalesce(i.live, false) then i.buyer
              else coalesce(private.pool_head(p_team, by.id), i.buyer) end, coalesce(i.live, false)
  from (select nullif(current_setting('soty.pool_added_by', true), '')::uuid as id) as by
  left join lateral (
    select coalesce(x.helper_of, x.inviter_id) as buyer, x.state = 'pending' and x.expires_at > now() as live
    from public.team_invitations as x
    where x.team_id = p_team
      and (x.target_user_id = p_user
        or lower(x.target_email::text) = lower(private.team_confirmed_email(p_user)::text))
    order by x.created_at desc limit 1) as i on true;
$$;

-- With shares given by hand: a new buyer's is written when they come, a gone one's goes back to the
-- pool. A buyer who becomes a helper takes their gigabytes to their buyer.
create function private.pool_member_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  boss uuid;
  held bigint;
begin
  if new.status = 'active' and (tg_op = 'INSERT' or old.status <> 'active') then
    delete from private.space_pool_helpers as h where h.team_id = new.team_id and h.user_id = new.user_id;
    insert into private.space_pool_helpers (team_id, user_id, buyer_id)
    select new.team_id, new.user_id, a.buyer
    from private.pool_asked(new.team_id, new.user_id) as a where a.buyer is not null;
  end if;
  if not exists (select 1 from private.space_pools as p where p.team_id = new.team_id and p.storage_by_hand) then
    if new.status <> 'active' then
      delete from private.space_pool_shares as s where s.team_id = new.team_id and s.buyer_id = new.user_id;
    end if;
    return null;
  end if;
  boss := private.pool_head(new.team_id, new.user_id);
  if boss = new.user_id then
    insert into private.space_pool_shares as s (team_id, buyer_id, gb)
    select new.team_id, n.buyer, n.share_gb from private.pool_now(new.team_id) as n where n.buyer = new.user_id
    on conflict (team_id, buyer_id) do update set gb = coalesce(s.gb, excluded.gb);
    return null;
  end if;
  delete from private.space_pool_shares as s where s.team_id = new.team_id and s.buyer_id = new.user_id;
  if found and boss is not null then
    -- With the uploads on their way, as `set_pool_helper` counts them (20270328110000).
    select ceil((
        coalesce((select sum(a.bytes) from private.space_author_usage as a
          where a.team_id = new.team_id and a.user_id = new.user_id), 0)
        + coalesce((select sum(r.bytes) from public.space_storage_reservations as r
          where r.team_id = new.team_id and r.charged_to = new.user_id and r.state in ('reserved', 'uncertain')), 0)
      ) / 1000000000)::bigint into held;
    update private.space_pool_shares as s set gb = s.gb + held, updated_at = clock_timestamp()
     where s.team_id = new.team_id and s.buyer_id = boss and held > 0;
  end if;
  return null;
end;
$$;
create trigger team_members_pool after insert or update of status, base_role, seat_kind on public.team_members
  for each row execute function private.pool_member_changed();

do $private$
declare f text;
begin
  foreach f in array array[
    'space_upload_payer(uuid,uuid,text,text)', 'space_object_recharge(uuid)',
    'space_author_add(uuid,uuid,text,bigint,integer)', 'space_object_author_ledger()', 'space_payer_changed()',
    'catalog_copy_payer(uuid,uuid,uuid)', 'space_catalog_copy_payer()', 'space_catalog_copy_author_ledger()',
    'space_launch_image_author_ledger()', 'catalog_feed_author_ledger()',
    'space_upload_refusal(uuid,uuid,bigint,uuid,text)',
    'pool_plan(uuid)', 'pool_people(uuid)', 'pool_head(uuid,uuid)', 'pool_fit(bigint[],bigint[],bigint,boolean)',
    'pool_now(uuid)', 'pool_room(uuid,uuid)', 'space_free_bytes_for(uuid,uuid)', 'space_reservation_payer()',
    'pool_nearly_full(uuid,uuid)', 'pool_asked(uuid,uuid)', 'pool_member_changed()'] loop
    execute format('revoke all on function private.%s from public, anon, authenticated, service_role', f);
  end loop;
end
$private$;

reset lock_timeout;
