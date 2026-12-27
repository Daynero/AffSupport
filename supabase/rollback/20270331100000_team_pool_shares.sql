-- The team's pool: takes 20270331100000 back, to the database as it stood before it.
-- tests/team-pool-existing-sql.test.ts applies it over a team with files, runs this file and compares.
--
-- What is lost: the shares and the seats given by hand, who runs a pool, whose helper is whose, and
-- the count of bytes by person. No file, no plan and no money: every space is back to its one limit.
-- A team where one buyer holds more than others keeps every file.
--
-- One transaction: it finishes whole or changes nothing. It refuses while a function that stays still
-- names something this file drops. Run it with ON_ERROR_STOP, as the role that applied the migration.
-- Migrations of the pool that came after go back first; the web and the edge go back before all.

begin;
set local lock_timeout = '10s';

create or replace function pg_temp.unedit(p_function regprocedure, variadic p_pairs text[])
returns void
language plpgsql
as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  for i in 1 .. array_length(p_pairs, 1) by 2 loop
    if (length(body) - length(replace(body, p_pairs[i], ''))) <> length(p_pairs[i]) then
      raise exception 'TEAM_POOL_ROLLBACK_REFUSED: % in %', left(p_pairs[i], 80), p_function using errcode = '55000';
    end if;
    body := replace(body, p_pairs[i], p_pairs[i + 1]);
  end loop;
  execute body;
end;
$$;

-- 1. The functions that stay, word for word as they were ------------------------------------------

select pg_temp.unedit('private.space_catalog_copy_ledger()'::regprocedure,
  '(team_id, operation_id, bytes, purpose, charged_to, expires_at)',
  '(team_id, operation_id, bytes, purpose, expires_at)',
  $a$new.size_bytes, 'catalog_video', new.charged_to, clock_timestamp()$a$,
  $b$new.size_bytes, 'catalog_video', clock_timestamp()$b$);

select pg_temp.unedit(
  'public.service_catalog_video_r2_resolve(uuid,uuid,text,bigint,text,text,uuid,uuid,boolean)'::regprocedure,
  'p_size_bytes>private.space_free_bytes_for(pref.team_id,private.catalog_copy_payer(pref.team_id,v_catalog,p_source_material))',
  'p_size_bytes>private.space_free_bytes(pref.team_id)');

select pg_temp.unedit('public.service_reserve_space_creative_image(uuid,uuid,uuid,text,uuid)'::regprocedure,
  'private.space_free_bytes_for(p_team, p_actor)',
  'private.space_free_bytes(p_team)',
  'source_checksum, object_key, attempt_id, charged_to)',
  'source_checksum, object_key, attempt_id)',
  $a$gen_random_uuid()::text, p_attempt, p_actor)$a$,
  $b$gen_random_uuid()::text, p_attempt)$b$);

select pg_temp.unedit('public.service_admit_space_upload(uuid,jsonb)'::regprocedure,
  '  v_payer uuid;' || chr(10) || '  v_refused jsonb;' || chr(10),
  '  v_capacity bigint;' || chr(10) || '  v_free bigint;' || chr(10),
  $a$  -- team_pool (20270331100000): content whose last file is gone waits for its deletion and counts for
  -- nobody; used again, its bytes are new ones. Asked before it is woken. (An assignment leaves FOUND.)
  v_payer := private.space_upload_payer(v_team, p_actor, v_ingress, v_key);
  if found and v_object.byte_size = v_bytes and v_object.usage_category is null
     and private.pool_room(v_team, v_payer) is not null then
    v_refused := private.space_upload_refusal(v_team, v_payer, v_bytes, v_replace.material_id, v_replace.expected_content_id);
    if v_refused is not null then
      return v_refused;
    end if;
  end if;
$a$, '',
  $a$  v_refused := private.space_upload_refusal(v_team, v_payer, v_bytes, v_replace.material_id, v_replace.expected_content_id);
  if v_refused is not null then
    return v_refused;
  end if;$a$,
  $b$  v_free := greatest(0, v_capacity - private.space_used_bytes(v_team) - private.space_reserved_bytes(v_team)
    + case when v_replace.material_id is null
                or private.space_material_in_live_catalog(v_team, v_replace.material_id) then 0
           else private.space_replacement_credit(v_team, v_replace.material_id, v_replace.expected_content_id) end);
  if v_bytes > v_free then
    return jsonb_build_object('kind', 'quota', 'needBytes', v_bytes::text, 'freeBytes', v_free::text);
  end if;$b$,
  $a$  -- An overwrite gives the original's bytes back when it commits: a full space can still be made$a$,
  $b$  v_capacity := private.space_capacity_bytes(v_team);
  -- An overwrite gives the original's bytes back when it commits: a full space can still be made$b$,
  'purpose, state, expires_at, created_by, charged_to, settled_at)',
  'purpose, state, expires_at, created_by, settled_at)',
  $a$'committed', now(), p_actor, v_payer, now())$a$,
  $b$'committed', now(), p_actor, now())$b$,
  'purpose, expires_at, created_by, charged_to)',
  'purpose, expires_at, created_by)',
  $a$interval '24 hours', p_actor, v_payer)$a$,
  $b$interval '24 hours', p_actor)$b$);

