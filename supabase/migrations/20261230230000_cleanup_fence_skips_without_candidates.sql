-- The task cleanup reference fence no longer serializes a row while nothing waits for cleanup
-- (perf/catalog-big, 2026-12-07).
--
-- `private.guard_task_cleanup_reference` (20261205122000) runs before every insert and update of
-- ~60 tables and first turns the whole new row into text to search it for the material ids and
-- Drive file ids of attachments waiting for cleanup. A catalog row carries its settings snapshot
-- (3.1 MB as text at 2 500 products): measured on beta's Postgres, an UPDATE of only its update
-- counter took 40–67 ms under the fence and ~1 ms without the serialization.
--
-- The fence now first asks whether any cleanup is waiting or claimed — the loop's own condition on
-- `private.task_attachment_cleanup`, served by its partial indexes — and returns the row untouched
-- when none is. When one is, the body runs exactly as before. With no candidate the old loop ran
-- zero times and returned `new` as well, so the outcome is the same; the early check takes its
-- snapshot when the old loop would have (minus the serialization), with the same isolation and no
-- lock taken either way. Trigger bindings and the fence inventory are unchanged.

begin;

create or replace function private.guard_task_cleanup_reference() returns trigger
language plpgsql security definer set search_path to '' as $$
declare candidate record; payload text;
begin
 -- perf/catalog-big (20261230230000): nothing waits for cleanup, so nothing can be referenced.
 -- The same predicate as the loop below, without the row: the loop with no candidate returns
 -- `new` too, and its own fresh snapshot is taken exactly as before when one exists.
 if not exists(select 1 from private.task_attachment_cleanup c where c.state in ('waiting','claimed')) then
  return new;
 end if;
 payload:=(to_jsonb(new)-'team_id'-'actor_id')::text;
 if tg_table_name='team_materials' then payload:=(to_jsonb(new)-'id'-'team_id'-'actor_id'-'drive_file_id')::text; end if;
 -- Lock all matches in deterministic order, including waiting candidates: a reference
 -- racing the claim either commits first and is detected, or meets the durable fence.
 for candidate in select c.id,c.material_id,c.operation_id,u.upload_operation_id,u.drive_file_id from private.task_attachment_cleanup c join private.task_owned_uploads u on u.material_id=c.material_id where c.state in ('waiting','claimed') and
 (position(c.material_id::text in payload)>0 or position(u.drive_file_id in payload)>0) order by c.material_id loop
  perform 1 from public.team_materials where id=candidate.material_id for update;
  if tg_table_name='team_operations' and candidate.operation_id::text=to_jsonb(new)->>'id'
    and to_jsonb(new)->>'source_material_id'=candidate.material_id::text
    and to_jsonb(new)->>'destination_folder_id' is null and to_jsonb(new)->>'result_material_id' is null then continue; end if;
  if tg_table_name='team_transfer_grants' then
    if (to_jsonb(new)->>'revoked_at') is not null or (to_jsonb(new)->>'expires_at')::timestamptz<=clock_timestamp()
      or (to_jsonb(new)->>'purpose'='finalize' and to_jsonb(new)->>'operation_id'=candidate.upload_operation_id::text) then continue; end if;
  end if;
  if exists(select 1 from private.task_attachment_cleanup where id=candidate.id and state='claimed') then raise exception 'WRONG_STATE' using errcode='55000'; end if;
 end loop;
 return new;
end
$$;

commit;
