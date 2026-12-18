-- 087. Only the authenticated Edge handler can use the service RPC.
create table private.meta_upload_enrollment (
  team_id uuid primary key references public.teams on delete cascade
);
create table private.meta_connections (
  social uuid primary key references public.team_accounts on delete cascade,
  actor uuid not null references auth.users on delete cascade,
  vault_secret_id uuid not null unique
);
create trigger meta_connection_cleanup after delete on private.meta_connections
for each row execute function private.delete_team_account_two_factor_secret();

-- Different socials can administer the same BM. They must share the reservation.
create table private.meta_catalog_uploads (
  team_id uuid not null references public.teams on delete cascade,
  material uuid not null references public.team_materials on delete cascade,
  business text not null check (business ~ '^[0-9]{1,32}$'),
  attempt uuid not null,
  stage text not null check (stage in ('catalog','feed','linked','rejected','unknown')),
  catalog_id text,
  feed_id text,
  primary key(team_id,material,business)
);
alter table private.meta_connections enable row level security;
alter table private.meta_connections force row level security;
alter table private.meta_upload_enrollment enable row level security;
alter table private.meta_upload_enrollment force row level security;
alter table private.meta_catalog_uploads enable row level security;
alter table private.meta_catalog_uploads force row level security;
revoke all on private.meta_connections, private.meta_upload_enrollment, private.meta_catalog_uploads
from public, anon, authenticated, service_role;

create view private.meta_ready_catalogs with (security_invoker=true) as
  select c.team_id, c.material_id, m.name, c.sheet_url, c.created_at
  from public.team_product_catalogs c
  join public.team_materials m on m.id=c.material_id and m.team_id=c.team_id
  join public.teams t on t.id=c.team_id
  where m.lifecycle='active' and m.folder_trash_root is null and c.product_count>0
    and not exists(select from private.quick_catalog_rows r
      where r.team_id=c.team_id and r.catalog_id=c.material_id and r.state<>'ready')
    and ((t.storage_backend='r2' and c.feed_written_at is not null and c.feed_bytes>0
      and c.sheet_url in ('https://catalog-videos.soty.pp.ua/feeds/'||c.feed_id||'.csv',
                          'https://catalog-videos-beta.soty.pp.ua/feeds/'||c.feed_id||'.csv'))
      or (t.storage_backend='drive' and c.sheet_url ~ '^https://docs[.]google[.]com/spreadsheets/d/[A-Za-z0-9_-]+(/|$)'));
revoke all on private.meta_ready_catalogs from public,anon,authenticated,service_role;

create function public.service_meta_upload(p_actor uuid,p_team uuid,p_action text,
  p_social uuid default null,p_material uuid default null,p_business text default null,
  p_attempt uuid default null,p_value text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  secret_id uuid;
  source private.meta_ready_catalogs%rowtype;
  item private.meta_catalog_uploads%rowtype;
begin
  if not exists(select from public.teams t join private.meta_upload_enrollment e on t.id=e.team_id
    where t.id=p_team and t.owner_id=p_actor and t.status='active')
    or private.can(p_team,'edit',p_actor) is not true then
    raise exception 'FORBIDDEN';
  end if;
  if p_action='enabled' then return 'true'::jsonb; end if;
  if p_action='options' then
    return jsonb_build_object(
      'catalogs',coalesce((select jsonb_agg(jsonb_build_object('id',material_id,'name',name) order by created_at desc)
        from private.meta_ready_catalogs where team_id=p_team),'[]'),
      'socials',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'name',a.name,'connected',c.social is not null) order by a.sort_rank,a.name)
        from public.team_accounts a left join private.meta_connections c on c.social=a.id and c.actor=p_actor
        where a.team_id=p_team and a.archived_at is null),'[]'));
  end if;
  perform from public.team_accounts where id=p_social and team_id=p_team and archived_at is null for update;
  if not found then raise exception 'FORBIDDEN'; end if;
  if p_action in ('connect','disconnect') then
    delete from private.meta_connections where social=p_social;
    if p_action='connect' then
      select vault.create_secret(p_value) into secret_id;
      insert into private.meta_connections values(p_social,p_actor,secret_id);
    end if;
    return '{}'::jsonb;
  end if;
  select vault_secret_id into secret_id from private.meta_connections where social=p_social and actor=p_actor;
  if secret_id is null then raise exception 'DISCONNECTED'; end if;
  if p_action='token' then
    return (select to_jsonb(decrypted_secret) from vault.decrypted_secrets where id=secret_id);
  end if;
  select * into source from private.meta_ready_catalogs where team_id=p_team and material_id=p_material;
  if not found then raise exception 'NOT_READY'; end if;
  if p_action='claim' then
    insert into private.meta_catalog_uploads as old(team_id,material,business,attempt,stage)
      values(p_team,p_material,p_business,p_attempt,'catalog')
    on conflict(team_id,material,business) do update
      set attempt=p_attempt,stage=case when old.catalog_id is null then 'catalog' else 'feed' end
      where old.stage='rejected'
    returning * into item;
    if found then
      return jsonb_build_object('claimed',true,'name',source.name,'url',source.sheet_url,'catalog',item.catalog_id);
    end if;
  elsif p_action in ('catalog','feed','rejected','unknown') then
    update private.meta_catalog_uploads set
      stage=case p_action when 'catalog' then 'feed' when 'feed' then 'linked' else p_action end,
      catalog_id=case when p_action='catalog' then p_value else catalog_id end,
      feed_id=case when p_action='feed' then p_value else feed_id end
    where team_id=p_team and material=p_material and business=p_business and attempt=p_attempt
      and stage in ('catalog','feed') and (p_action in ('unknown','rejected') or stage=p_action);
    if not found then raise exception 'STALE'; end if;
  elsif p_action<>'status' then raise exception 'INVALID_INPUT';
  end if;
  select * into item from private.meta_catalog_uploads
    where team_id=p_team and material=p_material and business=p_business;
  return jsonb_build_object('stage',coalesce(item.stage,'new'),'catalog',item.catalog_id,'feed',item.feed_id);
end $$;
revoke all on function public.service_meta_upload(uuid,uuid,text,uuid,uuid,text,uuid,text) from public,anon,authenticated;
grant execute on function public.service_meta_upload(uuid,uuid,text,uuid,uuid,text,uuid,text) to service_role;

create trigger task_cleanup_reference_fence before insert or update on private.meta_catalog_uploads
for each row execute function private.guard_task_cleanup_reference();

-- Preserve the current guard, extending only the navigation enum.
do $$
declare
  definition text := pg_get_functiondef('public.analytics_properties_are_safe_v2(jsonb)'::regprocedure);
begin
  if position('''team_launches''' in definition)=0 then raise exception 'Missing navigation guard'; end if;
  execute replace(definition,'''team_launches''','''team_launches'',''team_uploads''');
end $$;