-- A folder of the space on a computer has its piece only where that is here (20270320140000).
do $folder$
declare
  target constant regprocedure := to_regprocedure(
    'public.service_space_folder_upload(text,text,text,uuid,text,bigint,text,text,timestamp,jsonb,uuid,text,boolean)');
begin
  if target is not null then
    perform pg_temp.unedit(target,
      $a$    -- team_pool (20270331100000): content that counts for nobody is new to the share it comes to.
    if o.usage_category is null then
      declare
        v_refused constant jsonb := private.space_upload_refusal(m.team_id, m.user_id, p_bytes,
          case when spot.how = 'replace' then spot.item end, spot.current_v);
      begin
        if v_refused is not null then
          return private.space_folder_refused('QUOTA') || jsonb_build_object('need', p_bytes,
            'free', (v_refused ->> 'freeBytes')::bigint);
        end if;
      end;
    end if;
$a$, '',
      $a$    -- team_pool (20270331100000): no byte moves, and it is an upload of this person all the same: that is
    -- how it is known who pays. `space_folder_land` closes it, as one that has just come.
    with room as (
      insert into public.space_storage_reservations (team_id, operation_id, bytes, purpose, expires_at, created_by, charged_to)
      values (m.team_id, w.id, 0, 'upload', now(), m.user_id, m.user_id)
      returning id
    )
    insert into public.space_uploads (
      id, team_id, reservation_id, declared_content_id, declared_bytes, part_bytes, part_count, name,
      content_type, parent_material_id, staging_key, ingress, actor_id, idempotency_key, expires_at)
    select w.id, m.team_id, room.id, p_content_v, p_bytes, v_part,
      greatest(1, pg_catalog.ceil(p_bytes::numeric / v_part)::integer), w.name, p_content_type, spot.parent,
      't/' || m.team_id::text || '/u/' || w.id::text, 'folder', m.user_id, 'folder:' || w.id::text, now()
      from room;
$a$, '',
      $a$  -- team_pool (20270331100000): the space has room; the share of this person may not.
  declare
    v_refused constant jsonb := private.space_upload_refusal(m.team_id, m.user_id, p_bytes,
      case when spot.how = 'replace' then spot.item end, spot.current_v);
  begin
    if v_refused is not null then
      return private.space_folder_refused('QUOTA') || jsonb_build_object('need', p_bytes,
        'free', (v_refused ->> 'freeBytes')::bigint);
    end if;
  end;
$a$, '',
      'purpose, expires_at, created_by, charged_to)',
      'purpose, expires_at, created_by)',
      $a$interval '24 hours', m.user_id, m.user_id)$a$,
      $b$interval '24 hours', m.user_id)$b$);
  end if;
end;
$folder$;

