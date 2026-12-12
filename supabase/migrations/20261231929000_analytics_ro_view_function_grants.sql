-- The read-only analytics role could not read three views it holds SELECT on.
-- A function a view calls is checked against the reader, not the view owner:
-- the reader needs EXECUTE on it, and a SQL or plpgsql body that is parsed at
-- call time resolves its own `private.` references as the reader too, which
-- needs USAGE on schema private. The role has no USAGE there and gets none
-- here; it gets only the two missing EXECUTE grants, and the one function whose
-- body calls into private runs as its owner instead.
--
-- 1. public.analytics_space_storage calls private.space_capacity_bytes(uuid)
--    (security definer already): EXECUTE was never granted to the role.
-- 2. public.analytics_catalog_video_r2_copies calls
--    private.catalog_video_r2_size_bucket(bigint): EXECUTE was never granted.
-- 3. public.analytics_catalog_generations calls
--    private.catalog_creative_diagnostics_v1(jsonb), whose body calls
--    private.catalog_diagnostic_int_v1. The role holds EXECUTE on both
--    (20261221190000), but the body is parsed when the reader calls it, so the
--    nested `private.` name fails with "permission denied for schema private".
--    The function is immutable, reads no table and only reshapes its jsonb
--    argument, and nothing but this view calls it. As security definer with the
--    empty search_path it already has, its body resolves as the owner. It was
--    never inlined (a SET clause already prevents that), so plans do not change.
begin;

alter function private.catalog_creative_diagnostics_v1(jsonb) security definer;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'wishly_analytics_ro') then
    -- A function a view calls is checked against the reader.
    grant execute on function private.space_capacity_bytes(uuid) to wishly_analytics_ro;
    grant execute on function private.catalog_video_r2_size_bucket(bigint) to wishly_analytics_ro;
  end if;
end
$$;

commit;
