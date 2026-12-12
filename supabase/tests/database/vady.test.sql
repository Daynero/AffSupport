begin;
select plan(83);

-- Vady, phase 1 (20261231920000, 921000, 922000, 926000): the detector of silent failures. Stand-in
-- checks report whatever a fixture table holds, so every rule is driven from outside: a repeat is
-- not told twice, a new subject is not a new finding, what is gone is cleared, what comes back
-- after `fixed` is a regression, `ignored` stays silent, growth is told at twice the size, one
-- failing check does not stop the others, a healer is tried twice a day, statuses change by the
-- owner freely and by an agent along one path, and the heartbeat notices a detector that stopped.
-- Two passes in two sessions: tests/vady-concurrent-postgres.test.ts.

-- What the migrations leave -----------------------------------------------------------------
select ok(not exists (
  select 1 from unnest(array['anon', 'authenticated', 'service_role']) as r,
    unnest(array['private.vady_classes', 'public.vady_findings', 'public.vady_finding_subjects',
      'private.vady_events', 'private.vady_runs', 'private.vady_settings',
      'private.vady_pending_notifications', 'public.analytics_vady_findings',
      'public.analytics_vady_finding_subjects', 'public.analytics_vady_events',
      'public.analytics_vady_runs', 'public.analytics_vady_classes']) as t
  where has_table_privilege(r, t, 'select') or has_table_privilege(r, t, 'insert')),
  'nothing of Vady is open to the browser or the service key');
select ok(not exists (
  select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('public', 'private') and c.relkind = 'r' and c.relname like 'vady\_%'
    and not (c.relrowsecurity and c.relforcerowsecurity)),
  'every table is under forced row security, with no policy to let anyone in');
select ok(
  has_table_privilege('wishly_analytics_ro', 'public.analytics_vady_findings', 'select')
  and has_table_privilege('wishly_analytics_ro', 'public.analytics_vady_finding_subjects', 'select')
  and has_table_privilege('wishly_analytics_ro', 'public.analytics_vady_events', 'select')
  and has_table_privilege('wishly_analytics_ro', 'public.analytics_vady_runs', 'select')
  and has_table_privilege('wishly_analytics_ro', 'public.analytics_vady_classes', 'select'),
  'the read-only analytics role reads the five projections');
select ok(
  not has_table_privilege('wishly_analytics_ro', 'public.vady_findings', 'select')
  and not has_table_privilege('wishly_analytics_ro', 'public.vady_finding_subjects', 'select')
  and not has_table_privilege('wishly_analytics_ro', 'private.vady_settings', 'select')
  and not has_table_privilege('wishly_analytics_ro', 'public.analytics_vady_findings', 'insert'),
  'and neither the tables behind them, nor the settings, nor a write');
select ok(private.task_cleanup_coverage_verified(),
  'the attachment-cleanup inventory is still covered with the new json tables in it');
select ok((select array_agg(class) from private.vady_classes)
    @> array['catalog.r2_reconciliation_stuck', 'vady.check_broken', 'vady.detector_stale'],
  'the registry has the detector''s own two classes and the first real one');
select is((select count(*)::integer from private.vady_settings), 1, 'one settings row');
select ok(exists (select 1 from information_schema.columns where table_schema = 'private'
    and table_name = 'vady_settings' and column_name = 'agent_token_sha256'),
  'which keeps the agent token as its hash only');
select is((select array_agg(schedule order by jobname) from cron.job
    where jobname in ('soty-vady-checks', 'soty-vady-heartbeat')),
  array['*/5 * * * *', '*/15 * * * *'], 'the pass runs every five minutes, the heartbeat every fifteen');
select ok((select bool_and(command ~ 'statement_timeout') from cron.job
    where jobname in ('soty-vady-checks', 'soty-vady-heartbeat')),
  'each under its own statement timeout');
select throws_ok($$insert into private.vady_classes(class, area, title_uk, check_fn, severity)
  values ('tap.evil', 'vady', 'x', 'pg_sleep', 1)$$, '23514', null,
  'a class cannot name a function that is not a vady check');

