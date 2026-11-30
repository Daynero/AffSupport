-- 057 T040/T041: a catalog creation of an R2 space whose answer was lost on the way.
--
-- On Drive the dialog reads the creation by its key (service_read_initial_catalog_video): the
-- registered result, or the progress of its videos; an interrupted creation is finished by the
-- recovery lane and by `/product-catalog/video/resume` from its frozen request
-- (service_read_initial_catalog_request). An R2 creation without variations has neither: its
-- frozen request carries no video protocol (it runs as a plain request, catalog-space-source.ts),
-- so the Drive read and request reader answer nothing, and it has no variation set for
-- service_read_space_catalog_variants to read. Its dialog read found nothing, called it «not
-- received» after 90 s and offered the form again: a second catalog under a new key, although the
-- first was being made (or was left half made by a function that died).
--
-- * service_read_space_catalog_variants (replaced) — an unfinished R2 creation with no variation
--   set answers `{"outcome":"creating"}` with its lease: `leased` (someone is making it), `waiting`
--   (its last attempt failed and the next is paced, as the checkpoint paces the recovery lane) or
--   `resumable`. drive-ops answers `leased`/`waiting` as GROUP_RECONCILING and continues a
--   `resumable` one from its frozen request under the same key: the same intent, the same
--   catalog row and the same feed (its id is derived from the creation's operation), so nothing is
--   made twice. Every other answer is the text it was.
-- * service_read_space_catalog_request — the frozen request of an R2 creation, as
--   service_read_initial_catalog_request is for Drive (which refuses one without the protocol).
--
-- Drive: both functions refuse a Drive space (STORAGE_BACKEND_MISMATCH) as the read always did;
-- no Drive function is touched.

create or replace function public.service_read_space_catalog_variants(p_team uuid, p_actor uuid, p_key text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  i private.catalog_generation_intents%rowtype;
  s private.space_catalog_variant_sets%rowtype;
  v_progress jsonb;
  v_failed boolean;
  v_retry integer;
  v_reason text;
begin
  perform private.require_space_actor(p_team, p_actor, 'view');
  select * into i from private.catalog_generation_intents
   where team_id = p_team and actor_id = p_actor and request_key = p_key;
  if i.id is null then return null; end if;
  if i.state = 'registered' then return i.result; end if;
  select * into s from private.space_catalog_variant_sets where catalog_intent_id = i.id;
  if s.id is null then
    -- T041: a creation with nothing to show but itself (no variations, or none planned yet).
    if i.state = 'canceled' or i.request_key !~ '^product-catalog:[0-9a-f-]{36}$' then return null; end if;
    return jsonb_build_object(
      'outcome', 'creating',
      'catalogIntentId', i.id,
      'state', case
        when i.lease_expires_at > clock_timestamp() then 'leased'
        when i.next_attempt_at > clock_timestamp() then 'waiting'
        else 'resumable' end);
  end if;
  v_progress := private.space_catalog_variant_progress(s.id);
  v_failed := exists (select 1 from jsonb_array_elements(v_progress -> 'variants') e where e ->> 'state' = 'failed');
  -- The first variation waiting for its next attempt because its last run went silent.
  select v.attempt + 1 into v_retry
  from private.space_catalog_variants v
  join public.team_operations o on o.id = v.operation_id
  where v.set_id = s.id and o.state = 'failed' and o.error_code = 'AGENT_STALLED' and v.attempt < 3
    and private.space_catalog_variant_state(v) = 'pending'
  order by v.ordinal limit 1;
  -- T119: nothing is making them (no open Soty handed one over, no background work).
  v_reason := private.space_catalog_variant_wait_reason(s.id);
  return jsonb_build_object(
    'outcome', 'preparing_video',
    'catalogIntentId', i.id,
    'videoSetId', s.id,
    'requestedCount', s.variant_count,
    'registeredCount', (v_progress ->> 'registeredCount')::integer,
    -- A complete set is still «preparing» until the catalog is registered: the dialog resumes it.
    'state', case
      when i.state = 'canceled' or s.state = 'canceled' then 'canceled'
      when v_progress ->> 'state' = 'unknown' then 'unknown'
      else 'preparing' end)
    || case when v_failed and i.state <> 'canceled' and s.state <> 'canceled'
         then jsonb_build_object('variantsFailed', true) else '{}'::jsonb end
    || case when v_retry is not null and not v_failed and i.state <> 'canceled' and s.state <> 'canceled'
         then jsonb_build_object('waitReason', 'AGENT_STALLED', 'retry', jsonb_build_object('attempt', v_retry, 'of', 3))
         when v_reason is not null and not v_failed and i.state <> 'canceled'
         then jsonb_build_object('waitReason', v_reason)
         else '{}'::jsonb end;
end;
$$;
revoke all on function public.service_read_space_catalog_variants(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.service_read_space_catalog_variants(uuid, uuid, text) to service_role;

-- The frozen request an unfinished R2 creation is continued from, under its own key and actor.
create function public.service_read_space_catalog_request(p_team uuid, p_actor uuid, p_key text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  i private.catalog_generation_intents%rowtype;
begin
  perform private.require_space_actor(p_team, p_actor, 'view');
  perform private.require_space_actor(p_team, p_actor, 'upload');
  select * into i from private.catalog_generation_intents
   where team_id = p_team and actor_id = p_actor and request_key = p_key;
  if i.id is null or i.state = 'canceled' or i.request_key !~ '^product-catalog:[0-9a-f-]{36}$' then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;
  -- As on Drive: re-stitched variations also need the right to process.
  if i.request_payload ->> 'restitchEnabled' = 'true' then
    perform private.require_space_actor(p_team, p_actor, 'process');
  end if;
  return i.request_payload;
end;
$$;
revoke all on function public.service_read_space_catalog_request(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.service_read_space_catalog_request(uuid, uuid, text) to service_role;

