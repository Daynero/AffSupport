-- Owner, 2026-12-04: a launch card has room to spare; the creatives of the launch go there as a
-- row of small pictures (the source files from the explorer), scrolling sideways. The list said
-- only the draft's first file (`sourceMaterialId`) and how many there are; it now says which,
-- in order: `creativeMaterialIds`, from the same config `creativeCount` counts (the generated
-- revision once there is one, the draft before), at most 24 — the card's row is for a glance,
-- the launch itself shows them all.
--
-- Additive: one key in the card, patched at one seam that refuses to apply if it has moved.
-- Rollback: see ROLLBACK.md.
begin;

create or replace function private.launch_card_creative_ids(p_config jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(
    (select jsonb_agg(c.value->>'materialId' order by c.ordinality)
       from (select x.value, x.ordinality
               from jsonb_array_elements(
                      case when jsonb_typeof(p_config->'creatives') = 'array' then p_config->'creatives' else '[]'::jsonb end
                    ) with ordinality as x(value, ordinality)
              where jsonb_typeof(x.value) = 'object'
                and x.value->>'materialId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              order by x.ordinality
              limit 24) c),
    case when p_config->>'materialId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then jsonb_build_array(p_config->>'materialId') else '[]'::jsonb end
  );
$$;
revoke all on function private.launch_card_creative_ids(jsonb) from public, anon, authenticated, service_role;

do $patch$
declare
  d text;
  seam text := $find$'sourceMaterialId', l.draft_config->>'materialId',$find$;
begin
  select pg_get_functiondef('private.list_launches_pre_assignment(uuid,jsonb,integer)'::regprocedure) into d;
  if strpos(d, 'creativeMaterialIds') > 0 then return; end if;
  if (length(d) - length(replace(d, seam, ''))) / length(seam) <> 1 then
    raise exception 'LAUNCH_CARD_SEAM_CHANGED';
  end if;
  d := replace(d, seam, seam || $add$
        'creativeMaterialIds', private.launch_card_creative_ids(case when r.id is not null then r.config else l.draft_config end),$add$);
  execute d;
end $patch$;

commit;