-- Stand-ins -----------------------------------------------------------------------------------
-- The file may run against a database that is in use (the beta): every class but the stand-ins
-- is switched off for this transaction, and nothing below counts rows it did not make.
update private.vady_classes set enabled = false where check_fn is not null;
create temporary table vady_rows(class text, cause_key text, subject_key text, team_id uuid);
create function private.vady_check_tap_a()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable as $$
  select r.cause_key, r.subject_key, r.team_id, '{"code":"X"}'::jsonb, null::timestamptz
  from pg_temp.vady_rows r where r.class = 'tap.a' $$;
create function private.vady_check_tap_bad()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language plpgsql as $$ begin raise exception 'CHECK_BROKE'; end $$;
create function private.vady_check_tap_h()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable as $$
  select r.cause_key, r.subject_key, r.team_id, '{"code":"X"}'::jsonb, null::timestamptz
  from pg_temp.vady_rows r where r.class = 'tap.h' $$;
create function private.vady_heal_tap_h(p_cause_key text, p_subject_key text, p_team_id uuid)
returns boolean language plpgsql as $$ begin return true; end $$;
insert into private.vady_classes(class, area, title_uk, check_fn, severity)
  values ('tap.a', 'vady', 'Stand-in A', 'vady_check_tap_a', 2);

create function pg_temp.f(p_class text, p_cause text default 'c1') returns public.vady_findings
language sql as $$ select * from public.vady_findings where class = p_class and cause_key = p_cause $$;
create function pg_temp.pending(p_class text, p_cause text default 'c1') returns text
language sql as $$ select p.reason from private.vady_pending_notifications p
  where p.finding_id = (pg_temp.f(p_class, p_cause)).id $$;
create function pg_temp.journal(p_class text, p_cause text, p_kind text) returns integer
language sql as $$ select count(*)::integer from private.vady_events e
  where e.finding_id = (pg_temp.f(p_class, p_cause)).id and e.kind = p_kind $$;
-- Heals that ran and acted, read from the journal the detector writes itself. A healer that
-- wrote into a session's temporary table counted right in PGlite and not on the beta's Postgres,
-- where every attempt was journaled and the table stayed short (2026-12-10): what is under test
-- is how often the detector tries, not where a stand-in keeps its notes.
create function pg_temp.healed(p_class text) returns integer
language sql as $$ select count(*)::integer from private.vady_events e
  where e.finding_id = (pg_temp.f(p_class)).id and e.kind = 'heal' and (e.detail ->> 'acted')::boolean $$;
create function pg_temp.heal_errors(p_class text) returns jsonb
language sql as $$ select coalesce(jsonb_agg(e.detail -> 'error'), '[]'::jsonb) from private.vady_events e
  where e.finding_id = (pg_temp.f(p_class)).id and e.kind = 'heal' and e.detail -> 'error' <> 'null'::jsonb $$;
create function pg_temp.report(p_class text, p_cause text, p_from integer, p_to integer) returns void
language sql as $$ insert into pg_temp.vady_rows
  select p_class, p_cause, 'catalog:' || n, '09200000-0000-4000-8000-00000000000a'::uuid
  from generate_series(p_from, p_to) n $$;
create function pg_temp.status(p_class text, p_cause text, p_to text, p_actor text, p_sha text default null)
returns jsonb language sql as $$
  select private.vady_set_status((pg_temp.f(p_class, p_cause)).id, p_to, p_actor, p_sha) $$;
-- The pass holds its turn as an advisory lock of this transaction.
create function pg_temp.has_turn() returns boolean language sql as $$
  select exists (select 1 from pg_locks l where l.locktype = 'advisory' and l.pid = pg_backend_pid()
    and l.objsubid = 1 and l.classid = ((k >> 32) & 4294967295)::oid and l.objid = (k & 4294967295)::oid)
  from (select hashtextextended('soty-vady-run', 0) k) key $$;

-- A finding and its repeats -------------------------------------------------------------------
select ok(not pg_temp.has_turn(), 'no pass holds the turn before one runs');
select pg_temp.report('tap.a', 'c1', 1, 1);
select is(private.vady_run_checks() -> 'checks_failed', '[]'::jsonb, 'a pass with nothing failing');
select ok(pg_temp.has_turn(), 'the pass took its turn: a second one at the same time leaves at once');
select is((select row(status, occurrences, open_subjects, teams, peak_subjects, reopened_count)::text
    from pg_temp.f('tap.a')), '(new,1,1,1,1,0)', 'a first report is one new finding with its subject');
