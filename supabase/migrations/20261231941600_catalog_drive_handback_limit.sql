-- Review of the tick hardening (catalog-flow 2.7б). A tick without Drive (the OAuth gate refused,
-- Google's client missing) hands a claimed Drive round back with service_defer_catalog_update,
-- which returns the claim's try: nothing is recorded against the catalog. That is right for an
-- outage of minutes, but it repeated every ten minutes for as long as Drive stayed away, without
-- a trace on the round and without an end.
--
-- service_hand_back_catalog_update counts the hand-backs of one round (the item's round_due_at)
-- and defers it while there have been fewer than p_limit (the edge function asks for 6: an hour).
-- After that it answers 'exhausted' and defers nothing: the edge function then records
-- DRIVE_UNAVAILABLE with service_retry_catalog_update, so the round's attempt has a trace and the
-- ordinary limit of tries (the sweeper's) ends it. A new round starts counting from zero.
--
-- Additive: two columns with defaults on public.team_catalog_updater_items, one new function.
begin;

alter table public.team_catalog_updater_items
  add column drive_handback_round timestamptz,
  add column drive_handbacks smallint not null default 0 check (drive_handbacks >= 0);

create function public.service_hand_back_catalog_update(
  p_item uuid,
  p_worker text,
  p_next_attempt_at timestamptz,
  p_limit integer default 6
)
returns text
language plpgsql security definer set search_path = '' as $$
declare due timestamptz; n integer;
begin
  if p_item is null or p_worker is null or p_next_attempt_at is null
     or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select item.round_due_at,
         case when item.drive_handback_round is not distinct from item.round_due_at
              then item.drive_handbacks else 0 end
    into due, n
    from public.team_catalog_updater_items as item
   where item.catalog_material_id = p_item and item.lease_owner = p_worker
     and item.lease_expires_at > clock_timestamp()
   for update;
  if not found or due is null then return 'lost'; end if;
  if n >= p_limit then return 'exhausted'; end if;
  if not public.service_defer_catalog_update(p_item, p_worker, p_next_attempt_at) then
    return 'lost';
  end if;
  update public.team_catalog_updater_items
     set drive_handback_round = due, drive_handbacks = n + 1
   where catalog_material_id = p_item;
  return 'deferred';
end;
$$;
revoke all on function public.service_hand_back_catalog_update(uuid, text, timestamptz, integer)
  from public, anon, authenticated;
grant execute on function public.service_hand_back_catalog_update(uuid, text, timestamptz, integer)
  to service_role;

commit;
