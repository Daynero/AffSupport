-- Team auto-expansion (specs/099-payments/team-auto-expansion.md), part 2: gigabytes.
--
-- An upload with no room becomes a need, as a seat does in 20270324120000: inside the budget it
-- waits for one payment of the owner, over it for the owner's decision. After the payment the room
-- is kept for that file for a day. The free room of a space is common: nobody has a share of it,
-- and the owner may set a limit for a buyer together with their helpers.
--
-- While `billing_settings.expansion_enabled` is off, or the owner has not turned expansion on, an
-- upload is answered as before, to a byte.

-- Whose helper it is. A row counts only while the one is a helper and the other a buyer.
create table private.billing_expansion_groups (
  team_id uuid not null references public.teams(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  buyer_id uuid not null references auth.users(id) on delete cascade,
  primary key (team_id, user_id),
  constraint billing_expansion_groups_other_check check (user_id <> buyer_id)
);
create index billing_expansion_groups_buyer_idx on private.billing_expansion_groups (buyer_id);
create index billing_expansion_groups_user_idx on private.billing_expansion_groups (user_id);

-- The most a buyer and their helpers may store. It keeps nothing for them.
create table private.billing_expansion_limits (
  team_id uuid not null references public.teams(id) on delete cascade,
  buyer_id uuid not null references auth.users(id) on delete cascade,
  limit_gb integer not null,
  primary key (team_id, buyer_id),
  constraint billing_expansion_limits_gb_check check (limit_gb between 1 and 100000)
);
create index billing_expansion_limits_buyer_idx on private.billing_expansion_limits (buyer_id);

do $closed$
declare
  t text;
begin
  foreach t in array array['billing_expansion_groups', 'billing_expansion_limits'] loop
    execute format('alter table private.%I enable row level security', t);
    execute format('alter table private.%I force row level security', t);
    execute format('revoke all on private.%I from public, anon, authenticated, service_role', t);
  end loop;
end $closed$;

create index space_uploads_object_idx on public.space_uploads (object_id) where state = 'committed';
create index space_uploads_reservation_idx on public.space_uploads (reservation_id);

-- ---------------------------------------------------------------------------------------------
-- Who takes how much.

create function private.expansion_is_buyer(p_team uuid, p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.team_members as m join public.teams as tm on tm.id = m.team_id
    where m.team_id = p_team and m.user_id = p_user and m.status = 'active'
      and (m.user_id = tm.owner_id or m.base_role = 'admin' or m.seat_kind = 'buyer'));
$$;

-- The buyer a person's files count for: a helper's buyer, else the person.
create function private.expansion_head(p_team uuid, p_user uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select g.buyer_id from private.billing_expansion_groups as g
    where g.team_id = p_team and g.user_id = p_user
      and private.expansion_is_buyer(p_team, g.buyer_id)
      and not private.expansion_is_buyer(p_team, p_user)), p_user);
$$;

-- Every counted file once, by whoever uploaded it. A file several people uploaded, or nobody known
-- did, is common; so is everything that is not a file of somebody's (catalogs, their pictures).
create function private.expansion_authors(p_team uuid, p_since timestamptz)
returns table (user_id uuid, bytes bigint, change bigint)
language sql
stable
security definer
set search_path = ''
as $$
  with files as (
    select o.byte_size, o.usage_category is not null as counted, o.created_at,
      (select p.created_at from public.space_object_purges as p where p.object_id = o.id) as gone_at,
      (select case when count(distinct u.actor_id) = 1 and count(*) = count(u.actor_id) then min(u.actor_id::text)::uuid end
         from public.space_uploads as u where u.object_id = o.id and u.state = 'committed') as author
    from public.space_objects as o
    where o.team_id = p_team and o.kind = 'original'
      and (o.usage_category is not null or o.created_at < p_since)
  )
  select f.author, coalesce(sum(f.byte_size) filter (where f.counted), 0)::bigint,
         (coalesce(sum(f.byte_size) filter (where f.counted and f.created_at >= p_since), 0)
          - coalesce(sum(f.byte_size) filter (where not f.counted and f.gone_at >= p_since), 0))::bigint
  from files as f where f.author is not null group by f.author;
$$;

-- What a buyer and their helpers may still add; null without a limit. `p_except`: a content that is
-- being asked for. `p_asking`: counts what they already wait for as well, so that no more is bought
-- than their limit lets in.
create function private.expansion_group_room(p_team uuid, p_user uuid, p_except text, p_asking boolean)
returns bigint
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  head uuid;
  room bigint;
