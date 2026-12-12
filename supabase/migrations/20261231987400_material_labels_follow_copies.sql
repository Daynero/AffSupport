-- Material tags follow the file: a copy and a processing result carry the tags of what they were
-- made from, so a mark that says «not for this product» is not lost on the way.
--
-- * A processing result records its source in team_material_links (Drive and R2 finalize alike),
--   so one trigger there covers every tool.
-- * An R2 copy (service_mutate_space_materials) and a Drive duplicate
--   (service_clone_material_extras) record no lineage and are patched where they stand.
-- * A space copy carries the links in its finalize step (every file exists by then) and counts
--   them; the dictionary itself already travels with the other tags.
--
-- Folders cannot be copied as one operation, so there is nothing to patch for them outside the
-- space copy.
begin;

create function private.copy_material_labels(p_source uuid, p_copy uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.team_material_label_links (team_id, material_id, label_id, attached_by)
  select target.team_id, target.id, link.label_id, link.attached_by
  from public.team_material_label_links as link
  join public.team_materials as target on target.id = p_copy and target.team_id = link.team_id
  where link.material_id = p_source
  order by link.label_id
  on conflict (material_id, label_id) do nothing;
$$;

create function private.inherit_material_labels()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- A space copy brings each file's own tags over, including ones taken off a result on purpose.
  if coalesce(current_setting('soty.space_copy', true), '') <> 'on' then
    perform private.copy_material_labels(new.source_material_id, new.derivative_material_id);
  end if;
  return null;
end;
$$;

create trigger team_material_links_inherit_labels
after insert on public.team_material_links
for each row execute function private.inherit_material_labels();

revoke all on function private.copy_material_labels(uuid, uuid), private.inherit_material_labels()
from public, anon, authenticated, service_role;

do $patch$
declare
  d text;
  needle text;
  replacement text;
  patch record;
begin
  for patch in
    select * from (values
      -- R2 copy: the new row over the same bytes.
      ('public.service_mutate_space_materials(uuid,uuid,jsonb)',
       $n$      returning id into v_new;
      v_out := v_out || v_new;$n$,
       $r$      returning id into v_new;
      perform private.copy_material_labels(v_id, v_new);
      v_out := v_out || v_new;$r$,
       1),
      -- Drive duplicate: with the rest of what the original already says about its bytes.
      ('public.service_clone_material_extras(uuid,uuid,uuid)',
       $n$    return jsonb_build_object('thumbnail', false, 'renders', 0);
  end if;$n$,
       $r$    return jsonb_build_object('thumbnail', false, 'renders', 0);
  end if;
  perform private.copy_material_labels(p_source, p_copy);$r$,
       2),
      -- Space copy: files and folders alike, once both exist.
      ('private.space_copy_finalize(private.space_copy_runs)',
       $n$  return jsonb_build_object('archived_agents', v_agents, 'accounts_restored', v_accounts);$n$,
       $r$  insert into public.team_material_label_links (team_id, material_id, label_id, attached_by, attached_at)
  select r.target_team_id, target.id, private.space_copy_new_id(r.id, 'label', link.label_id),
    link.attached_by, link.attached_at
  from public.team_material_label_links as link
  join public.team_materials as target
    on target.id = private.space_copy_new_id(r.id, 'material', link.material_id)
   and target.team_id = r.target_team_id
  where link.team_id = r.source_team_id
    and private.space_copy_new_id(r.id, 'label', link.label_id) is not null
  on conflict (material_id, label_id) do nothing;
  get diagnostics v_labelled = row_count;
  return jsonb_build_object('archived_agents', v_agents, 'accounts_restored', v_accounts,
    'team_material_label_links', v_labelled);$r$,
       3),
      ('private.space_copy_counts(uuid)',
       $n$    'team_tasks', (select count(*) from public.team_tasks where team_id = p_team),$n$,
       $r$    'team_material_label_links', (select count(*) from public.team_material_label_links where team_id = p_team),
    'team_tasks', (select count(*) from public.team_tasks where team_id = p_team),$r$,
       4)
    ) as listed(signature, find_text, replace_text, position)
    order by listed.position
  loop
    d := pg_catalog.pg_get_functiondef(patch.signature::regprocedure);
    needle := patch.find_text;
    replacement := patch.replace_text;
    if pg_catalog.strpos(d, replacement) > 0 then continue; end if;
    if (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, needle, '')))
         / pg_catalog.length(needle) <> 1 then
      raise exception 'MATERIAL_LABELS_COPY_PATCH_MISSING %', patch.signature;
    end if;
    d := pg_catalog.replace(d, needle, replacement);
    if patch.position = 3 then
      if pg_catalog.strpos(d, 'declare v_agents integer;') = 0 then
        raise exception 'MATERIAL_LABELS_COPY_PATCH_MISSING %', patch.signature;
      end if;
      d := pg_catalog.replace(d, 'declare v_agents integer;', 'declare v_labelled integer; v_agents integer;');
    end if;
    execute d;
  end loop;
end $patch$;

commit;