select is(pg_temp.pending('tap.a'), 'new', 'to be announced as new');
select private.vady_mark_notified((pg_temp.f('tap.a')).id);
select private.vady_run_checks();
select private.vady_run_checks();
select is((select row(occurrences, open_subjects)::text from pg_temp.f('tap.a')), '(3,1)',
  'a repeat moves the counters of the same finding');
select is((select count(*)::integer from public.vady_findings where class = 'tap.a'), 1, 'and makes no second one');
select is(pg_temp.pending('tap.a'), null, 'nor a second announcement');

select pg_temp.report('tap.a', 'c1', 2, 2);
select private.vady_run_checks();
select is((select open_subjects from pg_temp.f('tap.a')), 2, 'a new subject joins the finding');
select is(pg_temp.pending('tap.a'), null, 'without an announcement');

select private.vady_mark_notified((pg_temp.f('tap.a')).id);
select pg_temp.report('tap.a', 'c1', 3, 4);
select private.vady_run_checks();
select is(pg_temp.pending('tap.a'), null, 'twice the size last told (2 → 4) but only two more: silent');
select pg_temp.report('tap.a', 'c1', 5, 5);
select private.vady_run_checks();
select is(pg_temp.pending('tap.a'), 'growth', 'twice the size and three more (2 → 5): announced as growth');
select private.vady_mark_notified((pg_temp.f('tap.a')).id);

delete from pg_temp.vady_rows where class = 'tap.a' and subject_key = 'catalog:5';
select private.vady_run_checks();
select is((select row(open_subjects, peak_subjects, cleared_at is null)::text from pg_temp.f('tap.a')), '(4,5,t)',
  'a subject that is gone is cleared and the finding stays open');
delete from pg_temp.vady_rows where class = 'tap.a';
select private.vady_run_checks();
select is((select row(cleared_at is not null, open_subjects, status)::text from pg_temp.f('tap.a')), '(t,0,new)',
  'a finding nothing reports any more is cleared');
select is((select count(*)::integer from public.vady_finding_subjects
    where finding_id = (pg_temp.f('tap.a')).id and cleared_at is null), 0, 'with every subject');
select is(pg_temp.pending('tap.a'), null, 'quietly');

select pg_temp.report('tap.a', 'c1', 1, 1);
select private.vady_run_checks();
select is((select reopened_count from pg_temp.f('tap.a')), 0, 'back within the hour is the same episode');
delete from pg_temp.vady_rows where class = 'tap.a';
select private.vady_run_checks();
update public.vady_findings set cleared_at = cleared_at - interval '2 hours' where class = 'tap.a';
select pg_temp.report('tap.a', 'c1', 1, 1);
select private.vady_run_checks();
select is((select row(status, reopened_count)::text from pg_temp.f('tap.a')), '(new,1)', 'back after two hours is a return');
select is(pg_temp.pending('tap.a'), 'regression', 'announced as such');

-- Fixed, ignored, and what the owner chose ----------------------------------------------------
select pg_temp.status('tap.a', 'c1', 'approved', 'owner:tg');
select pg_temp.status('tap.a', 'c1', 'in_progress', 'agent:tap');
select is(pg_temp.status('tap.a', 'c1', 'fixed', 'agent:tap', 'abc1234') ->> 'ok', 'true', 'an agent closes what it took');
select private.vady_run_checks();
select is((select status from pg_temp.f('tap.a')), 'fixed', 'still reported right after the fix: it stays fixed');
delete from pg_temp.vady_rows where class = 'tap.a';
select private.vady_run_checks();
select pg_temp.report('tap.a', 'c1', 2, 2);
select private.vady_run_checks();
select is((select row(status, status_by, reopened_count, fix_sha)::text from pg_temp.f('tap.a')),
  '(new,detector,2,abc1234)', 'gone and back after `fixed`: a regression, new again, the commit kept');
