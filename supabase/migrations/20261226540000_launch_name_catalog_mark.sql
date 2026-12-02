-- 079: the campaign name template gains `catalogMark` — `-c` when the launch is made with a
-- catalog, nothing otherwise. The built-in name always wrote it that way; a template could only
-- write a literal `-c` into every name, catalog or not. Only the accepted field list changes.
begin;

create or replace function public.set_launch_name_templates(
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
       'offer', 'buyer', 'social', 'accountSuffix', 'creative', 'catalogMark', 'catalogName', 'budget',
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
    raise exception 'LAUNCH_VERSION_CONFLICT' using errcode = 'PT409';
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

commit;
