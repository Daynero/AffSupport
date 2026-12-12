-- A scheduled round of an R2 catalog with «Перезашити» and a deferred video link failed at once:
-- «Файл змінився під час роботи» (SOURCE_CHANGED), next, 2026-12-05 09:00 Kyiv.
--
-- 1. private.freeze_catalog_round_variant_profile (20261207175000) gives a round the Drive
--    video-set protocol (catalogVideoProtocolVersion 1) when its profile re-stitches and either
--    asks for more than one variation or the catalog has a publication policy. drive-ops then
--    adopts the round (service_adopt_catalog_variant_round), and its first read,
--    service_initial_catalog_video_context_before_foreground, wants the video's Drive connection.
--    A video of an R2 space has none, so every such round ended SOURCE_CHANGED before it began.
--    An R2 space has no Drive video sets: its updater re-stitch is the spare video
--    (20261227200000) and its publication is the feed's own lane (20261226300000). Its rounds no
--    longer take the protocol; they run as every other round of the space (claim, non-video
--    context when a policy holds the video column, feed write).
--
-- 2. A policy saved from the manager for a catalog that had none (service_save_catalog_publication)
--    starts with legacy_delivery_unverified = true (the column default): on Drive the sheet is read
--    back first (catalog_initial_publication_checks) and only that adoption unblocks its job. An R2
--    catalog's feed is Soty's own file and nothing ever reads it back, so its job stayed blocked
--    as legacy_adoption_required for good. 20261226300000 already registers the policies of R2
--    creations as verified; now every policy of an R2 space starts verified, and the policies and
--    jobs already stuck this way are released (on Drive the adoption does the same:
--    20261207169000, 20261207290000).

begin;

-- 1. An R2 round never takes the Drive video-set protocol ----------------------------------------

create or replace function private.freeze_catalog_round_variant_profile()
returns trigger language plpgsql security definer set search_path = '' as $$
declare p public.team_catalog_update_profiles%rowtype;actor uuid;
begin
 select *into p from public.team_catalog_update_profiles where catalog_material_id=new.catalog_material_id and team_id=new.team_id for share;
 if p.catalog_material_id is null then return new;end if;
 actor:=auth.uid();
 if actor is null then actor:=nullif(current_setting('soty.catalog_video_actor',true),'')::uuid;end if;
 if actor is null then select coalesce(u.started_by,c.created_by,t.owner_id)into actor from public.team_product_catalogs c join public.teams t on t.id=c.team_id left join public.team_catalog_updaters u on u.team_id=c.team_id where c.material_id=new.catalog_material_id and c.team_id=new.team_id;end if;
 new.profile_version:=p.version;
 new.profile_snapshot:=coalesce(new.profile_snapshot,'{}'::jsonb)||jsonb_build_object('refreshImages',p.refresh_images,'refreshTexts',p.refresh_texts,'growProducts',p.grow_products,'randomLinkVariation',p.random_link_variation,'restitch',p.restitch,'videoVariantCount',p.video_variant_count);
 if p.restitch and not private.space_is_r2(new.team_id) and (p.video_variant_count>1 or exists(select 1 from private.catalog_video_publication_policies policy where policy.catalog_material_id=new.catalog_material_id and policy.team_id=new.team_id)) then new.profile_snapshot:=new.profile_snapshot||jsonb_build_object('catalogVideoProtocolVersion',1,'catalogVideoActorId',actor);end if;
 return new;
end;$$;
revoke all on function private.freeze_catalog_round_variant_profile() from public, anon, authenticated, service_role;

-- 2. A publication policy of an R2 space starts verified -----------------------------------------

create or replace function private.space_publication_policy_verified()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if private.space_is_r2(new.team_id) then new.legacy_delivery_unverified := false; end if;
  return new;
end;
$$;
revoke all on function private.space_publication_policy_verified() from public, anon, authenticated, service_role;
create trigger space_publication_policy_verified
  before insert on private.catalog_video_publication_policies
  for each row execute function private.space_publication_policy_verified();

-- The policies and jobs already left waiting for an adoption that never comes.
update private.catalog_video_publication_jobs j
   set state = 'waiting', blocked_reason = null, next_attempt_at = clock_timestamp()
  from private.catalog_video_publication_policies p
 where p.catalog_material_id = j.catalog_material_id and p.revision = j.revision
   and j.state = 'blocked' and j.blocked_reason = 'legacy_adoption_required'
   and private.space_is_r2(j.team_id);
update private.catalog_video_publication_policies
   set legacy_delivery_unverified = false
 where legacy_delivery_unverified and private.space_is_r2(team_id);

commit;
