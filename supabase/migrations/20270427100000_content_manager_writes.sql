-- What a content manager does not write (after 20270422100000, which gives the role, and 20270422105000).
--
-- The guards of the role are triggers on the tables, and they know the person by auth.uid(). So each way
-- of writing that they do not stand on asks for the role by itself:
-- * a launch accepted by the service on behalf of a person: there is no auth.uid() there, the person is
--   an argument. A batch that waits for its admission is closed for whoever became a content manager
--   meanwhile, as for whoever lost the right to edit. A launch already accepted is still carried through;
-- * finance and launches of a signed-in person: private.finance_access and private.launch_access refuse the
--   writing permissions and answer the reading one as before, so a list stays an empty one;
-- * runs, tags and the 2FA key of an ad account: several of these answer with the card of the account even
--   when nothing is written, so a trigger would be too late.
-- Quick catalogs ('upload'), the tags of tasks and files, and a cabinet named in a task stay theirs.
-- Direct reads of runs and tags of ad accounts are closed as 20270422105000 closed the rest. The signal
-- tables stay open: a page takes its catalogs and storage anew by them, and they carry no content.
--
-- Only the conditions change: the rest of the live bodies, the grants and the comments stay as they are.
-- Forward-only: no row is changed. Reverse: supabase/rollback/20270427100000_content_manager_writes.sql.

set local lock_timeout = '250ms';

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
    batch_old,
    batch_new);
  perform pg_temp.edit('private.accept_launch_batch(uuid, uuid, uuid, jsonb, jsonb, boolean, uuid)',
    batch_old,
    batch_new);
  perform pg_temp.edit('public.service_claim_launch_batch_admission_recovery(integer)',
    'if private.can(b.team_id,''edit'',b.actor_id)is not true then',
    'if private.can(b.team_id,''edit'',b.actor_id)is not true or private.is_content_manager(b.team_id,b.actor_id) then');
  perform pg_temp.edit('public.service_accept_launch_generation_unfenced(uuid, uuid, uuid, text, text, text, jsonb, jsonb, jsonb)',
    service_old,
    service_new);
  perform pg_temp.edit('public.service_launch_sources(uuid, uuid, uuid)',
    service_old,
    service_new);
  -- The two doors a signed-in person writes through.
  perform pg_temp.edit('private.finance_access(uuid, text)',
    door_old,
    'if auth.uid() is null or not private.can(p_team,p_permission,auth.uid()) or (p_permission = ''edit'' and private.is_content_manager(p_team,auth.uid())) then');
  perform pg_temp.edit('private.launch_access(uuid, text)',
    door_old,
    'if auth.uid() is null or not private.can(p_team,p_permission,auth.uid()) or (p_permission in (''edit'',''delete'',''manage_metadata'') and private.is_content_manager(p_team,auth.uid())) then');
  -- What is written on the card of an ad account, and answers with the card.
  perform pg_temp.edit('public.attach_team_agent_label(uuid, uuid, uuid)',
    card_old,
    card_new);
  perform pg_temp.edit('public.detach_team_agent_label(uuid, uuid, uuid)',
    card_old,
    card_new);
  perform pg_temp.edit('public.add_team_agent_run(uuid, uuid, text)',
    card_old,
    card_new);
  perform pg_temp.edit('public.add_team_agent_run_once(uuid, uuid, uuid, text)',
    card_old,
    card_new);
  perform pg_temp.edit('public.update_team_agent_run(uuid, uuid, text)',
    card_old,
    card_new);
  perform pg_temp.edit('public.delete_team_agent_run(uuid, uuid)',
    card_old,
    card_new);
  perform pg_temp.edit('public.clear_team_agent_runs(uuid, uuid)',
    card_old,
    card_new);
  perform pg_temp.edit('public.set_team_agent_run_marker(uuid, uuid, text)',
    card_old,
    card_new);
  perform pg_temp.edit('public.clear_team_agent_run_markers(uuid)',
    card_old,
    card_new);
  perform pg_temp.edit('public.set_team_account_two_factor_seed(uuid, uuid, text)',
    card_old,
    card_new);
  -- The tags of ad accounts; those of tasks and files stay theirs.
  perform pg_temp.edit('public.create_team_label(uuid, text, text, text)',
    card_old,
    'if actor is null or not private.can(p_team, ''edit'', actor) or (p_scope = ''agent'' and private.is_content_manager(p_team, actor)) then');
  perform pg_temp.edit('public.update_team_label(uuid, uuid, text, text)',
    $text$if current_scope is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;$text$,
    $text$if current_scope is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if current_scope = 'agent' and private.is_content_manager(p_team, actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;$text$);
  perform pg_temp.edit('public.delete_team_label(uuid, uuid)',
    $text$if label_row.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;$text$,
    $text$if label_row.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if label_row.scope = 'agent' and private.is_content_manager(p_team, actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;$text$);
  perform pg_temp.edit('public.restore_team_label(uuid, uuid)',
    $text$if kept.label_id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;$text$,
    $text$if kept.label_id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if kept.scope = 'agent' and private.is_content_manager(p_team, actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;$text$);
  perform pg_temp.edit('public.erase_removed_team_label(uuid, uuid)',
    'delete from private.removed_labels as removed',
    $text$if private.is_content_manager(p_team, auth.uid()) and exists (
    select 1 from private.removed_labels as removed
    where removed.label_id = p_label and removed.team_id = p_team and removed.scope = 'agent'
  ) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  delete from private.removed_labels as removed$text$);
end
$writes$;

do $locks$
begin
  for attempt in 1..200 loop
    begin
      lock table public.team_agent_runs, public.team_agent_labels in access exclusive mode nowait;
      return;
    exception when lock_not_available then
      perform pg_sleep(0.05);
    end;
  end loop;
  raise lock_not_available using message = 'canceling statement due to lock timeout';
end
$locks$;
set local transaction_timeout = '2s';

create policy content_manager_does_not_read on public.team_agent_runs as restrictive
  for select to authenticated
  using (team_id <> all ((select private.my_content_teams())::uuid[]));
create policy content_manager_does_not_read on public.team_agent_labels as restrictive
  for select to authenticated
  using (team_id <> all ((select private.my_content_teams())::uuid[]));
