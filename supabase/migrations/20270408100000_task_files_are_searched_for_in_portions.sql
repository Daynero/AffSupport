-- A file taken off a task goes to the trash when nothing names it. Finding that out read about 250
-- tables in one query, never fitted the API's eight seconds, and so never ended: the files stayed
-- for ever. And it did not see the projects of the Studio, which are kept as text: had it ended, a
-- file in a montage would have gone to the trash. Both are repaired here, together.
--
-- How it works now. A pass reads the tables in portions of about a second, for every file that waits
-- at once, and remembers where it is. A file goes only after a whole pass found nothing that names
-- it. What is written meanwhile is met by the fence on every table (private.guard_task_cleanup_reference):
-- a row that names a waiting file takes it out of the pass, and it waits for the next one.
--
-- Why nothing falls between the two. A writer takes its transaction id before it looks at the queue;
-- the pass takes one after it saw the file there. A writer that did not see the file is therefore
-- older, and the pass starts only when every older transaction is over: it reads what they wrote.
--
-- A table nobody classified, or a new column in one that was, stops the search: the files stay.
-- Reverse steps in ROLLBACK.md.

begin;
set local lock_timeout = '1950ms';

-- 1. The queue and the pass ----------------------------------------------------------------------

alter table private.task_attachment_cleanup
  -- The transaction in which the search first saw the row.
  add column noticed_xid xid8,
  add column search_after timestamptz,
  -- The pass that looks for it, and the one that found nothing.
  add column pass_id bigint,
  add column cleared_pass bigint;
-- Every write of a person asks what went just now.
create index task_cleanup_gone on private.task_attachment_cleanup (updated_at) where state = 'trashed';

create table private.task_cleanup_passes (
  id bigint generated always as identity primary key,
  state text not null default 'running' check (state in ('running', 'finished', 'abandoned')),
  -- Which tables, columns and fences it goes by: private.task_cleanup_coverage().
  coverage text not null,
  schema_name text, table_name text,
  -- The file the table lay in when its reading began: a rewritten table is read from its start.
  filenode oid, next_block bigint not null default 0,
  files integer not null default 0, named integer not null default 0,
  portions integer not null default 0, spent_ms bigint not null default 0,
  started_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz
);
create unique index task_cleanup_one_running_pass on private.task_cleanup_passes ((true)) where state = 'running';
alter table private.task_cleanup_passes enable row level security;
revoke all on private.task_cleanup_passes from public, anon, authenticated, service_role;

-- What has been waiting since before this search could end: a week more before the first pass, so
-- that whoever looks after the service sees the list first.
update private.task_attachment_cleanup
   set search_after = clock_timestamp() + interval '7 days', lease_until = null
 where state = 'waiting';

-- 2. Where a file can be named -------------------------------------------------------------------

