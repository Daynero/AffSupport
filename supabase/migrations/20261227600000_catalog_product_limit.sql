-- A catalog may hold 2 500 products, not 400 (owner, 2026-12-05: «прибери обмеження в 400
-- товарів в каталозі, нехай створюють скільки їм заманеться»).
--
-- 400 was never a product rule: it was the size the first sheet writer was tried at, repeated as
-- a guard in every table and function that carries a catalog's rows. This migration moves every
-- one of those guards to the number the system does carry. That number is not «millions», and
-- it is measured, not chosen (production, 2026-12-05):
--
--   * while a catalog is being made, its rows are kept in the creation's checkpoint
--     (`catalog_generation_intents.checkpoint`: `sheetRows`, `rowRecipe`, `images`) — up to
--     5.1 KB a product. One checkpoint step may carry 16 MiB, the whole checkpoint is handed to
--     the Edge Function (256 MB) at every step and written about sixteen times a catalog.
--     2 500 products are 12.7 MB; 10 000 would be 51 MB and is refused at the first step;
--   * afterwards every product's row is kept in the catalog's record (`settings_snapshot.rows`,
--     up to 1.5 KB a product) and is rewritten whole by each update.
--
-- More than this needs the rows moved out of the checkpoint and the record — a change of
-- design, not of a number.
--
-- The analytics guard keeps its own, wider range for `product_count` (1..10000): it is a sanity
-- range for an event, like its neighbours, and does not decide what a catalog may hold.
--
-- One new bound comes with it: a quick batch (up to a hundred catalogs at once) is held to
-- 50 000 products together.
--
-- What does NOT move: how many different videos or pictures a catalog shows (re-stitch
-- variations, creatives of a launch, variant sets) stays at 400 — each is a file somebody makes.
-- And one draw from the picture pool stays at 400 pictures: the pool hands them out row by row
-- inside one short statement. A longer catalog shows the drawn pictures again (section 3).
--
-- Additive: every bound only widens. Nothing here rewrites a table.

begin;

-- 1. Tables: the row counts they accept ---------------------------------------------------------

alter table public.team_product_catalogs
  drop constraint team_product_catalogs_product_count_check,
  add constraint team_product_catalogs_product_count_check
    check (product_count >= 1 and product_count <= 2500);

alter table public.team_catalog_update_attempts
  drop constraint catalog_content_receipt_valid,
  add constraint catalog_content_receipt_valid check (
    (content_policy_version is null and planned_row_count is null
      and automatic_row_count is null and retained_row_count is null)
    or (content_policy_version = 1
      and planned_row_count >= 1 and planned_row_count <= 2500
      and automatic_row_count >= 0 and automatic_row_count <= 2500
      and retained_row_count >= 0 and retained_row_count <= 2500
      and automatic_row_count + retained_row_count = planned_row_count
      and content_policy_version is not null and planned_row_count is not null
      and automatic_row_count is not null and retained_row_count is not null));

alter table private.catalog_growth_video_recipes
  drop constraint catalog_growth_video_recipes_check,
  add constraint catalog_growth_video_recipes_check check (
    product_count > base_product_count
    and product_count <= base_product_count + 50
    and product_count <= 2500);

alter table private.catalog_publication_baseline_checks
  drop constraint catalog_publication_baseline_checks_product_count_check,
  add constraint catalog_publication_baseline_checks_product_count_check
    check (product_count >= 1 and product_count <= 2500);

alter table private.catalog_publication_target_segments
  drop constraint catalog_publication_target_segments_check,
  drop constraint catalog_publication_target_segments_row_count_check,
  add constraint catalog_publication_target_segments_check
    check (row_start + row_count <= 2500),
  add constraint catalog_publication_target_segments_row_count_check
    check (row_count >= 1 and row_count <= 2500);

alter table private.catalog_update_content_recipes
  drop constraint catalog_update_content_recipes_recipe_check,
  add constraint catalog_update_content_recipes_recipe_check check (
    jsonb_typeof(recipe) = 'object'
    and jsonb_typeof(recipe -> 'rows') = 'array'
    and jsonb_array_length(recipe -> 'rows') >= 1
    and jsonb_array_length(recipe -> 'rows') <= 2500);

-- `requested_count` here is how many videos the round asked for: it stays at 400.
alter table private.catalog_updater_variant_requests
  drop constraint catalog_updater_variant_requests_product_count_check,
  add constraint catalog_updater_variant_requests_product_count_check
    check (product_count >= 1 and product_count <= 2500);

alter table private.catalog_updater_variant_segments
  drop constraint catalog_updater_variant_segments_check,
  drop constraint catalog_updater_variant_segments_row_count_check,
  add constraint catalog_updater_variant_segments_check
    check (row_start + row_count <= 2500),
  add constraint catalog_updater_variant_segments_row_count_check
    check (row_count >= 1 and row_count <= 2500);

alter table private.catalog_variant_round_snapshots
  drop constraint catalog_variant_round_snapshots_product_count_check,
  add constraint catalog_variant_round_snapshots_product_count_check
    check (product_count >= 1 and product_count <= 2500);

alter table private.catalog_video_set_recipes
  drop constraint catalog_video_set_recipes_product_count_check,
  add constraint catalog_video_set_recipes_product_count_check
    check (product_count >= 1 and product_count <= 2500);

