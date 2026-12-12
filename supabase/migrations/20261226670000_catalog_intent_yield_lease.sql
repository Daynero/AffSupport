-- 079, beta round 3 (2026-12-02): the minute's initial-catalog recovery also resumes a quick
-- catalog's creation; when it stopped for its videos' R2 copies it kept the creation's lease for
-- its full 3 minutes, and the pass the ready copy woke was refused GROUP_RECONCILING. Any step
-- outside a Launch that stops to wait now gives the lease back through this call (a Launch
-- hands it on through service_yield_launch_generation).
create function public.service_yield_catalog_intent_lease(
  p_team uuid, p_intent uuid, p_actor uuid, p_owner uuid, p_fence bigint
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update private.catalog_generation_intents
     set lease_expires_at = clock_timestamp(), updated_at = clock_timestamp()
   where id = p_intent and team_id = p_team and actor_id = p_actor
     and lease_owner = p_owner and fence = p_fence
     and lease_expires_at > clock_timestamp();
  return found;
end;
$$;

revoke all on function public.service_yield_catalog_intent_lease(uuid, uuid, uuid, uuid, bigint)
  from public, anon, authenticated;
grant execute on function public.service_yield_catalog_intent_lease(uuid, uuid, uuid, uuid, bigint)
  to service_role;