select is(pg_temp.pending('tap.a'), 'regression', 'announced');
select is((select detail from private.vady_events where finding_id = (pg_temp.f('tap.a')).id and kind = 'status'
    order by id desc limit 1) - 'sha' - 'note',
  '{"from": "fixed", "to": "new", "actor": "detector"}'::jsonb, 'and journaled as the detector''s change');

select pg_temp.report('tap.a', 'quiet', 1, 1);
select private.vady_run_checks();
select pg_temp.status('tap.a', 'quiet', 'ignored', 'owner:admin');
delete from pg_temp.vady_rows where class = 'tap.a' and cause_key = 'quiet';
select private.vady_run_checks();
update public.vady_findings set cleared_at = cleared_at - interval '3 days' where class = 'tap.a' and cause_key = 'quiet';
select pg_temp.report('tap.a', 'quiet', 1, 7);
select private.vady_run_checks();
select is((select row(status, reopened_count, open_subjects)::text from pg_temp.f('tap.a', 'quiet')), '(ignored,0,7)',
  'ignored and never fixed: it comes back ignored, however large');
select is(pg_temp.pending('tap.a', 'quiet'), null, 'and silent');

select pg_temp.report('tap.a', 'kept', 1, 1);
select private.vady_run_checks();
select pg_temp.status('tap.a', 'kept', 'in_progress', 'owner:tg');
delete from pg_temp.vady_rows where class = 'tap.a' and cause_key = 'kept';
select private.vady_run_checks();
update public.vady_findings set cleared_at = cleared_at - interval '5 hours' where class = 'tap.a' and cause_key = 'kept';
select pg_temp.report('tap.a', 'kept', 1, 1);
select private.vady_run_checks();
select is((select row(status, reopened_count)::text from pg_temp.f('tap.a', 'kept')), '(in_progress,1)',
  'a finding in progress keeps its status when it comes back');
select is(pg_temp.pending('tap.a', 'kept'), null, 'and the owner is not asked again');

select pg_temp.status('tap.a', 'kept', 'later', 'owner:tg');
select ok((select later_until - clock_timestamp() between interval '71 hours' and interval '73 hours'
  from pg_temp.f('tap.a', 'kept')), '`later` is three days');
update public.vady_findings set later_until = now() - interval '1 minute', notified_at = now() - interval '3 days'
  where class = 'tap.a' and cause_key = 'kept';
select is(pg_temp.pending('tap.a', 'kept'), 'later_expired', 'run out with the finding still open: announced');
select pg_temp.status('tap.a', 'kept', 'approved', 'owner:tg');
select is((select later_until from pg_temp.f('tap.a', 'kept')), null, 'any other status drops the date');

-- Statuses ------------------------------------------------------------------------------------
create temporary table moves as
  select a as status_from, b as status_to,
    private.vady_set_status((pg_temp.f('tap.a', 'kept')).id, a, 'owner:admin') as first,
    private.vady_set_status((pg_temp.f('tap.a', 'kept')).id, b, 'owner:tg') as second
  from unnest(array['new', 'approved', 'later', 'in_progress', 'fixed', 'ignored']) a,
       unnest(array['new', 'approved', 'later', 'in_progress', 'fixed', 'ignored']) b
  where a <> b;
select is((select count(*)::integer from moves where second ->> 'ok' = 'true' and second ->> 'changed' = 'true'
    and second ->> 'from' = status_from and second ->> 'status' = status_to), 30,
  'the owner moves a finding from any status to any other');
select is((select count(*)::integer from private.vady_events e where e.finding_id = (pg_temp.f('tap.a', 'kept')).id
    and e.kind = 'status' and e.detail ->> 'actor' = 'owner:tg'
    and exists (select 1 from moves m where m.status_from = e.detail ->> 'from' and m.status_to = e.detail ->> 'to')) >= 30,
  true, 'each change a row in the journal');
select pg_temp.status('tap.a', 'kept', 'approved', 'owner:tg');
create temporary table before_same as select pg_temp.journal('tap.a', 'kept', 'status') as n;
select is(pg_temp.status('tap.a', 'kept', 'approved', 'owner:admin') ->> 'changed', 'false', 'the status it already has changes nothing');
select is(pg_temp.journal('tap.a', 'kept', 'status'), (select n from before_same), 'and writes nothing');
select is(pg_temp.status('tap.a', 'kept', 'ignored', 'agent:tap') ->> 'code', 'VADY_TRANSITION_FORBIDDEN',
  'an agent cannot ignore a finding');
