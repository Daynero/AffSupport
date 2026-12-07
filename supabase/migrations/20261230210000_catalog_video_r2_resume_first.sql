-- R2 copies of catalog videos: a started copy resumes first, and copies run side by side
-- (perf/catalog-big, 2026-12-07).
--
-- Measured on beta (perf-bench, 3 variations): copies ran one at a time, and a copy that used its
-- 60 s invocation yielded with next_attempt_at = now, which put it behind every copy not yet begun
-- (claim orders by next_attempt_at, created_at). Its verification waited for all the others:
-- verifying at 123 s, ready at 236 s.
--
-- * The claim takes a started copy (an upload id or a state past planned) before any copy not yet
--   begun, then in the old order.
-- * A yielded copy keeps its place: next_attempt_at goes back to its creation, never later than
--   now.
-- * The worker now claims a second copy beside the first (Edge, same branch); the claim refuses
--   a fifth copy in flight across all workers, so parallel invocations do not stack on Drive.
--
-- Both functions are replaced in place with the same signatures and grants; an older worker
-- calls them unchanged.

begin;

create or replace function public.service_catalog_video_r2_claim(p_worker text) returns jsonb language plpgsql security definer set search_path='' as $$
declare c private.catalog_video_r2_copies%rowtype; cfg private.catalog_video_r2_config%rowtype; m public.team_materials%rowtype; conn public.team_drive_connections%rowtype; so public.space_objects%rowtype; at timestamptz:=clock_timestamp(); skipped integer:=0;
begin
 if p_worker is null or length(p_worker) not between 8 and 200 then raise exception 'INVALID_INPUT'; end if;
 select * into cfg from private.catalog_video_r2_config where singleton;
 if not cfg.enabled then return null; end if;
 perform pg_advisory_xact_lock(hashtextextended('catalog-video-r2-claim',0));
 -- perf/catalog-big: copies run side by side, at most this many at once across all workers.
 if (select count(*) from private.catalog_video_r2_copies
      where state in ('planned','uploading','verifying') and lease_until>at) >= 4 then
  return null;
 end if;
 loop
  select * into c from private.catalog_video_r2_copies where state in ('planned','uploading','verifying') and next_attempt_at<=at and (lease_until is null or lease_until<=at)
   -- perf/catalog-big: a copy already started resumes before any copy not yet begun.
   order by (state='planned' and upload_id is null),next_attempt_at,created_at limit 1 for update skip locked;
  if not found then return null; end if;
  exit when not private.catalog_video_r2_unwanted(c) or skipped>=50;
  perform private.catalog_video_r2_cancel(c);
  skipped:=skipped+1;
 end loop;
 if private.catalog_video_r2_unwanted(c) then return null; end if;
 if c.attempts>=cfg.max_claim_attempts then
  update private.catalog_video_r2_copies set state='failed',last_error='VIDEO_R2_INTERRUPTED',lease_owner=null,lease_until=null,fence=fence+1 where id=c.id;
  insert into private.catalog_video_r2_purges(team_ref,copy_ref,object_key,upload_id,reason) values(c.team_id,c.id,c.object_key,c.upload_id,'failed_upload') on conflict(object_key) do nothing;
  perform private.catalog_video_r2_journal_write(c.team_id,c.id,c.requested_by_catalog,c.source_material_id,null,'failed','VIDEO_R2_INTERRUPTED');
  if c.requested_by_catalog is not null then perform private.catalog_video_r2_signal(c.requested_by_catalog); end if;
  return null;
 end if;
 select * into m from public.team_materials where id=c.source_material_id and lifecycle='active';
 if found and m.space_object_id is not null then
  -- 057: a file of an R2 space. Its object must be this space's committed original.
  select o.* into so from public.space_objects o join public.teams t on t.id=o.team_id
   where o.id=m.space_object_id and o.team_id=c.team_id and o.kind='original' and o.state='committed'
     and t.storage_backend='r2';
 elsif found then select * into conn from public.team_drive_connections where id=m.connection_id and state='connected'; end if;
 if m.id is null or (so.id is null and (conn.id is null or m.drive_file_id is null)) then
  update private.catalog_video_r2_copies set state='failed',last_error='VIDEO_R2_SOURCE_UNAVAILABLE',lease_owner=null,lease_until=null,fence=fence+1 where id=c.id;
  insert into private.catalog_video_r2_purges(team_ref,copy_ref,object_key,upload_id,reason) values(c.team_id,c.id,c.object_key,c.upload_id,'failed_upload') on conflict(object_key) do nothing;
  perform private.catalog_video_r2_journal_write(c.team_id,c.id,c.requested_by_catalog,c.source_material_id,null,'failed','VIDEO_R2_SOURCE_UNAVAILABLE');
  if c.requested_by_catalog is not null then perform private.catalog_video_r2_signal(c.requested_by_catalog); end if;
  return null;
 end if;
 update private.catalog_video_r2_copies set lease_owner=p_worker,lease_until=at+interval '90 seconds',fence=fence+1,attempts=attempts+1 where id=c.id returning * into c;
 if so.id is not null then
  return jsonb_build_object(
   'copyId',c.id,'teamId',c.team_id,'fence',c.fence,'state',c.state,'objectKey',c.object_key,'sizeBytes',c.size_bytes,'mime',c.mime,'partBytes',c.part_bytes,
   'sourceMd5',c.source_md5,'uploadId',c.upload_id,'sourceVersion',c.source_version,'attempts',c.attempts,
   'catalogMaterialId',c.requested_by_catalog,'sourceMaterialId',c.source_material_id,'connectionId',null,'credentialId',null,
   'rootFolderId',null,'fileId',so.content_id,'resourceKey',null,'publicOrigin',cfg.public_origin,'sourceKind','space',
   'parts',coalesce((select jsonb_agg(jsonb_build_object('partNumber',p.part_number,'sizeBytes',p.size_bytes,'sha256',p.sha256,'etag',p.etag,'verifiedBy',p.verified_by) order by p.part_number) from private.catalog_video_r2_parts p where p.copy_id=c.id),'[]'::jsonb));
 end if;
 return jsonb_build_object(
  'copyId',c.id,'teamId',c.team_id,'fence',c.fence,'state',c.state,'objectKey',c.object_key,'sizeBytes',c.size_bytes,'mime',c.mime,'partBytes',c.part_bytes,
  'sourceMd5',c.source_md5,'uploadId',c.upload_id,'sourceVersion',c.source_version,'attempts',c.attempts,
  'catalogMaterialId',c.requested_by_catalog,'sourceMaterialId',c.source_material_id,'connectionId',conn.id,'credentialId',conn.credential_id,
  'rootFolderId',conn.root_folder_id,'fileId',m.drive_file_id,'resourceKey',m.resource_key,'publicOrigin',cfg.public_origin,
  'parts',coalesce((select jsonb_agg(jsonb_build_object('partNumber',p.part_number,'sizeBytes',p.size_bytes,'sha256',p.sha256,'etag',p.etag,'verifiedBy',p.verified_by) order by p.part_number) from private.catalog_video_r2_parts p where p.copy_id=c.id),'[]'::jsonb));
end $$;
revoke all on function public.service_catalog_video_r2_claim(text) from public,anon,authenticated;
grant execute on function public.service_catalog_video_r2_claim(text) to service_role;

create or replace function public.service_catalog_video_r2_yield(p_copy uuid, p_worker text, p_fence bigint)
returns void language plpgsql security definer set search_path to '' as $$
begin
 update private.catalog_video_r2_copies
    set lease_owner=null,lease_until=null,next_attempt_at=least(clock_timestamp(),created_at)
  where id=p_copy and lease_owner=p_worker and fence=p_fence and state in ('planned','uploading','verifying');
 if not found then raise exception 'LEASE_MISMATCH'; end if;
end $$;
revoke all on function public.service_catalog_video_r2_yield(uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.service_catalog_video_r2_yield(uuid,text,bigint) to service_role;

commit;