-- Tables in which no row keeps a file in use, each as it was when somebody looked. A column more,
-- and the table is unknown again.
create function private.task_cleanup_exempt_tables()
returns table (schema_name text, table_name text, signature text, why text)
language sql immutable set search_path = '' as $$
  values
    ('private', 'task_cleanup_passes', 'state,coverage,schema_name,table_name,filenode', 'the queue itself'),
    ('private', 'agent_silence_launch_stops', 'generation_id,team_id,code', 'spaces, attempts and receipts'),
    ('private', 'agent_silence_quick_stops', 'attempt_id,team_id,code', 'spaces, attempts and receipts'),
    ('private', 'ai_allowance_reservations', 'id,user_id,feature,state', 'money and allowances'),
    ('private', 'ai_budget_months', 'updated_by', 'money and allowances'),
    ('private', 'ai_credit_bonus_uses', 'user_id,op_key', 'money and allowances'),
    ('private', 'ai_credit_bonuses', 'user_id,note,granted_by,source', 'money and allowances'),
    ('private', 'ai_credit_boosts', 'id,user_id,reason', 'money and allowances'),
    ('private', 'ai_credit_grants', 'user_id,updated_by', 'money and allowances'),
    ('private', 'ai_credit_ledger', 'user_id,op_key,kind,feature,price_version', 'money and allowances'),
    ('private', 'ai_feature_allowances', 'feature', 'money and allowances'),
    ('private', 'ai_features', 'id', 'money and allowances'),
    ('private', 'ai_month_holds', 'op_key,subject_id,state', 'money and allowances'),
    ('private', 'ai_settings', 'price_version,updated_by', 'money and allowances'),
    ('private', 'ai_space_pilot', 'team_id,enabled_by', 'money and allowances'),
    ('private', 'ai_usage_events', 'feature,user_id,subject_id,model,outcome,stop_reason,op_key', 'money and allowances'),
    ('private', 'assistant_conversations', 'id,team_id,user_id,title', 'people, help and service settings'),
    ('private', 'billing_credits', 'id,to_invoice,from_invoice,from_payment', 'money and allowances'),
    ('private', 'billing_invoices', 'id,user_id,request_id,team_id,kind,plan_code,basis,source_before,starts,next_before,bonus_request_id,provider,provider_ref,checkout_url,status,attention,tariff_id,referral_code', 'money and allowances'),
    ('private', 'billing_journal', 'invoice_id,provider,event_id,kind,external_id,currency,payload_sha256,outcome,actor_id', 'money and allowances'),
    ('private', 'billing_payments', 'id,invoice_id,provider,external_id,currency', 'money and allowances'),
    ('private', 'billing_providers', 'code,kind', 'money and allowances'),
    ('private', 'billing_scheduled', 'tariff_id,plan_code', 'money and allowances'),
    ('private', 'bulk_trash_dismissals', 'group_id,actor_id', 'spaces, attempts and receipts'),
    ('private', 'catalog_image_journal', 'team_id,job_id,entry_id,publication_id,stage,code,actor_id', 'ids of jobs, pictures and publications'),
    ('private', 'code_names', 'look', 'people, help and service settings'),
    ('private', 'commercial_access_journal', 'id,owner_id,team_id,kind', 'money and allowances'),
    ('private', 'commercial_google_principals', 'actor_id,account_email,permission_id', 'money and allowances'),
    ('private', 'creation_closures', 'intent_id,team_id,origin,reason,code', 'spaces, attempts and receipts'),
    ('private', 'drive_credential_references', 'team_id,actor_id,credential_id', 'keys, leases and devices'),
    ('private', 'drive_oauth_transactions', 'team_id,actor_id,pkce_verifier_secret_id,request_origin,credential_id', 'keys, leases and devices'),
    ('private', 'google_drive_credentials', 'id,connected_by,google_permission_id,google_account_email,vault_secret_id,scope', 'keys, leases and devices'),
    ('private', 'google_sheets_read_budgets', 'credential_id', 'keys, leases and devices'),
    ('private', 'guest_space_settings', 'space_name', 'people, help and service settings'),
    ('private', 'guest_spaces', 'user_id,team_id', 'people, help and service settings'),
    ('private', 'knowledge_video_rewards', 'user_id,youtube_id', 'people, help and service settings'),
    ('private', 'knowledge_video_views', 'user_id,youtube_id', 'people, help and service settings'),
    ('private', 'meta_connect_links', 'team_id,actor', 'keys, leases and devices'),
    ('private', 'meta_connections', 'social,actor,vault_secret_id,meta_user', 'keys, leases and devices'),
    ('private', 'meta_upload_enrollment', 'team_id', 'keys, leases and devices'),
    ('private', 'process_output_identity_fences', 'file_id', 'keys, leases and devices'),
    ('private', 'product_catalog_draws', 'team_id,pool,item_id', 'spaces, attempts and receipts'),
    ('private', 'quick_catalog_attempts', 'id,team_id,actor_id,attempt_key,command_digest', 'spaces, attempts and receipts'),
    ('private', 'recovery_route_wakes', 'route', 'keys, leases and devices'),
    ('private', 'recovery_settled_credentials', 'delegation_id,operation_id,job_id', 'keys, leases and devices'),
    ('private', 'referral_notices', 'id,kind,request_id,state,last_error', 'money and allowances'),
    ('private', 'referral_partners', 'user_id', 'money and allowances'),
    ('private', 'referral_public_codes', 'code,look,user_id', 'money and allowances'),
    ('private', 'referral_shares', 'payment_id,referrer_id', 'money and allowances'),
    ('private', 'removed_labels', 'label_id,team_id,scope,name,color,created_by,carriers,removed_by', 'spaces, attempts and receipts'),
    ('private', 'restitch_control_screen_ranges', 'range_grant_id,control_grant_id', 'keys, leases and devices'),
    ('private', 'restitch_global_videos', 'id,object_key,checksum,state,name,poster', 'keys, leases and devices'),
    ('private', 'restitch_native_controls', 'id,root_operation_id,team_id,actor_id,session_id,enrollment_id,native_instance_id,claim_id,auth_mode,process_alias_id', 'keys, leases and devices'),
    ('private', 'restitch_released_executor_claims', 'root_operation_id,claim_id,native_instance_id,executor_id,operation_state,reason', 'keys, leases and devices'),
    ('private', 'restitch_selection_executor_claims', 'root_operation_id,claim_id,native_instance_id,executor_id,quiescence_id,terminal_outcome', 'keys, leases and devices'),
    ('private', 'restitch_selection_executors', 'root_operation_id,executor_id,state', 'keys, leases and devices'),
    ('private', 'restitch_tail_copies', 'id,video_id,shape_key,kind,sha256,object_key,state,made_by,retire_reason', 'keys, leases and devices'),
    ('private', 'restitch_tail_copy_demand', 'shape_key,actor_id,video_id,team_id', 'keys, leases and devices'),
    ('private', 'restitch_tail_tickets', 'video_id,actor_id,team_id', 'keys, leases and devices'),
    ('private', 'settle_row_failures', 'scope,row_id,last_code', 'people, help and service settings'),
    ('private', 'space_author_usage', 'team_id,user_id,category', 'stored bytes, not the file that shows them'),
    ('private', 'space_clip_auto', 'team_id,folder_id,user_id', 'what a picture shows, by its content'),
    ('private', 'space_clip_auto_looks', 'team_id,folder_id,user_id,content_id,holder', 'what a picture shows, by its content'),
    ('private', 'space_clip_blind', 'team_id,content_id,sprite_id', 'what a picture shows, by its content'),
    ('private', 'space_clip_folders', 'team_id,folder_id,sort_lease', 'what a picture shows, by its content'),
    ('private', 'space_clip_looking', 'team_id,content_id,holder', 'what a picture shows, by its content'),
    ('private', 'space_clip_looks', 'team_id,content_id,shows,action,subject,tags,writing', 'what a picture shows, by its content'),
    ('private', 'space_clip_sorted', 'team_id,folder_id,content_id,theme_id', 'what a picture shows, by its content'),
    ('private', 'space_clip_themes', 'id,team_id,folder_id,name,family,about', 'what a picture shows, by its content'),
    ('private', 'space_create_requests', 'actor_id,idempotency_key,team_id', 'spaces, attempts and receipts'),
    ('private', 'space_folder_audits', 'team_id,after_id', 'the folder on a computer mirrors every file of a space'),
    ('private', 'space_folder_commits', 'team_id', 'the folder on a computer mirrors every file of a space'),
    ('private', 'space_folder_drift', 'team_id,material_id,problem', 'the folder on a computer mirrors every file of a space'),
    ('private', 'space_folder_entries', 'team_id,material_id,parent_id,kind,name,name_key,alias,alias_key,state,content_v,changed_by_installation,freed_parent_id,freed_key', 'the folder on a computer mirrors every file of a space'),
    ('private', 'space_folder_flags', 'team_id', 'the folder on a computer mirrors every file of a space'),
    ('private', 'space_folder_mounts', 'id,team_id,user_id,installation,host_hash,device,token_hash,old_token_hash,state,reason', 'the folder on a computer mirrors every file of a space'),
    ('private', 'space_folder_ops', 'team_id,device,op,request_hash,material_id,conflict_id,refused_ids,refused_codes,refused_causes', 'the folder on a computer mirrors every file of a space'),
    ('private', 'space_folder_streams', 'team_id,epoch,channel', 'the folder on a computer mirrors every file of a space'),
    ('private', 'space_folder_trashed', 'team_id,device,gesture,material_id,user_id,op,event_id', 'the folder on a computer mirrors every file of a space'),
    ('private', 'space_folder_uploads', 'id,team_id,device,op,request_hash,parent_id,name,content_v,item_id,base_v,material_id,conflict_id,replaced_v', 'the folder on a computer mirrors every file of a space'),
    ('private', 'space_openings', 'team_id', 'spaces, attempts and receipts'),
    ('private', 'space_pool_asks', 'id,team_id,buyer_id,kind,asked_by,state,closed_by', 'spaces, attempts and receipts'),
    ('private', 'space_pool_helpers', 'team_id,user_id,buyer_id', 'spaces, attempts and receipts'),
    ('private', 'space_pool_log', 'team_id,actor_id,action,person_id', 'spaces, attempts and receipts'),
    ('private', 'space_pool_places', 'team_id,buyer_id', 'spaces, attempts and receipts'),
    ('private', 'space_pool_shares', 'team_id,buyer_id', 'spaces, attempts and receipts'),
    ('private', 'space_pools', 'team_id,manager_id,owner_id', 'spaces, attempts and receipts'),
    ('private', 'space_removals', 'team_ref,owner_ref,tariff_ref,last_refusal', 'spaces, attempts and receipts'),
    ('private', 'space_share_files', 'object_id,team_id,state,verdict,claim_id,upload_id,error_code', 'stored bytes, not the file that shows them'),
    ('private', 'space_share_unranked', 'team_id', 'stored bytes, not the file that shows them'),
    ('private', 'space_sprite_rebuilds', 'object_id,team_id,reason,state,claim_id,lease_hash,claimed_by,error_code', 'stored bytes, not the file that shows them'),
    ('private', 'space_storage_journal', 'operation_id,stage,outcome,code,team_id,ingress,client', 'stored bytes, not the file that shows them'),
    ('private', 'space_storage_removed_spaces', 'team_ref,last_error', 'stored bytes, not the file that shows them'),
    ('private', 'storage_r2_pilot_events', 'actor_id,user_id,action', 'people, help and service settings'),
    ('private', 'support_conversations', 'id,user_name,lang,mode,taken_by,needs_human,claim', 'people, help and service settings'),
    ('private', 'support_counters', 'name', 'people, help and service settings'),
    ('private', 'support_messages', 'conversation_id,author,kind,body,file_id,sensitive', 'people, help and service settings'),
    ('private', 'support_outbox', 'conversation_id,target,kind,body,buttons,state,error', 'people, help and service settings'),
    ('private', 'support_usage', 'conversation_id,model,outcome', 'people, help and service settings'),
    ('private', 'task_attachment_cleanup', 'id,team_id,task_id,material_id>,actor_id,state,reason,operation_id', 'the queue itself'),
    ('private', 'task_owned_uploads', 'material_id>,team_id,task_id,actor_id,upload_operation_id,parent_folder_id,drive_file_id,space_upload_id', 'the queue itself'),
    ('private', 'task_upload_intents', 'team_id,actor_id,task_id,request_key', 'spaces, attempts and receipts'),
    ('private', 'team_bulk_trash_groups', 'id,team_id,actor_id,source_ids', 'what a person put in the trash'),
    ('private', 'team_bulk_trash_items', 'group_id,material_id>,idempotency_key,error_code', 'what a person put in the trash'),
    ('private', 'team_recovery_claim_receipts', 'delegation_id,request_id,state,response_secret_id,operation_id', 'keys, leases and devices'),
    ('private', 'team_recovery_credentials', 'delegation_id,audience,operation_id,job_id', 'keys, leases and devices'),
    ('private', 'team_recovery_delegations', 'id,team_id,actor_id,installation_id,rotation_id,rotation_secret_id,agent_block_reason,agent_block_code', 'keys, leases and devices'),
    ('private', 'team_recovery_enrollments', 'id,team_id,actor_id,installation_id,delegation_id,response_secret_id', 'keys, leases and devices'),
    ('private', 'team_recovery_rate_buckets', 'installation_id,kind', 'keys, leases and devices'),
    ('private', 'team_recovery_retirement_attempts', 'actor_id,attempt_id,installation_id', 'keys, leases and devices'),
    ('private', 'team_recovery_retirement_rates', 'actor_id', 'keys, leases and devices'),
    ('private', 'two_factor_entries', 'id,owner,name,vault_secret_id', 'people, help and service settings'),
    ('private', 'vady_classes', 'class,area,title_uk,check_fn,heal_fn', 'people, help and service settings'),
    ('private', 'vady_digests', 'kind,outcome', 'people, help and service settings'),
    ('private', 'vady_settings', 'connect_code_hash,agent_token_sha256', 'people, help and service settings'),
    ('private', 'vady_waiting', 'class,key', 'people, help and service settings'),
    ('private', 'workspace_pauses', 'id,team_id,state', 'spaces, attempts and receipts'),
    ('private', 'workspace_recoveries', 'id,pause_id,team_id,state', 'spaces, attempts and receipts'),
    ('private', 'workspace_recovery_items', 'id,recovery_id,pause_item_id,team_id,state,stage,reason_code,operation_id,attempt_id', 'spaces, attempts and receipts'),
    ('private', 'write_once_receipts', 'team_id,actor_id,request_id,request_digest,result_id', 'spaces, attempts and receipts'),
    ('public', 'acquisition_sources', 'user_id,kind,value', 'people, help and service settings'),
    ('public', 'admin_users', 'user_id', 'people, help and service settings'),
    ('public', 'analytics_daily_events', 'event_name', 'people, help and service settings'),
    ('public', 'analytics_daily_tool_outcomes', 'tool,local_app_version,platform', 'people, help and service settings'),
    ('public', 'app_update_settings', 'remind_below,updated_by', 'people, help and service settings'),
    ('public', 'geo_options', 'code', 'people, help and service settings'),
    ('public', 'knowledge_guide_progress', 'user_id,place', 'people, help and service settings'),
    ('public', 'knowledge_places', 'place', 'people, help and service settings'),
    ('public', 'knowledge_video_progress', 'user_id', 'people, help and service settings'),
    ('public', 'knowledge_videos', 'place,youtube_id,updated_by,title_uk,title_en', 'people, help and service settings'),
    ('public', 'language_options', 'code', 'people, help and service settings'),
    ('public', 'profiles', 'id,email,display_name,avatar_url,language,plan,account_status,transcript_delete_pref', 'people, help and service settings'),
    ('public', 'promo_attempts', 'user_id,reason', 'money and allowances'),
    ('public', 'promo_codes', 'id,code,plan_code,then_plan_code,owner_label,referrer_id,created_by', 'money and allowances'),
    ('public', 'promo_redemptions', 'id,code_id,user_id,plan_code,outcome,tariff_id', 'money and allowances'),
    ('public', 'referral_accruals', 'id,payment_id,referrer_id,referred_id', 'money and allowances'),
    ('public', 'referral_attributions', 'referred_id,referrer_id,code,source', 'money and allowances'),
    ('public', 'referral_codes', 'user_id,code', 'money and allowances'),
    ('public', 'referral_requests', 'id,user_id,kind,wallet,network,purpose,user_note,status,decided_by,admin_note,tx_hash', 'money and allowances'),
    ('public', 'release_testers', 'user_id,added_by', 'people, help and service settings'),
    ('public', 'role_permissions', 'role,permission', 'people, help and service settings'),
    ('public', 'space_derivative_jobs', 'object_id,team_id,reason,state,claimed_by_device,error_code,claim_id,lease_hash,claimed_by', 'stored bytes, not the file that shows them'),
    ('public', 'space_object_purges', 'object_id,team_id,r2_key,reason,state,last_error_code', 'stored bytes, not the file that shows them'),
    ('public', 'space_object_refs', 'object_id,owner_kind,owner_id,team_id,category', 'stored bytes, not the file that shows them'),
    ('public', 'space_objects', 'id,team_id,kind,content_id,sha256,content_type,r2_key,derivative_of,variant,codec,state,usage_category,md5,charged_to', 'stored bytes, not the file that shows them'),
    ('public', 'space_storage_reconciliations', 'id,team_id,state,last_key,last_error', 'stored bytes, not the file that shows them'),
    ('public', 'space_storage_reservations', 'id,team_id,operation_id,purpose,state,created_by,charged_to', 'stored bytes, not the file that shows them'),
    ('public', 'space_storage_usage', 'team_id,category', 'stored bytes, not the file that shows them'),
    ('public', 'space_tariff_notices', 'id,tariff_id,kind,state,last_error,requested_by', 'money and allowances'),
    ('public', 'space_tariffs', 'id,owner_email,owner_id,team_id,plan_code,source,external_ref,note,granted_by', 'money and allowances'),
    ('public', 'space_upload_derivatives', 'upload_id,variant,content_type,staging_key,state,md5,reject_reason', 'stored bytes, not the file that shows them'),
    ('public', 'storage_r2_pilots', 'user_id,added_by', 'people, help and service settings'),
    ('public', 'support_goals', 'id,slug,currency,title_en,title_uk,description_en,description_uk,status', 'people, help and service settings'),
    ('public', 'tariff_payments', 'id,tariff_id,payer_id,note,created_by,billing_payment_id', 'money and allowances'),
    ('public', 'tariff_plans', 'code,name_uk,name_en,summary_uk,summary_en,billing_period,features', 'money and allowances'),
    ('public', 'tariff_settings', 'admin_telegram,admin_email,updated_by', 'money and allowances'),
    ('public', 'team_audit_events', 'id,team_id,actor_id,actor_label_snapshot,action,target,result,error_code', 'a history of what happened'),
    ('public', 'team_catalog_events', 'team_id,material_id,event_kind,parent_folder_id', 'a history of what happened'),
    ('public', 'user_catalog_publication_time', 'user_id,time_of_day', 'people, help and service settings'),
    ('public', 'windows_app_waitlist', 'user_id,email', 'people, help and service settings')
