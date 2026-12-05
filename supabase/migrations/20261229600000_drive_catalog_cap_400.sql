-- A catalog of a Google Drive space holds at most 400 products; an R2 space keeps 2 500
-- (owner, 2026-12-05: «жодним способом не більше … тільки не помилками а запобіжниками»).
--
-- 20261227600000 let every catalog hold 2 500. That was measured for R2 spaces only; a Drive
-- space writes its sheet through Google and goes back to the 400 it has run on. The number is
-- held by safeguards, not refusals: wherever a count can arrive, it is brought down to the
-- space's cap, and only what cannot be brought down (more creatives than the cap) is refused.
--
--   * `private.catalog_product_cap(team)`: 2 500 in an R2 space, 400 in any other.
--   * Quick catalogs: each admitted row is brought down to the cap (copies of its creatives
--     shared out again, its variations no more than its products). The digest stays the one of
--     what the page sent, so a retried admission still finds its attempt.
--   * Launches: a draft and the launch defaults are brought down when they are written, so a
--     launch is accepted with the number it will make.
--   * Creating: a new creation above the cap is refused (`service_begin_catalog_intent`). The
--     Edge Function brings a direct creation down first (`service_cap_catalog_request`), so only
--     a request that went round both arrives here. A creation already begun finishes as it is.
--   * Growing: an update round adds products only up to the cap. A catalog already above it
--     (three Drive catalogs on production, 2026-12-05) keeps what it has and does not grow.
--   * The space's grow count is kept no higher than the cap.
--
-- What does not change: every table and validator keeps accepting up to 2 500, so a Drive catalog
-- already above 400 stays valid; nothing already stored is rewritten (production, 2026-12-05: no
-- Drive launch draft, launch default or grow count is above 400).

begin;

create function private.catalog_product_cap(p_team uuid) returns integer
language sql stable security definer set search_path to '' as $$
  select case when (select team.storage_backend from public.teams as team where team.id = p_team) = 'r2'
              then 2500 else 400 end
$$;

-- Copies of creatives brought down to p_cap in all: each keeps one, the rest is shared by what
-- each had above one, largest remainders first. Untouched when the copies are not whole numbers
-- yet (a draft) or already fit; null when there are more creatives than p_cap.
create function private.catalog_copies_capped(p_creatives jsonb, p_cap integer) returns jsonb
language plpgsql immutable set search_path to '' as $$
declare
  k integer;
  total numeric;
  result jsonb;
begin
  if pg_catalog.jsonb_typeof(p_creatives) is distinct from 'array' then return p_creatives; end if;
  k := pg_catalog.jsonb_array_length(p_creatives);
  if k = 0 or exists (
    select 1 from pg_catalog.jsonb_array_elements(p_creatives) as item
     where pg_catalog.jsonb_typeof(item -> 'copies') is distinct from 'number'
        or item ->> 'copies' !~ '^[0-9]{1,9}$' or (item ->> 'copies')::integer < 1
  ) then
    return p_creatives;
  end if;
  select pg_catalog.sum((item ->> 'copies')::numeric) into total
    from pg_catalog.jsonb_array_elements(p_creatives) as item;
  if total <= p_cap then return p_creatives; end if;
  if k > p_cap then return null; end if;
  with shares as (
    select item.value, item.ordinality,
           ((item.value ->> 'copies')::numeric - 1) * (p_cap - k) / (total - k) as exact
      from pg_catalog.jsonb_array_elements(p_creatives) with ordinality as item
  ), floored as (
    select value, ordinality, pg_catalog.floor(exact)::integer as whole, exact - pg_catalog.floor(exact) as part
      from shares
  ), ranked as (
    select value, ordinality, whole,
           pg_catalog.row_number() over (order by part desc, ordinality) as place,
           (p_cap - k) - pg_catalog.sum(whole) over () as spare
      from floored
  )
  select pg_catalog.jsonb_agg(
           value
           || pg_catalog.jsonb_build_object('copies', 1 + whole + case when place <= spare then 1 else 0 end)
           -- A pinned share was the person's own number; the cap re-shared it.
           || case when value ? 'pinned' then '{"pinned":null}'::jsonb else '{}'::jsonb end
           order by ordinality)
    into result from ranked;
  return result;
end $$;

-- A catalog request (quick catalogs, a direct creation) brought down to p_cap products.
create function private.catalog_request_capped(p_request jsonb, p_cap integer) returns jsonb
language plpgsql immutable set search_path to '' as $$
declare
  creatives jsonb;
  result jsonb;
