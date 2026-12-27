-- A space copy brings the removed tags along, so they can still be restored in the new space.
--
-- A removed tag is not in team_labels but in private.removed_labels (20270228120000), with the
-- ids of what it was on. The copy knew only of the dictionary, so «Removed tags» was empty in the
-- copy. It is carried by the finalize step: only then does every task, account and file it was on
-- have its new id. What was not copied leaves the list; the tag gets a new id of its own. A tag
-- removed only after the labels step is already live in the copy, and is not listed there too:
-- restoring it could only refuse the name.
--
-- private.space_copy_finalize is 20261226860000's with 20261231999400's material tags, unchanged
-- but for the removed tags.
begin;

create or replace function private.space_copy_finalize(r private.space_copy_runs) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_labelled integer; v_removed integer; v_agents integer; v_accounts integer; v_root uuid;
begin
  -- What was archived in the old space is archived here too, children first; times as they were.
  update public.team_account_agents t
     set archived_at = s.archived_at, updated_at = s.updated_at
    from public.team_account_agents s
   where s.team_id = r.source_team_id and s.archived_at is not null
     and t.id = private.space_copy_new_id(r.id, 'agent', s.id) and t.team_id = r.target_team_id;
  get diagnostics v_agents = row_count;
  update public.team_accounts t
     set archived_at = s.archived_at, updated_at = s.updated_at, starts_on = s.starts_on
    from public.team_accounts s
   where s.team_id = r.source_team_id
     and (s.archived_at is not null or t.starts_on is distinct from s.starts_on)
     and t.id = private.space_copy_new_id(r.id, 'account', s.id) and t.team_id = r.target_team_id;
  get diagnostics v_accounts = row_count;
  select t.storage_root_material_id into v_root from public.teams t where t.id = r.target_team_id;
  perform private.space_content_changed(r.target_team_id, v_root);
  update private.space_copy_runs set detail = detail || jsonb_build_object('finishedAt', now()) where id = r.id;
  insert into public.team_material_label_links (team_id, material_id, label_id, attached_by, attached_at)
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
  insert into private.removed_labels
    (label_id, team_id, scope, name, color, created_by, created_at, carriers, removed_by, removed_at)
  select gen_random_uuid(), r.target_team_id, removed.scope, removed.name, removed.color,
    removed.created_by, removed.created_at,
    array(
      select carrier.new_id
      from unnest(removed.carriers) with ordinality as old(id, position)
      cross join lateral (
        select private.space_copy_new_id(
          r.id, case removed.scope when 'task' then 'task' when 'agent' then 'agent' else 'material' end,
          old.id) as new_id
      ) as carrier
      where carrier.new_id is not null
      order by old.position
    ),
    removed.removed_by, removed.removed_at
  from private.removed_labels as removed
  where removed.team_id = r.source_team_id
    and private.space_copy_new_id(r.id, 'label', removed.label_id) is null;
  get diagnostics v_removed = row_count;
  return jsonb_build_object('archived_agents', v_agents, 'accounts_restored', v_accounts,
    'team_material_label_links', v_labelled, 'removed_labels', v_removed);
end;
$$;

-- The verify step counts them on both sides.
do $patch$
declare
  d text := pg_catalog.pg_get_functiondef('private.space_copy_counts(uuid)'::regprocedure);
  needle constant text := $n$    'team_labels', (select count(*) from public.team_labels where team_id = p_team),$n$;
  replacement constant text := $r$    'team_labels', (select count(*) from public.team_labels where team_id = p_team),
    'removed_labels', (select count(*) from private.removed_labels where team_id = p_team),$r$;
begin
  if pg_catalog.strpos(d, replacement) = 0 then
    if (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, needle, '')))
         / pg_catalog.length(needle) <> 1 then
      raise exception 'REMOVED_TAGS_COPY_PATCH_MISSING';
    end if;
    execute pg_catalog.replace(d, needle, replacement);
  end if;
end $patch$;

commit;
