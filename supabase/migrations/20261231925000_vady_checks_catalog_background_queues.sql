-- Vady: the catalog watchdog's checks of the other background queues
-- (fleur/catalog-flow/WATCHDOG.md C06, C10, C11, C13, C14).
--
-- Production, 2026-12-07 … 12-10: a catalog generation stayed `reserved` from 11-26; thirteen were
-- `interrupted` and six quick-catalog rows failed in one day; fifteen attachment cleanups of one
-- space waited from 12-07 and twelve bulk deletions ended `unknown`; a new error fingerprint
-- appeared six times for one person. None of it reached anyone.
--
--   catalog.retry_storm               C06  background work retried 5+ times without succeeding
--   catalog.creation_stuck            C10  a quick-catalog row pending 15+ min, a generation open 30+ min
--   catalog.creation_failed           C10  quick rows failed and generations interrupted in 24 hours
--   catalog.new_error_fingerprint     C11  an error fingerprint new in 24 hours, or three times its rate
--   catalog.sync_stuck                C13  a storage sync job without progress or with a lost lease
--   catalog.trash_operation_stuck     C14  deletion, trash and cleanup that did not reach an end
--
-- These read the analytics projections the watchdog was written against (analytics_*): they are
-- the closed, content-free shape of each queue (codes from closed lists, no names), and each of
-- them is filtered here by state and time before anything else is computed. C11 reads
-- public.analytics_events through its indexes on created_at and (error_fingerprint, occurred_at)
-- and looks back 15 days only for fingerprints already frequent today. Subjects: a catalog where
-- the work names one, otherwise the space; C11 names the people it happened to ('user:<id>', no
-- address), as an error event carries no space. No index is added. No healer (phase 4).
-- Rollback: ROLLBACK.md.
begin;

-- A fingerprint as a cause key: it already is a closed code (<tool>:<stage>:<code>).
create function private.vady_fingerprint_key(p_fingerprint text)
returns text language sql immutable set search_path = '' as $$
  select coalesce(nullif(pg_catalog.left(pg_catalog.regexp_replace(
    pg_catalog.lower(coalesce(p_fingerprint, '')), '[^a-z0-9_.:-]+', '_', 'g'), 80), ''), 'none')
$$;

-- C06 ---------------------------------------------------------------------------------------------
create function private.vady_check_catalog_retry_storm()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  with storm as (
    select 'sync_job' as kind, s.job_id::text as id, s.team_id, null::uuid as catalog_id,
           s.attempts::integer as attempts, s.last_error_code as code, s.updated_at as last_at
      from public.analytics_catalog_sync_jobs as s
      where s.attempts >= 5 and s.state not in ('succeeded', 'canceled')
    union all
    select 'r2_copy', c.copy_id::text, c.team_id, c.catalog_material_id, c.attempts, c.last_error, c.created_at
      from public.analytics_catalog_video_r2_copies as c
      where c.attempts >= 5 and c.state not in ('ready', 'deleted')
    union all
    select 'r2_purge', p.purge_id::text, p.team_id, null, p.attempts, p.last_error, p.created_at
      from public.analytics_catalog_video_r2_purges as p
      where p.attempts >= 5 and not p.purged
    union all
    select 'image_purge', i.id::text, null, null, i.attempts, i.reason, i.created_at
      from public.analytics_catalog_image_purges as i
      where i.attempts >= 5 and i.state not in ('purged', 'done', 'deleted')
    union all
    select 'rename', r.request_key::text, r.team_id, r.material_id, r.attempt_count, r.error_code, r.updated_at
      from public.analytics_catalog_renames as r
      where r.attempt_count >= 5 and r.state <> 'confirmed'
    union all
    select 'quick_row', q.attempt_id::text || '#' || q.ordinal, q.team_id, q.catalog_id, q.claims, q.error_code, q.updated_at
      from public.analytics_quick_catalog_rows as q
      where q.claims >= 5 and q.state not in ('ready', 'canceled')
    union all
    select 'sheet_edit', e.edit_id::text, e.team_id, e.catalog_material_id, e.attempts, e.error_code, e.accepted_at
      from public.analytics_catalog_sheet_edits as e
      where e.attempts >= 5 and e.state not in ('applied', 'confirmed', 'succeeded')
    union all
    select 'restitch_slot', r.operation_id::text || '#' || r.slot, r.team_id, null, r.retry_count, null, r.updated_at
      from public.analytics_restitch_selection_slots as r
      where r.retry_count >= 5 and r.state not in ('confirmed', 'done', 'released', 'completed')
    union all
    select 'workspace_recovery', w.item_id::text, w.team_id, w.resource_id, w.attempts, w.reason_code, w.updated_at
      from public.analytics_workspace_recovery as w
      where w.attempts >= 5 and w.state not in ('delivered', 'completed', 'skipped', 'superseded')
  )
  select s.kind,
         case when s.catalog_id is not null then 'catalog:' || s.catalog_id::text
              when s.team_id is not null then 'space:' || s.team_id::text
              else 'space:unknown' end as subject,
         s.team_id,
         jsonb_build_object(
           'ids', (pg_catalog.array_agg(s.id order by s.id))[1:10],
           'codes', to_jsonb(pg_catalog.array_agg(distinct private.vady_key(s.code))),
           'attempts_band', case when max(s.attempts) >= 30 then '30+' when max(s.attempts) >= 10 then '10+' else '5+' end),
         min(s.last_at)
  from storm as s
  where s.last_at > pg_catalog.clock_timestamp() - interval '7 days'
  group by s.kind, 2, s.team_id
