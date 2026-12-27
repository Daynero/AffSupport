-- A catalog that will not fit is told before it starts, not in the middle (owner, 2026-12-24), and
-- the pool can be read by the analytics CLI.
--
-- * What a catalog will take is known when it is asked for: every re-stitched video is a file and a
--   public copy, a video used as it is needs one public copy, if the space has none yet. It is an
--   estimate by the size of the video chosen; the share itself still stops every single file.
-- * What was started and is not made yet is promised: two catalogs that fit one by one and not
--   together are not both let in.
-- * Asked once: when a catalog or a launch is accepted, and for all of a quick batch at once. A row
--   of a batch asks again when its turn comes, of what is left without the rows behind it: what does
--   not fit any more fails before its first video, and the rows before it are made.
-- * Only where a share holds the person (the team's plan, paying open). Elsewhere nothing changes.

set local lock_timeout = '1950ms';

-- 1. What a catalog takes ------------------------------------------------------------------------

-- Bytes the videos of this request will add. Pictures are small and are not counted here. The
-- variations of several videos are divided by their copies, so the size is averaged the same way.
create function private.catalog_needs(p_team uuid, p_request jsonb)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  with asked as (
    select nullif(c.value ->> 'materialId', '')::uuid as material_id,
      greatest(1, coalesce((c.value ->> 'copies')::numeric, 1)) as copies
    from jsonb_array_elements(case
      when jsonb_typeof(p_request -> 'creatives') = 'array' and jsonb_array_length(p_request -> 'creatives') > 0
        then p_request -> 'creatives'
      else jsonb_build_array(jsonb_build_object('materialId', p_request ->> 'videoMaterialId')) end) as c
  ), videos as (
    select o.content_id, o.byte_size, a.copies
    from asked as a
    join public.team_materials as m on m.id = a.material_id and m.team_id = p_team and m.category = 'video'
    join public.space_objects as o on o.id = m.space_object_id and o.team_id = m.team_id
  )
  select coalesce(case
    when p_request ->> 'restitchEnabled' = 'true' then (
      select ceil(2 * greatest(1, coalesce((p_request ->> 'videoVariationCount')::numeric, 1))
        * sum(v.byte_size * v.copies) / sum(v.copies)) from videos as v)
    else (
      select sum(d.byte_size) from (select distinct v.content_id, v.byte_size from videos as v) as d
      where not exists (
        select 1 from private.catalog_video_r2_copies as copy
        where copy.team_id = p_team and copy.source_version = d.content_id and copy.state not in ('deleted', 'failed')))
    end, 0)::bigint;
$$;

-- Bytes the catalogs of a share that are already started will still add. A creation nobody has touched
-- for a day promises nothing: it must not hold the share for good. `p_queued`: with the rows of quick
-- batches whose turn has not come.
create function private.catalog_promised(p_team uuid, p_head uuid, p_queued boolean)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  with people as materialized (
    select p.user_id from private.pool_people(p_team) as p where p.head = p_head
  ), started as materialized (
    select i.id, i.request_payload
    from private.catalog_generation_intents as i
    join people as p on p.user_id = i.actor_id
    where i.team_id = p_team and i.state not in ('registered', 'canceled') and i.updated_at > now() - interval '1 day'
      -- A canceled launch leaves its creation open for up to an hour: nothing more is made for it.
      and not exists (
        select 1 from public.team_launch_generations as g
        where g.team_id = p_team and g.state in ('cancel_requested', 'canceled_with_cleanup_pending', 'canceled')
          and g.id = case when private.creation_origin(i.team_id, i.actor_id, i.request_key) = 'launch'
            then substring(i.request_key from 8 for 36)::uuid end)
  ), sets as (
    select s.catalog_intent_id as intent_id, sum(case private.space_catalog_variant_state(v)
        when 'failed' then 0
        when 'registered' then case when exists (
          select 1 from private.catalog_video_r2_copies as copy
          where copy.team_id = p_team and copy.source_version = made.content_id
            and copy.state not in ('deleted', 'failed')) then 0 else coalesce(made.byte_size, 0) end
        -- Its upload, once begun, holds the bytes of the file itself.
        else source.byte_size * case when exists (
          select 1 from public.space_uploads as u
          join public.space_storage_reservations as r on r.id = u.reservation_id and r.state in ('reserved', 'uncertain')
          where u.team_id = p_team and u.ingress = 'agent_output'
            and u.idempotency_key = 'process_output_' || v.operation_id::text) then 1 else 2 end end) as bytes
    from started
    join private.space_catalog_variant_sets as s on s.catalog_intent_id = started.id and s.team_id = p_team
      and s.state <> 'canceled'
    join public.space_objects as source on source.team_id = p_team and source.content_id = s.source_content_id
      and source.kind = 'original' and source.state <> 'purged'
    join private.space_catalog_variants as v on v.set_id = s.id
    left join public.team_materials as output on output.id = v.output_material_id
    left join public.space_objects as made on made.id = output.space_object_id
    group by s.catalog_intent_id
  )
  select (coalesce((
      select sum(coalesce(sets.bytes, private.catalog_needs(p_team, started.request_payload)))
      from started left join sets on sets.intent_id = started.id), 0)
    + case when p_queued then coalesce((
      select sum(private.catalog_needs(p_team, r.request))
      from private.quick_catalog_rows as r
      join private.quick_catalog_attempts as a on a.id = r.attempt_id and a.canceled_at is null
      join people as p on p.user_id = a.actor_id
      where r.team_id = p_team and r.state in ('pending', 'running') and r.canceled_at is null
        and r.updated_at > now() - interval '1 day'
        and not exists (
          select 1 from private.catalog_generation_intents as i
          where i.team_id = p_team and i.request_key = 'product-catalog:' || r.child_key)), 0) else 0 end)::bigint;
$$;

-- Refuses what will not fit, with the numbers of the refusal of an upload in the detail.
create function private.require_catalog_room(p_team uuid, p_actor uuid, p_bytes bigint, p_queued boolean)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  room bigint;
  space_room bigint;
  promised bigint;
begin
  if coalesce(p_bytes, 0) <= 0 then
    return;
  end if;
  room := private.pool_room(p_team, p_actor);
  if room is null then
    return;
  end if;
  space_room := private.space_free_bytes(p_team);
  promised := private.catalog_promised(p_team, private.pool_head(p_team, p_actor), p_queued);
  if p_bytes > least(room, space_room) - promised then
    raise exception 'STORAGE_QUOTA_EXCEEDED' using errcode = '55000', detail = (jsonb_build_object(
        'needBytes', p_bytes::text, 'freeBytes', greatest(0, least(room, space_room) - promised)::text)
      || case when room < space_room then jsonb_build_object('share', true) else '{}'::jsonb end)::text;
  end if;
end;
$$;

-- 2. Where it is asked ---------------------------------------------------------------------------

-- One catalog and every launch, alone or in a batch: their creation is written down when they are
-- accepted. A creation that goes on is not asked again.
create function private.catalog_intent_room()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from private.pool_plan(new.team_id)) then
    perform private.require_catalog_room(new.team_id, new.actor_id,
      private.catalog_needs(new.team_id, new.request_payload), false);
  end if;
  return new;
