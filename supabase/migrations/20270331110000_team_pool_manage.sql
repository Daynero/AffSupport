-- Who runs the pool of a team and what each person sees of it (owner, 2026-12-24; the shares
-- themselves are 20270331100000).
--
-- * The owner runs the pool, and one person the owner names. They give gigabytes and seats of helpers
--   from the pool to a buyer and take them back, never below what is taken already. Only the owner
--   names that person, and only the owner pays: the person who runs the pool can ask for more.
-- * Everyone else sees their own share and nothing of the pool, of the others or of the plan: not here,
--   and not in the numbers of the storage panel, which every member could read before.
-- * «More, please» of a buyer names the share they need. It is over when the share reaches it, whoever
--   or whatever raised it: a gift in two parts, a bigger plan, a colleague who left.
-- * Every change takes the row of the space, as an upload does: a share cannot be lowered under an
--   upload that is being let in, and two people running the pool cannot give the same gigabyte twice.
--   Whoever moves a share says what they saw it at; if it is another by now, nothing changes.

set local lock_timeout = '10s';

-- 1. What is written down ------------------------------------------------------------------------

-- `goal`: the share, the seats, or for `buy` what the plan gives in all.
create table private.space_pool_asks (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  buyer_id uuid not null,
  kind text not null check (kind in ('storage', 'seats', 'buy')),
  goal bigint not null check (goal >= 0),
  asked_by uuid not null,
  state text not null default 'open' check (state in ('open', 'given', 'declined', 'canceled')),
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  closed_by uuid
);
create unique index space_pool_asks_open_idx on private.space_pool_asks (team_id, buyer_id, kind) where state = 'open';
create index space_pool_asks_team_idx on private.space_pool_asks (team_id, created_at);

-- Only ever added to: who gave what to whom.
create table private.space_pool_log (
  id bigint generated always as identity primary key,
  team_id uuid not null references public.teams(id) on delete cascade,
  actor_id uuid not null,
  action text not null check (action in ('storage', 'seats', 'helper', 'manager', 'ask', 'decline')),
  person_id uuid,
  from_value bigint,
  to_value bigint,
  at timestamptz not null default clock_timestamp()
);
create index space_pool_log_team_idx on private.space_pool_log (team_id, at);

-- Which of the colours of the screen a buyer has, from 0.
create table private.space_pool_places (
  team_id uuid not null references public.teams(id) on delete cascade,
  buyer_id uuid not null,
  place integer not null check (place >= 0),
  primary key (team_id, buyer_id),
  constraint space_pool_places_one unique (team_id, place)
);

do $private$
declare t text;
begin
  foreach t in array array['space_pool_asks', 'space_pool_log', 'space_pool_places'] loop
    execute format('alter table private.%I enable row level security', t);
    execute format('alter table private.%I force row level security', t);
    execute format('revoke all on table private.%I from public, anon, authenticated, service_role', t);
  end loop;
end
$private$;

-- A person's biggest files.
create index space_objects_payer_size_idx on public.space_objects (team_id, charged_to, byte_size desc)
  where kind = 'original' and state = 'committed';

-- 2. Who runs it ---------------------------------------------------------------------------------

