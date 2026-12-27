-- The team's pool: takes 20270331110000 back. 20270331100000 stays: the shares hold, even or as they were
-- given last, and nobody can move them.
-- tests/team-pool-existing-sql.test.ts applies it over a team with files, runs this file and compares.
--
-- What is lost: the open requests, the colours and the journal of who gave what to whom. No file, no plan, no share.
-- Every member reads the numbers of the whole space again.
--
-- One transaction: it finishes whole or changes nothing. Run it with ON_ERROR_STOP, as the role that
-- applied the migration. The web and the edge go back before it.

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

select pg_temp.unedit('public.service_direct_add_registered_member(uuid,uuid,text,text)'::regprocedure,
  chr(10) || $a$  perform set_config('soty.pool_added_by', '', true);$a$, '',
  $a$  perform set_config('soty.pool_added_by', p_actor::text, true);$a$ || chr(10), '');

select pg_temp.unedit('public.get_space_storage_summary(uuid)'::regprocedure,
  $a$  if private.pool_mine(p_team, auth.uid()) is not null then
    return private.pool_share_summary(p_team, auth.uid());
  end if;
$a$, '');

select pg_temp.unedit('public.get_catalog_storage_breakdown(uuid)'::regprocedure,
  $a$  if private.pool_mine(v_team, auth.uid()) is not null and not exists (
    select 1 from public.team_product_catalogs as c
    where c.material_id = p_catalog and c.created_by = any (private.pool_mine(v_team, auth.uid()))) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
$a$, '');

select pg_temp.unedit('public.list_space_storage_items(uuid,text,text,text,text,integer)'::regprocedure,
  '  v_mine uuid[];' || chr(10), '',
  '  v_mine := private.pool_mine(p_team, auth.uid());' || chr(10), '',
  chr(10) || '      and (v_mine is null or catalog.created_by = any (v_mine))', '',
  ' and v_mine is null', '',
  chr(10) || '      and (v_mine is null or object.charged_to = any (v_mine))', '');

-- 2. What the migration brought -------------------------------------------------------------------

drop trigger space_tariffs_pool_places on public.space_tariffs;
drop trigger team_members_pool_places on public.team_members;
drop trigger team_members_pool_left on public.team_members;
drop trigger team_members_seat_pool on public.team_members;
drop trigger team_invitations_seat_pool on public.team_invitations;

drop function
  public.get_team_pool(uuid), public.move_pool_share(uuid, uuid, text, integer, integer, boolean),
  public.set_pool_manager(uuid, uuid), public.ask_team_pool(uuid, text, integer),
  public.decline_pool_ask(uuid, uuid, text), public.set_pool_helper(uuid, uuid, uuid, uuid),
  public.create_helper_invitation(uuid, text, text, bytea, uuid),
  private.pool_person_left(), private.pool_member_comes(), private.pool_invitation(), private.pool_seat_take(uuid, uuid, uuid),
  private.pool_share_summary(uuid, uuid), private.pool_share_view(uuid, uuid), private.pool_view(uuid, uuid),
  private.pool_wanted(uuid), private.pool_note(uuid, uuid, text, uuid, bigint, bigint, bigint), private.pool_begin(uuid, uuid, boolean),
  private.pool_places_keep(), private.pool_places(uuid),
  private.pool_mine(uuid, uuid), private.pool_runs(uuid, uuid), private.pool_manager(uuid);

drop table private.space_pool_log, private.space_pool_asks, private.space_pool_places;
drop index public.space_objects_payer_size_idx;

-- Postgres does not follow calls inside a body.
do $callers$
declare
  callers text;
begin
  select string_agg(p.oid::regprocedure::text, ', ') into callers
  from pg_proc as p join pg_namespace as n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private')
    -- A list of names (20270408100000): it calls none of them, and a name without a table does no harm.
    and p.oid is distinct from to_regprocedure('private.task_cleanup_exempt_tables()')
    and p.prosrc ~ '\m(space_pool_log|space_pool_asks|space_pool_places|pool_places|pool_places_keep|pool_manager|pool_runs|pool_mine|pool_begin|pool_note|pool_wanted|pool_view|pool_share_view|pool_share_summary|pool_seat_take)\M';
  if callers is not null then
    raise exception 'TEAM_POOL_ROLLBACK_REFUSED: still in use by %', callers using errcode = '55000';
  end if;
end $callers$;

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20270331110000';
  end if;
end $history$;

commit;
