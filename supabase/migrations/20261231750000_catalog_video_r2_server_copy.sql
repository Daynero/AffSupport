-- A part of an R2 catalog video copy taken server-side from its R2 space (feat/r2-server-copy,
-- 2026-12-08; coordinator: «R2→R2 UploadPartCopy, verified_by='server_copy'»).
--
-- Prod 2026-12-08: every byte of a copy went through the Edge function three times (read from
-- the space, upload to staging, read back to prove it), ~20-25 s and up to 2 s of CPU a copy, so
-- copies queued for up to 29 minutes and the CPU limit killed some of them. The space bucket and
-- the catalog staging bucket are on one account under one token (readSpaceR2Config without its
-- own keys), so a part can be copied inside R2 (UploadPartCopy, source pinned by its ETag): no
-- byte passes through the function.
--
-- The proof stays the one a space copy already has (20261226210000, `space-1`): the copy's parts
-- are the space object's parts, the MD5 of each must give back the object's content id and its
-- ETag. For a copied part that MD5 is the ETag R2 computed from the bytes it wrote — the same
-- kind of MD5 the space's own content id is built from (ListParts at commit). A copied part has
-- no SHA-256 (nothing here read it), so its `sha256` is null and it is never read back.
--
-- 1. `private.catalog_video_r2_parts`: `verified_by` may be 'server_copy', and then `sha256` is
--    null and `etag` is the quoted part MD5; any other part keeps its SHA-256.
-- 2. `service_catalog_video_r2_part` takes such a part only for a copy of a space file.
-- 3. `service_catalog_video_r2_verification_advance` (space-1) holds each copied part's digest to
--    its ETag, and the last advance's MD5 to the digests themselves.
--
-- Same signatures and grants. Rollback: ROLLBACK.md (only while no 'server_copy' part exists).
begin;

alter table private.catalog_video_r2_parts drop constraint if exists catalog_video_r2_parts_verified_by_check;
alter table private.catalog_video_r2_parts drop constraint if exists catalog_video_r2_parts_sha256_check;
alter table private.catalog_video_r2_parts alter column sha256 drop not null;
alter table private.catalog_video_r2_parts add constraint catalog_video_r2_parts_verified_by_check
  check (verified_by in ('provider_checksum', 'readback', 'server_copy'));
alter table private.catalog_video_r2_parts add constraint catalog_video_r2_parts_sha256_check
  check (
    case when verified_by = 'server_copy'
      then sha256 is null and etag ~ '^"[0-9a-f]{32}"$'
      else sha256 is not null and sha256 ~ '^[0-9a-f]{64}$'
    end
  );

create or replace function public.service_catalog_video_r2_part(p_copy uuid,p_worker text,p_fence bigint,p_part integer,p_size integer,p_sha256 text,p_etag text,p_verified_by text,p_duration_ms bigint default null) returns void language plpgsql security definer set search_path='' as $$
declare c private.catalog_video_r2_copies%rowtype; inserted integer;
begin
 if p_verified_by is null or p_verified_by not in ('provider_checksum','readback','server_copy') then raise exception 'INVALID_INPUT'; end if;
 if (p_verified_by='server_copy') <> (p_sha256 is null) or (p_verified_by='server_copy' and (p_etag is null or p_etag !~ '^"[0-9a-f]{32}"$')) then raise exception 'INVALID_INPUT'; end if;
 select * into c from private.catalog_video_r2_copies where id=p_copy and lease_owner=p_worker and fence=p_fence and lease_until>clock_timestamp() and state='uploading' for update;
 if not found then raise exception 'LEASE_MISMATCH'; end if;
 -- Only a space object is copied inside R2; a Drive file has no bucket to copy from.
 if p_verified_by='server_copy' and not private.catalog_video_r2_space_source(c.source_material_id) then raise exception 'INVALID_INPUT'; end if;
 if p_part is null or p_part<1 or p_part>ceil(c.size_bytes::numeric/c.part_bytes) or p_size is distinct from least(c.part_bytes,c.size_bytes-(p_part-1)::bigint*c.part_bytes) then raise exception 'INVALID_INPUT'; end if;
 insert into private.catalog_video_r2_parts(copy_id,part_number,size_bytes,sha256,etag,verified_by) values(p_copy,p_part,p_size,lower(p_sha256),p_etag,p_verified_by) on conflict(copy_id,part_number) do nothing;
 get diagnostics inserted=row_count;
 if not exists(select 1 from private.catalog_video_r2_parts where copy_id=p_copy and part_number=p_part and size_bytes=p_size and sha256 is not distinct from lower(p_sha256) and etag=p_etag and verified_by=p_verified_by) then raise exception 'VIDEO_R2_CHECKSUM_MISMATCH'; end if;
 update private.catalog_video_r2_copies set attempts=case when inserted=1 then 0 else attempts end,lease_until=clock_timestamp()+interval '90 seconds' where id=p_copy;
 if inserted=1 then perform private.catalog_video_r2_journal_write(c.team_id,c.id,c.requested_by_catalog,c.source_material_id,null,'part_verified',null,null,p_verified_by,p_size,p_duration_ms); end if;
end $$;
revoke all on function public.service_catalog_video_r2_part(uuid,text,bigint,integer,integer,text,text,text,bigint) from public,anon,authenticated;
grant execute on function public.service_catalog_video_r2_part(uuid,text,bigint,integer,integer,text,text,text,bigint) to service_role;