-- Whoever the owner named, while they are in the space and the owner is the same. Null: the owner.
create function private.pool_manager(p_team uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.manager_id
  from private.space_pools as p
  join public.teams as t on t.id = p.team_id and t.owner_id = p.owner_id and t.owner_id <> p.manager_id
  join public.team_members as m on m.team_id = p.team_id and m.user_id = p.manager_id and m.status = 'active'
  where p.team_id = p_team;
$$;

create function private.pool_runs(p_team uuid, p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(p_user = private.pool_manager(p_team), false)
    or exists (select 1 from public.teams as t where t.id = p_team and t.owner_id = p_user);
$$;

-- The people of the share this person lives in, or null for whoever may see all of the space: those
-- who run the pool, and everybody where there is none.
create function private.pool_mine(p_team uuid, p_user uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when private.pool_runs(p_team, p_user) or not exists (select 1 from private.pool_plan(p_team)) then null
    else coalesce((
      select array_agg(p.user_id) from private.pool_people(p_team) as p
      where p.head = private.pool_head(p_team, p_user)), array[p_user]) end;
$$;

-- The start of every change: the rights are asked again behind the lock, so whoever has just been
-- relieved of the pool, or has just left, is stopped.
create function private.pool_begin(p_team uuid, p_actor uuid, p_run boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_space_actor(p_team, p_actor, 'view');
  perform 1 from public.teams as t where t.id = p_team and t.status = 'active' for no key update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if private.pool_head(p_team, p_actor) is null or (p_run and not private.pool_runs(p_team, p_actor)) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if not exists (select 1 from private.pool_plan(p_team)) then
    raise exception 'WRONG_STATE' using errcode = 'P0001';
  end if;
end;
$$;

create function private.pool_note(
  p_team uuid, p_actor uuid, p_action text, p_person uuid, p_from bigint, p_to bigint
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into private.space_pool_log (team_id, actor_id, action, person_id, from_value, to_value)
  values (p_team, p_actor, p_action, p_person, p_from, p_to);
  -- The open pages read again. The signal says nothing of what has changed: every member hears it.
  insert into public.team_space_storage_signals (team_id, kind, folder_id, revision)
  select t.id, 'usage', null, t.content_revision from public.teams as t
  where t.id = p_team and not exists (
    select 1 from public.team_space_storage_signals as s
    where s.team_id = p_team and s.kind = 'usage' and s.created_at = now());
end;
$$;

-- From now on by hand: what everybody sees is what everybody has.
create function private.pool_write_down(p_team uuid, p_kind text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into private.space_pool_shares as s (team_id, buyer_id, gb, helper_seats)
  select p_team, n.buyer, case when p_kind = 'storage' then n.share_gb end, case when p_kind = 'seats' then n.seats end
  from private.pool_now(p_team) as n
  on conflict (team_id, buyer_id) do update
    set gb = coalesce(excluded.gb, s.gb), helper_seats = coalesce(excluded.helper_seats, s.helper_seats),
        updated_at = clock_timestamp();
  insert into private.space_pools as p (team_id, storage_by_hand, seats_by_hand)
  values (p_team, p_kind = 'storage', p_kind = 'seats')
  on conflict (team_id) do update
    set storage_by_hand = p.storage_by_hand or excluded.storage_by_hand,
        seats_by_hand = p.seats_by_hand or excluded.seats_by_hand, updated_at = clock_timestamp();
end;
$$;

-- The place of a buyer is theirs while they are a buyer here: nobody changes colour when somebody else
-- leaves, and whoever comes takes the smallest free one. Until it is written down (below) it is
-- counted the same way.
create function private.pool_places(p_team uuid)
returns table (buyer uuid, place integer)
language sql
stable
rows 20
security definer
set search_path = ''
as $$
  with heads as materialized (
    select p.user_id, kept.place, row_number() over (
      partition by kept.place is null order by p.user_id <> t.owner_id, m.joined_at, p.user_id) as turn
    from private.pool_people(p_team) as p
    join public.teams as t on t.id = p_team
    join public.team_members as m on m.team_id = p_team and m.user_id = p.user_id and m.status = 'active'
    left join private.space_pool_places as kept on kept.team_id = p_team and kept.buyer_id = p.user_id
    where p.head = p.user_id
  ), free as (
    select n.place, row_number() over (order by n.place) as turn
    from generate_series(0, (select count(*) from heads)::integer - 1) as n(place)
    where not exists (select 1 from heads as h where h.place = n.place)
  )
  select h.user_id, coalesce(h.place, f.place) from heads as h left join free as f on h.place is null and f.turn = h.turn;
$$;

-- At the end of the transaction: a plan that is bought may turn some of the buyers into helpers first.
create function private.pool_places_keep()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from private.pool_plan(new.team_id)) then
    return null;
  end if;
  delete from private.space_pool_places as x
   where x.team_id = new.team_id and not exists (
     select 1 from private.pool_people(new.team_id) as p where p.user_id = x.buyer_id and p.head = p.user_id);
  insert into private.space_pool_places (team_id, buyer_id, place)
  select new.team_id, n.buyer, n.place from private.pool_places(new.team_id) as n order by n.place
  on conflict do nothing;
  return null;
end;
$$;
create constraint trigger team_members_pool_places after insert or update of status, base_role, seat_kind
  on public.team_members deferrable initially deferred
  for each row execute function private.pool_places_keep();
create constraint trigger space_tariffs_pool_places after insert or update of team_id on public.space_tariffs
  deferrable initially deferred
  for each row execute function private.pool_places_keep();

-- 3. What each person sees -----------------------------------------------------------------------

-- What is still asked for. A goal that is reached is not asked for any more.
create function private.pool_wanted(p_team uuid)
returns table (person uuid, kind text, amount bigint, asked_by uuid, asked_at timestamptz)
language sql
stable
rows 20
security definer
set search_path = ''
as $$
  select * from (
    select a.buyer_id, a.kind, a.goal - case a.kind when 'storage' then n.share_gb else n.seats end as amount,
      a.asked_by, a.created_at
    from private.space_pool_asks as a
    join private.pool_now(p_team) as n on n.buyer = a.buyer_id
    where a.team_id = p_team and a.state = 'open' and a.kind <> 'buy'
    union all
    select a.buyer_id, a.kind, a.goal - private.space_capacity_bytes(p_team) / 1000000000, a.asked_by, a.created_at
    from private.space_pool_asks as a
    where a.team_id = p_team and a.state = 'open' and a.kind = 'buy' and a.buyer_id = private.pool_manager(p_team)
  ) as x where x.amount > 0;
$$;

-- Bytes of each person, with the uploads on their way.
create function private.pool_held(p_team uuid)
returns table (user_id uuid, stored bigint, coming bigint)
language sql
stable
rows 20
security definer
set search_path = ''
as $$
  select x.user_id, sum(x.stored)::bigint, sum(x.coming)::bigint
  from (
    select a.user_id, a.bytes as stored, 0::bigint as coming
    from private.space_author_usage as a where a.team_id = p_team
    union all
    select r.charged_to, 0, r.bytes from public.space_storage_reservations as r
    where r.team_id = p_team and r.state in ('reserved', 'uncertain') and r.charged_to is not null) as x
  group by x.user_id;
$$;

-- All of the pool, for those who run it. The gigabytes add up: `paidGb` + `overGb` = shares +
-- `commonGb` + `freeGb`; `overGb` is what is held above what is paid for.
create function private.pool_view(p_team uuid, p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with now as materialized (
    select n.*, coalesce(sum(n.share_gb) over (), 0)::bigint as given_gb, coalesce(sum(n.used) over (), 0)::bigint as held
    from private.pool_now(p_team) as n
  ), whole as (
    select n.free_gb, n.free_seats, n.given_gb, (select sum(x.seats) from now as x)::bigint as seats,
      private.space_capacity_bytes(p_team) as capacity,
      private.space_used_bytes(p_team) + private.space_reserved_bytes(p_team) - n.held as common
    from now as n limit 1
  ), sums as (
    select w.*, w.capacity / 1000000000 as paid_gb,
      w.capacity / 1000000000 - floor((w.capacity - w.common)::numeric / 1000000000)::bigint as common_gb
    from whole as w
  ), people as materialized (
    select p.*, profile.display_name as name, coalesce(h.stored + h.coming, 0) as bytes
    from private.pool_people(p_team) as p
    left join public.profiles as profile on profile.id = p.user_id
    left join private.pool_held(p_team) as h on h.user_id = p.user_id
  ), invited as (
    select i.id, i.target_email::text as email, coalesce(boss.user_id, t.owner_id) as head
    from public.team_invitations as i
    join public.teams as t on t.id = i.team_id
    left join people as boss on boss.user_id = i.helper_of and boss.head = boss.user_id
    where i.team_id = p_team and i.state = 'pending' and i.expires_at > now()
      and i.initial_role <> 'admin' and i.seat_kind = 'helper'
  ), wanted as materialized (select * from private.pool_wanted(p_team))
  select jsonb_build_object(
    'pool', true,
    'scope', 'pool',
    'teamId', p_team,
    'ownerId', t.owner_id,
    'managerId', private.pool_manager(p_team),
    'pays', t.owner_id = p_user,
    'paidGb', s.paid_gb,
    'commonGb', s.common_gb,
    'commonBytes', s.common::text,
    'freeGb', s.free_gb,
    'overGb', greatest(0, s.given_gb + s.common_gb + s.free_gb - s.paid_gb),
    'seats', s.seats + s.free_seats,
    'freeSeats', s.free_seats,
    'buy', (select jsonb_build_object('gb', w.amount, 'by', w.asked_by) from wanted as w where w.kind = 'buy'),
    'people', (
      select jsonb_agg(jsonb_build_object(
        'id', n.buyer,
        'place', spot.place,
        'name', me.name,
        'takenBytes', n.used::text,
        'gb', n.share_gb,
        'seatsTaken', n.seats_used,
        'seats', n.seats,
        'wantsGb', coalesce((select w.amount from wanted as w where w.person = n.buyer and w.kind = 'storage'), 0),
        'wantsSeats', coalesce((select w.amount from wanted as w where w.person = n.buyer and w.kind = 'seats'), 0),
        'helpers', coalesce((
          select jsonb_agg(jsonb_build_object('id', p.user_id, 'name', p.name, 'takenBytes', p.bytes::text) order by p.name, p.user_id)
          from people as p where p.head = n.buyer and p.helper), '[]'::jsonb),
        'invited', coalesce((
          select jsonb_agg(jsonb_build_object('id', i.id, 'email', i.email) order by i.email)
          from invited as i where i.head = n.buyer and private.team_buyer_limit(p_team) is not null), '[]'::jsonb))
        order by spot.place)
      from now as n join people as me on me.user_id = n.buyer
      join private.pool_places(p_team) as spot on spot.buyer = n.buyer))
  from sums as s join public.teams as t on t.id = p_team;
$$;

-- One share, for whoever lives in it. Not a number of the pool, not a name from another share.
create function private.pool_share_view(p_team uuid, p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with mine as materialized (
    select n.* from private.pool_now(p_team) as n where n.buyer = private.pool_head(p_team, p_user)
  ), people as materialized (
    select p.user_id, p.helper, profile.display_name as name
    from private.pool_people(p_team) as p
    join mine on mine.buyer = p.head
    left join public.profiles as profile on profile.id = p.user_id
  ), held as (
    select coalesce(sum(h.stored), 0)::bigint as stored, coalesce(sum(h.coming), 0)::bigint as coming
    from private.pool_held(p_team) as h join people as p on p.user_id = h.user_id
  ), wanted as (
    select w.* from private.pool_wanted(p_team) as w join mine on mine.buyer = w.person where w.kind <> 'buy'
  )
  select jsonb_build_object(
    'pool', true,
    'scope', 'share',
    'teamId', p_team,
    'buyerId', mine.buyer,
    'place', (select spot.place from private.pool_places(p_team) as spot where spot.buyer = mine.buyer),
    'gb', mine.share_gb,
    'usedBytes', held.stored::text,
    'reservedBytes', held.coming::text,
    'freeBytes', greatest(0, mine.share_gb * 1000000000 - mine.used)::text,
    'segments', (
      select jsonb_agg(jsonb_build_object(
        'category', c.name, 'bytes', coalesce(k.bytes, 0)::text, 'objects', coalesce(k.objects, 0), 'sharedBytes', '0')
        order by c.ordinal)
      from unnest(array['materials', 'catalogs', 'process', 'attachments', 'versions', 'trash'])
        with ordinality as c(name, ordinal)
      left join (
        select a.category, sum(a.bytes)::bigint as bytes, sum(a.objects)::bigint as objects
        from private.space_author_usage as a join people as p on p.user_id = a.user_id
        where a.team_id = p_team group by a.category) as k on k.category = c.name),
    'largest', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', big.id, 'name', big.name, 'bytes', big.byte_size::text, 'category', big.usage_category)
        order by big.byte_size desc, big.id)
      from (
        select holder.id, holder.name, o.byte_size, o.usage_category
        from public.space_objects as o
        cross join lateral (
          select m.id, m.name from public.team_materials as m
          where m.space_object_id = o.id and m.team_id = p_team
          order by m.lifecycle = 'active' desc, m.created_at, m.id limit 1) as holder
        where o.team_id = p_team and o.kind = 'original' and o.state = 'committed' and o.usage_category is not null
          and o.charged_to in (select p.user_id from people as p)
        order by o.byte_size desc, holder.id limit 3) as big), '[]'::jsonb),
    'seatsTaken', mine.seats_used,
    'seats', mine.seats,
    'helpers', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.user_id, 'name', p.name) order by p.name, p.user_id)
      from people as p where p.helper), '[]'::jsonb),
    'wantsGb', coalesce((select w.amount from wanted as w where w.kind = 'storage'), 0),
    'wantsSeats', coalesce((select w.amount from wanted as w where w.kind = 'seats'), 0))
  from mine cross join held;
