-- A round of a catalog whose video publication a person holds does not re-stitch.
--
-- Production 2026-12-10, catalog e8cede75: a person saved the publication as 'held' in the
-- dialog. A new round copies the policy's mode (20261226880000 keeps a person's hold), so from
-- then on every scheduled round would have had a computer re-stitch its videos, saved them as the
-- held target, written the table — and waited for a publication that the hold forbids. With an
-- hourly schedule that is 24 sets of videos a day that nobody publishes, each replaced by the
-- next.
--
-- Now such a round is not adopted for re-stitching at all. At adoption it takes the path a round
-- takes when its videos are deferred (20261230620000): the snapshot is released for the ordinary
-- write with `video_deferred_at` set, the worker writes texts, images and IDs, and
-- `service_complete_catalog_update` ends it `partial`, `videoReplaced = false` — at the write, not
-- a minute later. No request, no set, no computer time, and the person's hold is not touched.
-- The reason goes with the result: `actual_changes._videoKeptReason = 'PUBLICATION_HELD'`.
-- The key begins with `_`: between adoption and the end the worker records the visible summary
-- (`service_record_catalog_update_changes`, 20261207210000), which replaces `actual_changes` and
-- keeps only the keys that begin with `_`; the completion then merges `videoReplaced` in.
-- When the person lifts the hold, the next round re-stitches and publishes as before.
--
-- Why not «re-stitch, then close»: the set would be made only to be replaced by the next round's;
-- the one case where it is of use — the person lifts the hold and the last set is published at
-- once — costs a computer's work every round to save one interval once.
--
-- A hold placed while a round is already under way (the 21 seconds of e8cede75), and a round
-- accepted by a person with a variant count (`service_accept_catalog_updater_variants`, not
-- patched: the person asked for those videos), end through `private.close_stalled_catalog_rounds`
-- (20261231931000) on its next pass, with the same reason.
--
-- A round that adds products is the exception and re-stitches as before. Its new rows come only
-- with its own video set (`private.catalog_nonvideo_update_context`, 20261207178000: growth needs
-- «the exact new pending recipe»), so without the set the ordinary write would answer
-- CATALOG_PUBLICATION_PENDING on every try and the round would fail on every slot. Only a catalog
-- whose publication target is 'source' grows without a set (20261231810000) and keeps the short
-- path. The growing round then ends through the pass of 20261231931000 like the two above.
--
-- The catch-up of a deferred round (`private.open_catalog_video_catchups`, 20261230640000) opens
-- a round only to re-stitch. Under a hold that round would re-stitch nothing, so the catch-up
-- leaves a held catalog alone; it takes it again when the hold is lifted.
--
-- Two seams, each found in the live body (a seam that moved stops the migration):
-- `public.service_adopt_catalog_variant_round(uuid,uuid,uuid,uuid,uuid)` and
-- `private.open_catalog_video_catchups(integer)`. Additive and idempotent.

begin;

create or replace function private.keep_held_catalog_round_video(p_attempt uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare n private.catalog_variant_round_snapshots%rowtype;
  a public.team_catalog_update_attempts%rowtype;
begin
  -- The caller (adoption) holds the updater, the item and the attempt, in that order.
  select * into a from public.team_catalog_update_attempts where attempt_id = p_attempt for update;
  select * into n from private.catalog_variant_round_snapshots where attempt_id = p_attempt for update;
  if a.attempt_id is null or n.attempt_id is null or a.result <> 'running' then
    raise exception 'WRONG_STATE' using errcode = '55000';
  end if;
  update private.catalog_variant_round_snapshots
     set regular_released = true, video_deferred_at = clock_timestamp(), failure_code = null
   where attempt_id = p_attempt;
  update public.team_catalog_update_attempts
     set failure_code = null,
         actual_changes = coalesce(actual_changes, '{}'::jsonb)
           || jsonb_build_object('_videoKeptReason', 'PUBLICATION_HELD')
   where attempt_id = p_attempt;
  update public.team_catalog_updater_items
     set lease_owner = null, lease_expires_at = null, next_attempt_at = clock_timestamp()
   where catalog_material_id = n.catalog_material_id and team_id = n.team_id
     and round_due_at = a.round_due_at;
  insert into public.team_catalog_events (team_id, material_id, event_kind)
  values (n.team_id, n.catalog_material_id, 'sync_state');
  -- The shape of a round that is not adopted (private.note_catalog_variant_round_wait): the edge
  -- counts it as blocked and goes on.
  return jsonb_build_object('outcome', 'blocked', 'failureCode', 'PUBLICATION_HELD',
    'requestId', p_attempt);
end $$;
revoke all on function private.keep_held_catalog_round_video(uuid)
  from public, anon, authenticated, service_role;

-- The round adds products and its catalog's publication target is a video set: the new rows come
-- only with the round's own set, so the round has to re-stitch whatever the publication's mode.
create or replace function private.catalog_round_needs_its_set(p_attempt uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select coalesce((a.profile_snapshot ->> 'growProducts')::boolean, false)
       and not exists (
         select 1 from private.catalog_video_publication_policies as p
         join private.catalog_publication_targets as t on t.id = p.target_id and t.team_id = p.team_id
         where p.catalog_material_id = a.catalog_material_id and p.team_id = a.team_id
           and t.kind = 'source')
    from public.team_catalog_update_attempts as a where a.attempt_id = p_attempt), false)
$$;
revoke all on function private.catalog_round_needs_its_set(uuid)
  from public, anon, authenticated, service_role;

do $patch$
declare d text;
 needle constant text := $find$ if not private.team_workspace_allowed(p_team)then return private.note_catalog_variant_round_wait(p_attempt,'PERMISSION_DENIED');end if;$find$;
begin
 select pg_get_functiondef('public.service_adopt_catalog_variant_round(uuid,uuid,uuid,uuid,uuid)'::regprocedure) into d;
 if strpos(d,'keep_held_catalog_round_video')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then
  raise exception 'CATALOG_ADOPT_HOLD_SEAM_MOVED';
 end if;
 d:=replace(d,needle,needle||$add$
 -- 20261231934000: a person holds the publication; the round keeps the video and does not re-stitch.
 -- A round that adds products needs its own set and is adopted as before.
 if snap.source_kind='updater' and private.catalog_publication_held_by_person(p_catalog) and not private.catalog_round_needs_its_set(p_attempt) then return private.keep_held_catalog_round_video(p_attempt);end if;$add$);
 execute d;
end $patch$;

do $catchup$
declare d text;
 needle constant text := $find$    and p.restitch and not private.space_is_r2(s.team_id) and private.team_workspace_allowed(s.team_id)$find$;
begin
 select pg_get_functiondef('private.open_catalog_video_catchups(integer)'::regprocedure) into d;
 if strpos(d,'catalog_publication_held_by_person')>0 then return;end if;
 if (length(d)-length(replace(d,needle,'')))/length(needle)<>1 then
  raise exception 'CATALOG_CATCHUP_HOLD_SEAM_MOVED';
 end if;
 d:=replace(d,needle,needle||$add$
    -- 20261231934000: under a person's hold the catch-up round would re-stitch nothing.
    and not private.catalog_publication_held_by_person(s.catalog_material_id)$add$);
 execute d;
end $catchup$;

commit;