select is(pg_temp.status('tap.a', 'kept', 'fixed', 'agent:tap', 'abc1234') - 'status_by' - 'status_at',
  '{"ok": false, "code": "VADY_STATUS_CHANGED", "status": "approved"}'::jsonb,
  'nor close one it has not taken: the answer says where the finding is');
select is(pg_temp.status('tap.a', 'kept', 'in_progress', 'agent:tap') ->> 'changed', 'true', 'it takes an approved one');
select is(pg_temp.status('tap.a', 'kept', 'in_progress', 'agent:tap') ->> 'changed', 'false', 'asking again is answered as done');
select is(pg_temp.status('tap.a', 'kept', 'in_progress', 'agent:other') ->> 'code', 'VADY_STATUS_CHANGED',
  'another agent learns it is taken');
select is(pg_temp.status('tap.a', 'kept', 'fixed', 'agent:tap') ->> 'code', 'VADY_SHA_REQUIRED', 'closing needs the commit');
select pg_temp.status('tap.a', 'kept', 'ignored', 'owner:tg');
select is(pg_temp.status('tap.a', 'kept', 'fixed', 'agent:tap', 'def5678') - 'status_at',
  '{"ok": false, "code": "VADY_STATUS_CHANGED", "status": "ignored", "status_by": "owner:tg"}'::jsonb,
  'an agent at work is told the owner changed his mind');
select is((select status from pg_temp.f('tap.a', 'kept')), 'ignored', 'and the owner''s word stands');
select throws_ok($$select pg_temp.status('tap.a', 'kept', 'approved', 'someone')$$, '22023', 'INVALID_INPUT',
  'an unknown actor is refused');
select throws_ok($$select pg_temp.status('tap.a', 'kept', 'fixed', 'owner:tg', 'not-a-sha')$$, '22023', 'INVALID_INPUT',
  'and so is a commit that is not one');

-- A check that fails --------------------------------------------------------------------------
insert into private.vady_classes(class, area, title_uk, check_fn, severity)
  values ('tap.bad', 'vady', 'Stand-in that breaks', 'vady_check_tap_bad', 1);
create temporary table before_bad as select occurrences from pg_temp.f('tap.a');
create temporary table bad_pass as select private.vady_run_checks() as r;
select is((select jsonb_agg(x ->> 'class') from bad_pass, jsonb_array_elements(r -> 'checks_failed') x),
  '["tap.bad"]'::jsonb, 'a failing check is named in the pass');
select is((select x ->> 'message' from bad_pass, jsonb_array_elements(r -> 'checks_failed') x), 'CHECK_BROKE', 'with its error');
select is((select occurrences from pg_temp.f('tap.a')), (select occurrences + 1 from before_bad), 'the other checks went on');
select is((select row(status, open_subjects)::text from pg_temp.f('vady.check_broken', 'tap.bad')), '(new,1)',
  'and it is a finding of vady.check_broken');
select is((select checks_failed -> 0 ->> 'class' from private.vady_runs order by id desc limit 1), 'tap.bad',
  'recorded in vady_runs');
create or replace function private.vady_check_tap_bad()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql as $$ select null::text, 'catalog:1'::text, null::uuid, null::jsonb, null::timestamptz $$;
select is(private.vady_run_checks() -> 'checks_failed' -> 0 ->> 'message', 'VADY_CHECK_CONTRACT',
  'an answer outside the contract is a failure of that check too');
create or replace function private.vady_check_tap_bad()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql as $$ select 'c1'::text, 'catalog:1'::text, null::uuid, null::jsonb, null::timestamptz where false $$;
select is(private.vady_run_checks() -> 'checks_failed', '[]'::jsonb, 'mended, the pass is clean');
select ok((select cleared_at is not null from pg_temp.f('vady.check_broken', 'tap.bad')), 'and its broken finding clears');

