-- Takes 20270430120000 back: a closed space is closed to its owner too. Put the space-storage function and
-- the web of before it back first: they ask for what leaves here.
begin;
set local lock_timeout = '250ms';

do $rewrite$
declare
  d text;
  edit record;
begin
  for edit in
    select * from (values
      ('public.get_space_removal_preview(uuid)', $a$
  if actor_role is null and private.closed_space_owner(p_team, actor) then actor_role := 'owner'; end if;$a$, ''),
      ('public.delete_space(uuid)', $a$ and not private.closed_space_owner(p_team, actor) then$a$, $b$ then$b$),
      ('public.delete_space(uuid)', $a$if private.team_workspace_allowed(p_team) and exists ($a$, $b$if exists ($b$),
      ('public.get_my_space_access()', $a$
           'exit', not described.allowed and described.owner_id = actor
             and private.closed_space_owner(described.id, actor),$a$, ''),
      ('private.crew_back(uuid)', $a$,
      'exit', private.team_profile_active(t.owner_id) and not private.space_closed_on_purpose(t.id))$a$, ')')
    ) as e(target, was, becomes)
  loop
    d := pg_get_functiondef(edit.target::regprocedure);
    if array_length(string_to_array(d, edit.was), 1) <> 2 then
      raise exception '% is not the body 20270430120000 left', edit.target;
    end if;
    execute replace(d, edit.was, edit.becomes);
  end loop;
end
$rewrite$;

drop function public.closed_space_delete_files(uuid, uuid[]);
drop function public.service_closed_space_reader(uuid, uuid);
drop function public.closed_space_files(uuid, uuid, text, uuid);
drop function private.closed_space_owner(uuid, uuid);
drop function private.space_closed_on_purpose(uuid);

commit;
