-- «Оновити запуск» keeps the result edits the person chose to keep.
--
-- A new generated revision was always written without `result_overrides`, so a campaign name or an
-- advertising link corrected by hand was gone after the next generation, without a word. The page
-- now lists those edits before the press; the ones left ticked ride in the preview
-- (`carryOverrides`) and are written with the revision itself, so they do not depend on the page
-- staying open while the generation runs. Revisions are immutable, hence at the insert.
--
-- Only what still has a place is taken: the advertising link, and campaign names of ordinals the
-- new revision has. Whether a name still belongs to its campaign is the page's question to the
-- person (it does not offer names once the number of campaigns changed); a catalog's own link and
-- name are never carried, because the generation makes another catalog.
--
-- Order: this migration first, drive-ops after it. A drive-ops before it sends no `carryOverrides`
-- and gets the empty edits it always got. No table, column or row changes; twice changes nothing.
-- ROLLBACK.md names the reverse steps.
begin;

create or replace function private.launch_carried_overrides(p_carry jsonb, p_campaigns integer)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare k text; v jsonb;
begin
  if p_carry is null then return '{}'::jsonb; end if;
  if jsonb_typeof(p_carry) <> 'object' or octet_length(p_carry::text) > 262144 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  for k, v in select key, value from jsonb_each(p_carry) loop
    if k = 'advertisingUrl' then
      -- The checks of save_launch_overrides, and two of the page's: a link with a backslash or
      -- with credentials would be written into a revision that the page then refuses to read.
      if jsonb_typeof(v) <> 'string' or char_length(v #>> '{}') not between 1 and 8192
         or (v #>> '{}') ~ '[[:cntrl:]]' then
        raise exception 'INVALID_INPUT' using errcode = '22023';
      end if;
      if (v #>> '{}') !~* '^https?://[^/[:space:]?#]+' or (v #>> '{}') ~ '[[:space:]\\]'
         or (v #>> '{}') ~ '^[^/]*//[^/?#]*@' then
        raise exception 'LAUNCH_URL_INVALID' using errcode = '22023';
      end if;
    elsif k = 'campaigns' then
      if jsonb_typeof(v) <> 'object' then
        raise exception 'INVALID_INPUT' using errcode = '22023';
      end if;
      if exists (
        select 1 from jsonb_each(v) c
         where case
           when c.key !~ '^[1-9][0-9]{0,2}$' or jsonb_typeof(c.value) <> 'object' then true
           else c.key::integer > p_campaigns
             or c.value - 'name' <> '{}'::jsonb
             or jsonb_typeof(c.value -> 'name') is distinct from 'string'
             or char_length(c.value ->> 'name') not between 1 and 2000
             or (c.value ->> 'name') ~ '[[:cntrl:]]'
         end
      ) then
        raise exception 'INVALID_INPUT' using errcode = '22023';
      end if;
    else
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
  end loop;
  return p_carry;
end;
$$;
revoke all on function private.launch_carried_overrides(jsonb, integer)
  from public, anon, authenticated, service_role;

do $accept$
declare
  d text := pg_get_functiondef(
    'public.service_accept_launch_generation_unfenced(uuid,uuid,uuid,text,text,text,jsonb,jsonb,jsonb)'::regprocedure);
  columns constant text := 'config,sources,original_url,generated_url,sub_values,created_by)';
  vals constant text := $s$p_preview->>'advertisingUrl',p_preview->'subValues',p_actor);$s$;
begin
  if strpos(d, 'launch_carried_overrides') = 0 then
    if length(d) - length(replace(d, columns, '')) <> length(columns)
       or length(d) - length(replace(d, vals, '')) <> length(vals) then
      raise exception 'LAUNCH_CARRY_SEAM_MISSING';
    end if;
    execute replace(replace(d, columns,
      'config,sources,original_url,generated_url,sub_values,result_overrides,created_by)'), vals,
      $r$p_preview->>'advertisingUrl',p_preview->'subValues',private.launch_carried_overrides(p_preview->'carryOverrides',(p_config->>'campaignCount')::integer),p_actor);$r$);
  end if;
end
$accept$;

commit;
