-- Takes 20270422120000 back: the studio reads only the person's own folders again. The folders that were
-- picked and what the team takes of them are lost; what the clips show (20270325100000) stays. A montage
-- composed of clips of another space no longer reads them.
--   psql -v ON_ERROR_STOP=1 -f supabase/rollback/20270422120000_team_inserts.sql
begin;
set local lock_timeout = '1900ms';

create or replace function pg_temp.edit(p_function regprocedure, p_old text, p_new text) returns void
language plpgsql as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  if (length(body) - length(replace(body, p_old, ''))) <> length(p_old) then
    raise exception 'INSERTS_PATCH_MISSING: % in %', left(p_old, 80), p_function;
  end if;
  execute replace(body, p_old, p_new);
end;
$$;
select pg_temp.edit('private.consume_team_transfer_grant(bytea,text)'::regprocedure,
$b$if not private.can(grant_row.team_id, permission, grant_row.actor_id)
     and not (grant_row.purpose = 'download_range'
       and private.reads_insert(grant_row.actor_id, grant_row.team_id, grant_row.material_id)) then$b$,
$a$if not private.can(grant_row.team_id, permission, grant_row.actor_id) then$a$);

drop trigger space_insert_moved on public.team_materials;
drop function public.space_inserts(uuid), public.space_insert_clips(uuid, uuid, uuid[]),
  public.space_insert_facts(uuid, uuid[]), public.space_inserts_review(uuid, integer),
  public.space_inserts_work(uuid, integer), public.add_space_insert_roots(uuid, uuid[]),
  public.set_space_insert_root(uuid, uuid, boolean, text),
  public.hold_space_inserts(uuid, text, text, integer, integer), public.refresh_space_inserts(uuid, integer),
  public.crew_overview(uuid), public.my_crew_asks(), public.service_space_insert_reader(uuid, uuid),
  public.service_space_insert_file(uuid, uuid, uuid),
  public.service_crew_looks_batch(uuid, uuid, uuid, text[], text, integer),
  public.service_crew_looks_take(uuid, uuid, text[], text, numeric),
  public.service_crew_looks_settle(uuid, uuid, text, boolean);
drop function private.space_insert_run(uuid), private.space_insert_total(uuid), private.space_inserts_left(uuid), private.reads_insert(uuid, uuid, uuid),
  private.insert_materials(uuid, uuid[]), private.space_insert_given(uuid),
  private.space_insert_state(uuid, integer), private.space_insert_tree(uuid), private.insert_reader(uuid, uuid),
  private.crew_reads(uuid, uuid), private.insert_sources(uuid), private.inserts_manager(uuid),
  private.inserts_manage(uuid, uuid), private.space_gives_inserts(uuid), private.space_insert_moved();
delete from private.ai_month_holds where op_key like 'crew\_looks:%';
drop table private.crew_looks, private.space_insert_clips, private.space_insert_sets, private.space_insert_roots;

select pg_temp.edit('private.task_cleanup_exempt_tables()'::regprocedure,
$a$    ('private', 'space_insert_roots', 'team_id,folder_id,name,description,added_by', 'what lies in the picked folders; the montages made of it are searched'),
    ('private', 'space_insert_sets', 'team_id,run_by,run_job', 'what lies in the picked folders; the montages made of it are searched'),
    ('private', 'space_insert_clips', 'team_id,material_id,content_id,root_id,folder_id,name', 'what lies in the picked folders; the montages made of it are searched'),
    ('private', 'crew_looks', 'home_id,content_id,counted_by,holder', 'what a picture shows, by its content'),
$a$, '');

commit;
