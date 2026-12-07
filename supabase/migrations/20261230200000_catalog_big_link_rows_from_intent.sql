-- A big catalog of an R2 space links without sending its rows a second time
-- (perf/catalog-big, 2026-12-07).
--
-- The link of a new catalog (`service_link_space_catalog_feed`) stores the catalog's settings
-- snapshot, and the snapshot's `rows` are the creation's row recipe: every product's values,
-- ~1.25 KB a product, 3.1 MB at 2 500. The Edge Function built them, froze them in
-- `private.catalog_generation_intent_parts` (20261228900000) and then sent the same 3.1 MB again
-- as JSON in the link call, to be parsed again by PostgREST and plpgsql.
--
-- `service_link_space_catalog_feed_v2` takes the creation instead of the rows: it reads the
-- frozen recipe beside the creation's checkpoint and hands the unchanged v1 the same record it
-- was given before. It also checks the creation's lease, as `service_checkpoint_catalog_intent`
-- does, so the Edge Function no longer asks for an empty heartbeat checkpoint just before it.
--
-- The timings receipt also learns the steps that were not measured: the intent's begin, the
-- feed's PUT and commit, and the finishing calls after the link.
--
-- Additive: one new function, one replaced whitelist. v1 is unchanged; an older Edge Function
-- keeps calling it with the rows.

begin;

create function public.service_link_space_catalog_feed_v2(
  p_team uuid, p_video uuid, p_companion uuid, p_replaces uuid, p_record jsonb, p_actor uuid,
  p_intent uuid, p_owner uuid, p_fence text
) returns jsonb
language plpgsql security definer set search_path to '' as $$
declare
  r private.catalog_generation_intents%rowtype;
  v_rows jsonb;
begin
  if p_record is null or jsonb_typeof(p_record) <> 'object'
     or jsonb_typeof(p_record -> 'settingsSnapshot') is distinct from 'object'
     or (p_record -> 'settingsSnapshot') ? 'rows' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- The lease, exactly as the creation's checkpoint checks it.
  select * into r from private.catalog_generation_intents
   where team_id = p_team and id = p_intent for update;
  if not found or r.actor_id <> p_actor
     or r.lease_owner is distinct from p_owner or r.fence::text <> p_fence
     or r.lease_expires_at <= clock_timestamp() or r.state in ('registered', 'canceled') then
    raise exception 'LEASE_MISMATCH' using errcode = '55000';
  end if;
  if r.operation_id is not null and exists (
    select 1 from public.team_operations where id = r.operation_id and state = 'canceled'
  ) then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;
  v_rows := private.catalog_intent_part(r.id, r.checkpoint, 'rowRecipe');
  if jsonb_typeof(v_rows) is distinct from 'array' then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;
  return public.service_link_space_catalog_feed(
    p_team, p_video, p_companion, p_replaces,
    jsonb_set(p_record, '{settingsSnapshot,rows}', v_rows), p_actor);
end $$;
revoke all on function public.service_link_space_catalog_feed_v2(uuid, uuid, uuid, uuid, jsonb, uuid, uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.service_link_space_catalog_feed_v2(uuid, uuid, uuid, uuid, jsonb, uuid, uuid, uuid, text)
  to service_role;

-- Only closed stage names and bounded numbers cross the diagnostic boundary (20261207121000).
create or replace function private.catalog_generation_timings_v1(value jsonb) returns jsonb
language sql immutable set search_path = '' as $$
 select case when jsonb_typeof(value->'attempt')='number' and value->>'attempt' ~ '^[0-9]{1,6}$'
  and jsonb_typeof(value->'steps')='object' then jsonb_build_object('attempt',(value->>'attempt')::integer,'steps',
   coalesce((select jsonb_object_agg(key,jsonb_build_object('calls',(metric->>'calls')::integer,'total_ms',(metric->>'total_ms')::bigint))
    from jsonb_each(case when jsonb_typeof(value->'steps')='object' then value->'steps' else '{}'::jsonb end) x(key,metric)
    where key=any(array['image_contract','video_context','settings','catalog_lookup','drive_client','video_proof','destination','resource_selection','row_recipe','name_conflicts','source_link','operation_start','operation_running','sheet_rows','image_validation','xlsx_build','sheet_upload','sheet_write','permission_read','permission_write','intent_binding','catalog_finalize','catalog_link','image_finalize','checkpoint','begin','feed_put','feed_commit','finish'])
     and jsonb_typeof(metric->'calls')='number' and metric->>'calls' ~ '^[0-9]{1,5}$'
     and jsonb_typeof(metric->'total_ms')='number' and metric->>'total_ms' ~ '^[0-9]{1,8}$'), '{}'::jsonb)) else null end;
$$;

commit;