begin
  if pg_catalog.jsonb_typeof(p_request) is distinct from 'object'
     or pg_catalog.jsonb_typeof(p_request -> 'productCount') is distinct from 'number'
     or p_request ->> 'productCount' !~ '^[0-9]{1,9}$'
     or (p_request ->> 'productCount')::integer <= p_cap then
    return p_request;
  end if;
  result := p_request || pg_catalog.jsonb_build_object('productCount', p_cap);
  if p_request ? 'creatives' then
    creatives := private.catalog_copies_capped(p_request -> 'creatives', p_cap);
    if creatives is null then return null; end if;
    result := result || pg_catalog.jsonb_build_object('creatives', creatives);
  end if;
  if pg_catalog.jsonb_typeof(p_request -> 'videoVariationCount') = 'number'
     and p_request ->> 'videoVariationCount' ~ '^[0-9]{1,9}$'
     and (p_request ->> 'videoVariationCount')::integer > p_cap then
    result := result || pg_catalog.jsonb_build_object('videoVariationCount', p_cap);
  end if;
  return result;
end $$;

-- A launch config (draft or defaults) brought down to p_cap products: `catalog.productCount`,
-- `catalog.videoVariationCount` and the copies of `creatives`.
create function private.launch_config_capped(p_config jsonb, p_cap integer) returns jsonb
language plpgsql immutable set search_path to '' as $$
declare
  catalog jsonb := p_config -> 'catalog';
  creatives jsonb;
begin
  if pg_catalog.jsonb_typeof(catalog) is distinct from 'object'
     or pg_catalog.jsonb_typeof(catalog -> 'productCount') is distinct from 'number'
     or catalog ->> 'productCount' !~ '^[0-9]{1,9}$'
     or (catalog ->> 'productCount')::integer <= p_cap then
    return p_config;
  end if;
  catalog := catalog || pg_catalog.jsonb_build_object('productCount', p_cap);
  if pg_catalog.jsonb_typeof(catalog -> 'videoVariationCount') = 'number'
     and catalog ->> 'videoVariationCount' ~ '^[0-9]{1,9}$'
     and (catalog ->> 'videoVariationCount')::integer > p_cap then
    catalog := catalog || pg_catalog.jsonb_build_object('videoVariationCount', p_cap);
  end if;
  if p_config ? 'creatives' then
    creatives := private.catalog_copies_capped(p_config -> 'creatives', p_cap);
    if creatives is null then return null; end if;
    return p_config || pg_catalog.jsonb_build_object('catalog', catalog, 'creatives', creatives);
  end if;
  return p_config || pg_catalog.jsonb_build_object('catalog', catalog);
end $$;

-- The Edge Function's direct creation: the request as it will be made in this space. Someone
-- outside the space gets the request back as sent and learns nothing; creating refuses them.
create function public.service_cap_catalog_request(p_team uuid, p_actor uuid, p_request jsonb) returns jsonb
language plpgsql stable security definer set search_path to '' as $$
declare
  capped jsonb;
begin
  if p_actor is null or not private.can(p_team, 'view', p_actor) then return p_request; end if;
  capped := private.catalog_request_capped(p_request, private.catalog_product_cap(p_team));
  if capped is null then raise exception 'INVALID_INPUT' using errcode = '22023'; end if;
  return capped;
end $$;

