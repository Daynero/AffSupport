-- The catalog manager's snapshot after 20261231710000 still spent most of its time in
-- private.catalog_registry_video_generation (production 2026-12-08 12:00 UTC, BenGAN, 463
-- catalogs, read only: 2.9 s of 4.9 s; 9.4 s on a cold call). Before it can say anything, each
-- catalog looks for its video set four ways — the update request of a running round, the round's
-- snapshot, the publication's target, the Launch's set — and the first two have no index by
-- catalog: every catalog scanned all update attempts (2.0 s for the space) and round snapshots
-- (1.0 s) again. That grows with the number of catalogs times the history of every space.
--
-- What changes, the answers left exactly as they were:
-- 1. `private.catalog_registry_video_set_ids(p_team)`: the set of every catalog of a space, found
--    the same four ways in the same order of precedence, with one pass over each source.
-- 2. `private.catalog_registry_video_generation_of(p_team, p_catalog, p_sid)`: what the generation
--    says about a catalog given its set — the body of catalog_registry_video_generation after its
--    lookup, taken from the definition in place (so a definition that moved fails here).
-- 3. `private.catalog_registry_video_generation(p_team, p_catalog)` keeps its lookup for one
--    catalog (service_read_initial_catalog_video asks it) and answers through (2).
-- 4. The snapshot finds the sets together through (1) and asks (2) once a catalog.
--
-- Forward-only; ROLLBACK.md names the reverse steps. Applying it twice changes nothing.
begin;

-- 1. Every catalog's set, at once -----------------------------------------------------------------
-- The same four lookups as catalog_registry_video_generation, each over the space at once; the
-- first that names a row wins, as there (a newest row without a set does not fall back to an older
-- row of the same source).
create or replace function private.catalog_registry_video_set_ids(p_team uuid)
returns table(catalog_id uuid, set_id uuid)
language sql stable security definer set search_path = '' as $$
  with request as (
    select distinct on (v.catalog_material_id) v.catalog_material_id as catalog_id, v.set_id
      from private.catalog_updater_variant_requests v
      join public.team_catalog_update_attempts a on a.attempt_id = v.attempt_id
     where v.team_id = p_team and a.result in ('running', 'unknown') and v.canceled_at is null
     order by v.catalog_material_id, v.created_at desc
  ), snapshot as (
    select distinct on (n0.catalog_material_id) n0.catalog_material_id as catalog_id, n0.set_id
      from private.catalog_variant_round_snapshots n0
      join public.team_catalog_update_attempts a on a.attempt_id = n0.attempt_id
     where n0.team_id = p_team and a.result in ('running', 'unknown')
     order by n0.catalog_material_id, n0.created_at desc
  ), policy as (
    select p.catalog_material_id as catalog_id, t.video_set_id as set_id
      from private.catalog_video_publication_policies p
      join private.catalog_publication_targets t on t.id = p.target_id and t.team_id = p.team_id
     where p.team_id = p_team and t.kind = 'video_set'
  ), intent as (
    select distinct on (c.material_id) c.material_id as catalog_id, s0.id as set_id
      from private.catalog_video_sets s0
      join private.catalog_generation_intents g on g.id = s0.catalog_intent_id
      join public.team_product_catalogs c
        on c.team_id = p_team and c.material_id::text = g.result->'catalog'->>'materialId'
     where g.team_id = p_team
     order by c.material_id, s0.created_at desc
  ), catalog as (
    select request.catalog_id from request union select snapshot.catalog_id from snapshot
    union select policy.catalog_id from policy union select intent.catalog_id from intent
  )
  select catalog.catalog_id, coalesce(request.set_id, snapshot.set_id, policy.set_id, intent.set_id)
    from catalog
    left join request on request.catalog_id = catalog.catalog_id
    left join snapshot on snapshot.catalog_id = catalog.catalog_id
    left join policy on policy.catalog_id = catalog.catalog_id
    left join intent on intent.catalog_id = catalog.catalog_id
$$;
revoke all on function private.catalog_registry_video_set_ids(uuid) from public, anon, authenticated, service_role;

