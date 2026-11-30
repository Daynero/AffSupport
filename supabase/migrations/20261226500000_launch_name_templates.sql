create table private.launch_name_templates (
  team_id uuid primary key references public.teams(id) on delete cascade,
  version bigint not null default 1 check (version > 0),
  campaign jsonb,
  catalog jsonb
);

alter table private.launch_name_templates enable row level security;
alter table private.launch_name_templates force row level security;
create trigger task_cleanup_reference_fence
  before insert or update on private.launch_name_templates
  for each row execute function private.guard_task_cleanup_reference();
revoke all on private.launch_name_templates from public, anon, authenticated;

create function private.launch_name_template_valid(p_blocks jsonb, p_fields text[])
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  block jsonb;
  field text;
  format text;
begin
  if p_blocks is null then
    return true;
  end if;
  if jsonb_typeof(p_blocks) is distinct from 'array' then
    return false;
  end if;
  if jsonb_array_length(p_blocks) not between 1 and 100 then
    return false;
  end if;
  for block in select value from jsonb_array_elements(p_blocks) loop
    if jsonb_typeof(block) is distinct from 'object' then
      return false;
    end if;
    case block->>'kind'
      when 'field' then
        field := block->>'field';
        format := block->>'format';
        if field is null or not (field = any(p_fields)) or
           (block ? 'format' and not coalesce(
             (field = 'date' and format in ('DD/MM', 'DD.MM.YYYY')) or
             (field = 'budget' and format = 'usd'), false
           )) then
          return false;
        end if;
      when 'text', 'separator' then
        if jsonb_typeof(block->'text') is distinct from 'string' or
           char_length(block->>'text') not between 1 and 256 then
          return false;
        end if;
      else
        return false;
    end case;
  end loop;
  return true;
end;
$$;

create function public.get_launch_name_templates(p_team uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.launch_access(p_team, 'view');
  return (
    select jsonb_build_object('version', version::text, 'campaign', campaign, 'catalog', catalog)
    from private.launch_name_templates
    where team_id = p_team
  );
end;
$$;

create function public.set_launch_name_templates(
  p_team uuid,
  p_expected_version text,
  p_key text,
  p_campaign jsonb,
  p_catalog jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  payload jsonb := jsonb_build_array(p_expected_version, p_campaign, p_catalog);
  receipt jsonb;
  saved private.launch_name_templates%rowtype;
begin
  perform private.launch_access(p_team, 'manage_metadata');

  if octet_length(payload::text) > 65536 or
     not private.launch_name_template_valid(p_campaign, array[
       'offer', 'buyer', 'social', 'accountSuffix', 'creative', 'catalogName', 'budget',
       'gender', 'age', 'advantagePlus', 'date', 'ordinal', 'adRange'
     ]) or
     not private.launch_name_template_valid(p_catalog, array[
       'creative', 'creativeCount', 'variant', 'ordinal', 'date', 'offer', 'buyer'
     ]) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;

  receipt := private.launch_request(p_team, p_key, 'name-templates', payload);
  if receipt is not null then
    return receipt;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_team::text || 'launch-defaults', 0)
  );
  select * into saved from private.launch_name_templates where team_id = p_team;
  if saved.version::text is distinct from p_expected_version then
    raise exception 'LAUNCH_VERSION_CONFLICT' using errcode = '40001';
  end if;

  insert into private.launch_name_templates as current_templates(team_id, campaign, catalog)
  values (p_team, p_campaign, p_catalog)
  on conflict (team_id) do update
  set campaign = excluded.campaign,
      catalog = excluded.catalog,
      version = current_templates.version + 1
  returning * into saved;

  receipt := jsonb_build_object('version', saved.version::text);
  perform private.launch_remember(p_team, p_key, 'name-templates', payload, receipt);
  return receipt;
end;
$$;

revoke all on function private.launch_name_template_valid(jsonb, text[]) from public, anon, authenticated;
revoke all on function public.get_launch_name_templates(uuid) from public, anon;
revoke all on function public.set_launch_name_templates(uuid, text, text, jsonb, jsonb) from public, anon;
grant execute on function public.get_launch_name_templates(uuid) to authenticated;
grant execute on function public.set_launch_name_templates(uuid, text, text, jsonb, jsonb) to authenticated;