$$;

-- Every other table with a column that can hold an id, in one reading of the catalog. `signature` is
-- those columns (numbers, times and bytes cannot hold one), and `>` marks a key to a file.
create function private.task_cleanup_inventory()
returns table (id oid, schema_name text, table_name text, signature text, fenced boolean)
language sql stable set search_path = '' as $$
  with keys as materialized (
    select distinct f.conrelid, k.attnum
      from pg_catalog.pg_constraint f cross join lateral unnest(f.conkey) k(attnum)
     where f.contype = 'f' and f.confrelid = 'public.team_materials'::regclass
  ), tables as materialized (
    select c.oid as id, n.nspname::text as schema_name, c.relname::text as table_name,
           string_agg(a.attname || case when k.attnum is not null and a.attname <> 'team_id' then '>' else '' end, ',' order by a.attnum) as signature
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      join pg_catalog.pg_attribute a on a.attrelid = c.oid
      left join keys k on k.conrelid = c.oid and k.attnum = a.attnum
     where n.nspname in ('public', 'private') and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped
       and a.atttypid <> all(array['bool', 'int2', 'int4', 'int8', 'numeric', 'float4', 'float8', 'date', 'time',
         'timetz', 'timestamp', 'timestamptz', 'interval', 'bytea', 'xid8', 'bit']::regtype[]::oid[])
     group by c.oid, n.nspname, c.relname
  )
  select t.id, t.schema_name, t.table_name, t.signature, exists (
      select 1 from pg_catalog.pg_trigger g
       where g.tgrelid = t.id and g.tgname = 'task_cleanup_reference_fence' and g.tgenabled in ('O', 'A')
         and g.tgfoid = 'private.guard_task_cleanup_reference()'::regprocedure
         -- Before every row that is written or changed, whatever column changed, without a condition.
         and g.tgtype = 23 and g.tgqual is null and g.tgattr::text = '')
    from tables t
   where not exists (select 1 from private.task_cleanup_exempt_tables() e
     where e.schema_name = t.schema_name and e.table_name = t.table_name and e.signature = t.signature)
