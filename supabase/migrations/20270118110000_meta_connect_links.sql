-- 087. A social connects itself through a link the space owner hands out.
-- The page behind the link has no Soty session. It can only attach a Meta
-- account to the space the link was made for, and reads nothing from it.
alter table private.meta_connections
  add column meta_user text check (meta_user ~ '^[0-9]{1,32}$');

-- One live link per space. Making a new one replaces the old.
create table private.meta_connect_links (
  team_id uuid primary key references public.teams on delete cascade,
  actor uuid not null references auth.users on delete cascade,
  code_hash bytea not null unique,
  expires_at timestamptz not null
);
alter table private.meta_connect_links enable row level security;
alter table private.meta_connect_links force row level security;
revoke all on private.meta_connect_links from public, anon, authenticated, service_role;

create or replace function public.service_meta_upload(p_actor uuid,p_team uuid,p_action text,
  p_social uuid default null,p_material uuid default null,p_business text default null,
  p_attempt uuid default null,p_value text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  secret_id uuid;
  link_code text;
  known_user text;
  source private.meta_ready_catalogs%rowtype;
  item private.meta_catalog_uploads%rowtype;
begin
  if not exists(select from public.teams t join private.meta_upload_enrollment e on t.id=e.team_id
    where t.id=p_team and t.owner_id=p_actor and t.status='active')
    or private.can(p_team,'edit',p_actor) is not true then
    raise exception 'FORBIDDEN';
  end if;
  if p_action='enabled' then return 'true'::jsonb; end if;
  if p_action='link' then
    link_code := encode(extensions.gen_random_bytes(32),'hex');
    insert into private.meta_connect_links as old(team_id,actor,code_hash,expires_at)
      values(p_team,p_actor,extensions.digest(link_code,'sha256'),now()+interval '24 hours')
    on conflict(team_id) do update set actor=excluded.actor,code_hash=excluded.code_hash,
      expires_at=excluded.expires_at;
    return jsonb_build_object('code',link_code);
  end if;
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
      insert into private.meta_connections(social,actor,vault_secret_id) values(p_social,p_actor,secret_id);
    end if;
    return '{}'::jsonb;
  end if;
  select vault_secret_id,meta_user into secret_id,known_user
    from private.meta_connections where social=p_social and actor=p_actor;
  if secret_id is null then raise exception 'DISCONNECTED'; end if;
  if p_action='token' then
    return jsonb_build_object('token',(select decrypted_secret from vault.decrypted_secrets where id=secret_id),
      'identified',known_user is not null);
  end if;
  -- A social connected by hand learns its Meta account the first time it is used.
  if p_action='identify' then
    if p_value !~ '^[0-9]{1,32}$' then raise exception 'INVALID_INPUT'; end if;
    update private.meta_connections set meta_user=p_value where social=p_social and meta_user is null;
    return '{}'::jsonb;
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

-- The page behind the link. 'check' answers whether the link still works;
-- 'connect' finds the social for this Meta account in the space, or makes one
-- named after the profile, and stores the token for the owner who made the link.
create function public.service_meta_connect(p_code text,p_action text,
  p_meta_user text default null,p_name text default null,p_token text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  link private.meta_connect_links%rowtype;
  target uuid;
  secret_id uuid;
  base text;
  candidate text;
  n int := 1;
begin
  if p_code !~ '^[0-9a-f]{64}$' then raise exception 'EXPIRED'; end if;
  select l.* into link from private.meta_connect_links l
    join private.meta_upload_enrollment e on e.team_id=l.team_id
    join public.teams t on t.id=l.team_id and t.owner_id=l.actor and t.status='active'
    where l.code_hash=extensions.digest(p_code,'sha256') and l.expires_at>now();
  if not found or private.can(link.team_id,'edit',link.actor) is not true then
    raise exception 'EXPIRED';
  end if;
  if p_action='check' then return '{}'::jsonb; end if;
  if p_action<>'connect' or p_meta_user !~ '^[0-9]{1,32}$' or char_length(coalesce(p_token,'')) not between 16 and 4096 or p_token ~ '\s' then
    raise exception 'INVALID_INPUT';
  end if;
  perform private.account_workspace_lock(link.team_id,link.actor);
  select c.social into target from private.meta_connections c
    join public.team_accounts a on a.id=c.social
    where a.team_id=link.team_id and a.archived_at is null and c.meta_user=p_meta_user
    order by a.sort_rank limit 1;
  if target is null then
    base := left(coalesce(private.team_account_name(regexp_replace(coalesce(p_name,''),'[\[\]]','','g')),'Meta'),40);
    candidate := base;
    while exists(select from public.team_accounts where team_id=link.team_id and lower(name)=lower(candidate)) loop
      n := n+1;
      candidate := left(base,40-length(' '||n))||' '||n;
    end loop;
    insert into public.team_accounts(team_id,created_by,name,starts_on)
      values(link.team_id,link.actor,candidate,current_date)
      returning id into target;
  end if;
  delete from private.meta_connections where social=target;
  select vault.create_secret(p_token) into secret_id;
  insert into private.meta_connections(social,actor,vault_secret_id,meta_user)
    values(target,link.actor,secret_id,p_meta_user);
  return jsonb_build_object('name',(select name from public.team_accounts where id=target));
end $$;
revoke all on function public.service_meta_connect(text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.service_meta_connect(text,text,text,text,text) to service_role;
