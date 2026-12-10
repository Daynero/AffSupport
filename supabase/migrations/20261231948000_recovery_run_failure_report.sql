-- Beta 2026-12-10 (and production, same code): a member's Soty took a space's background job, the
-- run failed on that computer, and nothing said so to the server. `report_failure` — the settle of a
-- run that failed before any upload — took three codes only (a round's picture that would not
-- load); for every other failure the computer kept the job and asked a plain settle, which answers
-- «pending» while the run is open. The run stayed open, the job's key lapsed after five minutes, the
-- settle was then refused AUTH_REQUIRED, and the space's background work stopped for good.
--
-- What changes: `report_failure` also takes the failures of the run itself — the stitcher's closed
-- vocabulary and the refusals of the source (the list below is RECOVERY_RUN_FAILURE_CODES of
-- packages/shared/src/team/recovery.ts; tests/team-recovery-delegation.test.ts holds the two
-- equal). The run is closed with the code, and the job takes its next attempt by its queue's rule.
--
-- Deliberately narrow:
--  * every guard of the report is untouched: the job's own live key, a run that is open, still
--    waiting for the computer, with its execution reservation and without an upload or a provider
--    result. A report that meets none of them changes nothing, as before;
--  * what is about the surroundings is still refused INVALID_INPUT (a storage or a network that did
--    not answer, a stopped or interrupted run, PROCESS_FAILED): a computer gives such a run up, and
--    the lapsed lease closes it without spending one of the job's attempts;
--  * most of the stitcher's codes are outside the operations' vocabulary
--    (public.team_error_codes): such a code closes the run as PROCESS_FAILED — what the lapsed
--    lease writes for it today, and what the completion of an updater's job does with the same
--    codes (20261206149100). The precise code stays where it already goes: the updater's job
--    (`complete`, last_error_code) and the computer's own diagnostics;
--  * the three codes the report always took are written as before, as themselves.
--
-- The function is changed by exact replacement of one anchored fragment, so a definition that
-- moved under this migration fails loudly here instead of being overwritten. Applying it twice
-- changes nothing. Forward-only; ROLLBACK.md names the reverse steps.
begin;

do $patch$
declare
  target constant regprocedure := 'private.service_team_recovery_before_automatic(text,bytea,jsonb)'::regprocedure;
  seam constant text :=
$find$ if code is null or code not in ('RESTITCH_SCREEN_FETCH_FAILED','RESTITCH_SCREEN_UNAVAILABLE','RESTITCH_SCREEN_UNSUPPORTED') then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
$find$;
  patched constant text :=
$repl$ -- run_failure_report (20261231948000): the failures of the run itself, not only of its pictures.
 if code is null or code not in ('RESTITCH_SCREEN_FETCH_FAILED','RESTITCH_SCREEN_UNAVAILABLE','RESTITCH_SCREEN_UNSUPPORTED',
  'RESTITCH_SCREEN_CANDIDATES_EXHAUSTED','RESTITCH_SCREEN_PREVIOUS_FAILURES','RESTITCH_SCREEN_BYTE_LIMIT',
  'RESTITCH_SCREEN_IO_LIMIT','RESTITCH_SCREEN_ACCOUNTING_UNCERTAIN',
  'STITCH_TOOL_FAILED','STITCH_PATH_INVALID','STITCH_PLAN_VIDEO_CODEC','STITCH_PLAN_AUDIO_CODEC',
  'STITCH_PLAN_VARIABLE_FRAME_RATE','STITCH_PLAN_CONTAINER','STITCH_PLAN_UNREADABLE',
  'STITCH_PLAN_NOTHING_TO_REMOVE','STITCH_PLAN_NO_SCREENS','STITCH_OUTPUT_UNWRITABLE',
  'STITCH_VERIFICATION_FAILED','STITCH_IMAGE_UNAVAILABLE','STITCH_JOIN_FAILED','STITCH_AUDIO_MISMATCH',
  'MEDIA_TOOL_UNAVAILABLE','SILENCE_BANK_FAILED','SCREEN_ENCODE_FAILED','SCREEN_SILENCE_FAILED',
  'SCREEN_MUX_FAILED','BODY_PREPARE_FAILED','BODY_REMUX_FAILED','BODY_HEAD_FAILED','BODY_TAIL_FAILED',
  'BODY_AUDIO_MISMATCH','BODY_RECOVERY_FAILED','BODY_RECOVERY_VERIFICATION_FAILED',
  'BODY_TIMING_UNREADABLE','BODY_JOIN_FAILED',
  'RESTITCH_SCREEN_SELECTION_LIMIT','RESTITCH_NO_SCREENS','RESTITCH_INVALID','RESTITCH_SOURCE_FORBIDDEN',
  'UNSUPPORTED_MEDIA','SOURCE_CHANGED','TOO_LARGE','DISK_FULL') then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 -- A new code outside the operations' vocabulary closes the run as PROCESS_FAILED; the three the
 -- report always took are written as they were.
 if code not in ('RESTITCH_SCREEN_FETCH_FAILED','RESTITCH_SCREEN_UNAVAILABLE','RESTITCH_SCREEN_UNSUPPORTED')
  and not exists(select 1 from public.team_error_codes known where known.code=p_input->>'failureCode') then
  code:='PROCESS_FAILED';
 end if;
$repl$;
  d text;
  n integer;
begin
  d := pg_catalog.pg_get_functiondef(target);
  if pg_catalog.strpos(d, '20261231948000') > 0 then return; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, seam, ''))) / pg_catalog.length(seam);
  if n <> 1 then raise exception 'PATCH_1231948_ANCHOR % found % times', target, n; end if;
  execute pg_catalog.replace(d, seam, patched);
end
$patch$;

commit;