$$;

create function public.get_team_pool(p_team uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_space_actor(p_team, auth.uid(), 'view');
  return coalesce(
    case when private.pool_runs(p_team, auth.uid()) then private.pool_view(p_team, auth.uid())
         else private.pool_share_view(p_team, auth.uid()) end,
    jsonb_build_object('pool', false));
end;
$$;

-- 4. What they do --------------------------------------------------------------------------------

-- The slider and the seats. `p_from`: what the person saw. `p_undo`: back to what it was a moment
-- ago, with the request it had answered.
create function public.move_pool_share(
  p_team uuid, p_buyer uuid, p_kind text, p_value integer, p_from integer, p_undo boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  mine record;
  stands bigint;
  taken bigint;
  spare bigint;
begin
  if p_buyer is null or p_kind is null or p_kind not in ('storage', 'seats')
     or p_value is null or p_value < 0 or p_from is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.pool_begin(p_team, me, true);
  select * into mine from private.pool_now(p_team) as n where n.buyer = p_buyer;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if p_kind = 'storage' then
    stands := mine.share_gb;
    taken := ceil(mine.used::numeric / 1000000000);
    spare := mine.free_gb;
  else
    stands := mine.seats;
    taken := mine.seats_used;
    spare := mine.free_seats;
  end if;
  -- There already: the answer to the first try was lost.
  if stands = p_value then
    return public.get_team_pool(p_team);
  end if;
  if stands <> p_from then
    raise exception 'POOL_CHANGED' using errcode = 'P0001';
  end if;
  if p_value < taken then
    raise exception 'SHARE_IN_USE' using errcode = 'P0001';
  end if;
  if p_value > stands + spare then
    raise exception 'POOL_EMPTY' using errcode = 'P0001';
  end if;

  perform private.pool_write_down(p_team, p_kind);
  update private.space_pool_shares as s
     set gb = case when p_kind = 'storage' then p_value else s.gb end,
         helper_seats = case when p_kind = 'seats' then p_value else s.helper_seats end,
         updated_at = clock_timestamp()
   where s.team_id = p_team and s.buyer_id = p_buyer;

  -- Taking some away asks for no more than was asked for; giving it back restores the request.
  if (p_value < stands) <> coalesce(p_undo, false) then
    update private.space_pool_asks as a set goal = greatest(0, a.goal + p_value - stands)
     where a.team_id = p_team and a.buyer_id = p_buyer and a.kind = p_kind and a.state = 'open';
  end if;
  if coalesce(p_undo, false) and p_value < stands and not exists (
    select 1 from private.space_pool_asks as a
    where a.team_id = p_team and a.buyer_id = p_buyer and a.kind = p_kind and a.state = 'open') then
    update private.space_pool_asks as a set state = 'open', closed_at = null, closed_by = null
     where a.id = (
       select x.id from private.space_pool_asks as x
       where x.team_id = p_team and x.buyer_id = p_buyer and x.kind = p_kind and x.state = 'given'
         and x.closed_by = me and x.closed_at > clock_timestamp() - interval '2 minutes' and x.goal > p_value
       order by x.closed_at desc limit 1);
  end if;
  update private.space_pool_asks as a set state = 'given', closed_at = clock_timestamp(), closed_by = me
   where a.team_id = p_team and a.buyer_id = p_buyer and a.kind = p_kind and a.state = 'open' and a.goal <= p_value;

  perform private.pool_note(p_team, me, p_kind, p_buyer, stands, p_value);
  return public.get_team_pool(p_team);
end;
$$;

-- Null, or the owner: the owner runs it alone.
create function public.set_pool_manager(p_team uuid, p_user uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  boss uuid;
  stands uuid;
begin
  perform private.pool_begin(p_team, me, false);
  select t.owner_id into boss from public.teams as t where t.id = p_team;
  if boss <> me then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_user = boss then
    p_user := null;
  end if;
  if p_user is not null and private.pool_head(p_team, p_user) is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  stands := private.pool_manager(p_team);
  if stands is not distinct from p_user then
    return public.get_team_pool(p_team);
  end if;
  insert into private.space_pools as p (team_id, manager_id, owner_id) values (p_team, p_user, boss)
  on conflict (team_id) do update
    set manager_id = excluded.manager_id, owner_id = excluded.owner_id, updated_at = clock_timestamp();
  update private.space_pool_asks as a set state = 'canceled', closed_at = clock_timestamp(), closed_by = me
   where a.team_id = p_team and a.state = 'open' and (a.kind = 'buy' or a.asked_by = p_user);
  perform private.pool_note(p_team, me, 'manager', p_user, null, null);
  return public.get_team_pool(p_team);
end;
$$;

-- «More, please»: gigabytes or seats for one's own share, or for `buy` a bigger plan, which whoever
-- runs the pool for the owner asks of the owner. Zero takes the request back.
create function public.ask_team_pool(p_team uuid, p_kind text, p_amount integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  person uuid;
  stands bigint;
begin
  if p_kind is null or p_kind not in ('storage', 'seats', 'buy') or p_amount is null
     or p_amount not between 0 and (case when p_kind = 'seats' then 100 else 100000 end) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.pool_begin(p_team, me, false);
  if p_kind = 'buy' then
    if me is distinct from private.pool_manager(p_team) then
      raise exception 'PERMISSION_DENIED' using errcode = '42501';
    end if;
    person := me;
    stands := private.space_capacity_bytes(p_team) / 1000000000;
  else
    -- Whoever runs the pool gives, and has nobody to ask.
    if private.pool_runs(p_team, me) then
      raise exception 'WRONG_STATE' using errcode = 'P0001';
    end if;
    select n.buyer, case when p_kind = 'storage' then n.share_gb else n.seats end into person, stands
    from private.pool_now(p_team) as n where n.buyer = private.pool_head(p_team, me);
  end if;
  if p_amount = 0 then
    update private.space_pool_asks as a set state = 'canceled', closed_at = clock_timestamp(), closed_by = me
     where a.team_id = p_team and a.buyer_id = person and a.kind = p_kind and a.state = 'open';
  else
    insert into private.space_pool_asks as a (team_id, buyer_id, kind, goal, asked_by)
    values (p_team, person, p_kind, stands + p_amount, me)
    on conflict (team_id, buyer_id, kind) where state = 'open' do update
      set goal = excluded.goal, asked_by = excluded.asked_by, created_at = excluded.created_at;
  end if;
  perform private.pool_note(p_team, me, 'ask', person, stands, stands + p_amount);
  return public.get_team_pool(p_team);
end;
$$;

create function public.decline_pool_ask(p_team uuid, p_person uuid, p_kind text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
begin
  if p_person is null or p_kind is null or p_kind not in ('storage', 'seats', 'buy') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.pool_begin(p_team, me, true);
  -- A request to pay is the owner's to answer.
  if p_kind = 'buy' and me is not distinct from private.pool_manager(p_team) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  update private.space_pool_asks as a set state = 'declined', closed_at = clock_timestamp(), closed_by = me
   where a.team_id = p_team and a.buyer_id = p_person and a.kind = p_kind and a.state = 'open';
  if found then
    perform private.pool_note(p_team, me, 'decline', p_person, null, null);
  end if;
  return public.get_team_pool(p_team);
end;
$$;

-- A helper, or an invited one, goes to another buyer with their seat and their gigabytes: nobody else
-- gets less.
create function public.set_pool_helper(p_team uuid, p_buyer uuid, p_user uuid default null, p_invitation uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  boss uuid;
  by_hand record;
  bytes bigint := 0;
  moved bigint;
begin
  if p_buyer is null or (p_user is null) = (p_invitation is null) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.pool_begin(p_team, me, true);
  if p_user is not null then
    select p.head into boss from private.pool_people(p_team) as p where p.user_id = p_user and p.helper;
    select coalesce(h.stored + h.coming, 0) into bytes from private.pool_held(p_team) as h where h.user_id = p_user;
  else
    select coalesce(p.user_id, t.owner_id) into boss
    from public.team_invitations as i
    join public.teams as t on t.id = i.team_id
    left join private.pool_people(p_team) as p on p.user_id = i.helper_of and p.head = p.user_id
    where i.id = p_invitation and i.team_id = p_team and i.state = 'pending' and i.expires_at > now()
      and i.seat_kind = 'helper' and i.initial_role <> 'admin';
  end if;
  if boss is null or p_buyer is distinct from private.pool_head(p_team, p_buyer) then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if boss = p_buyer then
    return public.get_team_pool(p_team);
  end if;

  select coalesce(bool_or(p.storage_by_hand), false) as storage, coalesce(bool_or(p.seats_by_hand), false) as seats
    into by_hand from private.space_pools as p where p.team_id = p_team;
  if by_hand.storage then
    perform private.pool_write_down(p_team, 'storage');
    -- In whole gigabytes, and never one the buyer they leave still holds.
    select least(ceil(coalesce(bytes, 0)::numeric / 1000000000),
        n.share_gb - ceil((n.used - coalesce(bytes, 0))::numeric / 1000000000))::bigint into moved
    from private.pool_now(p_team) as n where n.buyer = boss;
    update private.space_pool_shares as s
       set gb = s.gb + case when s.buyer_id = boss then -moved else moved end, updated_at = clock_timestamp()
     where s.team_id = p_team and s.buyer_id in (boss, p_buyer) and moved > 0;
  end if;
  if by_hand.seats then
    perform private.pool_write_down(p_team, 'seats');
    update private.space_pool_shares as s
       set helper_seats = s.helper_seats + case when s.buyer_id = boss then -1 else 1 end, updated_at = clock_timestamp()
     where s.team_id = p_team and s.buyer_id in (boss, p_buyer);
  end if;

  if p_user is not null then
    insert into private.space_pool_helpers as h (team_id, user_id, buyer_id) values (p_team, p_user, p_buyer)
    on conflict (team_id, user_id) do update set buyer_id = excluded.buyer_id, updated_at = clock_timestamp();
  else
    update public.team_invitations as i set helper_of = p_buyer where i.id = p_invitation;
  end if;
  perform private.pool_note(p_team, me, 'helper', coalesce(p_user, p_buyer), null, null);
  return public.get_team_pool(p_team);
end;
$$;

-- 5. An invited helper takes a seat of their buyer -------------------------------------------------

-- With seats given by hand, a buyer without a free one gets it from the pool when whoever invites runs
-- it. Anybody else is told, and can ask.
create function private.pool_seat_take(p_team uuid, p_boss uuid, p_by uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  mine record;
begin
  if not exists (select 1 from private.space_pools as p where p.team_id = p_team and p.seats_by_hand)
     -- A buyer's seat nobody has taken holds a helper too.
     or private.team_buyers(p_team) < private.team_buyer_limit(p_team) then
    return;
  end if;
  select * into mine from private.pool_now(p_team) as n where n.buyer = p_boss;
  if not found or mine.seats_used < mine.seats then
    return;
  end if;
  if mine.free_seats < 1 or not private.pool_runs(p_team, p_by) then
    raise exception 'HELPER_SEATS_FULL' using errcode = '22023';
  end if;
  perform private.pool_write_down(p_team, 'seats');
  update private.space_pool_shares as s set helper_seats = s.helper_seats + 1, updated_at = clock_timestamp()
   where s.team_id = p_team and s.buyer_id = p_boss;
  perform private.pool_note(p_team, p_by, 'seats', p_boss, mine.seats, mine.seats + 1);
end;
$$;

create function private.pool_invitation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  asked uuid := nullif(current_setting('soty.pool_helper_of', true), '')::uuid;
begin
  if tg_op = 'INSERT' then
    -- Sent again, an invitation changes its inviter: whose helper it is stays. A helper invites for
    -- their buyer.
    new.helper_of := coalesce(new.helper_of, asked, private.pool_head(new.team_id, new.inviter_id), new.inviter_id);
    if asked is not null then
      new.seat_kind := 'helper';
    end if;
  end if;
  if new.state = 'pending' and new.expires_at > now() and new.seat_kind = 'helper' and new.initial_role <> 'admin'
     and (tg_op = 'INSERT' or old.state <> 'pending' or old.expires_at <= now()) then
    perform private.pool_seat_take(new.team_id, coalesce(
      (select p.user_id from private.pool_people(new.team_id) as p where p.user_id = new.helper_of and p.head = p.user_id),
      (select t.owner_id from public.teams as t where t.id = new.team_id)), new.inviter_id);
  end if;
  return new;
end;
$$;
-- After `team_invitations_seat_kind`, which says which seat it takes: triggers run by name.
create trigger team_invitations_seat_pool before insert or update of state, expires_at on public.team_invitations
  for each row execute function private.pool_invitation();

update public.team_invitations as i
   set helper_of = coalesce(private.pool_head(i.team_id, i.inviter_id), i.inviter_id)
 where i.helper_of is null and i.state = 'pending';

-- Someone who comes with no invitation waiting needs a seat as well.
create function private.pool_member_comes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  asked record;
begin
  if new.status <> 'active' or new.seat_kind <> 'helper' or new.base_role = 'admin'
     or (tg_op = 'UPDATE' and old.status = 'active')
     or exists (select 1 from public.admin_users as staff where staff.user_id = new.user_id) then
    return new;
  end if;
  select * into asked from private.pool_asked(new.team_id, new.user_id);
  if not asked.live then
    perform private.pool_seat_take(new.team_id, coalesce(
      (select p.user_id from private.pool_people(new.team_id) as p where p.user_id = asked.buyer and p.head = p.user_id),
      (select t.owner_id from public.teams as t where t.id = new.team_id)),
      nullif(current_setting('soty.pool_added_by', true), '')::uuid);
  end if;
  return new;
end;
$$;
create trigger team_members_seat_pool before insert or update of status on public.team_members
  for each row execute function private.pool_member_comes();

-- `create_invitation` for a helper of a buyer named by whoever invites.
create function public.create_helper_invitation(
  p_team uuid, p_email text, p_initial_role text, p_token_hash bytea, p_buyer uuid
)
returns table (
  id uuid, team_name text, inviter_name text, target_email text, target_user_id uuid, initial_role text,
  state text, delivery_state text, delivery_error_code text, expires_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.can(p_team, 'manage_members', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_initial_role = 'admin' then
    raise exception 'HELPER_NOT_ADMIN' using errcode = '22023';
  end if;
  if private.team_buyer_limit(p_team) is null then
    raise exception 'WRONG_STATE' using errcode = 'P0001';
  end if;
  if p_buyer is null or p_buyer is distinct from private.pool_head(p_team, p_buyer) then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  perform set_config('soty.pool_helper_of', p_buyer::text, true);
  return query select * from public.create_invitation(p_team, p_email, p_initial_role, p_token_hash);
  perform set_config('soty.pool_helper_of', '', true);
end;
$$;

-- 6. Who left asks for nothing and runs nothing ----------------------------------------------------

create function private.pool_person_left()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update private.space_pool_asks as a set state = 'canceled', closed_at = clock_timestamp()
   where a.team_id = new.team_id and a.state = 'open' and a.buyer_id = new.user_id;
  update private.space_pools as p set manager_id = null, updated_at = clock_timestamp()
   where p.team_id = new.team_id and p.manager_id = new.user_id;
  return null;
end;
$$;
create trigger team_members_pool_left after update of status on public.team_members
  for each row when (old.status = 'active' and new.status <> 'active')
  execute function private.pool_person_left();

-- 7. The storage panel says no more than this ------------------------------------------------------

-- What `get_space_storage_summary` is for the whole space, of one share.
create function private.pool_share_summary(p_team uuid, p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'teamId', p_team,
    'scope', 'share',
    'capacityBytes', ((v.r ->> 'gb')::bigint * 1000000000)::text,
    'usedBytes', v.r -> 'usedBytes',
    'reservedBytes', v.r -> 'reservedBytes',
    'freeBytes', v.r -> 'freeBytes',
    'poolBytes', '0',
    'revision', coalesce((select sum(u.revision) from public.space_storage_usage as u where u.team_id = p_team), 0)::bigint,
    'segments', v.r -> 'segments')
  from (select private.pool_share_view(p_team, p_user) as r) as v where v.r is not null;
$$;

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

-- Who adds a person says whose helper they are, and whether a seat may come from the pool.
select pg_temp.edit('public.service_direct_add_registered_member(uuid,uuid,text,text)'::regprocedure,
  $a$  values (p_team, target_user, p_base_role);$a$,
  $b$  values (p_team, target_user, p_base_role);
  perform set_config('soty.pool_added_by', '', true);$b$,
  $a$  insert into public.team_members (team_id, user_id, base_role)$a$,
  $b$  perform set_config('soty.pool_added_by', p_actor::text, true);
  insert into public.team_members (team_id, user_id, base_role)$b$);

select pg_temp.edit('public.get_space_storage_summary(uuid)'::regprocedure,
  '  v_capacity := private.space_capacity_bytes(p_team);',
  $b$  if private.pool_mine(p_team, auth.uid()) is not null then
    return private.pool_share_summary(p_team, auth.uid());
  end if;
  v_capacity := private.space_capacity_bytes(p_team);$b$);

select pg_temp.edit('public.get_catalog_storage_breakdown(uuid)'::regprocedure,
  '  return private.space_catalog_breakdown(v_team, p_catalog);',
  $b$  if private.pool_mine(v_team, auth.uid()) is not null and not exists (
    select 1 from public.team_product_catalogs as c
    where c.material_id = p_catalog and c.created_by = any (private.pool_mine(v_team, auth.uid()))) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  return private.space_catalog_breakdown(v_team, p_catalog);$b$);

select pg_temp.edit('public.list_space_storage_items(uuid,text,text,text,text,integer)'::regprocedure,
  '  v_total integer;' || chr(10),
  '  v_total integer;' || chr(10) || '  v_mine uuid[];' || chr(10),
  $a$  v_offset := coalesce(p_cursor, '0')::integer;$a$,
  $b$  v_mine := private.pool_mine(p_team, auth.uid());
  v_offset := coalesce(p_cursor, '0')::integer;$b$,
  $a$    where p_category = 'catalogs' and catalog.team_id = p_team$a$,
  $b$    where p_category = 'catalogs' and catalog.team_id = p_team
      and (v_mine is null or catalog.created_by = any (v_mine))$b$,
  $a$    where p_category = 'catalogs' and storage.team_scope = p_team and storage.charged$a$,
  $b$    where p_category = 'catalogs' and storage.team_scope = p_team and storage.charged and v_mine is null$b$,
  $a$      and object.state = 'committed' and object.usage_category = p_category$a$,
  $b$      and object.state = 'committed' and object.usage_category = p_category
      and (v_mine is null or object.charged_to = any (v_mine))$b$);

-- 8. Who may call ----------------------------------------------------------------------------------

do $private$
declare f text;
begin
  foreach f in array array[
    'pool_manager(uuid)', 'pool_runs(uuid,uuid)', 'pool_mine(uuid,uuid)', 'pool_begin(uuid,uuid,boolean)',
    'pool_note(uuid,uuid,text,uuid,bigint,bigint)', 'pool_write_down(uuid,text)', 'pool_wanted(uuid)',
    'pool_held(uuid)', 'pool_view(uuid,uuid)', 'pool_share_view(uuid,uuid)', 'pool_share_summary(uuid,uuid)',
    'pool_places(uuid)', 'pool_places_keep()',
    'pool_seat_take(uuid,uuid,uuid)', 'pool_invitation()', 'pool_member_comes()', 'pool_person_left()'] loop
    execute format('revoke all on function private.%s from public, anon, authenticated, service_role', f);
  end loop;
  foreach f in array array[
    'get_team_pool(uuid)', 'move_pool_share(uuid,uuid,text,integer,integer,boolean)', 'set_pool_manager(uuid,uuid)',
    'ask_team_pool(uuid,text,integer)', 'decline_pool_ask(uuid,uuid,text)', 'set_pool_helper(uuid,uuid,uuid,uuid)',
    'create_helper_invitation(uuid,text,text,bytea,uuid)'] loop
    execute format('revoke all on function public.%s from public, anon, service_role', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end
$private$;

reset lock_timeout;
