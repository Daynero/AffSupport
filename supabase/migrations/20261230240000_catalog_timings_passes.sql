-- The creation timings receipt adds up the passes of one attempt (perf/catalog-big, 2026-12-07).
--
-- A creation that yields (an R2 copy, the picture pool) or loses its lease runs in several passes;
-- each pass overwrote the receipt, so a 5-minute creation showed the 20 s of its last pass. The
-- Edge Function now adds the passes up and records two more steps: `pass` (how many) and `idle`
-- (the time between them, from `checkpoint.performanceAt`). The diagnostic whitelist learns them.

begin;

create or replace function private.catalog_generation_timings_v1(value jsonb) returns jsonb
language sql immutable set search_path = '' as $$
 select case when jsonb_typeof(value->'attempt')='number' and value->>'attempt' ~ '^[0-9]{1,6}$'
  and jsonb_typeof(value->'steps')='object' then jsonb_build_object('attempt',(value->>'attempt')::integer,'steps',
   coalesce((select jsonb_object_agg(key,jsonb_build_object('calls',(metric->>'calls')::integer,'total_ms',(metric->>'total_ms')::bigint))
    from jsonb_each(case when jsonb_typeof(value->'steps')='object' then value->'steps' else '{}'::jsonb end) x(key,metric)
    where key=any(array['image_contract','video_context','settings','catalog_lookup','drive_client','video_proof','destination','resource_selection','row_recipe','name_conflicts','source_link','operation_start','operation_running','sheet_rows','image_validation','xlsx_build','sheet_upload','sheet_write','permission_read','permission_write','intent_binding','catalog_finalize','catalog_link','image_finalize','checkpoint','begin','feed_put','feed_commit','finish','pass','idle'])
     and jsonb_typeof(metric->'calls')='number' and metric->>'calls' ~ '^[0-9]{1,5}$'
     and jsonb_typeof(metric->'total_ms')='number' and metric->>'total_ms' ~ '^[0-9]{1,8}$'), '{}'::jsonb)) else null end;
$$;

commit;
