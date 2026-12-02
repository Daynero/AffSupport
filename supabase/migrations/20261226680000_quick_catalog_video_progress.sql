-- 079 (beta 2026-12-02): a quick catalog with re-stitch waits for the agent's variations. The
-- row showed only «waiting for the catalog», and every pass while the variations were made spent
-- a claim as LAUNCH_RESULT_UNCERTAIN. The worker now settles that wait as a yield and notes how
-- many variations are ready; the receipt hands it to the row as videoProgress {done, total}.

alter table private.quick_catalog_rows
  add column if not exists video_done integer check (video_done >= 0),
  add column if not exists video_total integer check (video_total > 0);

create function public.service_note_quick_catalog_row_progress(
  p_attempt uuid, p_ordinal integer, p_owner uuid, p_done integer, p_total integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_done is null or p_total is null or p_total < 1 or p_done < 0 or p_done > p_total then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  update private.quick_catalog_rows
     set video_done = p_done, video_total = p_total
   where attempt_id = p_attempt and ordinal = p_ordinal
     and state = 'running' and lease_owner = p_owner;
  return found;
end;
$$;

revoke all on function public.service_note_quick_catalog_row_progress(uuid, integer, uuid, integer, integer)
  from public, anon, authenticated;
grant execute on function public.service_note_quick_catalog_row_progress(uuid, integer, uuid, integer, integer)
  to service_role;

create or replace function private.quick_catalog_receipt(p_attempt uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', a.id, 'attemptKey', a.attempt_key, 'canceled', a.canceled_at is not null,
    'rows', case when a.canceled_at is not null then '[]'::jsonb else coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'ordinal', r.ordinal, 'state', r.state, 'catalogId', r.catalog_id, 'errorCode', r.error_code,
          'name', m.name, 'url', case when m.id is not null and r.state = 'ready' then c.sheet_url end,
          'videoProgress', case when r.state in ('pending', 'running') and r.video_total is not null
            then jsonb_build_object('done', r.video_done, 'total', r.video_total) end
        ) order by r.ordinal
      ) from private.quick_catalog_rows r
      left join public.team_product_catalogs c on c.team_id = r.team_id and c.material_id = r.catalog_id
      left join public.team_materials m on m.team_id = r.team_id and m.id = c.material_id
        and m.lifecycle = 'active'
      where r.attempt_id = a.id
    ), '[]'::jsonb) end
  )
  from private.quick_catalog_attempts a where a.id = p_attempt;
$$;
