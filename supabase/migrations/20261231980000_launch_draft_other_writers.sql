-- 1.8.2, owner (2026-12-10): a launch editor that finds the launch moved on under its edits now
-- rebases them field by field and saves again, instead of a «changed in another session» banner.
-- When one field was changed both here and in the newer draft, the value on screen is kept. The
-- editor says so in that field's row only when ANOTHER person wrote the draft in between: the
-- same person's other tab or earlier save is never a conflict.
--
-- get_launch_draft_other_writers answers exactly that: did anyone but the caller save this
-- launch's settings after the version the editor last knew? It reads the request ledger every
-- settings write already leaves (save_launch_draft remembers 'draft-save' with {id, version};
-- save_launch_working_copy saves through it), returns no names, ids or content, and needs view
-- access like get_launch. Read-only, writes no rows, additive; ROLLBACK.md names the reverse step.
begin;

create function public.get_launch_draft_other_writers(p_team uuid, p_launch uuid, p_after_version text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.launch_access(p_team, 'view');
  if p_launch is null or p_after_version is null or p_after_version !~ '^[0-9]{1,18}$' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  return pg_catalog.jsonb_build_object('others', exists(
    select 1 from public.team_launch_requests r
     where r.team_id = p_team
       and r.action = 'draft-save'
       and r.actor_id is distinct from auth.uid()
       and r.result ->> 'id' = p_launch::text
       and (r.result ->> 'version') ~ '^[0-9]{1,18}$'
       and (r.result ->> 'version')::bigint > p_after_version::bigint));
end $$;

revoke all on function public.get_launch_draft_other_writers(uuid, uuid, text) from public, anon;
grant execute on function public.get_launch_draft_other_writers(uuid, uuid, text) to authenticated;

commit;
