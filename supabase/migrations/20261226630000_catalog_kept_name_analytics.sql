-- 079 US4 (T014): the read-only evidence that a rename kept the old name, by
-- which path, and where that name is used now. No names: only the closed
-- places (campaign, link, sub), the opaque ids and the time it was kept.
--
-- path: 'rename_command' — kept by a confirmed Drive rename (its operation);
--       'direct'         — kept by any other rename of the material (R2
--                          mutation, sync), see catalog_keep_used_name_on_rename.
-- places are current usage, not usage at the time of the rename: an empty
-- array means the name is kept but nothing uses it any longer.

create view public.analytics_catalog_kept_names with (security_barrier = true) as
  select a.team_id,
         a.material_id,
         a.operation_id,
         case when a.operation_id is null then 'direct' else 'rename_command' end as path,
         a.confirmed_at as kept_at,
         private.catalog_name_usage(a.team_id, a.material_id, a.name) as places
    from private.catalog_name_aliases a;

revoke all on public.analytics_catalog_kept_names from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'wishly_analytics_ro') then
    grant select on public.analytics_catalog_kept_names to wishly_analytics_ro;
    -- A function a view calls is checked against the reader.
    grant execute on function private.catalog_name_usage(uuid, uuid, text) to wishly_analytics_ro;
  end if;
end
$$;