$$;

-- C10 ---------------------------------------------------------------------------------------------
create function private.vady_check_catalog_creation_stuck()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  with stuck as (
    select 'quick_row_pending' as cause, q.team_id, q.attempt_id::text || '#' || q.ordinal as id, q.updated_at as at
      from public.analytics_quick_catalog_rows as q
      where q.state = 'pending' and q.canceled_at is null
        and q.updated_at < pg_catalog.clock_timestamp() - interval '15 minutes'
    union all
    select 'generation_' || private.vady_key(g.state), g.team_id, g.intent_id::text, g.updated_at
      from public.analytics_catalog_generations as g
      where g.state not in ('registered', 'canceled', 'interrupted')
        and g.updated_at < pg_catalog.clock_timestamp() - interval '30 minutes'
  )
  select s.cause, 'space:' || s.team_id::text, s.team_id,
         jsonb_build_object('ids', (pg_catalog.array_agg(s.id order by s.id))[1:10],
                            'count_band', case when count(*) >= 10 then '10+' when count(*) >= 2 then '2+' else '1' end),
         min(s.at)
  from stuck as s
  group by s.cause, s.team_id
$$;

create function private.vady_check_catalog_creation_failed()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  with failed as (
    select 'quick_row_failed:' || private.vady_key(q.error_code) as cause, q.team_id,
           q.attempt_id::text || '#' || q.ordinal as id, q.updated_at as at
      from public.analytics_quick_catalog_rows as q
      where q.state = 'failed' and q.updated_at > pg_catalog.clock_timestamp() - interval '24 hours'
    union all
    select 'generation_interrupted:' || private.vady_key(g.safe_error_code), g.team_id, g.intent_id::text, g.updated_at
      from public.analytics_catalog_generations as g
      where g.state = 'interrupted' and g.updated_at > pg_catalog.clock_timestamp() - interval '24 hours'
  )
  select f.cause, 'space:' || f.team_id::text, f.team_id,
         jsonb_build_object('ids', (pg_catalog.array_agg(f.id order by f.id))[1:10]),
         min(f.at)
  from failed as f
  group by f.cause, f.team_id
$$;

-- C11 ---------------------------------------------------------------------------------------------
create function private.vady_check_catalog_new_error_fingerprint()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  with recent as (
    select e.error_fingerprint as fp, max(e.error_code) as code, max(e.tool) as tool,
           max(e.error_stage) as stage, count(*) as n24, count(distinct e.user_id) as users24
    from public.analytics_events as e
    where e.error_fingerprint is not null
      and e.created_at > pg_catalog.clock_timestamp() - interval '24 hours'
    group by e.error_fingerprint
  ), candidates as (
    select r.*, (
      select count(*) from public.analytics_events as b
      where b.error_fingerprint = r.fp
        and b.occurred_at >= pg_catalog.clock_timestamp() - interval '15 days'
        and b.occurred_at < pg_catalog.clock_timestamp() - interval '24 hours') as n14
    from recent as r
    where r.n24 >= 3 or r.users24 >= 2
    order by r.n24 desc
    limit 50
  ), flagged as (
    select c.*, case when c.n14 = 0 then 'new' else 'growing' end as kind
    from candidates as c
    where (c.n14 = 0 and (c.n24 >= 3 or c.users24 >= 2))
       or (c.n14 > 0 and c.n24 >= 10 and c.n24 >= 3 * (c.n14 / 14.0))
  )
  select private.vady_fingerprint_key(f.fp),
         'user:' || coalesce(e.user_id::text, 'anonymous'),
         null::uuid,
         jsonb_build_object('fingerprint', private.vady_fingerprint_key(f.fp),
                            'code', private.vady_key(f.code), 'tool', private.vady_key(f.tool),
                            'stage', private.vady_key(f.stage), 'kind', f.kind),
         min(e.created_at)
  from flagged as f
  join public.analytics_events as e
    on e.error_fingerprint = f.fp and e.created_at > pg_catalog.clock_timestamp() - interval '24 hours'
  group by f.fp, f.code, f.tool, f.stage, f.kind, e.user_id