select pg_temp.unedit('private.scheduled_restitch_stays(uuid,text)'::regprocedure,
  $a$(private.space_used_bytes(attempt.team_id) * 100 > private.space_capacity_bytes(attempt.team_id) * 85
              or private.pool_nearly_full(attempt.team_id, catalog.created_by))$a$,
  $b$private.space_used_bytes(attempt.team_id) * 100 > private.space_capacity_bytes(attempt.team_id) * 85$b$);

-- 2. What the migration brought -------------------------------------------------------------------

drop trigger team_members_pool on public.team_members;
drop trigger team_members_pool_before on public.team_members;
drop trigger team_members_pool_settle on public.team_members;
drop trigger teams_pool_before on public.teams;
drop trigger teams_pool_settle on public.teams;
drop trigger space_storage_reservations_payer on public.space_storage_reservations;
drop trigger space_objects_author_ledger on public.space_objects;
drop trigger space_uploads_payer_insert on public.space_uploads;
drop trigger space_uploads_payer_update on public.space_uploads;
drop trigger space_object_refs_payer on public.space_object_refs;
drop trigger space_catalog_copy_a_payer on private.catalog_video_r2_copies;
drop trigger space_catalog_copy_author_ledger on private.catalog_video_r2_copies;
drop trigger space_launch_image_author_ledger on private.launch_creative_images;
drop trigger catalog_feed_author_ledger on public.team_product_catalogs;

drop function
  private.pool_people_changed(), private.pool_people_change(), private.pool_settle(uuid, jsonb),
  private.pool_less(uuid, jsonb, jsonb),
  private.pool_stands(uuid), private.pool_patch_folder_upload(), private.pool_carry(uuid, uuid, uuid, bigint),
  private.pool_write_down(uuid, text), private.pool_keep(uuid, text, jsonb), private.pool_mark(uuid, text),
  private.pool_held(uuid), private.pool_back(bigint[], bigint[], bigint[], bigint, bigint),
  private.pool_member_changed(), private.pool_asked(uuid, uuid), private.pool_nearly_full(uuid, uuid), private.space_reservation_payer(),
  private.space_upload_refusal(uuid, uuid, bigint, uuid, text), private.space_free_bytes_for(uuid, uuid),
  private.pool_room(uuid, uuid), private.pool_now(uuid), private.pool_fit(bigint[], bigint[], bigint, boolean),
  private.pool_head(uuid, uuid), private.pool_people(uuid), private.pool_plan(uuid),
  private.catalog_feed_author_ledger(), private.space_launch_image_author_ledger(),
  private.space_catalog_copy_author_ledger(), private.space_catalog_copy_payer(),
  private.catalog_copy_payer(uuid, uuid, uuid), private.space_payer_changed(),
  private.space_object_author_ledger(), private.space_author_add(uuid, uuid, text, bigint, integer),
  private.space_object_recharge(uuid, boolean), private.space_upload_payer(uuid, uuid, text, text);

drop table private.space_author_usage, private.space_pool_helpers, private.space_pool_shares, private.space_pools;

drop index public.space_uploads_object_idx;
alter table public.team_invitations drop column helper_of;
alter table public.space_objects drop column charged_to;
alter table public.space_storage_reservations drop column charged_to;
alter table private.catalog_video_r2_copies drop column charged_to;
alter table private.launch_creative_images drop column charged_to;

-- Postgres does not follow calls inside a body: a function that still names something dropped would
-- fail at its next call.
do $callers$
declare
  callers text;
begin
  select string_agg(p.oid::regprocedure::text, ', ') into callers
  from pg_proc as p join pg_namespace as n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private')
    -- A list of names (20270408100000): it calls none of them, and a name without a table does no harm.
    and p.oid is distinct from to_regprocedure('private.task_cleanup_exempt_tables()')
    and p.prosrc ~ '\m(private\.pool_|space_pools|space_pool_shares|space_pool_helpers|space_author_|space_upload_payer|space_upload_refusal|space_object_recharge|catalog_copy_payer|space_free_bytes_for|charged_to|helper_of)';
  if callers is not null then
    raise exception 'TEAM_POOL_ROLLBACK_REFUSED: still in use by %', callers using errcode = '55000';
  end if;
end $callers$;

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20270331100000';
  end if;
end $history$;

commit;
