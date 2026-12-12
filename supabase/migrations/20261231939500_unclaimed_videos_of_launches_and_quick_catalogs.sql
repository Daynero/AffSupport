-- catalog-flow 2.2 (2026-12-10): the «no computer took the videos» rule also covers launches and
-- quick catalogs of an R2 space.
--
-- !! This reverses a recorded decision. 20261230630000 and 20261230670000 (coordinator's decision
-- of 2026-12-07, owner: «поставив на ніч — не зробилось» is not acceptable) say a launch's and a
-- quick catalog's videos are NOT stopped after an hour or a day: a video not yet taken waits, the
-- screen says «Чекає ваш комп'ютер», and the only hard stop is a week of the computer's silence.
-- The plan of 2026-12-10 (PLAN.md 2.2) asks for the hour/day rule on these sets as well. Both
-- cannot hold. This migration is kept apart so that either can: without it everything else of
-- 2.2 and 2.3 stands, and launches and quick catalogs wait as they did on 2026-12-07.
--
-- With it, private.settle_unclaimed_space_creation_videos (20261231939000) also closes, on the
-- same two terms (an hour without any background work; a day of it claiming nothing):
-- * a quick catalog's creation — canceled, its row `failed` with AGENT_REQUIRED / AGENT_STALLED;
-- * a launch's — the generation stopped (`interrupted`, AGENT_REQUIRED: the launch contract has
--   no AGENT_STALLED). Its sets and reservation stay: once a computer makes the videos, Retry
--   finishes the launch.
-- The week rule (20261230670000) is untouched and still ends what started and went silent.
--
-- Drive spaces: not covered (their launch and quick-catalog sets stay excluded from
-- 20261226890000; Drive spaces are frozen since 2026-12-05).
--
-- Additive and idempotent: one function redefined. Rollback: ROLLBACK.md.
begin;

create or replace function private.unclaimed_creation_video_origins()
returns text[]
language sql
stable
set search_path = ''
as $$ select array['standalone', 'quick', 'launch']::text[] $$;

commit;