-- Healing -------------------------------------------------------------------------------------
insert into private.vady_classes(class, area, title_uk, check_fn, heal_fn, severity)
  values ('tap.h', 'vady', 'Stand-in with a healer', 'vady_check_tap_h', 'vady_heal_tap_h', 2);
select pg_temp.report('tap.h', 'c1', 1, 1);
select private.vady_run_checks();
select is(pg_temp.journal('tap.h', 'c1', 'heal'), 0, 'no healing until the owner turns it on for the class');
update private.vady_classes set auto_heal = true where class = 'tap.h';
select private.vady_run_checks();
select private.vady_run_checks();
select is(pg_temp.healed('tap.h'), 1, 'one attempt, and not another five minutes later');
select is(pg_temp.heal_errors('tap.h'), '[]'::jsonb, 'the healer ran without an error');
select is(pg_temp.pending('tap.h'), null, 'while healing may still mend it, nobody is disturbed');
update public.vady_finding_subjects set last_heal_at = last_heal_at - interval '31 minutes'
  where finding_id = (pg_temp.f('tap.h')).id;
select private.vady_run_checks();
update public.vady_finding_subjects set last_heal_at = last_heal_at - interval '2 hours'
  where finding_id = (pg_temp.f('tap.h')).id;
select private.vady_run_checks();
select private.vady_run_checks();
select is(pg_temp.healed('tap.h'), 2, 'a second attempt half an hour later, and no third that day');
select is(pg_temp.journal('tap.h', 'c1', 'heal'), 2, 'each attempt journaled');
select is(pg_temp.pending('tap.h'), 'new', 'both attempts used and still here: an ordinary finding');
update public.vady_finding_subjects set last_heal_at = last_heal_at - interval '24 hours'
  where finding_id = (pg_temp.f('tap.h')).id;
select private.vady_run_checks();
select is(pg_temp.healed('tap.h'), 3, 'a day later it may be tried again');

-- The heartbeat -------------------------------------------------------------------------------
select is(private.vady_heartbeat() ->> 'stale', 'false', 'passes are recent: the heartbeat says nothing');
update private.vady_runs set at = at - interval '25 minutes';
select is(private.vady_heartbeat() ->> 'stale', 'true', 'twenty minutes without a pass');
select is((select row(cleared_at is null, open_subjects)::text from pg_temp.f('vady.detector_stale', 'no_recent_run')), '(t,1)',
  'is a finding of vady.detector_stale');
select private.vady_run_checks();
select private.vady_heartbeat();
select ok((select cleared_at is not null from pg_temp.f('vady.detector_stale', 'no_recent_run')), 'that the next pass clears');
insert into cron.job_run_details(jobid, runid, status, return_message, start_time)
  -- Run ids past any the real pg_cron history holds: the file runs on a beta that has one.
  select (select jobid from cron.job where jobname = 'soty-vady-checks'),
    (select coalesce(max(runid), 0) + 1000 from cron.job_run_details) + n, 'failed',
    'ERROR: canceling statement due to statement timeout', now() + make_interval(mins => n)
  from generate_series(1, 3) n;
select is(private.vady_heartbeat() ->> 'runs_failing', 'true', 'three failed runs of the job in a row');
select is((select open_subjects from pg_temp.f('vady.detector_stale', 'runs_failing')), 1, 'are a finding of their own');

-- The first class: R2 catalogs parked without a readback ---------------------------------------
set local session_replication_role = replica;
insert into public.teams(id, name, owner_id, storage_backend) values
  ('09220000-0000-4000-8000-000000000011', 'Vady R2', '09220000-0000-4000-8000-000000000001', 'r2'),
  ('09220000-0000-4000-8000-000000000012', 'Vady Drive', '09220000-0000-4000-8000-000000000001', 'drive');
insert into public.team_catalog_updater_items
  (catalog_material_id, team_id, round_due_at, next_attempt_at, reconciliation_required) values
  ('09220000-0000-4000-8000-000000000101', '09220000-0000-4000-8000-000000000011', now() - interval '2 hours', 'infinity', true),
  ('09220000-0000-4000-8000-000000000102', '09220000-0000-4000-8000-000000000011', now() - interval '2 hours', 'infinity', true),
  ('09220000-0000-4000-8000-000000000103', '09220000-0000-4000-8000-000000000011', now() - interval '10 minutes', 'infinity', true),
  ('09220000-0000-4000-8000-000000000104', '09220000-0000-4000-8000-000000000011', null, now(), false),
  ('09220000-0000-4000-8000-000000000105', '09220000-0000-4000-8000-000000000012', now() - interval '2 hours', 'infinity', true);
