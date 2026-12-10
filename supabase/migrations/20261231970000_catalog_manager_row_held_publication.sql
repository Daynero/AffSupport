-- A catalog whose video link is held says so in the catalog manager's row.
--
-- Production 2026-12-10 (ETH): «Зберегти» in the publication dialog with the deferral switch off
-- wrote mode 'held' (the web no longer does), and the catalog's link stood still for ten days. The
-- manager's row said nothing: private.catalog_registry_video_publication (20261224230000) left out
-- every job in state 'held' and every policy that was not 'scheduled'.
--
-- What changes: a held policy whose current job is held comes back as
--   {due_at: null, time_zone: null, waiting_for_videos: false, job_state: 'held', blocked_reason}
-- which the released web already reads (a timeless row with a job state). A held link whose target
-- is gone (its videos canceled, its source removed: catalog_publication_target_observation says
-- 'unavailable') is left out: it has nothing left to publish, and the dialog offers no way back.
-- Every other answer stays exactly as it was.
--
-- One anchored patch of the definition in place; each anchor must be found exactly once.
-- Forward-only; ROLLBACK.md names the reverse. Applying it twice changes nothing.
begin;

do $held$
declare
  d text;
  wait_find text := $f$'waiting_for_videos', coalesce($f$;
  wait_repl text := $r$'waiting_for_videos', p.mode <> 'held' /* 20261231970000: a held link waits for nothing */ and coalesce($r$;
  join_find text := $f$and j.state not in ('published', 'superseded', 'held')$f$;
  join_repl text := $r$and (j.state not in ('published', 'superseded', 'held')
       or (p.mode = 'held' and j.state = 'held' and j.revision = p.revision)) /* 20261231970000 */$r$;
  where_find text := $f$and (p.mode = 'scheduled' or j.state in ('blocked', 'unknown'))$f$;
  where_repl text := $r$and (p.mode = 'scheduled' or j.state in ('blocked', 'unknown')
     -- 20261231970000: a held link is said in the row, unless nothing is left to publish.
     or (p.mode = 'held' and j.state = 'held'
         and coalesce(private.catalog_publication_target_observation(p.target_id)->>'state', 'unknown') <> 'unavailable'))$r$;
  n integer;
begin
  d := pg_catalog.pg_get_functiondef('private.catalog_registry_video_publication(uuid,uuid)'::regprocedure);
  if pg_catalog.strpos(d, '20261231970000') > 0 then return; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, wait_find, ''))) / pg_catalog.length(wait_find);
  if n <> 1 then raise exception 'PATCH_1231970_ANCHOR waiting_for_videos (found % times)', n; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, join_find, ''))) / pg_catalog.length(join_find);
  if n <> 1 then raise exception 'PATCH_1231970_ANCHOR job state (found % times)', n; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, where_find, ''))) / pg_catalog.length(where_find);
  if n <> 1 then raise exception 'PATCH_1231970_ANCHOR policy mode (found % times)', n; end if;
  execute pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(d,
    wait_find, wait_repl), join_find, join_repl), where_find, where_repl);
end $held$;

commit;