create or replace function public.service_catalog_video_r2_verification_advance(p_copy uuid,p_worker text,p_fence bigint,p_etag text,p_manifest jsonb,p_previous_parts integer,p_hash_state jsonb,p_final_md5 text default null) returns void language plpgsql security definer set search_path='' as $$
declare c private.catalog_video_r2_copies%rowtype; v private.catalog_video_r2_verification%rowtype; expected_bytes bigint; last_part boolean; digests bytea;
begin
 select * into c from private.catalog_video_r2_copies where id=p_copy and lease_owner=p_worker and fence=p_fence and lease_until>clock_timestamp() and state='verifying' for update;
 if not found then raise exception 'LEASE_MISMATCH'; end if;
 select * into v from private.catalog_video_r2_verification where copy_id=p_copy for update;
 if not found or v.parts_checked is distinct from p_previous_parts or v.staging_etag is distinct from p_etag or v.manifest is distinct from p_manifest or v.manifest<>private.catalog_video_r2_manifest(p_copy) or v.source_md5 is distinct from c.source_md5 or v.final_md5 is not null then raise exception 'LEASE_MISMATCH'; end if;
 select coalesce(sum(size_bytes),0) into expected_bytes from private.catalog_video_r2_parts where copy_id=p_copy and part_number<=p_previous_parts+1;
 last_part:=p_previous_parts+1=jsonb_array_length(v.manifest);
 if p_hash_state is not null and jsonb_typeof(p_hash_state)='object' and (p_hash_state->>'version')='space-1' then
  -- 057: a multipart space source: the MD5 of each source part proven so far, 16 bytes each.
  if not private.catalog_video_r2_space_source(c.source_material_id) or expected_bytes<=v.bytes_checked
     or (p_hash_state->>'bytes') is distinct from expected_bytes::text or jsonb_typeof(p_hash_state->'digests') is distinct from 'string'
     or length(p_hash_state->>'digests')>4*ceil(16.0*(p_previous_parts+1)/3) or pg_column_size(p_hash_state)>8192
     or (select count(*) from jsonb_object_keys(p_hash_state))<>3 then raise exception 'INVALID_INPUT'; end if;
  begin
   digests:=decode(p_hash_state->>'digests','base64');
  exception when others then raise exception 'INVALID_INPUT';
  end;
  if length(digests)<>16*(p_previous_parts+1) then raise exception 'INVALID_INPUT'; end if;
  -- feat/r2-server-copy: a part copied inside R2 was never read here; its digest is the MD5 R2
  -- computed from the bytes it wrote, and nothing else.
  if exists(select 1 from private.catalog_video_r2_parts p
             where p.copy_id=p_copy and p.part_number<=p_previous_parts+1 and p.verified_by='server_copy'
               and substring(digests from 16*(p.part_number-1)+1 for 16)<>decode(substring(p.etag from 2 for 32),'hex')) then
   raise exception 'VIDEO_R2_CHECKSUM_MISMATCH';
  end if;
  -- The ETag of a multipart object is MD5 over its part MD5s: the last digest list must give it.
  if last_part and p_final_md5 is distinct from md5(digests) then raise exception 'VIDEO_R2_CHECKSUM_MISMATCH'; end if;
 else
  -- Whole-file MD5 (Drive, or a single-part space object): a copied part cannot be part of it.
  if exists(select 1 from private.catalog_video_r2_parts p where p.copy_id=p_copy and p.verified_by='server_copy') then raise exception 'VIDEO_R2_CHECKSUM_MISMATCH'; end if;
  if expected_bytes<=v.bytes_checked or p_hash_state is null or jsonb_typeof(p_hash_state)<>'object' or (p_hash_state->>'version') is distinct from '1' or (p_hash_state->>'bytes') is distinct from expected_bytes::text or jsonb_typeof(p_hash_state->'state') is distinct from 'array' or jsonb_typeof(p_hash_state->'tail') is distinct from 'array' then raise exception 'INVALID_INPUT'; end if;
  if jsonb_array_length(p_hash_state->'state')<>4 or jsonb_array_length(p_hash_state->'tail')<>mod(expected_bytes,64) or pg_column_size(p_hash_state)>4096 then raise exception 'INVALID_INPUT'; end if;
  if exists(select 1 from jsonb_array_elements(p_hash_state->'state') x where jsonb_typeof(x)<>'number' or x::text !~ '^[0-9]+$' or (x::text)::numeric>4294967295) or exists(select 1 from jsonb_array_elements(p_hash_state->'tail') x where jsonb_typeof(x)<>'number' or x::text !~ '^[0-9]+$' or (x::text)::numeric>255) then raise exception 'INVALID_INPUT'; end if;
 end if;
 if (last_part and p_final_md5 is distinct from v.source_md5) or (not last_part and p_final_md5 is not null) then raise exception 'VIDEO_R2_CHECKSUM_MISMATCH'; end if;
 update private.catalog_video_r2_verification set parts_checked=p_previous_parts+1,bytes_checked=expected_bytes,hash_state=p_hash_state,final_md5=p_final_md5,updated_at=clock_timestamp() where copy_id=p_copy;
 update private.catalog_video_r2_copies set attempts=0,lease_until=clock_timestamp()+interval '90 seconds' where id=p_copy;
end $$;
revoke all on function public.service_catalog_video_r2_verification_advance(uuid,text,bigint,text,jsonb,integer,jsonb,text) from public,anon,authenticated;
grant execute on function public.service_catalog_video_r2_verification_advance(uuid,text,bigint,text,jsonb,integer,jsonb,text) to service_role;

commit;