alter table private.catalog_video_sets
  drop constraint catalog_video_sets_product_count_check,
  add constraint catalog_video_sets_product_count_check
    check (product_count >= 1 and product_count <= 2500);

-- `variant_count` (how many videos the segment shows) stays at 400.
alter table private.launch_catalog_video_segments
  drop constraint launch_catalog_video_segments_check,
  drop constraint launch_catalog_video_segments_row_count_check,
  add constraint launch_catalog_video_segments_check
    check (row_start + row_count <= 2500),
  add constraint launch_catalog_video_segments_row_count_check
    check (row_count >= 1 and row_count <= 2500);

-- 2. Functions: the same guard, where it is written inside a body --------------------------------

-- Replaces one exact piece of a function's text, and refuses when the body is not the one this
-- migration was written against (the piece is absent, or there twice).
create function private.patch_function_0276s(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_0276S_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

-- Creating a catalog: the plan of its texts and pictures, alone and inside a launch.
select private.patch_function_0276s(
  'public.service_plan_catalog_resources(uuid,uuid,uuid,uuid,text)'::regprocedure,
  $f$if n not between 1 and 400 then$f$, $r$if n not between 1 and 2500 then$r$);
select private.patch_function_0276s(
  'private.freeze_launch_catalog_resources(uuid,uuid,uuid)'::regprocedure,
  $f$if n not between 1 and 400 then$f$, $r$if n not between 1 and 2500 then$r$);
select private.patch_function_0276s(
  'private.validate_launch_defaults_row()'::regprocedure,
  $f$(c->>'productCount')::numeric not between 1 and 400$f$,
  $r$(c->>'productCount')::numeric not between 1 and 2500$r$);
-- A creative's copies are its rows; how many creatives a launch has (`k > 400`) stays.
select private.patch_function_0276s(
  'private.launch_creatives_error(jsonb,boolean)'::regprocedure,
  $f$private.launch_json_positive(item->'copies', 400)$f$,
  $r$private.launch_json_positive(item->'copies', 2500)$r$);
select private.patch_function_0276s(
  'private.catalog_creative_diagnostics_v1(jsonb)'::regprocedure,
  $f$private.catalog_diagnostic_int_v1(p->'productCount', 1, 400)$f$,
  $r$private.catalog_diagnostic_int_v1(p->'productCount', 1, 2500)$r$);

-- Three guards read the count as text and allowed it three digits, so a count of 1000 was
-- refused before any bound was asked. Four digits now; the bounds beside them still decide.
select private.patch_function_0276s(
  'private.catalog_diagnostic_int_v1(jsonb,integer,integer)'::regprocedure,
  $f$v::text ~ '^[0-9]{1,3}$'$f$, $r$v::text ~ '^[0-9]{1,4}$'$r$);
select private.patch_function_0276s(
  'private.catalog_content_diagnostic_receipt(jsonb,integer,jsonb)'::regprocedure,
  $f$(p_receipt->>key) ~ '^[0-9]{1,3}$'$f$, $r$(p_receipt->>key) ~ '^[0-9]{1,4}$'$r$);
-- The record of a made catalog: the table's own check (1..2500) then says what is wrong with 2501.
select private.patch_function_0276s(
  'public.service_link_product_catalog_companion(uuid,uuid,uuid,uuid,jsonb)'::regprocedure,
  $f$v_product_count !~ '^[0-9]{1,3}$'$f$, $r$v_product_count !~ '^[0-9]{1,4}$'$r$);

-- The catalog's videos: a set is made for the catalog's product count.
select private.patch_function_0276s(
  'public.service_accept_catalog_video_set_before_foreground(uuid,uuid,uuid,jsonb,jsonb,jsonb)'::regprocedure,
  $f$or products>400 or$f$, $r$or products>2500 or$r$);
select private.patch_function_0276s(
  'public.service_reference_ready_catalog_video_set(uuid,uuid,uuid,jsonb,jsonb)'::regprocedure,
  $f$products not between s.requested_count and 400 or$f$,
  $r$products not between s.requested_count and 2500 or$r$);

-- Updating a catalog: the round's product count, its content receipt, its growth.
select private.patch_function_0276s(
  'private.capture_catalog_round_video_snapshot()'::regprocedure,
  $f$products:=least(400,c.product_count+$f$, $r$products:=least(2500,c.product_count+$r$);
select private.patch_function_0276s(
  'private.catalog_content_diagnostic_receipt(jsonb,integer,jsonb)'::regprocedure,
  $f$planned not between 1 and 400 or automatic not between 0 and 400 or retained not between 0 and 400$f$,
  $r$planned not between 1 and 2500 or automatic not between 0 and 2500 or retained not between 0 and 2500$r$);
select private.patch_function_0276s(
  'public.service_catalog_update_content_recipe(uuid,text,text,jsonb)'::regprocedure,
  $f$if n not between 1 and 400 or$f$, $r$if n not between 1 and 2500 or$r$);
select private.patch_function_0276s(
  'public.service_catalog_update_content_recipe(uuid,text,text,jsonb)'::regprocedure,
  $f$generated not between 0 and 400 or retained not between 0 and 400 or$f$,
  $r$generated not between 0 and 2500 or retained not between 0 and 2500 or$r$);
select private.patch_function_0276s(
  'private.catalog_image_complete_update_v1(uuid,text,integer,uuid,integer,jsonb)'::regprocedure,
  $f$when p_product_count between 1 and 400 then$f$,
  $r$when p_product_count between 1 and 2500 then$r$);
select private.patch_function_0276s(
  'private.catalog_nonvideo_update_context(uuid,text)'::regprocedure,
  $f$and c.product_count<400 then$f$, $r$and c.product_count<2500 then$r$);
select private.patch_function_0276s(
  'private.prepare_catalog_growth_video_recipe(uuid,text)'::regprocedure,
  $f$never past the 400 a sheet holds.$f$, $r$never past the 2500 a catalog holds.$r$);
select private.patch_function_0276s(
  'private.prepare_catalog_growth_video_recipe(uuid,text)'::regprocedure,
  $f$if c.product_count>=400 then return;end if;$f$,
  $r$if c.product_count>=2500 then return;end if;$r$);
select private.patch_function_0276s(
  'private.prepare_catalog_growth_video_recipe(uuid,text)'::regprocedure,
  $f$,1),400-c.product_count);$f$, $r$,1),2500-c.product_count);$r$);