$$;

create or replace function private.task_cleanup_reference_tables() returns table (schema_name text, table_name text)
language sql stable set search_path = '' as $$
  select i.schema_name, i.table_name from private.task_cleanup_inventory() i
$$;

-- The tables that stop the search: they can name a file, and no fence watches them. A new table is
-- either fenced (trigger task_cleanup_reference_fence) or added above with the reason. A definer,
-- because the view below calls it for whoever reads the view.
create function private.task_cleanup_uncovered_tables() returns setof text
language sql stable security definer set search_path = '' as $$
  select i.schema_name || '.' || i.table_name from private.task_cleanup_inventory() i where not i.fenced order by 1
$$;

create or replace function private.task_cleanup_coverage_verified() returns boolean
language sql stable set search_path = '' as $$
  select not exists (select 1 from private.task_cleanup_inventory() i where not i.fenced)
$$;

-- What a pass went by; null while a table is not covered.
create function private.task_cleanup_coverage() returns text
language sql stable set search_path = '' as $$
  select case when bool_and(i.fenced) then md5(string_agg(i.schema_name || '.' || i.table_name || ':' || i.id::text || ':' || i.signature,
      ';' order by i.schema_name collate "C", i.table_name collate "C")) end
    from private.task_cleanup_inventory() i
$$;

-- 3. The fence -----------------------------------------------------------------------------------

-- A file the search sent to the trash of an R2 space, and a project of the Studio names it after all:
-- an old copy from a browser that was offline, or a save that waited for the claim. It comes back.
-- Never waits long: what stands in its way is soon over, and in a few minutes it is tried again
-- (private.run_task_cleanup_search).
create function private.task_cleanup_return_file(p_id uuid) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '150ms' as $$
declare q private.task_attachment_cleanup%rowtype;
begin
  select * into q from private.task_attachment_cleanup where id = p_id;
  -- The space first, as everybody who moves its files does: they and this go one after another.
  perform 1 from public.teams where id = q.team_id for no key update;
  perform 1 from public.team_materials where id = q.material_id for update;
  select * into q from private.task_attachment_cleanup where id = p_id and state = 'trashed' for update;
  if not found then return; end if;
  -- It has its room back over the limit too, as when «Back as it was» brings one: a montage names it.
  perform pg_catalog.set_config('soty.reinsert_exchange', q.material_id::text, true);
  update public.team_materials m
     set lifecycle = 'active', trashed_at = null, folder_trash_root = null, missing_at = null, placement_state = 'ready',
         -- Its folder may be gone by now: then it comes back in the root, as from the trash screen.
         parent_folder_id = case when exists (select 1 from public.team_materials f
             where f.team_id = m.team_id and f.id::text = m.parent_folder_id and f.lifecycle = 'active')
           then m.parent_folder_id
           else (select t.storage_root_material_id::text from public.teams t where t.id = m.team_id) end
   -- Trashed by a person since: that is their wish.
   where m.id = q.material_id and m.connection_id is null and m.lifecycle = 'trashed' and m.trashed_at <= q.updated_at;
  if not found then
    perform pg_catalog.set_config('soty.reinsert_exchange', '', true);
    update private.task_attachment_cleanup set reason = null where id = p_id and reason is not null;
    perform private.clear_settle_row_failure('task_cleanup_return', q.material_id);
    return;
  end if;
  perform pg_catalog.set_config('soty.reinsert_exchange', '', true);
  update private.task_attachment_cleanup set state = 'retained', reason = 'cleanup_referenced', updated_at = clock_timestamp()
   where id = p_id;
  insert into public.team_catalog_events (team_id, material_id, event_kind) values (q.team_id, q.material_id, 'upserted');
  perform private.space_content_changed(q.team_id, null, true);
  perform private.clear_settle_row_failure('task_cleanup_return', q.material_id);
exception when others then
  -- The montage is saved whatever happens to the file; the file has its days in the trash, and the
  -- next minutes try again.
  begin
    update private.task_attachment_cleanup set reason = 'cleanup_pending' where id = p_id and state = 'trashed';
  exception when others then null; -- Held by another who is bringing it back, and who marks it.
  end;
  begin
    perform private.note_settle_row_failure('task_cleanup_return', q.material_id, sqlstate, sqlerrm);
  exception when others then null;
  end;
end;
$$;

create or replace function private.guard_task_cleanup_reference() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  -- A person's montage is never refused for the sake of tidying up.
  is_project constant boolean := tg_table_schema = 'private' and tg_table_name = 'studio_projects';
  candidate record; item private.task_attachment_cleanup%rowtype; written jsonb; payload text; back uuid; held uuid[];
  -- Who began before a file went may have seen it where it was, and name it now. The hour of its going is
  -- written before that is committed: a call of the worker lives no longer than this.
  just_gone constant timestamptz := pg_catalog.now() - interval '10 seconds';
