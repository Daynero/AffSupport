-- Vady a78c4de6: a publication the lane blocked kept no reason. `service_defer_catalog_publication`
-- and `service_settle_catalog_publication` take none, so the page said only that writing had
-- stopped and Vady grouped every such job as `blocked:none`.
--
-- The lane notes its reason right after it blocks a job (catalog-updater/publication-authority.ts).
-- A function of its own, so neither signature changes and either deploy order works. The column's
-- check keeps the reasons to the known ones.
--
-- Forward-only.
begin;

create function public.service_note_catalog_publication_block(p_job uuid, p_reason text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if p_job is null or p_reason is null then raise exception 'INVALID_INPUT' using errcode = '22023'; end if;
  update private.catalog_video_publication_jobs set blocked_reason = p_reason
   where id = p_job and state = 'blocked';
  return found;
end;
$$;
revoke all on function public.service_note_catalog_publication_block(uuid, text) from public, anon, authenticated;
grant execute on function public.service_note_catalog_publication_block(uuid, text) to service_role;

commit;