-- What the product may say about itself: an event with a product count above 400 is kept.
-- The guard is written out whole, not patched: tests/analytics-guard-contract.test.ts reads
-- the newest migration that defines it and holds the client's allowlist to this text. It is the
-- body of 20261221150000 with one number changed (`product_count`, 400 -> 10000).
-- The check after it refuses to apply over a live guard that is anything else.
select pg_catalog.set_config('soty.analytics_guard_before',
  pg_catalog.pg_get_functiondef('public.analytics_properties_are_safe_v2(jsonb)'::regprocedure), true);
create or replace function public.analytics_properties_are_safe_v2(payload jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select
    jsonb_typeof(payload) = 'object'
    and octet_length(payload::text) <= 8192
    -- The allowlist: ANALYTICS_PROPERTY_KEYS ∪ TEAM_ANALYTICS_PROPERTY_KEYS.
    and not exists (
      select 1 from jsonb_object_keys(payload) as property_key
      where property_key <> all (array[
        'installer_target', 'native_startup_id', 'agent_architecture', 'package_target', 'flow_id', 'parent_flow_id', 'run_id', 'tool_identifier', 'feature_identifier', 'screen_identifier',
        'action_identifier', 'flow_step', 'outcome', 'source_kind', 'input_method', 'format',
        'video_codec', 'audio_codec', 'image_codec', 'pixel_format', 'setting_name',
        'setting_value', 'error_category', 'error_code', 'error_stage', 'error_fingerprint',
        'retryable', 'recovered', 'success', 'video_count', 'file_count', 'total_input_bytes',
        'total_output_bytes', 'saving_percent', 'processing_duration_ms', 'duration_ms',
        'queue_wait_ms', 'attempt_number', 'width', 'height', 'mode', 'crf', 'limit_percent',
        'rate_control', 'output_fps', 'target_resolution', 'image_embedding', 'explicit_start_image', 'explicit_end_image', 'has_audio',
        'language', 'marketing_consent',
        'study_run_id', 'attempt_id', 'workflow_id', 'category', 'cue_category', 'action', 'file_surface', 'file_delivery',
        'storage_kind', 'size_bucket', 'cache_state', 'stage', 'assisted', 'invite_persisted',
        'root_confirmed', 'sync_queued', 'workspace_session', 'discovery_completed',
        'production_completed', 'window_index', 'item_count', 'ready_count', 'tile_state',
        'had_agent', 'reason', 'contribution_category', 'contribution_action',
        'selection_count', 'folder_count', 'unavailable_count', 'attention_reason',
        'link_trigger', 'link_origin', 'browser_family', 'link_reason', 'link_stage',
        'link_transport', 'recovery_mode', 'surface', 'instance_changed', 'token_changed',
        'pairing_method', 'link_stream_open',
        'rejected_count', 'evicted_count', 'expired_count', 'rejected_events',
        'evicted_events', 'report_window_ms',
        'account_operation','account_action','account_stage','account_code','account_result','account_entity','account_day','account_coverage','revision_id','launch_stage','launch_action','launch_field','launch_code','launch_method','launch_state',
        'nav_from_screen','nav_to_screen','nav_motion','nav_mode','nav_skip_reason','nav_final','nav_history',
        'prepare_ms','skeleton_ms','layout_shift_milli','long_frame_count',
        'creative_kind','creative_count','product_count','variation_count','custom_distribution','creative_ordinal','failed_ordinal'
      ])
    )
    -- No value may be long, path-like, or smell of a credential.
    and not exists (
      select 1 from jsonb_each_text(payload) as property
      where length(property.value) > 128
         or property.value ~ '[/\\]'
         or property.value ~* '(bearer|oauth|token=|authorization)'
    )
    and case when payload ? 'account_operation' then payload ->> 'account_operation' in ('createAccount','renameAccount','setAccountTwoFactor','deleteAccount','addAccountAgent','updateAccountAgent','deleteAccountAgent','addAgentRun','updateAgentRun','deleteAgentRun','setAgentRunMarker','clearAgentRunMarkers','clearAgentRuns','attachAgentLabel','detachAgentLabel','financeClear','financeUndo','financeLegacyImport','financeTransfer','financeHistory','financeExport') else true end
    and case when payload ? 'account_action' then payload ->> 'account_action' in ('overview','reorder','lifecycle','decoration','finance_edit','topup_copy','retained_action') else true end
    and case when payload ? 'account_stage' then payload ->> 'account_stage' in ('held','captured','drop','draft_resolution','preflight','edited','validated','requested','accepted','applied','terminal','clipboard_requested','clipboard_confirmed') else true end
    and case when payload ? 'account_code' then payload ->> 'account_code' in ('NONE','AUTH_REQUIRED','NOT_A_MEMBER','AGENT_ID_CONFLICT','NAME_CONFLICT','WRONG_STATE','DATE_BEFORE_AGENT','TRANSFER_DATE_INVALID','FINANCE_UNDO_ALREADY_APPLIED','LEGACY_ALREADY_IMPORTED','LEGACY_TARGET_OCCUPIED','INVALID_INPUT','INVALID_RESPONSE','PERMISSION_DENIED','NOT_FOUND','ACCOUNT_ARCHIVED','ACCOUNT_SCOPE_CHANGED','PARENT_ARCHIVED','HISTORICAL_CORRECTION_REQUIRED','REQUEST_REPLAY_MISMATCH','FINANCE_CONFLICT','FINANCE_AMOUNT_INVALID','FINANCE_HISTORY_PROTECTED','FINANCE_CLIENT_UPGRADE_REQUIRED','REQUEST_REUSE_CONFLICT','FINANCE_EXPORT_FAILED','FUTURE_FINANCE_DATE','PLACEMENT_CONFLICT','ACCOUNT_ORDER_CONFLICT','ACCOUNT_LIFECYCLE_CONFLICT','ACCOUNT_CONTENT_CONFLICT','ACCOUNT_PREFERENCE_CONFLICT','ACCOUNT_RESULT_UNCERTAIN','VERSION_CONFLICT','CLIPBOARD_DENIED','SOURCE_CHANGED','WORKSPACE_READ_TIMEOUT','UNKNOWN') else true end
    and case when payload ? 'account_result' then payload ->> 'account_result' in ('complete','partial','cancelled','noop','conflict','denied','unknown','hidden_no_period_data','retained_period_data','restored','parent_archived','failed') else true end
    and case when payload ? 'account_entity' then payload ->> 'account_entity' in ('social','rk','workspace') else true end
    and case when payload ? 'account_day' then payload ->> 'account_day' in ('today','previous','historical') else true end
    and case when payload ? 'account_coverage' then payload ->> 'account_coverage' in ('complete','accounts_missing','finance_missing','launches_missing','multiple_missing','accounts_only') else true end
    and case when payload ? 'launch_stage' then payload ->> 'launch_stage' in ('validation','draft_saved','accepted','preparing','restitch_preparing','restitch_processing','restitch_uploading','catalog_planning','catalog_creating','catalog_sharing','catalog_registering','result_committing','result_committed','cancel','cleanup') else true end
    and case when payload ? 'launch_action' then payload ->> 'launch_action' in ('generate','retry','cancel','save_draft','refresh_sources','save_overrides','restore_config','save_defaults','copy_launch','archive_launch','copy_field','rename_dictionary','archive_dictionary','restore_dictionary','assign_account','release_account') else true end
    and case when payload ? 'launch_field' then payload ->> 'launch_field' in ('advertising_url','catalog_name','catalog_url','campaign_name','budget','ad_range','sub1','sub2','sub3') else true end
    and case when payload ? 'creative_kind' then payload ->> 'creative_kind' in ('video','image') else true end
    and case when payload ? 'custom_distribution' then jsonb_typeof(payload -> 'custom_distribution') = 'boolean' else true end
    and case when payload ? 'launch_code' then payload ->> 'launch_code' in ('CREATIVES_MIXED','CREATIVES_LIMIT','CREATIVE_DUPLICATE','DISTRIBUTION_INVALID','VARIATIONS_RANGE','CREATIVE_IMAGE_FORMAT','CREATIVE_IMAGE_TOO_LARGE','PUBLIC_READ_UNVERIFIED','MULTI_CREATIVE_UNSUPPORTED','GLOBAL_IMAGE_POOL_UNAVAILABLE','GLOBAL_IMAGE_READINESS_UNKNOWN','GLOBAL_IMAGE_ALLOCATION_UNKNOWN','GLOBAL_IMAGE_SETTINGS_RETIRED','GLOBAL_IMAGE_CLIENT_UPGRADE_REQUIRED','GLOBAL_IMAGE_POLICY_CONFLICT','GLOBAL_IMAGE_CLEANUP_UNKNOWN','RESTITCH_SCREEN_CANDIDATES_EXHAUSTED','RESTITCH_SCREEN_PREVIOUS_FAILURES','RESTITCH_SCREEN_BYTE_LIMIT','RESTITCH_SCREEN_IO_LIMIT','RESTITCH_SCREEN_ACCOUNTING_UNCERTAIN','RESTITCH_SCREEN_UNAVAILABLE','RESTITCH_SCREEN_FETCH_FAILED','RESTITCH_SCREEN_UNSUPPORTED','STITCH_INTERRUPTED','STITCH_TOOL_FAILED','STITCH_PATH_INVALID','STITCH_PLAN_VIDEO_CODEC','STITCH_PLAN_AUDIO_CODEC','STITCH_PLAN_VARIABLE_FRAME_RATE','STITCH_PLAN_CONTAINER','STITCH_PLAN_UNREADABLE','STITCH_PLAN_NOTHING_TO_REMOVE','STITCH_PLAN_NO_SCREENS','STITCH_OUTPUT_UNWRITABLE','STITCH_VERIFICATION_FAILED','STITCH_IMAGE_UNAVAILABLE','STITCH_JOIN_FAILED','STITCH_AUDIO_MISMATCH','MEDIA_TOOL_UNAVAILABLE','SILENCE_BANK_FAILED','SCREEN_ENCODE_FAILED','SCREEN_SILENCE_FAILED','SCREEN_MUX_FAILED','BODY_PREPARE_FAILED','BODY_REMUX_FAILED','BODY_HEAD_FAILED','BODY_TAIL_FAILED','BODY_AUDIO_MISMATCH','BODY_RECOVERY_FAILED','BODY_RECOVERY_VERIFICATION_FAILED','BODY_TIMING_UNREADABLE','BODY_JOIN_FAILED','PROCESS_RESULT_UNCERTAIN','INVALID_INPUT','INVALID_RESPONSE','SOURCE_CHANGED','PERMISSION_DENIED','NOT_FOUND','SPACE_BLOCKED','LAUNCH_BUSY','LAUNCH_VERSION_CONFLICT','LAUNCH_URL_INVALID','LAUNCH_SUB_INVALID','LAUNCH_BUDGET_INVALID','LAUNCH_RESULT_UNCERTAIN','LEASE_MISMATCH','DRIVE_UNAVAILABLE','DRIVE_FILE_MISSING','AGENT_UPDATE_REQUIRED','AGENT_REQUIRED','NEEDS_REAUTH','RESTITCH_INVALID','RESTITCH_NO_SCREENS','RESTITCH_POOL_EMPTY','RESTITCH_SOURCE_FORBIDDEN','RESTITCH_SOURCES_INVALID','RESTITCH_CLIENT_OUTDATED','PROCESS_FAILED','PROCESS_CANCELED','WRONG_STATE','LAUNCH_INTERNAL_ERROR','SHARE_NOT_ALLOWED','NO_WORK','UNKNOWN','CATALOG_IMAGE_UPGRADE_REQUIRED','CATALOG_IMAGE_IMPORT_DISABLED','IMAGE_QUOTA_EXCEEDED','IMAGE_UPLOAD_CAPACITY_BUSY','IMAGE_MANIFEST_INCOMPLETE','IMAGE_SOURCE_UNAVAILABLE','IMAGE_SOURCE_CHANGED','IMAGE_LOCAL_SOURCE_REQUIRED','IMAGE_UNSUPPORTED_FORMAT','IMAGE_TOO_LARGE','IMAGE_DIMENSIONS_INVALID','IMAGE_ANIMATED_UNSUPPORTED','IMAGE_ORIENTATION_UNSUPPORTED','IMAGE_CONTENT_INVALID','IMAGE_CLASSIFICATION_CONFLICT','IMAGE_TEXT_PAIRING_CONFLICT','IMAGE_PROVIDER_UNAVAILABLE','IMAGE_PROVIDER_RATE_LIMITED','IMAGE_PUBLIC_VERIFICATION_FAILED','IMAGE_WRITE_UNCERTAIN','IMAGE_DICTIONARY_COMMIT_FAILED','IMAGE_PUBLICATION_REVOKED','IMAGE_CLIPBOARD_UNAVAILABLE','IDEMPOTENCY_CONFLICT') else true end
    and case when payload ? 'launch_method' then payload ->> 'launch_method' in ('catalog','other') else true end
    and case when payload ? 'launch_state' then payload ->> 'launch_state' in ('accepted','running','waiting_dependency','partial','failed','interrupted','succeeded','cancel_requested','canceled_with_cleanup_pending','canceled') else true end
    and case when payload ? 'agent_architecture' then payload ->> 'agent_architecture' in ('arm64','x64','unknown') else true end
    and case when payload ? 'package_target' then payload ->> 'package_target' in ('macos-arm64','macos-x64','windows-x64','unknown') else true end
    and case when payload ? 'installer_target' then payload ->> 'installer_target' in ('macos-arm64','macos-x64','windows-x64') else true end
    -- Closed vocabularies: ANALYTICS_PROPERTY_ENUMS ∪ TEAM_ANALYTICS_PROPERTY_ENUMS.
    and case when payload ? 'tool_identifier' then
      payload ->> 'tool_identifier' in (
        'compressor','landing-optimizer','landing-preview','transcription','stitcher','two-factor'
      )
      else true end
    and case when payload ? 'outcome' then
      payload ->> 'outcome' in ('success','failure','cancelled','blocked','skipped','unsupported')
      else true end
    and case when payload ? 'error_stage' then
      payload ->> 'error_stage' in (
        -- compressor
        'input','estimate','encode','output','image_embedding', 'explicit_start_image', 'explicit_end_image',
        -- transcription
        'model','transcribe','translate','save',
        -- landing optimizer
        'upload','optimize','package',
        -- landing preview
        'open','render','refresh',
        -- team
        'transfer','process','download','library',
        -- stitcher
        'picker','drop_resolve','input_probe','settings_read','stitch',
        -- tool_ready
        'initial_read','subscribe',
        -- link (032)
        'probe','token','health','entitlement','snapshot','stream'
      )
      else true end
    and case when payload ? 'mode' then
      payload ->> 'mode' in ('optimal','custom')
      else true end
    and case when payload ? 'rate_control' then
      payload ->> 'rate_control' in ('crf','bitrate')
      else true end
    and case when payload ? 'language' then
      payload ->> 'language' in ('en','uk')
      else true end
    and case when payload ? 'category' then
      payload ->> 'category' in ('video','image','archive','transcript','landing','other')
      else true end
    and case when payload ? 'cue_category' then
      payload ->> 'cue_category' in ('geo','offer','language','category')
      else true end
    and case when payload ? 'action' then
      payload ->> 'action' in ('upload','download','rename','move','trash','share')
      else true end
    and case when payload ? 'file_delivery' then
      payload ->> 'file_delivery' in ('browser_handoff','agent_saved','url_visible')
    else true end
    and case when payload ? 'file_surface' then
      payload ->> 'file_surface' in ('material','catalog_manager')
    else true end
    and case when payload ? 'storage_kind' then
      payload ->> 'storage_kind' in ('my_drive','shared_drive','unknown')
      else true end
    and case when payload ? 'size_bucket' then
      payload ->> 'size_bucket' in ('tiny','small','medium','large','agent')
      else true end
    and case when payload ? 'cache_state' then
      payload ->> 'cache_state' in ('cold','warm','unknown')
      else true end
    and case when payload ? 'stage' then
      payload ->> 'stage' in ('finding','previewing','downloading','processing','uploading','finalizing')
      else true end
    and case when payload ? 'tile_state' then
      payload ->> 'tile_state' in ('ready','candidate','rendering','needs_agent','agent_outdated','error')
      else true end
    and case when payload ? 'reason' then
      payload ->> 'reason' in ('unsupported','corrupt','protected','too_large','render_error')
      else true end
    and case when payload ? 'contribution_category' then
      payload ->> 'contribution_category' in ('local_processing','human_activity')
      else true end
    and case when payload ? 'contribution_action' then
      payload ->> 'contribution_action' in (
        'transcription','translation','landing_optimization','find_selected','task_created',
        'task_completed','batch_completed'
      )
      else true end
    and case when payload ? 'attention_reason' then
      payload ->> 'attention_reason' in ('needs_reauth','root_missing','permission_lost','quota','sync_failed')
      else true end
    and case when payload ? 'link_trigger' then
      payload ->> 'link_trigger' in (
        'boot','visibility','pageshow','online','manual','stream_lost','request_failed',
        'token_changed','retry'
      )
      else true end
    and case when payload ? 'link_origin' then
      payload ->> 'link_origin' in ('hosted','local_copy')
      else true end
    and case when payload ? 'browser_family' then
      payload ->> 'browser_family' in ('safari','chrome','firefox','edge','other')
      else true end
    and case when payload ? 'link_reason' then
      payload ->> 'link_reason' in (
        'not_running','not_installed','blocked_by_browser','pairing_rejected','agent_too_old',
        'web_too_old','account_check_required','account_check_unavailable','update_in_progress',
        'timeout','unknown'
      )
      else true end
    and case when payload ? 'link_stage' then
      payload ->> 'link_stage' in ('probe','token','health','entitlement','snapshot','stream')
      else true end
    and case when payload ? 'link_transport' then
      payload ->> 'link_transport' in ('stream','request','watchdog')
      else true end
    and case when payload ? 'recovery_mode' then
      payload ->> 'recovery_mode' in ('auto','manual','local_copy')
      else true end
    and case when payload ? 'surface' then
      payload ->> 'surface' in (
        'header_badge','home','account','compressor','transcription','stitcher',
        'landing_optimizer','landing_preview','power','team_shell','team_actions',
        'team_process_dialog','team_library_dialog','team_preview','team_landings'
      )
      else true end
    -- 058: navigation smoothness (NAV_* in apps/web/src/analytics/events.ts).
    and case when payload ? 'nav_from_screen' then payload ->> 'nav_from_screen' in ('public_home','public_legal','auth','tools_home','tool','account','admin','team_lobby','team_explorer','team_tasks','team_launches','team_accounts','team_members','team_trash','other') else true end
    and case when payload ? 'nav_to_screen' then payload ->> 'nav_to_screen' in ('public_home','public_legal','auth','tools_home','tool','account','admin','team_lobby','team_explorer','team_tasks','team_launches','team_accounts','team_members','team_trash','other') else true end
    and case when payload ? 'nav_motion' then payload ->> 'nav_motion' in ('page','section') else true end
    and case when payload ? 'nav_mode' then payload ->> 'nav_mode' in ('animated','instant_reduced','instant_lite','instant_hidden','fallback_enter','skipped') else true end
    and case when payload ? 'nav_skip_reason' then payload ->> 'nav_skip_reason' in ('none','theme_active','unsupported') else true end
    and case when payload ? 'nav_final' then payload ->> 'nav_final' in ('settled','superseded','cancelled','chunk_failed') else true end
    and case when payload ? 'nav_history' then payload ->> 'nav_history' in ('push','replace','pop') else true end
    and case when payload ? 'pairing_method' then
      payload ->> 'pairing_method' in ('fragment','handshake','navigation')
      else true end
    -- Booleans are booleans: ANALYTICS_BOOLEAN_KEYS ∪ TEAM_ANALYTICS_BOOLEAN_KEYS.
    and not exists (
      select 1
      from jsonb_each(payload) as property
      where property.key in (
        'retryable','recovered','success','image_embedding', 'explicit_start_image', 'explicit_end_image','has_audio','marketing_consent',
        'assisted','invite_persisted','root_confirmed','sync_queued','workspace_session',
        'discovery_completed','production_completed','had_agent',
        'instance_changed','token_changed','link_stream_open'
      ) and jsonb_typeof(property.value) <> 'boolean'
    )
    -- Numbers are numbers inside the client's closed range:
    -- ANALYTICS_NUMERIC_RANGES ∪ TEAM_ANALYTICS_NUMERIC_RANGES (the wider bound
    -- where the two sanitizers differ, so `duration_ms` keeps the year).
    and not exists (
      select 1
      from jsonb_each(payload) as property
      join (values
        ('video_count', 0, 10000),
        ('file_count', 0, 1000000),
        ('total_input_bytes', 0, 9007199254740991),
        ('total_output_bytes', 0, 9007199254740991),
        ('saving_percent', -10000, 100),
        ('processing_duration_ms', 0, 31536000000),
        ('duration_ms', 0, 31536000000),
        ('queue_wait_ms', 0, 31536000000),
        ('attempt_number', 1, 10000),
        ('width', 0, 131072),
        ('height', 0, 131072),
        ('crf', 0, 63),
        ('limit_percent', 20, 100),
        ('output_fps', 1, 1000),
        ('target_resolution', 16, 32768),
        ('window_index', 1, 4),
        ('item_count', 0, 100000),
        ('ready_count', 0, 100000),
        ('selection_count', 0, 100000),
        ('folder_count', 0, 100000),
        ('unavailable_count', 0, 100000),
        ('rejected_count', 0, 100000),
        ('evicted_count', 0, 100000),
        ('expired_count', 0, 100000),
        ('report_window_ms', 0, 86400000),
        ('prepare_ms', 0, 60000),
        ('skeleton_ms', 0, 60000),
        ('layout_shift_milli', 0, 100000),
        ('long_frame_count', 0, 1000),
        ('creative_count', 1, 400),
        ('product_count', 1, 10000),
        ('variation_count', 0, 400),
        ('creative_ordinal', 0, 399),
        ('failed_ordinal', 0, 399)
      ) as bound(key, low, high) on bound.key = property.key
      where jsonb_typeof(property.value) <> 'number'
         or (property.value #>> '{}')::numeric not between bound.low and bound.high
    )
    and case when payload ? 'native_startup_id' then payload ->> 'native_startup_id' ~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' else true end
    -- Opaque identifiers.
    and not exists (
      select 1
      from jsonb_each_text(payload) as property
      where property.key in ('native_startup_id','flow_id','parent_flow_id','run_id','study_run_id','attempt_id','workflow_id','revision_id')
        and property.value !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$'
    )
    -- The delivery report's two lists: at most ten event names, comma-joined.
    and not exists (
      select 1
      from jsonb_each_text(payload) as property
      where property.key in ('rejected_events','evicted_events')
        and property.value !~ '^[a-z][a-z0-9_]{1,63}(,[a-z][a-z0-9_]{1,63}){0,9}$'
    );
$$;
do $guard$
begin
  if pg_catalog.replace(pg_catalog.current_setting('soty.analytics_guard_before'),
       $a$('product_count', 1, 400),$a$, $b$('product_count', 1, 10000),$b$)
     <> pg_catalog.pg_get_functiondef('public.analytics_properties_are_safe_v2(jsonb)'::regprocedure) then
    raise exception 'ANALYTICS_GUARD_CHANGED';
  end if;
end $guard$;


-- A quick batch is up to a hundred catalogs made at once: 40 000 products at most until now.
-- With catalogs of 2 500 it would be 250 000, each written to the checkpoint sixteen times; the
-- batch as a whole is held to 50 000 products, about what one could already hold.
-- The form says so before it sends, the Edge Function refuses, and so does the admission.
select private.patch_function_0276s(
  'public.service_admit_quick_catalogs(uuid,uuid,uuid,jsonb)'::regprocedure,
  $f$  if jsonb_array_length(p_requests) not between 1 and 100 or exists ($f$,
  $r$  if jsonb_array_length(p_requests) not between 1 and 100
     or (select coalesce(sum(case when jsonb_typeof(request->'productCount') = 'number'
                                  then (request->>'productCount')::numeric else 0 end), 0)
         from jsonb_array_elements(p_requests) as request) > 50000
     or exists ($r$);

-- 3. Pictures for a catalog longer than one draw -------------------------------------------------

-- A space's own pictures already go round the pool as often as the count asks: only the bound moves.
select private.patch_function_0276s(
  'public.service_draw_product_catalog_images_v2(uuid,integer,uuid,text)'::regprocedure,
  $f$p_count not between 1 and 400 or p_scope not in ('create','growth','refresh')$f$,
  $r$p_count not between 1 and 2500 or p_scope not in ('create','growth','refresh')$r$);

-- The shared pool gives one attempt at most 400 pictures, once. `p_images` are those pictures in
-- the order drawn; the answer is `p_count` pictures: the drawn ones for the first rows, then the
-- same ones again. A later row that named its garment and colour (`p_pairs`) takes, in turn, a
-- drawn picture of that garment and colour; a row that named none, or whose pair was not drawn,
-- takes the next picture in order. The Edge Function does the same in `spreadCatalogImages`.
create function private.catalog_spread_images(p_images jsonb, p_count integer, p_pairs jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  with drawn as materialized (
    select d.value as image, (d.ordinality - 1)::integer as k,
           case when d.value -> 'classification' ->> 'mode' = 'matched'
                then d.value -> 'classification' ->> 'garment' end as garment,
           case when d.value -> 'classification' ->> 'mode' = 'matched'
                then pg_catalog.replace(d.value -> 'classification' ->> 'color', '-', ' ') end as color
    from pg_catalog.jsonb_array_elements(p_images) with ordinality as d
  ), total as (
    select pg_catalog.count(*)::integer as c from drawn
  ), slots as materialized (
    select s.i,
           case when pg_catalog.jsonb_typeof(p_pairs) = 'array' then p_pairs -> s.i ->> 'garment' end as garment,
           case when pg_catalog.jsonb_typeof(p_pairs) = 'array'
                then pg_catalog.replace(p_pairs -> s.i ->> 'color', '-', ' ') end as color
    from pg_catalog.generate_series(0, p_count - 1) as s(i)
  ), fitting as (
    select s.i, d.image,
           (pg_catalog.row_number() over (partition by s.i order by d.k) - 1)::integer as m,
           pg_catalog.count(*) over (partition by s.i)::integer as c
    from slots s
    join drawn d on d.garment = s.garment and d.color = s.color
    where s.i >= (select c from total)
  )
  select pg_catalog.jsonb_agg(coalesce(f.image, d.image) order by s.i)
  from slots s
  cross join total t
  join drawn d on d.k = s.i % t.c
  left join fitting f on f.i = s.i and f.m = s.i % f.c
$$;
revoke all on function private.catalog_spread_images(jsonb, integer, jsonb) from public, anon, authenticated;

select private.patch_function_0276s(
  'public.service_draw_product_catalog_images_v3(uuid,integer,uuid,text,uuid,jsonb)'::regprocedure,
  $f$ response:=public.service_catalog_global_allocate(actor,p_team,catalog,p_attempt,p_count,epoch,p_scope,p_pairs);
 return response->'images';$f$,
  $r$ if p_count is null or p_count not between 1 and 2500 then raise exception 'INVALID_INPUT'; end if;
 if p_count<=400 then
  response:=public.service_catalog_global_allocate(actor,p_team,catalog,p_attempt,p_count,epoch,p_scope,p_pairs);
  return response->'images';
 end if;
 -- 20261227600000: one draw is 400 pictures; a longer catalog shows them again.
 response:=public.service_catalog_global_allocate(actor,p_team,catalog,p_attempt,400,epoch,p_scope,
  case when jsonb_typeof(p_pairs)='array' and jsonb_array_length(p_pairs)>400
   then (select jsonb_agg(x.value order by x.ordinality) from jsonb_array_elements(p_pairs) with ordinality x where x.ordinality<=400)
   else p_pairs end);
 return private.catalog_spread_images(response->'images',p_count,p_pairs);$r$);

-- 4. Checking the pictures of a catalog longer than one draw --------------------------------------
-- When an update is finished, the pictures of all its rows are checked in one call, and the two
-- checkers below it take 400 pictures. A catalog longer than one draw repeats its pictures, so
-- the call now checks each different picture once, 400 at a time. Written out whole (a short
-- body), after refusing any body it was not written against.
do $guard$
begin
  if (select pg_catalog.md5(prosrc) from pg_catalog.pg_proc
      where oid = 'public.service_catalog_image_validate_rows_v2(uuid,jsonb)'::regprocedure)
     <> '2173fa3e43cbfd4fb2fbba6367441eb7' then
    raise exception 'IMAGE_VALIDATE_ROWS_BODY_CHANGED';
  end if;
end $guard$;
create or replace function public.service_catalog_image_validate_rows_v2(p_team uuid, p_images jsonb)
returns void
language plpgsql
security definer
set search_path to ''
as $function$
declare
  pool_rows jsonb;
  own_rows jsonb;
  batch jsonb;
begin
  if p_team is null or jsonb_typeof(p_images) is distinct from 'array' then
    raise exception 'INVALID_RESPONSE';
  end if;
  select coalesce(jsonb_agg(value) filter (where value->>'kind' = 'global'), '[]'::jsonb),
         coalesce(jsonb_agg(value) filter (where value->>'kind' is distinct from 'global'), '[]'::jsonb)
    into pool_rows, own_rows
    from (select distinct value from jsonb_array_elements(p_images)) as image_row;
  for batch in
    select jsonb_agg(numbered.value order by numbered.n)
      from (select value, row_number() over (order by value) as n
              from jsonb_array_elements(pool_rows)) as numbered
      group by (numbered.n - 1) / 400 order by (numbered.n - 1) / 400
  loop
    perform public.service_catalog_global_validate_rows(p_team, batch);
  end loop;
  for batch in
    select jsonb_agg(numbered.value order by numbered.n)
      from (select value, row_number() over (order by value) as n
              from jsonb_array_elements(own_rows)) as numbered
      group by (numbered.n - 1) / 400 order by (numbered.n - 1) / 400
  loop
    perform private.catalog_image_validate_rows_r2(p_team, batch);
  end loop;
end $function$;

drop function private.patch_function_0276s(regprocedure, text, text);

commit;