revoke all on function private.catalog_product_cap(uuid) from public, anon, authenticated;
revoke all on function private.catalog_copies_capped(jsonb, integer) from public, anon, authenticated;
revoke all on function private.catalog_request_capped(jsonb, integer) from public, anon, authenticated;
revoke all on function private.launch_config_capped(jsonb, integer) from public, anon, authenticated;
revoke all on function public.service_cap_catalog_request(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.service_cap_catalog_request(uuid, uuid, jsonb) to service_role;

-- Launches: a draft and the defaults carry the number their catalog will be made with.
create function private.cap_launch_draft_catalog() returns trigger
language plpgsql security definer set search_path to '' as $$
begin
  new.draft_config := private.launch_config_capped(new.draft_config, private.catalog_product_cap(new.team_id));
  if new.draft_config is null then raise exception 'CREATIVES_LIMIT' using errcode = '22023'; end if;
  return new;
end $$;
create trigger team_launches_cap_catalog before insert or update of draft_config on public.team_launches
  for each row execute function private.cap_launch_draft_catalog();

create function private.cap_launch_defaults_catalog() returns trigger
language plpgsql security definer set search_path to '' as $$
begin
  new.config := private.launch_config_capped(new.config, private.catalog_product_cap(new.team_id));
  if new.config is null then raise exception 'CREATIVES_LIMIT' using errcode = '22023'; end if;
  return new;
end $$;
-- Named to fire before `*_validate` (triggers of one event fire in name order).
create trigger team_launch_defaults_cap_catalog before insert or update on public.team_launch_defaults
  for each row execute function private.cap_launch_defaults_catalog();
create trigger team_launch_offer_defaults_cap_catalog before insert or update on public.team_launch_offer_defaults
  for each row execute function private.cap_launch_defaults_catalog();

revoke all on function private.cap_launch_draft_catalog() from public, anon, authenticated;
revoke all on function private.cap_launch_defaults_catalog() from public, anon, authenticated;

-- Patching helper, dropped at the end: one anchor, exactly as often as counted, or nothing.
create function private.patch_function_02296(
  p_target regprocedure, p_find text, p_replace text, p_expected integer
) returns void language plpgsql set search_path to '' as $$
declare
  body text := pg_catalog.pg_get_functiondef(p_target);
  found integer := (pg_catalog.length(body) - pg_catalog.length(pg_catalog.replace(body, p_find, '')))
                   / pg_catalog.length(p_find);
begin
  if found <> p_expected then
    raise exception 'DRIVE_CAP_ANCHOR % in %: % found, % expected', p_find, p_target, found, p_expected;
  end if;
  execute pg_catalog.replace(body, p_find, p_replace);
end $$;

-- Quick catalogs: refused only when a row cannot be brought down; stored brought down.
select private.patch_function_02296(
  'public.service_admit_quick_catalogs(uuid,uuid,uuid,jsonb)'::regprocedure,
  $f$       or request ?| array['idempotencyKey', 'replacesMaterialId', 'restitchOperationId', 'nameSnapshot']$f$,
  $r$       or request ?| array['idempotencyKey', 'replacesMaterialId', 'restitchOperationId', 'nameSnapshot']
       or private.catalog_request_capped(request, private.catalog_product_cap(p_team)) is null$r$,
  1);
select private.patch_function_02296(
  'public.service_admit_quick_catalogs(uuid,uuid,uuid,jsonb)'::regprocedure,
  $f$      request || jsonb_build_object('nameSnapshot', jsonb_build_object($f$,
  $r$      private.catalog_request_capped(request, private.catalog_product_cap(p_team)) || jsonb_build_object('nameSnapshot', jsonb_build_object($r$,
  1);

-- Creating: a new creation above the space's cap is refused; one already begun finishes.
select private.patch_function_02296(
  'public.service_begin_catalog_intent(uuid,uuid,uuid,text,jsonb,uuid)'::regprocedure,
  $f$  -- Same lock as admission serializes mode transition and fresh-intent admission.$f$,
  $r$  -- 20261229600000: a Drive space makes catalogs of at most 400 products.
  if p_payload->>'productCount' ~ '^[0-9]{1,9}$' and (p_payload->>'productCount')::integer>private.catalog_product_cap(p_team)
     and not exists(select 1 from private.catalog_generation_intents where team_id=p_team and request_key=p_key and actor_id=p_actor) then
    raise exception 'INVALID_INPUT' using errcode='22023';
  end if;
  -- Same lock as admission serializes mode transition and fresh-intent admission.$r$,
  1);

-- Growing: up to the space's cap, never below what the catalog already holds.
select private.patch_function_02296(
  'private.capture_catalog_round_video_snapshot()'::regprocedure,
  $f$products:=least(2500,c.product_count+case when new.profile_snapshot->>'growProducts'='true'then coalesce(private.catalog_round_grow_count(new.profile_snapshot),1) else 0 end);$f$,
  $r$products:=greatest(c.product_count,least(private.catalog_product_cap(new.team_id),c.product_count+case when new.profile_snapshot->>'growProducts'='true'then coalesce(private.catalog_round_grow_count(new.profile_snapshot),1) else 0 end));$r$,
  1);
select private.patch_function_02296(
  'private.catalog_nonvideo_update_context(uuid,text)'::regprocedure,
  $f$and c.product_count<2500 then$f$,
  $r$and c.product_count<private.catalog_product_cap(c.team_id) then$r$,
  1);
select private.patch_function_02296(
  'private.prepare_catalog_growth_video_recipe(uuid,text)'::regprocedure,
  $f$ if c.product_count>=2500 then return;end if;$f$,
  $r$ if c.product_count>=private.catalog_product_cap(c.team_id) then return;end if;$r$,
  1);
select private.patch_function_02296(
  'private.prepare_catalog_growth_video_recipe(uuid,text)'::regprocedure,
  $f$2500-c.product_count);$f$,
  $r$private.catalog_product_cap(c.team_id)-c.product_count);$r$,
  1);

-- The space's grow count: no higher than its cap.
select private.patch_function_02296(
  'public.set_team_catalog_updater_grow_count_as_actor(uuid,integer,uuid)'::regprocedure,
  $f$  insert into public.team_catalog_updaters (team_id, grow_count, updated_by, updated_at)$f$,
  $r$  if p_count is not null then p_count := least(p_count, private.catalog_product_cap(p_team)); end if;
  insert into public.team_catalog_updaters (team_id, grow_count, updated_by, updated_at)$r$,
  1);

drop function private.patch_function_02296(regprocedure, text, text, integer);

commit;