begin
  -- Before the queue is looked at, and in a statement of its own: see the head of this file.
  perform pg_catalog.pg_current_xact_id();
  if not is_project and not exists (select 1 from private.task_attachment_cleanup where state in ('waiting', 'claimed'))
    and not exists (select 1 from private.task_attachment_cleanup where state = 'trashed' and updated_at >= just_gone) then
    return new;
  end if;
  if is_project then
    payload := concat_ws(' ', new.id, new.summary, new.data);
  else
    written := to_jsonb(new) - 'team_id' - 'actor_id';
    if tg_table_name = 'team_materials' then written := written - 'id' - 'drive_file_id'; end if;
    payload := written::text;
  end if;
  if is_project then
    -- Named once: a file let go of after this look is noticed by a transaction younger than this one, so
    -- no pass takes it before this one is over, and there is nothing to hold it for.
    held := array(select c.material_id from private.task_attachment_cleanup c
      join private.task_owned_uploads u on u.material_id = c.material_id
      join public.team_materials m on m.id = c.material_id
      where (c.state in ('waiting', 'claimed') or (c.state = 'trashed' and m.lifecycle = 'trashed' and m.connection_id is null))
        and (position(c.material_id::text in payload) > 0 or position(u.drive_file_id in payload) > 0));
    if cardinality(held) = 0 then return new; end if;
    -- `insert ... on conflict do update` comes here twice, and the second look may find one more file
    -- while the first ones are held: montages that name such files go one after another. Then all the
    -- files, in one order. Not the space: who makes a catalog takes the file first and the space after it.
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('private.guard_task_cleanup_reference', 0));
    perform 1 from public.team_materials m where m.id = any(held) order by m.id for update;
  end if;
  -- All matches in one order. The file first, then its row in the queue, as the claim takes them;
  -- both are held to the end of this transaction, so no pass begins or ends over this row.
  for candidate in
    select c.id, c.material_id, c.operation_id, u.upload_operation_id
      from private.task_attachment_cleanup c join private.task_owned_uploads u on u.material_id = c.material_id
     where (c.state in ('waiting', 'claimed') or (c.state = 'trashed' and not is_project and c.updated_at >= just_gone
         -- Taken out of the trash since: it is there to be named.
         and exists (select 1 from public.team_materials m where m.id = c.material_id and m.lifecycle = 'trashed')))
       and case when is_project then c.material_id = any(held)
         else position(c.material_id::text in payload) > 0 or position(u.drive_file_id in payload) > 0 end
     order by c.material_id
  loop
    perform 1 from public.team_materials where id = candidate.material_id for update;
    if tg_table_name = 'team_operations' and candidate.operation_id::text = written->>'id'
      and written->>'source_material_id' = candidate.material_id::text
      and written->>'destination_folder_id' is null and written->>'result_material_id' is null then continue; end if;
    if tg_table_name = 'team_transfer_grants' then
      if (written->>'revoked_at') is not null or (written->>'expires_at')::timestamptz <= clock_timestamp()
        or (written->>'purpose' = 'finalize' and written->>'operation_id' = candidate.upload_operation_id::text) then continue; end if;
    end if;
    select * into item from private.task_attachment_cleanup where id = candidate.id for update;
    -- 'trashed': it went while this row waited for the file.
    if (item.state = 'claimed' or (item.state = 'trashed'
        -- A person takes it out of Google's trash.
        and not (tg_table_name = 'team_operations' and written->>'kind' = 'restore')
        and not (tg_table_name = 'team_material_group_intents' and written->>'action' = 'restore'))) and not is_project then
      raise exception 'WRONG_STATE' using errcode = '55000';
    end if;
    if item.state in ('waiting', 'claimed') and (item.pass_id is not null or item.cleared_pass is not null) then
      update private.task_attachment_cleanup set pass_id = null, cleared_pass = null where id = item.id;
    end if;
  end loop;
  if is_project then
    for back in
      select c.id from private.task_attachment_cleanup c join public.team_materials m on m.id = c.material_id
       where c.state = 'trashed' and m.lifecycle = 'trashed' and m.connection_id is null
         and c.material_id = any(held) and c.team_id = new.team_id
       order by c.material_id
    loop
      perform private.task_cleanup_return_file(back);
    end loop;
  end if;
  return new;
end;
$$;

-- Projects, chats and jobs that name files and were not watched.
do $fences$
declare t text;
begin
  foreach t in array array['private.studio_projects', 'private.assistant_messages', 'private.assistant_url_slots',
    'private.process_upload_ownership', 'private.workspace_pause_items'] loop
    execute format('create or replace trigger task_cleanup_reference_fence before insert or update on %s
      for each row execute function private.guard_task_cleanup_reference()', t);
  end loop;
end;
$fences$;

-- 4. The search ----------------------------------------------------------------------------------

-- Reads blocks [p_from, p_to) of one table and answers which of the waiting files its rows name.
create function private.task_cleanup_named_in(
  p_schema text, p_table text, p_from bigint, p_to bigint,
  p_ids uuid[], p_materials text[], p_drives text[], p_uploads text[], p_born timestamptz[]
) returns uuid[]
language plpgsql set search_path = '' as $$
declare v_cells text; v_more text := ''; v_but text := 'true'; v_only text := 'true'; v_named uuid[];
begin
  -- Requests and permits: only the living ones count, and private.task_cleanup_named_now asks for them.
  if p_table in ('team_operations', 'team_transfer_grants') then return '{}'; end if;
  select string_agg(format('x.%I', a.attname), ',' order by a.attnum) into v_cells
    from pg_catalog.pg_attribute a
   where a.attrelid = format('%I.%I', p_schema, p_table)::regclass and a.attnum > 0 and not a.attisdropped
     and a.attname not in ('team_id', 'actor_id')
     and a.atttypid <> all(array['bool', 'int2', 'int4', 'int8', 'numeric', 'float4', 'float8', 'date', 'time',
       'timetz', 'timestamp', 'timestamptz', 'interval', 'bytea', 'xid8', 'bit']::regtype[]::oid[]);
  if v_cells is null then return '{}'; end if;
  case p_table
    when 'team_materials' then -- the file itself
      v_more := ', x.id::text as own'; v_but := 'x.own <> f.material';
    when 'team_operation_intents', 'process_upload_ownership' then -- the upload that brought it
      v_more := ', x.operation_id::text as own'; v_but := 'x.own is distinct from f.upload';
    when 'space_uploads' then
      v_more := ', x.result_material_id::text as own, x.parent_material_id::text as parent';
      v_but := '(x.own = f.material and x.parent is distinct from f.material) is not true';
    -- The history of before the file was there, with a week to spare.
    when 'analytics_events' then
      v_more := ', x.created_at as at'; v_but := '(f.born is null or x.at >= f.born)';
      v_only := '($6 is null or x.created_at >= $6)';
    when 'agent_journal_records' then
      v_more := ', x.received_at as at'; v_but := '(f.born is null or x.at >= f.born)';
      v_only := '($6 is null or x.received_at >= $6)';
    else null;
  end case;
  -- `offset 0`: a value is unpacked and written out once, not once for every file.
  execute format($q$
    select coalesce(array_agg(distinct f.id), '{}') from (
      select concat_ws(' ', %s) as cells%s from %I.%I x
       where x.ctid >= '(%s,0)'::pg_catalog.tid and x.ctid < '(%s,0)'::pg_catalog.tid and %s offset 0) x
    join unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::timestamptz[]) f(id, material, drive, upload, born)
      on (position(f.material in x.cells) > 0 or position(f.drive in x.cells) > 0) and %s$q$,
    v_cells, v_more, p_schema, p_table, p_from, p_to, v_only, v_but)
    into v_named using p_ids, p_materials, p_drives, p_uploads, p_born,
      case when array_position(p_born, null) is null then (select min(b) from unnest(p_born) b) end;
  return v_named;
end;
$$;