$$;

-- C13 ---------------------------------------------------------------------------------------------
create function private.vady_check_catalog_sync_stuck()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  with stuck as (
    select s.*,
           case when s.no_progress_runs >= 5 then 'no_progress_runs'
                when s.lease_expires_at < pg_catalog.clock_timestamp() - interval '5 minutes'
                  and coalesce(s.next_attempt_at, '-infinity') < pg_catalog.clock_timestamp() - interval '5 minutes'
                  then 'lease_expired'
                else 'no_progress' end as cause
    from public.analytics_catalog_sync_jobs as s
    where s.state not in ('succeeded', 'canceled', 'failed')
      and (coalesce(s.last_progress_at, s.updated_at) < pg_catalog.clock_timestamp() - interval '30 minutes'
        or (s.lease_expires_at < pg_catalog.clock_timestamp() - interval '5 minutes'
            and coalesce(s.next_attempt_at, '-infinity') < pg_catalog.clock_timestamp() - interval '5 minutes')
        or s.no_progress_runs >= 5)
  )
  select st.cause, 'space:' || st.team_id::text, st.team_id,
         jsonb_build_object('ids', (pg_catalog.array_agg(st.job_id order by st.job_id))[1:10],
                            'kinds', to_jsonb(pg_catalog.array_agg(distinct st.job_kind)),
                            'codes', to_jsonb(pg_catalog.array_agg(distinct private.vady_key(st.last_error_code)))),
         min(coalesce(st.last_progress_at, st.updated_at))
  from stuck as st
  group by st.cause, st.team_id
$$;

-- C14 ---------------------------------------------------------------------------------------------
create function private.vady_check_catalog_trash_operation_stuck()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  select private.vady_key(o.action) || ':' || private.vady_key(o.state),
         'space:' || o.team_id::text,
         o.team_id,
         jsonb_build_object('ids', (pg_catalog.array_agg(o.id order by o.id))[1:10],
                            'codes', to_jsonb(pg_catalog.array_agg(distinct private.vady_key(o.code))),
                            'count_band', case when count(*) >= 10 then '10+' when count(*) >= 2 then '2+' else '1' end),
         min(o.updated_at)
  from public.analytics_workspace_operations as o
  where o.state in ('unknown', 'partial', 'attention', 'waiting', 'pending', 'running', 'trashed')
    and o.updated_at < pg_catalog.clock_timestamp() - interval '30 minutes'
    and o.updated_at > pg_catalog.clock_timestamp() - interval '14 days'
  group by o.action, o.state, o.team_id
$$;

revoke all on function private.vady_fingerprint_key(text), private.vady_check_catalog_retry_storm(),
  private.vady_check_catalog_creation_stuck(), private.vady_check_catalog_creation_failed(),
  private.vady_check_catalog_new_error_fingerprint(), private.vady_check_catalog_sync_stuck(),
  private.vady_check_catalog_trash_operation_stuck()
  from public, anon, authenticated, service_role;

insert into private.vady_classes (class, area, title_uk, check_fn, severity) values
  ('catalog.retry_storm', 'catalogs',
   'Фонова робота повторюється 5+ разів без успіху', 'vady_check_catalog_retry_storm', 2),
  ('catalog.creation_stuck', 'catalogs',
   'Створення каталогу зависло', 'vady_check_catalog_creation_stuck', 2),
  ('catalog.creation_failed', 'catalogs',
   'Створення каталогів падає за добу', 'vady_check_catalog_creation_failed', 1),
  ('catalog.new_error_fingerprint', 'catalogs',
   'Нова або зростаюча помилка в аналітиці', 'vady_check_catalog_new_error_fingerprint', 1),
  ('catalog.sync_stuck', 'storage',
   'Синхронізація сховища стоїть', 'vady_check_catalog_sync_stuck', 2),
  ('catalog.trash_operation_stuck', 'storage',
   'Видалення, кошик чи очищення не завершилися', 'vady_check_catalog_trash_operation_stuck', 2);

commit;