begin
  if not exists (select 1 from private.billing_expansion_limits as l where l.team_id = p_team)
     or not private.expansion_active(p_team, 'limits') then
    return null;
  end if;
  head := private.expansion_head(p_team, p_user);
  select l.limit_gb * 1000000000::bigint into room
  from private.billing_expansion_limits as l where l.team_id = p_team and l.buyer_id = head;
  if room is null then
    return null;
  end if;
  return room
    - coalesce((select sum(a.bytes) from private.expansion_authors(p_team, '-infinity') as a
                where private.expansion_head(p_team, a.user_id) = head), 0)::bigint
    - coalesce((select sum(r.bytes) from public.space_storage_reservations as r
                where r.team_id = p_team and r.state in ('reserved', 'uncertain') and r.created_by is not null
                  and private.expansion_head(p_team, r.created_by) = head
                  and not exists (select 1 from public.space_uploads as u
                                  where u.reservation_id = r.id and u.declared_content_id = p_except)), 0)::bigint
    - coalesce((select sum(file.bytes) from (
        select greatest(0, max(n.bytes) - private.expansion_uploading(p_team, n.content_id)) as bytes
        from private.expansion_live(p_team, 'open') as n
        where n.resource = 'storage' and n.content_id is distinct from p_except
          and ((n.state = 'ready' and n.held) or (n.state = 'waiting' and p_asking))
          and private.expansion_head(p_team, n.actor_id) = head
        group by n.content_id) as file), 0)::bigint;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- An upload asks for room.

