-- Takes 20270410100000 back: the four reads as they were. Safe to run once; nothing is stored.

begin;
set local lock_timeout = '1900ms';

create or replace function pg_temp.edit(p_function regprocedure, variadic p_pairs text[])
returns void
language plpgsql
as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  for i in 1 .. array_length(p_pairs, 1) by 2 loop
    if (length(body) - length(replace(body, p_pairs[i], ''))) <> length(p_pairs[i]) then
      raise exception 'SPACE_STORAGE_PATCH_MISSING: % in %', left(p_pairs[i], 80), p_function;
    end if;
    body := replace(body, p_pairs[i], p_pairs[i + 1]);
  end loop;
  execute body;
end;
$$;

select pg_temp.edit('public.get_space_storage_summary(uuid)'::regprocedure,
  $a$    'segments', private.space_segments_with_trash(p_team, null, ($a$,
  $b$    'segments', ($b$,
  $a$usage.category = category.name)));$a$,
  $b$usage.category = category.name));$b$);

select pg_temp.edit('private.pool_share_view(uuid,uuid)'::regprocedure,
  $a$    'segments', private.space_segments_with_trash(p_team,
      coalesce((select array_agg(p.user_id) from people as p), array[]::uuid[]), ($a$,
  $b$    'segments', ($b$,
  $a$group by a.category) as k on k.category = c.name)),$a$,
  $b$group by a.category) as k on k.category = c.name),$b$);

select pg_temp.edit('private.pool_share_summary(uuid,uuid)'::regprocedure,
  $a$    'segments', v.r -> 'segments',
    'space', jsonb_build_object(
      'capacityBytes', private.space_capacity_bytes(p_team)::text,
      'usedBytes', private.space_used_bytes(p_team)::text,
      'reservedBytes', private.space_reserved_bytes(p_team)::text))$a$,
  $b$    'segments', v.r -> 'segments')$b$);

select pg_temp.edit('public.list_space_storage_items(uuid,text,text,text,text,integer)'::regprocedure,
  $a$      catalog.created_by as author_id,
      case when p_category = 'trash' then coalesce(material.trashed_at, catalog.created_at)
           else catalog.created_at end as at,$a$,
  $b$      catalog.created_by as author_id, catalog.created_at as at,$b$,
  $a$    where p_category in ('catalogs', 'trash') and catalog.team_id = p_team
      and (material.lifecycle = 'active') = (p_category = 'catalogs')$a$,
  $b$    where p_category = 'catalogs' and catalog.team_id = p_team$b$,
  $a$      (breakdown ->> 'totalBytes')::bigint - coalesce(apart.bytes, 0) as bytes,
      (breakdown ->> 'sharedBytes')::bigint - coalesce(apart.shared, 0) as shared_bytes,
      (breakdown ->> 'freedBytes')::bigint - coalesce(apart.bytes - apart.shared, 0) as freed_bytes,$a$,
  $b$      (breakdown ->> 'totalBytes')::bigint as bytes, (breakdown ->> 'sharedBytes')::bigint as shared_bytes,
      (breakdown ->> 'freedBytes')::bigint as freed_bytes,$b$,
  $a$
    left join lateral private.space_catalog_filed_apart(p_team, catalog.material_id) as apart
      on p_category = 'trash'$a$,
  $b$$b$);

drop function private.space_segments_with_trash(uuid, uuid[], jsonb);
drop function private.space_catalog_filed_apart(uuid, uuid);

commit;