-- 2 and 3. The generation given its set; the one-catalog lookup answers through it ------------------
do $vg$
declare
  d text;
  lookup text := $lookup$ select v.set_id into sid from private.catalog_updater_variant_requests v join public.team_catalog_update_attempts a on a.attempt_id=v.attempt_id where v.team_id=p_team and v.catalog_material_id=p_catalog and a.result in('running','unknown')and v.canceled_at is null order by v.created_at desc limit 1;
 if sid is null then select n0.set_id into sid from private.catalog_variant_round_snapshots n0 join public.team_catalog_update_attempts a on a.attempt_id=n0.attempt_id where n0.team_id=p_team and n0.catalog_material_id=p_catalog and a.result in('running','unknown')order by n0.created_at desc limit 1;end if;
 if sid is null then select t.video_set_id into sid from private.catalog_video_publication_policies p join private.catalog_publication_targets t on t.id=p.target_id and t.team_id=p.team_id where p.team_id=p_team and p.catalog_material_id=p_catalog and t.kind='video_set';end if;
 if sid is null then select s0.id into sid from private.catalog_video_sets s0 join private.catalog_generation_intents g on g.id=s0.catalog_intent_id where g.team_id=p_team and g.result->'catalog'->>'materialId'=p_catalog::text order by s0.created_at desc limit 1;end if;
 if sid is null then select n0.set_id,n0.requested_count into sid,n from private.catalog_variant_round_snapshots n0 join public.team_catalog_update_attempts a on a.attempt_id=n0.attempt_id where n0.team_id=p_team and n0.catalog_material_id=p_catalog and a.result in('running','unknown')order by n0.created_at desc limit 1;end if;
$lookup$;
  head text := 'FUNCTION private.catalog_registry_video_generation(p_team uuid, p_catalog uuid)';
  n integer;
begin
  d := pg_catalog.pg_get_functiondef('private.catalog_registry_video_generation(uuid,uuid)'::regprocedure);
  if pg_catalog.strpos(d, '20261231800000') > 0 then return; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, lookup, ''))) / pg_catalog.length(lookup);
  if n <> 1 or pg_catalog.strpos(d, head) = 0 then
    raise exception 'PATCH_1231800_ANCHOR catalog_registry_video_generation (lookup found % times)', n;
  end if;
  -- The generation given its set: the same body with the lookup replaced by the set given.
  execute pg_catalog.replace(pg_catalog.replace(d,
      head, 'FUNCTION private.catalog_registry_video_generation_of(p_team uuid, p_catalog uuid, p_sid uuid)'),
    lookup, ' -- 20261231800000: the set is given (catalog_registry_video_set_ids finds many at once).'
      || pg_catalog.chr(10) || ' sid:=p_sid;' || pg_catalog.chr(10));
  -- One catalog: the lookup as it was, then the same answer.
  execute pg_catalog.left(d, pg_catalog.strpos(d, lookup) + pg_catalog.length(lookup) - 1)
    || ' -- 20261231800000: what the set says is answered by catalog_registry_video_generation_of.'
    || pg_catalog.chr(10) || ' return private.catalog_registry_video_generation_of(p_team,p_catalog,sid);'
    || pg_catalog.chr(10) || 'end;$function$';
end $vg$;
revoke all on function private.catalog_registry_video_generation_of(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- 4. The snapshot: the sets together, the generation once a catalog --------------------------------
do $snap$
declare
  d text;
  find text := $find$   from public.list_team_product_catalogs(p_team)c
   cross join lateral (select private.catalog_registry_video_generation(p_team,c.catalog_id) vg
     offset 0 /* 20261231710000: computed once, not once per use */) g)$find$;
  n integer;
begin
  d := pg_catalog.pg_get_functiondef('public.list_team_catalog_manager_snapshot(uuid)'::regprocedure);
  if pg_catalog.strpos(d, '20261231800000') > 0 then return; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, find, ''))) / pg_catalog.length(find);
  if n <> 1 then raise exception 'PATCH_1231800_ANCHOR list_team_catalog_manager_snapshot (found % times)', n; end if;
  execute pg_catalog.replace(d, find, $repl$   from public.list_team_product_catalogs(p_team)c
   -- 20261231800000: the catalogs' sets found together; each catalog's answer from its set.
   left join private.catalog_registry_video_set_ids(p_team) s on s.catalog_id=c.catalog_id
   cross join lateral (select private.catalog_registry_video_generation_of(p_team,c.catalog_id,s.set_id) vg
     offset 0 /* 20261231710000: computed once, not once per use */) g)$repl$);
end $snap$;

commit;