-- The space is locked by the caller. `p_free`: what the space has for this file, with `p_credit` —
-- the bytes of the file it replaces — in it. Null when it fits, else the refusal with its reason.
create function private.expansion_admit_upload(
  p_team uuid, p_actor uuid, p_content text, p_bytes bigint, p_credit bigint, p_free bigint, p_operation text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  key text := 'file:' || p_content || ':' || p_actor::text;
  free bigint := p_free;
  room bigint;
  grows bigint := p_bytes - p_credit;
  was private.billing_expansion_needs%rowtype;
  n private.billing_expansion_needs%rowtype;
  tariff public.space_tariffs%rowtype;
  target record;
  answer text;
begin
  if exists (select 1 from private.billing_expansion_spaces as e where e.team_id = p_team) then
    if p_operation is not null then
      perform set_config('soty.operation_id', p_operation, true);
    end if;
    free := greatest(0, p_free - private.expansion_kept(p_team, p_content));
    room := private.expansion_group_room(p_team, p_actor, p_content, false);
    select * into was from private.billing_expansion_needs as x
    where x.team_id = p_team and x.operation_key = key and x.state in ('waiting', 'refused', 'ready') for update;

    if grows > 0 and grows > room then
      answer := 'group_limit';
      free := least(free, greatest(0, room));
    elsif p_bytes <= free then
      -- What was paid for stays with the file until it is in: an upload that broke is tried again.
      if was.id is not null and not was.held then
        update private.billing_expansion_needs as x
           set state = 'done', reason = null, settled_at = clock_timestamp() where x.id = was.id returning * into n;
        perform private.expansion_note(p_team, 'used', 'uploading', n);
      end if;
      return null;
    -- A file that gives back more than it takes is not a reason to buy, nor is one that has its
    -- room already and is being uploaded from somewhere else, nor one that was paid for and has no
    -- room only while another file is being replaced.
    elsif grows > 0 and p_bytes > free + private.expansion_uploading(p_team, p_content)
          and not (coalesce(was.held, false) and grows <= was.bytes)
          and private.expansion_active(p_team, 'storage') then
      room := private.expansion_group_room(p_team, p_actor, p_content, true);
      if grows > room then
        answer := 'group_limit';
        free := least(free, greatest(0, room));
      else
        answer := 'waiting';
      end if;
    end if;

    if answer is not null then
      insert into private.billing_expansion_needs (team_id, resource, state, reason, actor_id, operation_key, bytes, content_id, expires_at)
      values (p_team, 'storage', case answer when 'waiting' then 'waiting' else 'refused' end, nullif(answer, 'waiting'),
              p_actor, key, greatest(grows, 1), p_content, clock_timestamp() + interval '14 days')
      on conflict (team_id, operation_key) where state in ('waiting', 'refused', 'ready')
        do update set state = excluded.state, reason = excluded.reason, bytes = excluded.bytes, held = false,
                      expires_at = excluded.expires_at
      returning * into n;
      tariff := private.expansion_tariff(p_team);
      if answer = 'waiting' then
        select * into target from private.expansion_target(tariff, 'held');
        if target.reason is not null then
          answer := target.reason;
          update private.billing_expansion_needs as x set state = 'refused', reason = answer where x.id = n.id returning * into n;
        end if;
      end if;
      -- Asking again says nothing new.
      if was.id is null or was.state is distinct from n.state or was.reason is distinct from n.reason then
        if answer = 'group_limit' then
          perform private.expansion_note(p_team, 'refused', answer, n);
        else
          perform private.expansion_note(p_team, case answer when 'waiting' then 'reserved' else 'refused' end,
            case answer when 'waiting' then 'budget' else answer end, n, target.before_cents, target.after_cents);
        end if;
      end if;
    end if;
  end if;

  if answer is null and p_bytes <= free then
    return null;
  end if;
  return jsonb_build_object('kind', 'quota', 'needBytes', p_bytes::text, 'freeBytes', free::text)
    || case when answer is null then '{}'::jsonb else jsonb_build_object('expansion', answer) end;
end;
$$;

-- The room that was paid for has its file. Not left to the sweep: a file deleted before it comes would
-- leave the room kept for nobody. A need the sweep holds right now is left to it.
create function private.expansion_file_in()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  n private.billing_expansion_needs%rowtype;
begin
  for n in
    update private.billing_expansion_needs as x
       set state = 'done', reason = null, settled_at = clock_timestamp()
     where x.id in (
       select o.id from private.billing_expansion_needs as o
       where o.team_id = new.team_id and o.content_id = new.content_id and o.state = 'ready' and o.held
       for update skip locked)
    returning x.*
  loop
    perform private.expansion_note(new.team_id, 'used', 'uploading', n);
  end loop;
  return null;
end;
$$;
create trigger space_objects_expansion_file_in
  after insert or update of state on public.space_objects
  for each row when (new.kind = 'original' and new.state = 'committed')
  execute function private.expansion_file_in();

-- 20261226280000: what was paid for and waits for its file is not free for a copy of a catalog.
create or replace function private.space_free_bytes(p_team uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select greatest(0, private.space_capacity_bytes(p_team) - private.space_used_bytes(p_team)
    - private.space_reserved_bytes(p_team) - private.expansion_kept(p_team));
$$;

do $admit$
declare
  body text := pg_get_functiondef('public.service_admit_space_upload(uuid,jsonb)'::regprocedure);
  old_sum constant text := $find$  v_free := greatest(0, v_capacity - private.space_used_bytes(v_team) - private.space_reserved_bytes(v_team)
    + case when$find$;
  old_end constant text := $find$ else private.space_replacement_credit(v_team, v_replace.material_id, v_replace.expected_content_id) end);
  if v_bytes > v_free then
    return jsonb_build_object('kind', 'quota', 'needBytes', v_bytes::text, 'freeBytes', v_free::text);
  end if;
$find$;
begin
  if array_length(string_to_array(body, old_sum), 1) <> 2 or array_length(string_to_array(body, old_end), 1) <> 2
     or array_length(string_to_array(body, E'\n  v_free bigint;\n'), 1) <> 2 then
    raise exception 'service_admit_space_upload is not the body this migration knows';
  end if;
  body := replace(body, E'\n  v_free bigint;\n', E'\n  v_free bigint;\n  v_credit bigint;\n  v_short jsonb;\n');
  body := replace(body, old_sum, '  v_credit := case when');
  body := replace(body, old_end, $new$ else private.space_replacement_credit(v_team, v_replace.material_id, v_replace.expected_content_id) end;
  v_free := greatest(0, v_capacity - private.space_used_bytes(v_team) - private.space_reserved_bytes(v_team) + v_credit);
  -- team_expansion (20270324200000): room that is paid for, a buyer's limit, and what to ask the owner.
  v_short := private.expansion_admit_upload(v_team, p_actor, v_content, v_bytes, v_credit, v_free, p_input ->> 'operationId');
  if v_short is not null then
    return v_short;
  end if;
$new$);
  execute body;
end $admit$;

-- ---------------------------------------------------------------------------------------------
-- The owner's list of buyers.

create function private.expansion_people_view(p_team uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with authors as materialized (
    select a.* from private.expansion_authors(p_team, now() - interval '7 days') as a
  ), people as materialized (
    select who.user_id, private.expansion_head(p_team, who.user_id) as head,
      private.expansion_is_buyer(p_team, who.user_id) as buyer,
      exists (select 1 from public.team_members as m
              where m.team_id = p_team and m.user_id = who.user_id and m.status = 'active') as member,
      p.display_name as name, coalesce(a.bytes, 0) as bytes, coalesce(a.change, 0) as change
    from (select m.user_id from public.team_members as m where m.team_id = p_team and m.status = 'active'
          union select x.user_id from authors as x where x.bytes > 0 or x.change <> 0) as who
    left join authors as a on a.user_id = who.user_id
    left join public.profiles as p on p.id = who.user_id
  ), groups as (
    select g.head, sum(g.bytes)::bigint as bytes, sum(g.change)::bigint as change,
      coalesce(jsonb_agg(jsonb_build_object('id', g.user_id, 'name', g.name, 'member', g.member, 'bytes', g.bytes::text)
        order by g.bytes desc, g.user_id) filter (where g.user_id <> g.head), '[]'::jsonb) as helpers
    from people as g group by g.head
  )
  select jsonb_build_object(
    'days', 7,
    'sharedBytes', greatest(0, private.space_used_bytes(p_team) - coalesce((select sum(p.bytes) from people as p), 0))::text,
    'groups', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', g.head, 'name', own.name, 'member', own.member, 'buyer', own.buyer,
        'bytes', g.bytes::text, 'ownBytes', own.bytes::text, 'changeBytes', g.change::text,
        'limitGb', l.limit_gb, 'helpers', g.helpers) order by g.bytes desc, g.head)
      from groups as g
      join people as own on own.user_id = g.head
      left join private.billing_expansion_limits as l on l.team_id = p_team and l.buyer_id = g.head and own.buyer), '[]'::jsonb));
