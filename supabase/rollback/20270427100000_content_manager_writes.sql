-- Takes 20270427100000 back: a content manager reaches again the writes that the triggers of the role do
-- not stand on. It goes back BEFORE 20270422105000 and 20270422100000, which drop what it asks.
--   psql -v ON_ERROR_STOP=1 -f supabase/rollback/20270427100000_content_manager_writes.sql
begin;
set local lock_timeout = '1900ms';

create or replace function pg_temp.edit(p_function regprocedure, p_old text, p_new text) returns void
language plpgsql as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  if (length(body) - length(replace(body, p_old, ''))) <> length(p_old) then
    raise exception 'CONTENT_MANAGER_PATCH_MISSING: % in %', left(p_old, 80), p_function;
  end if;
  execute replace(body, p_old, p_new);
end;
$$;

do $writes$
declare
  batch_old constant text := 'private.can(p_team,''edit'',p_actor)is not true then raise exception ''PERMISSION_DENIED''';
  batch_new constant text := 'private.can(p_team,''edit'',p_actor)is not true or private.is_content_manager(p_team,p_actor) then raise exception ''PERMISSION_DENIED''';
  service_old constant text := 'if p_actor is null or not private.can(p_team,''edit'',p_actor) then';
  service_new constant text := 'if p_actor is null or not private.can(p_team,''edit'',p_actor) or private.is_content_manager(p_team,p_actor) then';
  door_old constant text := 'if auth.uid() is null or not private.can(p_team,p_permission,auth.uid()) then';
  card_old constant text := 'if actor is null or not private.can(p_team, ''edit'', actor) then';
  card_new constant text := 'if actor is null or not private.can(p_team, ''edit'', actor) or private.is_content_manager(p_team, actor) then';
begin
  -- A launch, asked for by the service on behalf of a person.
  perform pg_temp.edit('public.service_launch_batch_context(uuid, uuid, uuid, jsonb)',
    batch_new,
    batch_old);
  perform pg_temp.edit('private.accept_launch_batch(uuid, uuid, uuid, jsonb, jsonb, boolean, uuid)',
    batch_new,
    batch_old);
  perform pg_temp.edit('public.service_claim_launch_batch_admission_recovery(integer)',
    'if private.can(b.team_id,''edit'',b.actor_id)is not true or private.is_content_manager(b.team_id,b.actor_id) then',
    'if private.can(b.team_id,''edit'',b.actor_id)is not true then');
  perform pg_temp.edit('public.service_accept_launch_generation_unfenced(uuid, uuid, uuid, text, text, text, jsonb, jsonb, jsonb)',
    service_new,
    service_old);
  perform pg_temp.edit('public.service_launch_sources(uuid, uuid, uuid)',
    service_new,
    service_old);
  -- The two doors a signed-in person writes through.
  perform pg_temp.edit('private.finance_access(uuid, text)',
    'if auth.uid() is null or not private.can(p_team,p_permission,auth.uid()) or (p_permission = ''edit'' and private.is_content_manager(p_team,auth.uid())) then',
    door_old);
  perform pg_temp.edit('private.launch_access(uuid, text)',
    'if auth.uid() is null or not private.can(p_team,p_permission,auth.uid()) or (p_permission in (''edit'',''delete'',''manage_metadata'') and private.is_content_manager(p_team,auth.uid())) then',
    door_old);
  -- What is written on the card of an ad account, and answers with the card.
  perform pg_temp.edit('public.attach_team_agent_label(uuid, uuid, uuid)',
    card_new,
    card_old);
  perform pg_temp.edit('public.detach_team_agent_label(uuid, uuid, uuid)',
    card_new,
    card_old);
  perform pg_temp.edit('public.add_team_agent_run(uuid, uuid, text)',
    card_new,
    card_old);
  perform pg_temp.edit('public.add_team_agent_run_once(uuid, uuid, uuid, text)',
    card_new,
    card_old);
  perform pg_temp.edit('public.update_team_agent_run(uuid, uuid, text)',
    card_new,
    card_old);
  perform pg_temp.edit('public.delete_team_agent_run(uuid, uuid)',
    card_new,
    card_old);
  perform pg_temp.edit('public.clear_team_agent_runs(uuid, uuid)',
    card_new,
    card_old);
  perform pg_temp.edit('public.set_team_agent_run_marker(uuid, uuid, text)',
    card_new,
    card_old);
  perform pg_temp.edit('public.clear_team_agent_run_markers(uuid)',
    card_new,
    card_old);
  perform pg_temp.edit('public.set_team_account_two_factor_seed(uuid, uuid, text)',
    card_new,
    card_old);
  -- The tags of ad accounts; those of tasks and files stay theirs.
  perform pg_temp.edit('public.create_team_label(uuid, text, text, text)',
    'if actor is null or not private.can(p_team, ''edit'', actor) or (p_scope = ''agent'' and private.is_content_manager(p_team, actor)) then',
    card_old);
  perform pg_temp.edit('public.update_team_label(uuid, uuid, text, text)',
    $text$if current_scope is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if current_scope = 'agent' and private.is_content_manager(p_team, actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;$text$,
    $text$if current_scope is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;$text$);
  perform pg_temp.edit('public.delete_team_label(uuid, uuid)',
    $text$if label_row.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if label_row.scope = 'agent' and private.is_content_manager(p_team, actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;$text$,
    $text$if label_row.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;$text$);
  perform pg_temp.edit('public.restore_team_label(uuid, uuid)',
    $text$if kept.label_id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if kept.scope = 'agent' and private.is_content_manager(p_team, actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;$text$,
    $text$if kept.label_id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;$text$);
  perform pg_temp.edit('public.erase_removed_team_label(uuid, uuid)',
    $text$if private.is_content_manager(p_team, auth.uid()) and exists (
    select 1 from private.removed_labels as removed
    where removed.label_id = p_label and removed.team_id = p_team and removed.scope = 'agent'
  ) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  delete from private.removed_labels as removed$text$,
    'delete from private.removed_labels as removed');
end
$writes$;

drop policy content_manager_does_not_read on public.team_agent_runs;
drop policy content_manager_does_not_read on public.team_agent_labels;

commit;
