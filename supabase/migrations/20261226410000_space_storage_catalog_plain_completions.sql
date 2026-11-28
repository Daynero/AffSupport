-- 057: the cron lane also finishes an R2 creation without variations that nobody reopens.
--
-- An R2 catalog creation without re-stitched variations has no variation set, so
-- service_list_space_catalog_completions (T107) never lists it, and the Drive listing
-- (service_list_initial_catalog_recovery) refuses R2 spaces (20261226300000). Until now such a
-- creation, left unfinished by a function that died, was continued only when its dialog read it
-- again (T041: `resumable` → continued from service_read_space_catalog_request).
--
-- * service_list_space_catalog_creations — the unfinished creations of an R2 space with no
--   variation set and no re-stitch, once no pass holds their lease and their paced attempt is due,
--   for the actor who still has view and upload in the space. drive-ops `/launches/recover`
--   continues each from its frozen request under its key (the same intent, catalog row and feed
--   the dialog would continue) and paces a failure with service_defer_initial_catalog_recovery,
--   as it does for the other two listings.
--
-- Drive spaces: nothing is touched; the listing only reads R2 spaces.

create function public.service_list_space_catalog_creations(p_limit integer default 3)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if p_limit is null or p_limit not between 1 and 3 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('teamId', x.team_id, 'actorId', x.actor_id, 'idempotencyKey', x.request_key)
             order by x.next_attempt_at, x.id)
    from (
      select i.id, i.team_id, i.actor_id, i.request_key, coalesce(i.next_attempt_at, '-infinity') as next_attempt_at
      from public.teams t
      join private.catalog_generation_intents i on i.team_id = t.id
      where t.storage_backend = 'r2'
        and i.request_key ~ '^product-catalog:[0-9a-f-]{36}$'
        and i.state not in ('registered', 'canceled')
        and coalesce(i.request_payload ->> 'restitchEnabled', 'false') <> 'true'
        and coalesce(i.next_attempt_at, '-infinity') <= statement_timestamp()
        and (i.lease_expires_at is null or i.lease_expires_at <= statement_timestamp())
        and not exists (select 1 from private.space_catalog_variant_sets s where s.catalog_intent_id = i.id)
        and private.can(i.team_id, 'view', i.actor_id)
        and private.can(i.team_id, 'upload', i.actor_id)
      order by coalesce(i.next_attempt_at, '-infinity'), i.id
      limit p_limit
    ) x
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.service_list_space_catalog_creations(integer) from public, anon, authenticated;
grant execute on function public.service_list_space_catalog_creations(integer) to service_role;