insert into private.catalog_update_reconciliations
  (catalog_material_id, marker, expected_count, product_count, settings_snapshot, created_at) values
  ('09220000-0000-4000-8000-000000000101', gen_random_uuid(), 3, 3, '{}', now() - interval '90 minutes'),
  ('09220000-0000-4000-8000-000000000103', gen_random_uuid(), 3, 3, '{}', now() - interval '5 minutes'),
  ('09220000-0000-4000-8000-000000000105', gen_random_uuid(), 3, 3, '{}', now() - interval '90 minutes');
insert into public.team_catalog_update_attempts
  (attempt_id, catalog_material_id, team_id, round_due_at, trigger_kind, started_at, ended_at, result) values
  ('09220000-0000-4000-8000-000000000202', '09220000-0000-4000-8000-000000000102', '09220000-0000-4000-8000-000000000011',
   now() - interval '2 hours', 'schedule', now() - interval '100 minutes', now() - interval '95 minutes', 'unknown');
set local session_replication_role = origin;
update private.vady_classes set enabled = true where class = 'catalog.r2_reconciliation_stuck';
select is((select array_agg(subject_key || ' ' || (evidence ->> 'reason') order by subject_key)
    from private.vady_check_catalog_r2_reconciliation_stuck()
    where team_id = '09220000-0000-4000-8000-000000000011'),
  array['catalog:09220000-0000-4000-8000-000000000101 readback_never_settles',
        'catalog:09220000-0000-4000-8000-000000000102 no_reconciliation_row'],
  'R2 catalogs parked for more than twenty minutes are reported with the reason; a fresh one and a healthy one are not');
select is((select array_agg(cause_key || ' ' || subject_key)
    from private.vady_check_catalog_r2_reconciliation_stuck()
    where team_id = '09220000-0000-4000-8000-000000000012'),
  array['drive_reconciliation catalog:09220000-0000-4000-8000-000000000105'],
  'since 20261231926000 a Drive catalog parked for more than thirty minutes is its own cause of the same class');
select private.vady_run_checks();
select is((select row(f.cause_key, f.cleared_at is null, f.open_subjects >= 2, f.severity, f.area)::text
    from public.analytics_vady_findings f
    where f.class = 'catalog.r2_reconciliation_stuck' and f.cause_key = 'r2_reconciliation'),
  '(r2_reconciliation,t,t,3,catalogs)', 'through a pass: one open finding of the sharpest severity');
select is((select array_agg(s.subject_key order by s.subject_key) from public.analytics_vady_finding_subjects s
    join public.analytics_vady_findings f on f.id = s.finding_id
    where f.class = 'catalog.r2_reconciliation_stuck' and f.cause_key = 'r2_reconciliation' and s.cleared_at is null
      and s.team_id = '09220000-0000-4000-8000-000000000011'),
  array['catalog:09220000-0000-4000-8000-000000000101', 'catalog:09220000-0000-4000-8000-000000000102'],
  'with the two catalogs as its subjects');

-- The read-only role reads what the CLI reads ---------------------------------------------------
-- Reading, not only holding the grant: a view that calls a function the role may not run has the
-- grant and still fails. The role need not see pgTAP's schema: count under it, assert after.
set local role wishly_analytics_ro;
select set_config('vady_test.ro', (
  select concat_ws('/',
    (select count(*) > 0 from public.analytics_vady_findings where notify_reason is not null),
    (select count(*) > 0 from public.analytics_vady_finding_subjects),
    (select count(*) > 0 from public.analytics_vady_events where kind = 'status'),
    (select count(*) > 0 from public.analytics_vady_runs),
    (select count(*) >= 4 from public.analytics_vady_classes where has_check))), true);
reset role;
select is(current_setting('vady_test.ro'), 't/t/t/t/t',
  'the read-only role reads findings, subjects, the journal, the passes and the registry');

select * from finish();
rollback;