-- One step, one transaction: `select`ed again until it answers null. Holds the row of the pass and,
-- for a moment, the rows of files it found.
create function private.task_cleanup_search_step(p_until timestamptz) returns text
language plpgsql security definer set search_path = '' as $$
declare
  p private.task_cleanup_passes%rowtype; t record; v_coverage text; v_began timestamptz := clock_timestamp(); v_at timestamptz;
  v_ids uuid[]; v_materials text[]; v_drives text[]; v_uploads text[]; v_born timestamptz[]; v_named uuid[];
  v_file oid; v_blocks bigint; v_first bigint; v_step bigint; v_to bigint; v_ms numeric; n integer; v_schemas text[]; v_tables text[];
begin
  -- One step at a time. Two that begin together see no pass, either of them, and both would open one.
  -- The lock goes after the commit is seen, and takes no transaction id (see below).
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('private.task_cleanup_search_step', 0)) then return null; end if;
  select * into p from private.task_cleanup_passes where state = 'running' for update skip locked;
  if not found then
    if exists (select 1 from private.task_cleanup_passes where state = 'running') then return null; end if;

    -- New files get their mark. Nothing may give this transaction an id before this statement looks
    -- at the queue. A mark from the future is one of a database that was copied into a new server.
    update private.task_attachment_cleanup q set noticed_xid = pg_catalog.pg_current_xact_id()
     where q.id in (select w.id from private.task_attachment_cleanup w
       where w.state = 'waiting' and w.cleared_pass is null
         and (w.noticed_xid is null or w.noticed_xid >= pg_catalog.pg_snapshot_xmax(pg_catalog.pg_current_snapshot()))
       for update skip locked);
    if found then return 'noticed'; end if;

    -- Once a day; an hour after a pass that a change of the tables ended.
    if exists (select 1 from private.task_cleanup_passes w
        where w.started_at > clock_timestamp() - case w.state when 'finished' then interval '24 hours' else interval '1 hour' end)
      or not exists (select 1 from private.task_attachment_cleanup w where w.state = 'waiting' and w.cleared_pass is null
        and w.not_before <= clock_timestamp() and (w.search_after is null or w.search_after <= clock_timestamp()))
    then return null; end if;
    v_coverage := private.task_cleanup_coverage();
    if v_coverage is null then return null; end if;
    insert into private.task_cleanup_passes (coverage) values (v_coverage) returning * into p;
    update private.task_attachment_cleanup q set pass_id = p.id
     where q.id in (select w.id from private.task_attachment_cleanup w
       where w.state = 'waiting' and w.cleared_pass is null and w.not_before <= clock_timestamp()
         and (w.search_after is null or w.search_after <= clock_timestamp())
         -- Every transaction that may have named the file without seeing it here is over.
         and w.noticed_xid <= pg_catalog.pg_snapshot_xmin(pg_catalog.pg_current_snapshot())
       order by w.detached_at limit 50 for update skip locked);
    get diagnostics n = row_count;
    if n = 0 then
      delete from private.task_cleanup_passes where id = p.id;
      return null;
    end if;
    update private.task_cleanup_passes set files = n where id = p.id;
    return 'started';
  end if;

  if p.coverage is distinct from private.task_cleanup_coverage() then
    update private.task_cleanup_passes set state = 'abandoned', finished_at = clock_timestamp(), updated_at = clock_timestamp() where id = p.id;
    return 'abandoned';
  end if;
  -- Once for the step: the list is built from the catalog, and a table added meanwhile changes the coverage.
  select array_agg(r.schema_name), array_agg(r.table_name) into v_schemas, v_tables from private.task_cleanup_reference_tables() r;

  loop
    select array_agg(q.id order by q.id), array_agg(q.material_id::text order by q.id), array_agg(u.drive_file_id order by q.id),
        array_agg(u.upload_operation_id::text order by q.id), array_agg(m.created_at - interval '7 days' order by q.id)
      into v_ids, v_materials, v_drives, v_uploads, v_born
      from private.task_attachment_cleanup q
      left join private.task_owned_uploads u on u.material_id = q.material_id
      left join public.team_materials m on m.id = q.material_id
     where q.pass_id = p.id and q.state = 'waiting';
    if v_ids is null then exit; end if;

    -- Where it stopped, or the table after the last one that was read whole.
    if p.filenode is null then
      select r.* into t from unnest(v_schemas, v_tables) r(schema_name, table_name)
       where p.table_name is null or (r.schema_name collate "C", r.table_name collate "C") > (p.schema_name, p.table_name)
       order by r.schema_name collate "C", r.table_name collate "C" limit 1;
      if not found then exit; end if;
      p.schema_name := t.schema_name; p.table_name := t.table_name; p.next_block := 0; p.filenode := 0;
    end if;
    -- Held to the end of the step: nobody can rewrite the table between this look at it and the reading.
    execute format('lock table %I.%I in access share mode', p.schema_name, p.table_name);
    v_file := pg_catalog.pg_relation_filenode(format('%I.%I', p.schema_name, p.table_name)::regclass);
    if v_file <> p.filenode then p.filenode := v_file; p.next_block := 0; end if;
    v_blocks := pg_catalog.pg_relation_size(format('%I.%I', p.schema_name, p.table_name)::regclass) / current_setting('block_size')::bigint;
    -- About eight megabytes to begin with, long values included.
    v_first := greatest(1, v_blocks * 8388608 / greatest(pg_catalog.pg_table_size(format('%I.%I', p.schema_name, p.table_name)::regclass), 1));
    v_step := v_first;
    while p.next_block < v_blocks loop
      v_to := least(p.next_block + v_step, v_blocks);
      v_at := clock_timestamp();
      v_named := private.task_cleanup_named_in(p.schema_name, p.table_name, p.next_block, v_to, v_ids, v_materials, v_drives, v_uploads, v_born);
      if cardinality(v_named) > 0 then
        update private.task_attachment_cleanup q
           set state = 'retained', reason = 'cleanup_referenced', updated_at = clock_timestamp()
         where q.id in (select w.id from private.task_attachment_cleanup w
           where w.id = any(v_named) and w.pass_id = p.id and w.state = 'waiting' for update skip locked);
        get diagnostics n = row_count;
        p.named := p.named + n;
        -- Somebody holds the row of a file that is named here. If they take back what they wrote, only
        -- this place remembers: it is read again next time.
        if exists (select 1 from private.task_attachment_cleanup w where w.id = any(v_named) and w.pass_id = p.id and w.state = 'waiting') then
          update private.task_cleanup_passes set schema_name = p.schema_name, table_name = p.table_name, filenode = p.filenode,
            next_block = p.next_block, named = p.named, updated_at = clock_timestamp() where id = p.id;
          return 'busy';
        end if;
        -- They are not asked for again in this table.
        select array_agg(f.id order by f.id), array_agg(f.material order by f.id), array_agg(f.drive order by f.id),
            array_agg(f.upload order by f.id), array_agg(f.born order by f.id)
          into v_ids, v_materials, v_drives, v_uploads, v_born
          from unnest(v_ids, v_materials, v_drives, v_uploads, v_born) f(id, material, drive, upload, born)
         where f.id <> all(v_named);
      end if;
      p.next_block := v_to;
      p.portions := p.portions + 1;
      exit when v_ids is null or clock_timestamp() >= p_until;
      v_ms := extract(epoch from clock_timestamp() - v_at) * 1000;
      v_step := case when v_ms < 150 then least(v_step * 2, v_first * 4) when v_ms > 500 then greatest(1, v_step / 2) else v_step end;
    end loop;
    if p.next_block >= v_blocks then p.filenode := null; end if;
    if clock_timestamp() >= p_until then
      update private.task_cleanup_passes set schema_name = p.schema_name, table_name = p.table_name, filenode = p.filenode,
        next_block = p.next_block, named = p.named, portions = p.portions, updated_at = clock_timestamp(),
        spent_ms = p.spent_ms + extract(epoch from clock_timestamp() - v_began) * 1000 where id = p.id;
      return 'read';
    end if;
  end loop;

  -- Every table was read, or nobody is left. A file whose row is held right now waits for the next pass.
  update private.task_attachment_cleanup q set cleared_pass = p.id, updated_at = clock_timestamp()
   where q.id in (select w.id from private.task_attachment_cleanup w where w.pass_id = p.id and w.state = 'waiting' for update skip locked);
  update private.task_cleanup_passes set state = 'finished', finished_at = clock_timestamp(), updated_at = clock_timestamp(),
    schema_name = null, table_name = null, filenode = null, next_block = 0, named = p.named, portions = p.portions,
    spent_ms = p.spent_ms + extract(epoch from clock_timestamp() - v_began) * 1000 where id = p.id;
  -- The last ninety days of passes are enough to see how it goes.
  delete from private.task_cleanup_passes where state <> 'running' and started_at < clock_timestamp() - interval '90 days';
  return 'finished';