$$;

create function private.expansion_require_owner(p_team uuid, p_lock boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_lock then
    perform 1 from public.teams as tm
    where tm.id = p_team and tm.owner_id = auth.uid() and tm.status = 'active' for update;
  else
    perform 1 from public.teams as tm where tm.id = p_team and tm.owner_id = auth.uid() and tm.status = 'active';
  end if;
  if not found then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if not private.expansion_active(p_team, 'limits') then
    raise exception 'WRONG_STATE' using errcode = 'P0001';
  end if;
end;
$$;

create function public.team_expansion_people(p_team uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.expansion_require_owner(p_team, false);
  return private.expansion_people_view(p_team);
end;
$$;

-- What the limits refused is asked for again by whoever needs it.
create function private.expansion_limits_changed(p_team uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  n private.billing_expansion_needs%rowtype;
begin
  for n in
    update private.billing_expansion_needs as x
       set state = 'canceled', reason = null, settled_at = clock_timestamp()
     where x.team_id = p_team and x.state = 'refused' and x.reason = 'group_limit'
    returning x.*
  loop
    perform private.expansion_note(p_team, 'canceled', 'limit', n);
  end loop;
end;
$$;

-- A helper joins a buyer's group; without a buyer, leaves it.
create function public.set_expansion_group(p_team uuid, p_helper uuid, p_buyer uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.expansion_require_owner(p_team, true);
  if p_buyer is null then
    delete from private.billing_expansion_groups as g where g.team_id = p_team and g.user_id = p_helper;
  else
    if private.expansion_is_buyer(p_team, p_helper) or not private.expansion_is_buyer(p_team, p_buyer)
       or not exists (select 1 from public.team_members as m
                      where m.team_id = p_team and m.user_id = p_helper and m.status = 'active') then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
    insert into private.billing_expansion_groups as g (team_id, user_id, buyer_id) values (p_team, p_helper, p_buyer)
    on conflict (team_id, user_id) do update set buyer_id = excluded.buyer_id;
  end if;
  perform private.expansion_note(p_team, 'group', case when p_buyer is null then 'left' else 'joined' end);
  perform private.expansion_limits_changed(p_team);
  return private.expansion_people_view(p_team);
end;
$$;

-- Below what the group already stores it only stops new files.
create function public.set_expansion_limit(p_team uuid, p_buyer uuid, p_limit_gb integer default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.expansion_require_owner(p_team, true);
  if p_limit_gb is null then
    delete from private.billing_expansion_limits as l where l.team_id = p_team and l.buyer_id = p_buyer;
  else
    if p_limit_gb not between 1 and 100000 or not private.expansion_is_buyer(p_team, p_buyer) then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
    insert into private.billing_expansion_limits as l (team_id, buyer_id, limit_gb) values (p_team, p_buyer, p_limit_gb)
    on conflict (team_id, buyer_id) do update set limit_gb = excluded.limit_gb;
  end if;
  perform private.expansion_note(p_team, 'limit', case when p_limit_gb is null then 'off' else 'on' end, null, null, null, p_limit_gb);
  perform private.expansion_limits_changed(p_team);
  return private.expansion_people_view(p_team);
end;
$$;

do $grants$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as name from pg_proc as p
    where p.pronamespace = 'private'::regnamespace and (p.proname like 'expansion\_%' or p.proname = 'space_free_bytes')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.name);
  end loop;
end $grants$;
revoke all on function public.team_expansion_people(uuid) from public, anon;
revoke all on function public.set_expansion_group(uuid, uuid, uuid) from public, anon;
revoke all on function public.set_expansion_limit(uuid, uuid, integer) from public, anon;
grant execute on function public.team_expansion_people(uuid) to authenticated;
grant execute on function public.set_expansion_group(uuid, uuid, uuid) to authenticated;
grant execute on function public.set_expansion_limit(uuid, uuid, integer) to authenticated;