end;
$$;
create trigger catalog_generation_intents_room before insert on private.catalog_generation_intents
  for each row execute function private.catalog_intent_room();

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

-- A quick batch, all of it at once and before a row of it is written. A batch sent again under its
-- key has its receipt by now and does not come here.
select pg_temp.edit('public.service_admit_quick_catalogs(uuid,uuid,uuid,jsonb)'::regprocedure,
  '  insert into private.quick_catalog_attempts(team_id, actor_id, attempt_key, command_digest)',
  $b$  if exists (select 1 from private.pool_plan(p_team)) then
    -- One start in a space at a time, as service_begin_catalog_intent: the next one sees these rows.
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('catalog_image_mode:' || p_team::text, 0));
    perform private.require_catalog_room(p_team, p_actor,
      (select sum(private.catalog_needs(p_team, request))::bigint from jsonb_array_elements(p_requests) as request), true);
  end if;
  insert into private.quick_catalog_attempts(team_id, actor_id, attempt_key, command_digest)$b$);

-- 3. What the CLI reads --------------------------------------------------------------------------

-- One pool, with ids and numbers only: no names, no addresses, no files. `room` is what a person of the
-- share may still add, `promised` what their started catalogs will take of it.
create function private.team_pool_diagnosis(p_team uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with now as materialized (select n.* from private.pool_now(p_team) as n)
  select jsonb_build_object(
    'paying_open', private.billing_is_open(),
    'pool', exists (select 1 from now),
    'paid_bytes', private.space_capacity_bytes(p_team)::text,
    'used_bytes', private.space_used_bytes(p_team)::text,
    'reserved_bytes', private.space_reserved_bytes(p_team)::text,
    'free_gb', (select n.free_gb from now as n limit 1),
    'free_seats', (select n.free_seats from now as n limit 1),
    'manager_named', private.pool_manager(p_team) is not null,
    'storage_by_hand', coalesce((select p.storage_by_hand from private.space_pools as p where p.team_id = p_team), false),
    'seats_by_hand', coalesce((select p.seats_by_hand from private.space_pools as p where p.team_id = p_team), false),
    'shares', coalesce((
      select jsonb_agg(jsonb_build_object(
        'buyer_id', n.buyer, 'share_gb', n.share_gb, 'used_bytes', n.used::text,
        'room_bytes', greatest(0, n.share_gb * 1000000000 - n.used)::text,
        'promised_bytes', private.catalog_promised(p_team, n.buyer, true)::text,
        'seats', n.seats, 'seats_used', n.seats_used) order by n.used desc, n.buyer) from now as n), '[]'::jsonb),
    'asks', coalesce((
      select jsonb_agg(jsonb_build_object('person_id', w.person, 'kind', w.kind, 'amount', w.amount, 'asked_at', w.asked_at)
        order by w.asked_at) from private.pool_wanted(p_team) as w), '[]'::jsonb),
    'log', coalesce((
      select jsonb_agg(jsonb_build_object('at', l.at, 'action', l.action, 'actor_id', l.actor_id, 'person_id', l.person_id,
        'from', l.from_value, 'to', l.to_value) order by l.id desc)
      from (select * from private.space_pool_log as x where x.team_id = p_team order by x.id desc limit 30) as l), '[]'::jsonb));
$$;

create view public.analytics_team_pools with (security_invoker = false) as
select t.id as team_id, private.team_pool_diagnosis(t.id) as pool
from public.teams as t
where t.storage_backend = 'r2'
  and exists (select 1 from public.space_tariffs as tariff where tariff.team_id = t.id and tariff.plan_code = 'lead');
revoke all on public.analytics_team_pools from public, anon, authenticated, service_role;

do $private$
declare f text;
begin
  foreach f in array array[
    'catalog_needs(uuid,jsonb)', 'catalog_promised(uuid,uuid,boolean)',
    'require_catalog_room(uuid,uuid,bigint,boolean)', 'catalog_intent_room()', 'team_pool_diagnosis(uuid)'] loop
    execute format('revoke all on function private.%s from public, anon, authenticated, service_role', f);
  end loop;
  if exists (select 1 from pg_roles where rolname = 'wishly_analytics_ro') then
    grant select on public.analytics_team_pools to wishly_analytics_ro;
    -- A function a view calls is checked against the reader (20261231929000).
    grant execute on function private.team_pool_diagnosis(uuid) to wishly_analytics_ro;
  end if;
end
$private$;