end;
$$;

-- A turn: five seconds of a minute at most, a transaction for each second.
-- A procedure that commits can have no settings of its own, so every name in it is spelled out.
create procedure private.run_task_cleanup_search()
language plpgsql as $$
declare
  deadline timestamptz := pg_catalog.clock_timestamp() + interval '5 seconds';
  answer text;
  late uuid;
begin
  -- A montage names them, and something stood in the way of bringing them back.
  for late in select q.id from private.task_attachment_cleanup q where q.state = 'trashed' and q.reason = 'cleanup_pending'
    and not private.settle_row_deferred('task_cleanup_return', q.material_id) order by q.updated_at limit 10 loop
    perform private.task_cleanup_return_file(late);
    commit;
  end loop;
  commit;
  loop
    answer := private.task_cleanup_search_step(least(deadline, pg_catalog.clock_timestamp() + interval '1 second'));
    commit;
    exit when answer is null or answer in ('busy', 'finished', 'abandoned') or pg_catalog.clock_timestamp() >= deadline;
  end loop;
end;
$$;

-- 5. The last look, and the trash ----------------------------------------------------------------

-- Under the lock of the file: what has a key to it, and what is under way. Only by index or in a
-- small table; the pass and the fence have answered for the rest.
create function private.task_cleanup_named_now(p_material uuid) returns boolean
language plpgsql stable set search_path = '' as $$
declare k record; v_named boolean;
begin
  for k in
    select f.conrelid::regclass::text as rel, a.attname
      from pg_catalog.pg_constraint f
      cross join lateral unnest(f.conkey, f.confkey) pair(here, there)
      join pg_catalog.pg_attribute a on a.attrelid = f.conrelid and a.attnum = pair.here
      join pg_catalog.pg_attribute b on b.attrelid = f.confrelid and b.attnum = pair.there and b.attname = 'id'
      join pg_catalog.pg_class c on c.oid = f.conrelid
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      join private.task_cleanup_reference_tables() t on t.schema_name = n.nspname and t.table_name = c.relname
     where f.contype = 'f' and f.confrelid = 'public.team_materials'::regclass
       -- The upload that brought the file, and what the lines below ask.
       and c.relname not in ('team_operation_intents', 'process_upload_ownership', 'space_uploads', 'team_operations', 'team_transfer_grants')
       and (pg_catalog.pg_relation_size(f.conrelid) < 8388608 or exists (select 1 from pg_catalog.pg_index i
         where i.indrelid = f.conrelid and i.indisvalid and i.indpred is null and i.indkey[0] = a.attnum))
  loop
    execute format('select exists (select 1 from %s x where x.%I = $1)', k.rel, k.attname) into v_named using p_material;
    if v_named then return true; end if;
  end loop;
  return exists (select 1 from private.team_transfer_grants g where g.material_id = p_material and g.revoked_at is null and g.expires_at > clock_timestamp()
      and not exists (select 1 from private.task_owned_uploads u where u.material_id = p_material and u.upload_operation_id = g.operation_id and g.purpose = 'finalize'))
    or exists (select 1 from public.team_operations o where o.state in ('pending', 'running')
      and not exists (select 1 from private.task_attachment_cleanup c where c.operation_id = o.id and c.state = 'claimed')
      and (o.source_material_id = p_material or o.destination_folder_id = p_material or o.result_material_id = p_material));
end;
$$;

-- It waits for nobody longer than a moment, less than a deadlock takes to be found: of two who meet,
-- this one gives way, and a file in use goes at another call.
create or replace function public.service_claim_task_cleanup(p_limit integer default 3) returns jsonb
language plpgsql security definer set search_path = '' set lock_timeout = '150ms' as $$
declare
  r private.task_attachment_cleanup%rowtype; u private.task_owned_uploads%rowtype; c public.team_drive_connections%rowtype;
  op uuid; why text; plans jsonb := '[]'; v_coverage text;
begin
  if p_limit not between 1 and 3 then raise exception 'INVALID_INPUT'; end if;
  for r in
    select * from private.task_attachment_cleanup
     where (state = 'claimed' or (state = 'waiting' and cleared_pass is not null))
       and not_before <= clock_timestamp() and (lease_until is null or lease_until <= clock_timestamp())
     -- One that was tried goes behind those that were not: three that cannot go do not stop the rest.
     order by lease_until nulls first, not_before limit p_limit
  loop
    begin
      -- The space, then the file, as everybody who moves its files does.
      perform 1 from public.teams where id = r.team_id for no key update;
      perform 1 from public.team_materials where id = r.material_id for update skip locked;
      if not found then continue; end if;
      select * into r from private.task_attachment_cleanup
       where id = r.id and (state = 'claimed' or (state = 'waiting' and cleared_pass is not null))
         and (lease_until is null or lease_until <= clock_timestamp()) for update skip locked;
      if not found then continue; end if;
      -- A person has put it in the trash meanwhile: that is their doing, and no montage undoes it.
      if r.state = 'waiting' and not exists (select 1 from public.team_materials m where m.id = r.material_id and m.lifecycle = 'active') then
        update private.task_attachment_cleanup set state = 'cancelled', updated_at = clock_timestamp() where id = r.id;
        continue;
      end if;
      select * into u from private.task_owned_uploads where material_id = r.material_id;
      if exists (select 1 from public.team_materials m where m.id = r.material_id and m.connection_id is not null) then
        select connection.* into c from public.team_drive_connections connection
          join public.team_materials m on m.connection_id = connection.id where m.id = r.material_id;
        -- Its Google Drive is not there now: asked again in an hour.
        if c.state is distinct from 'connected' then
          update private.task_attachment_cleanup set lease_until = clock_timestamp() + interval '1 hour' where id = r.id;
          continue;
        end if;
      end if;
      if r.state = 'waiting' then
        -- The tables are not those the pass read: another pass.
        v_coverage := coalesce(v_coverage, private.task_cleanup_coverage());
        if v_coverage is null or not exists (select 1 from private.task_cleanup_passes p where p.id = r.cleared_pass and p.coverage = v_coverage) then
          update private.task_attachment_cleanup set pass_id = null, cleared_pass = null where id = r.id;
          continue;
        end if;
        why := case when u.material_id is null then 'cleanup_unverified'
          when not private.can(r.team_id, 'delete', r.actor_id) then 'cleanup_forbidden'
          when private.task_cleanup_named_now(r.material_id) then 'cleanup_referenced'
          -- Moved out of the folder it was uploaded into: somebody keeps it there (R2; Drive checks it in service_authorize_task_cleanup).
          when exists (select 1 from public.team_materials m where m.id = r.material_id and m.connection_id is null
            and m.parent_folder_id is distinct from u.parent_folder_id) then 'cleanup_referenced'
          else null end;
        if why is not null then
          update private.task_attachment_cleanup set state = 'retained', reason = why, updated_at = clock_timestamp() where id = r.id;
          continue;
        end if;
        insert into public.team_operations (team_id, actor_id, kind, state, stage, source_material_id, idempotency_key, request_nonce)
        values (r.team_id, r.actor_id, 'trash', 'running', 'queued', r.material_id, 'task-cleanup:' || r.id::text, 'task-cleanup:' || r.id::text)
        returning id into op;
        -- The fence has just met this very operation and taken the mark away.
        update private.task_attachment_cleanup set state = 'claimed', operation_id = op, cleared_pass = r.cleared_pass where id = r.id;
      else
        op := r.operation_id;
      end if;
      -- 057 T031: an R2 file has no Drive copy to trash; it goes to the space's trash right here.
      if exists (select 1 from public.team_materials m where m.id = r.material_id and m.connection_id is null) then
        update public.team_materials set lifecycle = 'trashed', trashed_at = clock_timestamp() where id = r.material_id and lifecycle = 'active';
        update public.team_operations set state = 'succeeded', stage = 'completed', progress = 100, error_code = null, retryable = false,
          finished_at = clock_timestamp(), updated_at = clock_timestamp() where id = op;
        update private.task_attachment_cleanup set state = 'trashed', reason = null, lease_until = null, updated_at = clock_timestamp() where id = r.id;
        perform private.clear_settle_row_failure('task_cleanup_claim', r.material_id);
        perform private.space_content_changed(r.team_id, null, true);
        continue;
      end if;
      update private.task_attachment_cleanup set lease_until = clock_timestamp() + interval '60 seconds', attempts = attempts + 1,
        updated_at = clock_timestamp() where id = r.id;
      plans := plans || jsonb_build_array(jsonb_build_object('id', r.id, 'operationId', op, 'fileId', u.drive_file_id,
        'parentId', u.parent_folder_id, 'credentialId', c.credential_id, 'rootId', c.root_folder_id));
    exception when lock_not_available or deadlock_detected then
      continue;
    when others then
      -- One that cannot go does not stop the others.
      begin
        update private.task_attachment_cleanup set lease_until = clock_timestamp() + interval '1 hour' where id = r.id;
        perform private.note_settle_row_failure('task_cleanup_claim', r.material_id, sqlstate, sqlerrm);
      exception when others then null;
      end;
    end;
  end loop;
  return plans;
end;
$$;

-- The last word before Google Drive is asked to trash a file. `cleared_pass` is gone when a montage
-- named it since; a file claimed before this search existed never had one, and stays.
create or replace function public.service_authorize_task_cleanup(p_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.task_attachment_cleanup c
      join private.task_cleanup_passes p on p.id = c.cleared_pass
      join private.task_owned_uploads u on u.material_id = c.material_id
      join public.team_materials m on m.id = c.material_id and m.team_id = c.team_id
     where c.id = p_id and c.state = 'claimed' and p.coverage = private.task_cleanup_coverage()
       and not private.task_cleanup_named_now(c.material_id) and private.can(c.team_id, 'delete', c.actor_id)
       and m.lifecycle = 'active' and m.drive_file_id = u.drive_file_id and m.parent_folder_id = u.parent_folder_id)
$$;

-- private.task_cleanup_has_reference(uuid, text), the search of one file through everything at once:
-- nobody asks it any more. A migration may only add, so a later «-- soty:cleanup» one drops it.

-- 6. When it runs, and what is seen of it --------------------------------------------------------

-- The worker is woken for a file that may go, not for every one that waits.
do $wake$
declare
  body text := pg_catalog.pg_get_functiondef('private.invoke_catalog_updater_worker()'::regprocedure);
  seam constant text := 'exists(select 1 from private.task_attachment_cleanup where state in (''waiting'',''claimed'') and not_before';
begin
  if (length(body) - length(replace(body, seam, ''))) <> length(seam) then
    raise exception 'invoke_catalog_updater_worker() does not ask for task cleanup the way this file knows';
  end if;
  execute replace(body, seam,
    'exists(select 1 from private.task_attachment_cleanup where (state=''claimed'' or (state=''waiting'' and cleared_pass is not null)) and not_before');
end;
$wake$;

-- What an agent reads to say how the search goes. No name, no person.
create view public.analytics_task_cleanup_search with (security_invoker = false) as
select (select count(*) from private.task_attachment_cleanup where state = 'waiting' and cleared_pass is null) as waiting,
       (select count(*) from private.task_attachment_cleanup where state = 'waiting' and cleared_pass is not null) as cleared,
       (select min(detached_at) from private.task_attachment_cleanup where state = 'waiting') as oldest_detached_at,
       (select min(search_after) from private.task_attachment_cleanup where state = 'waiting' and cleared_pass is null) as search_after,
       (select array_agg(u.name) from private.task_cleanup_uncovered_tables() u(name)) as uncovered_tables,
       p.state as pass_state, p.started_at, p.updated_at, p.finished_at, p.files, p.named, p.portions, p.spent_ms,
       p.schema_name || '.' || p.table_name as reading
  from (select 1) one left join lateral (select * from private.task_cleanup_passes order by id desc limit 1) p on true;
revoke all on public.analytics_task_cleanup_search from public, anon, authenticated, service_role;
revoke all on function private.task_cleanup_inventory(), private.task_cleanup_exempt_tables(), private.task_cleanup_reference_tables(),
  private.task_cleanup_uncovered_tables(), private.task_cleanup_coverage_verified(), private.task_cleanup_coverage(),
  private.task_cleanup_return_file(uuid), private.guard_task_cleanup_reference(),
  private.task_cleanup_named_in(text, text, bigint, bigint, uuid[], text[], text[], text[], timestamptz[]),
  private.task_cleanup_search_step(timestamptz), private.task_cleanup_named_now(uuid)
  from public, anon, authenticated, service_role;
revoke all on procedure private.run_task_cleanup_search() from public, anon, authenticated, service_role;

do $grant$
begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'wishly_analytics_ro') then
    grant select on public.analytics_task_cleanup_search to wishly_analytics_ro;
    -- A function a view calls is checked against the reader.
    grant execute on function private.task_cleanup_uncovered_tables() to wishly_analytics_ro;
  end if;
end;
$grant$;

do $check$
begin
  if not private.task_cleanup_coverage_verified() then
    raise warning 'Files of tasks will stay: these tables have no fence: %',
      (select string_agg(u.name, ', ') from private.task_cleanup_uncovered_tables() u(name));
  end if;
end;
$check$;

do $cron$
begin
  if exists (select 1 from pg_catalog.pg_namespace where nspname = 'cron') then
    -- One statement and nothing before it: only then may the procedure commit after each portion.
    perform cron.schedule('soty-task-cleanup-search', '* * * * *', 'call private.run_task_cleanup_search()');
  end if;
end;
$cron$;

commit;
