import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * Vady, phase 1 (20261231920000–922000): the detector in the database. The migrations run as
 * production runs them; the checks here are stand-ins that report whatever rows a fixture table
 * holds, so each rule is driven from outside: a repeat is not told twice, a new subject is not a
 * new finding, what is gone is cleared, what comes back after `fixed` is a regression, `ignored`
 * stays silent, growth is told at twice the size, one failing check does not stop the others, a
 * healer is tried twice a day and no more. Two passes at once need two sessions:
 * tests/vady-concurrent-postgres.test.ts.
 */
let db: TeamTestDb;

const TEAM_A = '09200000-0000-4000-8000-00000000000a';
const TEAM_B = '09200000-0000-4000-8000-00000000000b';

interface Finding {
  id: string;
  status: string;
  occurrences: number;
  open_subjects: number;
  teams: number;
  peak_subjects: number;
  cleared_at: string | null;
  reopened_count: number;
  later_until: string | null;
  status_by: string | null;
  fix_sha: string | null;
  evidence: { subjects: number; sample: { subject_key: string }[] };
  evidence_hash: string | null;
  notified_subjects: number | null;
}

const one = async <T>(sql: string, params: unknown[] = []): Promise<T> =>
  (await db.root<T>(sql, params))[0]!;
const run = async () =>
  (await one<{ r: Record<string, unknown> }>('select private.vady_run_checks() as r')).r;
const report = (klass: string, cause: string, subject: string, team: string | null = TEAM_A) =>
  db.root(
    `insert into private.vady_test_rows(class, cause_key, subject_key, team_id, evidence)
     values ($1, $2, $3, $4, '{"code":"X"}')`,
    [klass, cause, subject, team]
  );
const withdraw = (klass: string, subject?: string) =>
  db.root(
    'delete from private.vady_test_rows where class = $1 and ($2::text is null or subject_key = $2)',
    [klass, subject ?? null]
  );
const finding = (klass: string, cause = 'c1') =>
  one<Finding>('select * from public.vady_findings where class = $1 and cause_key = $2', [
    klass,
    cause
  ]);
const pending = async (id: string) =>
  (
    await db.root<{ reason: string }>(
      'select reason from private.vady_pending_notifications where finding_id = $1',
      [id]
    )
  )[0]?.reason ?? null;
const events = async (id: string, kind: string) =>
  (
    await one<{ n: number }>(
      'select count(*)::int as n from private.vady_events where finding_id = $1 and kind = $2',
      [id, kind]
    )
  ).n;
const setStatus = async (id: string, to: string, actor: string, sha: string | null = null) =>
  (
    await one<{ r: { ok: boolean; code?: string; status?: string; changed?: boolean } }>(
      'select private.vady_set_status($1, $2, $3, $4) as r',
      [id, to, actor, sha]
    )
  ).r;
const notified = (id: string) => db.root('select private.vady_mark_notified($1)', [id]);
/** Makes a cleared finding look as if it had been away for this long. */
const away = (id: string, interval: string) =>
  db.root('update public.vady_findings set cleared_at = cleared_at - $2::interval where id = $1', [
    id,
    interval
  ]);

/** A class whose check reports the fixture rows filed under its name. */
async function standIn(name: string, options: { heal?: 'acts' | 'fails' } = {}) {
  const fn = `vady_check_${name.replace('.', '_')}`;
  await db.db.exec(`
    create function private.${fn}()
    returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
    language sql stable as $$
      select r.cause_key, r.subject_key, r.team_id, r.evidence::jsonb, r.since
      from private.vady_test_rows r where r.class = '${name}' $$;
    insert into private.vady_classes(class, area, title_uk, check_fn, severity)
      values ('${name}', 'vady', 'Stand-in ${name}', '${fn}', 2);`);
  if (options.heal) {
    const heal = `vady_heal_${name.replace('.', '_')}`;
    await db.db.exec(`
      create function private.${heal}(p_cause_key text, p_subject_key text, p_team_id uuid)
      returns boolean language plpgsql as $$
      begin
        insert into private.vady_test_heals(class, subject_key) values ('${name}', p_subject_key);
        ${options.heal === 'fails' ? "raise exception 'HEALER_BROKE';" : ''}
        return true;
      end $$;
      update private.vady_classes set heal_fn = '${heal}' where class = '${name}';`);
  }
}

beforeAll(async () => {
  db = await createTeamTestDb();
  // Before any fixture table: what the migrations alone leave behind.
  expect(
    (await one<{ ok: boolean }>('select private.task_cleanup_coverage_verified() as ok')).ok
  ).toBe(true);
  await db.db.exec(`
    create table private.vady_test_rows(class text, cause_key text, subject_key text, team_id uuid,
      evidence text, since timestamptz);
    create table private.vady_test_heals(class text, subject_key text, at timestamptz default clock_timestamp());`);
}, 300_000);
afterAll(async () => {
  await db?.close();
});

describe('20261231920000 what the migration leaves', () => {
  it('closes every table to the browser and the service key', async () => {
    const rows = await db.root<{ t: string; open: boolean }>(
      `select t, has_table_privilege(r, t, 'select') or has_table_privilege(r, t, 'insert') as open
       from unnest(array['anon','authenticated','service_role']) r,
            unnest(array['private.vady_classes','public.vady_findings','public.vady_finding_subjects',
              'private.vady_events','private.vady_runs','private.vady_settings',
              'public.analytics_vady_findings','public.analytics_vady_finding_subjects',
              'public.analytics_vady_events','public.analytics_vady_runs','public.analytics_vady_classes',
              'private.vady_pending_notifications']) t`
    );
    expect(rows.filter(row => row.open)).toEqual([]);
    const rls = await db.root<{ relname: string }>(
      `select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where relname like 'vady\\_%' and relkind = 'r' and n.nspname in ('public','private')
         and relname not like 'vady\\_test\\_%' and not (relrowsecurity and relforcerowsecurity)`
    );
    expect(rls).toEqual([]);
  });

  it('names its own two classes, the first real one and a settings row without a token', async () => {
    const classes = await db.root<{ class: string; has_check: boolean; severity: number }>(
      `select class, has_check, severity from public.analytics_vady_classes
       where class like 'vady.%' or class = 'catalog.r2_reconciliation_stuck' order by class`
    );
    expect(classes).toEqual([
      { class: 'catalog.r2_reconciliation_stuck', has_check: true, severity: 3 },
      { class: 'vady.check_broken', has_check: false, severity: 2 },
      { class: 'vady.detector_stale', has_check: false, severity: 3 }
    ]);
    const settings = await db.root<Record<string, unknown>>('select * from private.vady_settings');
    expect(settings).toHaveLength(1);
    expect(settings[0]).toMatchObject({
      agent_token_sha256: null,
      tg_chat_id: null,
      digest_hour: 8
    });
    expect(Number(settings[0]!.monthly_claude_cap_usd)).toBe(15);
  });

  it('lets the read-only analytics role read the five projections and nothing behind them', async () => {
    // Reading, not only holding the grant: a view that calls a function the role may not run
    // has the grant and still fails (analytics_space_storage on production, 2026-12-10).
    const views = [
      'analytics_vady_findings',
      'analytics_vady_finding_subjects',
      'analytics_vady_events',
      'analytics_vady_runs',
      'analytics_vady_classes'
    ];
    await db.root('set role wishly_analytics_ro');
    try {
      for (const view of views)
        expect(
          (await one<{ n: number }>(`select count(*)::int as n from public.${view}`)).n,
          view
        ).toBeGreaterThanOrEqual(0);
      expect(
        (await one<{ n: number }>('select count(*)::int as n from public.analytics_vady_classes')).n
      ).toBe(25);
      for (const closed of [
        'public.vady_findings',
        'public.vady_finding_subjects',
        'private.vady_settings',
        'private.vady_events',
        'private.vady_pending_notifications'
      ])
        await expect(db.root(`select count(*) from ${closed}`), closed).rejects.toThrow(
          /permission denied/u
        );
    } finally {
      await db.root('reset role');
    }
  });

  it('refuses a class that would call anything but a vady function', async () => {
    await expect(
      db.root(
        `insert into private.vady_classes(class, area, title_uk, check_fn, severity)
         values ('test.evil', 'vady', 'x', 'pg_sleep', 1)`
      )
    ).rejects.toThrow(/vady_classes_check_fn_check/u);
  });
});

describe('private.vady_run_checks: findings and their repeats', () => {
  beforeAll(async () => {
    await standIn('test.a');
  });

  it('a first report is one new finding with its subject, announced as new', async () => {
    await report('test.a', 'c1', 'catalog:1');
    const result = await run();
    expect(result).toMatchObject({ skipped: false, checks_failed: [] });
    const f = await finding('test.a');
    expect(f).toMatchObject({
      status: 'new',
      occurrences: 1,
      open_subjects: 1,
      teams: 1,
      peak_subjects: 1,
      cleared_at: null,
      reopened_count: 0
    });
    expect(f.evidence.subjects).toBe(1);
    expect(f.evidence.sample[0]!.subject_key).toBe('catalog:1');
    expect(await events(f.id, 'opened')).toBe(1);
    expect(await pending(f.id)).toBe('new');
  });

  it('a repeat moves the counters and tells nobody again', async () => {
    const before = await finding('test.a');
    await notified(before.id);
    expect(await pending(before.id)).toBeNull();
    await run();
    await run();
    const f = await finding('test.a');
    expect(f.id).toBe(before.id);
    expect(f.occurrences).toBe(3);
    expect(f.open_subjects).toBe(1);
    expect(f.evidence_hash).toBe(before.evidence_hash);
    expect(await events(f.id, 'opened')).toBe(1);
    expect(await pending(f.id)).toBeNull();
    expect(
      (
        await one<{ n: number }>(
          'select count(*)::int as n from public.vady_findings where class = $1',
          ['test.a']
        )
      ).n
    ).toBe(1);
  });

  it('a new subject joins the same finding without a second announcement', async () => {
    await report('test.a', 'c1', 'catalog:2', TEAM_B);
    await run();
    const f = await finding('test.a');
    expect(f).toMatchObject({ open_subjects: 2, teams: 2, peak_subjects: 2, status: 'new' });
    expect(await pending(f.id)).toBeNull();
  });

  it('twice the size last told, and three more, is announced as growth — not before', async () => {
    const f0 = await finding('test.a');
    await notified(f0.id); // told at 2
    await report('test.a', 'c1', 'catalog:3');
    await report('test.a', 'c1', 'catalog:4');
    await run();
    expect((await finding('test.a')).open_subjects).toBe(4);
    expect(await pending(f0.id)).toBeNull(); // 4 >= 2×2 but only two more
    await report('test.a', 'c1', 'catalog:5');
    await run();
    expect(await pending(f0.id)).toBe('growth');
    await notified(f0.id);
    expect(await pending(f0.id)).toBeNull();
    expect((await finding('test.a')).notified_subjects).toBe(5);
  });

  it('a subject that is gone is cleared; the finding stays open while one remains', async () => {
    await withdraw('test.a', 'catalog:5');
    await run();
    const f = await finding('test.a');
    expect(f).toMatchObject({ open_subjects: 4, peak_subjects: 5, cleared_at: null });
    const gone = await one<{ cleared_at: string | null }>(
      `select cleared_at from public.vady_finding_subjects where finding_id = $1 and subject_key = 'catalog:5'`,
      [f.id]
    );
    expect(gone.cleared_at).not.toBeNull();
  });

  it('a finding nothing reports any more is cleared, quietly', async () => {
    await withdraw('test.a');
    await run();
    const f = await finding('test.a');
    expect(f.cleared_at).not.toBeNull();
    expect(f).toMatchObject({ open_subjects: 0, teams: 0, status: 'new' });
    expect(await events(f.id, 'cleared')).toBe(1);
    expect(await pending(f.id)).toBeNull();
    expect(
      (
        await one<{ n: number }>(
          'select count(*)::int as n from public.vady_finding_subjects where finding_id = $1 and cleared_at is null',
          [f.id]
        )
      ).n
    ).toBe(0);
  });

  it('back within the hour is the same episode; back after it is told again', async () => {
    const f0 = await finding('test.a');
    await report('test.a', 'c1', 'catalog:1');
    await run();
    let f = await finding('test.a');
    expect(f).toMatchObject({ cleared_at: null, reopened_count: 0, open_subjects: 1 });
    expect(await pending(f0.id)).toBeNull();

    await withdraw('test.a');
    await run();
    await away(f0.id, '2 hours');
    await report('test.a', 'c1', 'catalog:1');
    await run();
    f = await finding('test.a');
    expect(f).toMatchObject({ status: 'new', reopened_count: 1, cleared_at: null });
    expect(await events(f0.id, 'regression')).toBe(1);
    expect(await pending(f0.id)).toBe('regression');
  });

  it('a second cause of the same class is a second finding', async () => {
    await report('test.a', 'c2', 'catalog:9');
    await run();
    const second = await finding('test.a', 'c2');
    expect(second.id).not.toBe((await finding('test.a')).id);
    expect(await pending(second.id)).toBe('new');
    await withdraw('test.a');
    await run();
  });
});

describe('fixed, ignored and the statuses the owner chose', () => {
  beforeAll(async () => {
    await standIn('test.s');
  });
  beforeEach(async () => {
    await withdraw('test.s');
  });

  it('fixed and seen again after it had gone: a regression, new, with the commit kept', async () => {
    await report('test.s', 'c1', 'catalog:1');
    await run();
    const f0 = await finding('test.s');
    await setStatus(f0.id, 'approved', 'owner:tg');
    await setStatus(f0.id, 'in_progress', 'agent:fix-1');
    expect(await setStatus(f0.id, 'fixed', 'agent:fix-1', 'abc1234')).toMatchObject({ ok: true });

    // Still reported right after the fix (not deployed yet): it stays fixed.
    await run();
    expect((await finding('test.s')).status).toBe('fixed');
    expect(await pending(f0.id)).toBeNull();

    await withdraw('test.s');
    await run();
    await report('test.s', 'c1', 'catalog:2');
    await run(); // back at once: after `fixed` there is no same-episode allowance
    const f = await finding('test.s');
    expect(f).toMatchObject({
      status: 'new',
      status_by: 'detector',
      reopened_count: 1,
      fix_sha: 'abc1234'
    });
    expect(await events(f0.id, 'regression')).toBe(1);
    expect(await pending(f0.id)).toBe('regression');
    const last = await one<{ detail: Record<string, unknown> }>(
      `select detail from private.vady_events where finding_id = $1 and kind = 'status' order by id desc limit 1`,
      [f0.id]
    );
    expect(last.detail).toMatchObject({ from: 'fixed', to: 'new', actor: 'detector' });
  });

  it('ignored and never fixed: comes back silent, however large', async () => {
    await report('test.s', 'quiet', 'catalog:1');
    await run();
    const f0 = await finding('test.s', 'quiet');
    await setStatus(f0.id, 'ignored', 'owner:admin');
    expect(await pending(f0.id)).toBeNull();
    await withdraw('test.s');
    await run();
    await away(f0.id, '3 days');
    for (const n of [1, 2, 3, 4, 5, 6, 7]) await report('test.s', 'quiet', `catalog:${n}`);
    await run();
    const f = await finding('test.s', 'quiet');
    expect(f).toMatchObject({ status: 'ignored', reopened_count: 0, open_subjects: 7 });
    expect(await pending(f0.id)).toBeNull();
    expect(await events(f0.id, 'regression')).toBe(0);
  });

  it('ignored after it had once been fixed: its return is a regression', async () => {
    await report('test.s', 'again', 'catalog:1');
    await run();
    const f0 = await finding('test.s', 'again');
    await setStatus(f0.id, 'fixed', 'owner:admin');
    await setStatus(f0.id, 'ignored', 'owner:admin');
    await withdraw('test.s');
    await run();
    await report('test.s', 'again', 'catalog:1');
    await run();
    expect(await finding('test.s', 'again')).toMatchObject({ status: 'new', reopened_count: 1 });
    expect(await pending(f0.id)).toBe('regression');
  });

  it.each(['approved', 'in_progress', 'later'])(
    '%s keeps its status when the finding comes back, and is not announced',
    async status => {
      const cause = `kept_${status}`;
      await report('test.s', cause, 'catalog:1');
      await run();
      const f0 = await finding('test.s', cause);
      await setStatus(f0.id, status, 'owner:tg');
      await withdraw('test.s');
      await run();
      await away(f0.id, '5 hours');
      await report('test.s', cause, 'catalog:1');
      await run();
      expect(await finding('test.s', cause)).toMatchObject({ status, reopened_count: 1 });
      expect(await pending(f0.id)).toBeNull();
    }
  );

  it('later that ran out with the finding still open is announced once', async () => {
    await report('test.s', 'wait', 'catalog:1');
    await run();
    const f0 = await finding('test.s', 'wait');
    await setStatus(f0.id, 'later', 'owner:tg');
    const until = Date.parse((await finding('test.s', 'wait')).later_until!);
    expect(Math.abs(until - Date.now() - 3 * 86_400_000)).toBeLessThan(120_000);
    expect(await pending(f0.id)).toBeNull();
    await db.root(
      `update public.vady_findings set later_until = now() - interval '1 minute',
         notified_at = now() - interval '3 days' where id = $1`,
      [f0.id]
    );
    expect(await pending(f0.id)).toBe('later_expired');
    await notified(f0.id);
    expect(await pending(f0.id)).toBeNull();
    // Any other status drops the date.
    await setStatus(f0.id, 'approved', 'owner:tg');
    expect((await finding('test.s', 'wait')).later_until).toBeNull();
  });
});

describe('private.vady_set_status', () => {
  let id: string;
  const STATUSES = ['new', 'approved', 'later', 'in_progress', 'fixed', 'ignored'];
  beforeAll(async () => {
    await standIn('test.t');
    await report('test.t', 'c1', 'catalog:1');
    await run();
    id = (await finding('test.t')).id;
  });

  it('the owner moves a finding from any status to any other, each change journaled', async () => {
    for (const from of STATUSES)
      for (const to of STATUSES) {
        if (from === to) continue;
        await db.root('update public.vady_findings set status = $2 where id = $1', [id, from]);
        const before = await events(id, 'status');
        const actor = to.length % 2 ? 'owner:tg' : 'owner:admin';
        expect(await setStatus(id, to, actor), `${from} → ${to}`).toMatchObject({
          ok: true,
          changed: true,
          status: to,
          from
        });
        expect(await events(id, 'status')).toBe(before + 1);
        const last = await one<{ detail: Record<string, unknown> }>(
          `select detail from private.vady_events where finding_id = $1 and kind = 'status' order by id desc limit 1`,
          [id]
        );
        expect(last.detail).toMatchObject({ from, to, actor });
      }
  });

  it('the status it already has changes nothing and writes nothing', async () => {
    await setStatus(id, 'approved', 'owner:tg');
    const before = await events(id, 'status');
    expect(await setStatus(id, 'approved', 'owner:admin')).toMatchObject({
      ok: true,
      changed: false
    });
    expect(await events(id, 'status')).toBe(before);
    expect((await finding('test.t')).status_by).toBe('owner:tg');
  });

  it('an agent takes an approved finding and closes it with a commit, nothing else', async () => {
    await setStatus(id, 'approved', 'owner:tg');
    for (const to of ['new', 'approved', 'later', 'ignored'])
      expect(await setStatus(id, to, 'agent:a1')).toMatchObject({
        ok: false,
        code: 'VADY_TRANSITION_FORBIDDEN'
      });
    // Not in progress yet: closing is refused, and the answer says where the finding is.
    expect(await setStatus(id, 'fixed', 'agent:a1', 'abc1234')).toEqual(
      expect.objectContaining({ ok: false, code: 'VADY_STATUS_CHANGED', status: 'approved' })
    );
    expect(await setStatus(id, 'in_progress', 'agent:a1')).toMatchObject({
      ok: true,
      changed: true
    });
    // The same agent asking again is answered as done; another one learns it is taken.
    expect(await setStatus(id, 'in_progress', 'agent:a1')).toMatchObject({
      ok: true,
      changed: false
    });
    expect(await setStatus(id, 'in_progress', 'agent:a2')).toMatchObject({
      ok: false,
      code: 'VADY_STATUS_CHANGED',
      status: 'in_progress'
    });
    expect(await setStatus(id, 'fixed', 'agent:a1')).toMatchObject({
      ok: false,
      code: 'VADY_SHA_REQUIRED'
    });
    expect(await setStatus(id, 'fixed', 'agent:a1', 'abc1234')).toMatchObject({
      ok: true,
      changed: true
    });
    expect(await finding('test.t')).toMatchObject({
      status: 'fixed',
      status_by: 'agent:a1',
      fix_sha: 'abc1234'
    });
  });

  it('an agent at work is told when the owner changed his mind', async () => {
    await setStatus(id, 'approved', 'owner:tg');
    await setStatus(id, 'in_progress', 'agent:a1');
    await setStatus(id, 'ignored', 'owner:tg');
    const before = await events(id, 'status');
    expect(await setStatus(id, 'fixed', 'agent:a1', 'def5678')).toMatchObject({
      ok: false,
      code: 'VADY_STATUS_CHANGED',
      status: 'ignored',
      status_by: 'owner:tg'
    });
    expect(await events(id, 'status')).toBe(before);
    expect((await finding('test.t')).status).toBe('ignored');
    for (const from of ['new', 'later', 'fixed', 'ignored', 'in_progress']) {
      await db.root('update public.vady_findings set status = $2, status_by = null where id = $1', [
        id,
        from
      ]);
      expect(await setStatus(id, 'in_progress', 'agent:a1'), from).toMatchObject({
        ok: false,
        code: 'VADY_STATUS_CHANGED',
        status: from
      });
    }
  });

  it('refuses an actor, a status or a commit it does not know', async () => {
    await expect(setStatus(id, 'approved', 'someone')).rejects.toThrow(/INVALID_INPUT/u);
    await expect(setStatus(id, 'done', 'owner:tg')).rejects.toThrow(/INVALID_INPUT/u);
    await expect(setStatus(id, 'fixed', 'owner:tg', 'not-a-sha')).rejects.toThrow(/INVALID_INPUT/u);
    expect(
      await setStatus('09200000-0000-4000-8000-0000000000ff', 'approved', 'owner:tg')
    ).toMatchObject({
      ok: false,
      code: 'VADY_FINDING_NOT_FOUND'
    });
  });
});

describe('a check that fails', () => {
  beforeAll(async () => {
    await standIn('test.ok');
    await standIn('test.bad');
    await report('test.ok', 'c1', 'catalog:1');
    await report('test.bad', 'c1', 'catalog:1');
    await run();
  });

  it('is rolled back alone, named in the run and becomes a finding; the others go on', async () => {
    await db.db.exec(`create or replace function private.vady_check_test_bad()
      returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
      language plpgsql as $$ begin raise exception 'CHECK_BROKE'; end $$;`);
    await report('test.ok', 'c1', 'catalog:2');
    const result = (await run()) as { checks_failed: { class: string; message: string }[] };
    expect(result.checks_failed).toHaveLength(1);
    expect(result.checks_failed[0]).toMatchObject({ class: 'test.bad', message: 'CHECK_BROKE' });
    expect((await finding('test.ok')).open_subjects).toBe(2);
    // What the broken check had found is not cleared: unknown is not gone.
    expect(await finding('test.bad')).toMatchObject({
      cleared_at: null,
      open_subjects: 1,
      occurrences: 1
    });
    const broken = await finding('vady.check_broken', 'test.bad');
    expect(broken).toMatchObject({ status: 'new', open_subjects: 1 });
    expect(broken.evidence.sample[0]!.subject_key).toBe('class:test.bad');
    expect(await pending(broken.id)).toBe('new');
    const last = await one<{ checks_failed: { class: string }[]; checks_ok: number }>(
      'select checks_failed, checks_ok from private.vady_runs order by id desc limit 1'
    );
    expect(last.checks_failed.map(row => row.class)).toEqual(['test.bad']);
    expect(last.checks_ok).toBeGreaterThanOrEqual(2);
  });

  it('an answer outside the contract is a failure of that check too', async () => {
    await db.db.exec(`create or replace function private.vady_check_test_bad()
      returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
      language sql as $$ select null::text, 'catalog:1'::text, null::uuid, null::jsonb, null::timestamptz $$;`);
    const result = (await run()) as { checks_failed: { class: string; message: string }[] };
    expect(result.checks_failed[0]).toMatchObject({
      class: 'test.bad',
      message: 'VADY_CHECK_CONTRACT'
    });
    expect((await finding('vady.check_broken', 'test.bad')).cleared_at).toBeNull();
  });

  it('a class whose function is missing is named, not fatal', async () => {
    await db.root(
      `insert into private.vady_classes(class, area, title_uk, check_fn, severity)
       values ('test.nofn', 'vady', 'x', 'vady_check_not_there', 1)`
    );
    const result = (await run()) as { checks_failed: { class: string; message: string }[] };
    expect(result.checks_failed.map(row => row.class).sort()).toEqual(['test.bad', 'test.nofn']);
    await db.root(
      `delete from public.vady_findings where class = 'vady.check_broken' and cause_key = 'test.nofn'`
    );
    await db.root(`delete from private.vady_classes where class = 'test.nofn'`);
  });

  it('mended, its broken finding clears', async () => {
    await db.db.exec(`create or replace function private.vady_check_test_bad()
      returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
      language sql stable as $$
        select r.cause_key, r.subject_key, r.team_id, r.evidence::jsonb, r.since
        from private.vady_test_rows r where r.class = 'test.bad' $$;`);
    expect(await run()).toMatchObject({ checks_failed: [] });
    expect((await finding('vady.check_broken', 'test.bad')).cleared_at).not.toBeNull();
    expect((await finding('test.bad')).occurrences).toBe(2);
  });

  it('a disabled class is not run', async () => {
    await db.root(`update private.vady_classes set enabled = false where class = 'test.ok'`);
    const before = (await finding('test.ok')).occurrences;
    await run();
    expect((await finding('test.ok')).occurrences).toBe(before);
    await db.root(`update private.vady_classes set enabled = true where class = 'test.ok'`);
  });
});

describe('healing', () => {
  const heals = async (klass: string) =>
    (
      await one<{ n: number }>(
        'select count(*)::int as n from private.vady_test_heals where class = $1',
        [klass]
      )
    ).n;
  const healedAgo = (interval: string) =>
    db.root(
      `update public.vady_finding_subjects s set last_heal_at = last_heal_at - $1::interval
       from public.vady_findings f where f.id = s.finding_id and f.class like 'test.h%'`,
      [interval]
    );
  beforeAll(async () => {
    await standIn('test.h', { heal: 'acts' });
    await standIn('test.hf', { heal: 'fails' });
  });

  it('does nothing until the owner turns it on for the class', async () => {
    await report('test.h', 'c1', 'catalog:1');
    await run();
    expect(await heals('test.h')).toBe(0);
    expect(await pending((await finding('test.h')).id)).toBe('new');
  });

  it('tries a subject twice in 24 hours, half an hour apart, and journals each attempt', async () => {
    await db.root(`update private.vady_classes set auto_heal = true where class = 'test.h'`);
    const f = await finding('test.h');
    await run();
    expect(await heals('test.h')).toBe(1);
    // Healing may still mend it: nobody is disturbed yet.
    expect(await pending(f.id)).toBeNull();
    await run(); // five minutes later is too soon
    expect(await heals('test.h')).toBe(1);
    await healedAgo('31 minutes');
    await run();
    expect(await heals('test.h')).toBe(2);
    expect(await pending(f.id)).toBeNull(); // the second attempt has half an hour to work
    await healedAgo('2 hours');
    await run();
    await run();
    expect(await heals('test.h')).toBe(2); // the limit
    // Both attempts used and it is still here: an ordinary finding.
    expect(await pending(f.id)).toBe('new');
    const subject = await one<{ heal_attempts: number }>(
      'select heal_attempts from public.vady_finding_subjects where finding_id = $1',
      [f.id]
    );
    expect(subject.heal_attempts).toBe(2);
    expect(await events(f.id, 'heal')).toBe(2);
    const journal = await db.root<{ detail: Record<string, unknown> }>(
      `select detail from private.vady_events where finding_id = $1 and kind = 'heal' order by id`,
      [f.id]
    );
    expect(journal.map(row => row.detail)).toEqual([
      { subject_key: 'catalog:1', attempt: 1, acted: true, error: null },
      { subject_key: 'catalog:1', attempt: 2, acted: true, error: null }
    ]);
  });

  it('a day later the subject may be tried again', async () => {
    await healedAgo('24 hours');
    await run();
    expect(await heals('test.h')).toBe(3);
    const subject = await one<{ heal_attempts: number }>(
      `select heal_attempts from public.vady_finding_subjects s join public.vady_findings f on f.id = s.finding_id
       where f.class = 'test.h'`
    );
    expect(subject.heal_attempts).toBe(1);
  });

  it('an ignored finding is left alone', async () => {
    const f = await finding('test.h');
    await setStatus(f.id, 'ignored', 'owner:admin');
    await healedAgo('2 days');
    await run();
    expect(await heals('test.h')).toBe(3);
  });

  it('a healer that fails spends the attempt, is journaled, and does not break the pass', async () => {
    await db.root(`update private.vady_classes set auto_heal = true where class = 'test.hf'`);
    await report('test.hf', 'c1', 'catalog:7');
    const result = await run();
    expect(result).toMatchObject({ checks_failed: [] });
    const f = await finding('test.hf');
    expect(f.open_subjects).toBe(1);
    const journal = await one<{ detail: { acted: boolean; error: { message: string } } }>(
      `select detail from private.vady_events where finding_id = $1 and kind = 'heal'`,
      [f.id]
    );
    expect(journal.detail.acted).toBe(false);
    expect(journal.detail.error.message).toBe('HEALER_BROKE');
    // The healer's own write went with its failure.
    expect(await heals('test.hf')).toBe(0);
  });

  it('does not heal after a check that failed in the same pass: what is open is not known', async () => {
    const f = await finding('test.hf');
    await healedAgo('2 days');
    await db.db.exec(`create or replace function private.vady_check_test_hf()
      returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
      language plpgsql as $$ begin raise exception 'CHECK_BROKE'; end $$;`);
    await run();
    expect(await events(f.id, 'heal')).toBe(1);
    await db.root(`update private.vady_classes set enabled = false where class = 'test.hf'`);
  });
});

describe('private.vady_heartbeat', () => {
  const beat = async () =>
    (await one<{ r: Record<string, unknown> }>('select private.vady_heartbeat() as r')).r;

  it('says nothing while passes are recent', async () => {
    await run();
    expect(await beat()).toMatchObject({ stale: false, runs_failing: false });
    expect(
      (
        await one<{ n: number }>(
          `select count(*)::int as n from public.vady_findings where class = 'vady.detector_stale'`
        )
      ).n
    ).toBe(0);
  });

  it('thirty minutes without a pass is a finding, twenty-five (a pass missed) is not; the next pass clears it', async () => {
    await db.root(`update private.vady_runs set at = at - interval '25 minutes'`);
    expect(await beat()).toMatchObject({ stale: false });
    expect(
      (
        await one<{ n: number }>(
          `select count(*)::int as n from public.vady_findings where class = 'vady.detector_stale'`
        )
      ).n
    ).toBe(0);
    await db.root(`update private.vady_runs set at = at - interval '10 minutes'`);
    expect(await beat()).toMatchObject({ stale: true });
    const f = await finding('vady.detector_stale', 'no_recent_run');
    expect(f).toMatchObject({ status: 'new', open_subjects: 1 });
    expect(f.evidence.sample[0]!.subject_key).toBe('detector:run_checks');
    expect(await pending(f.id)).toBe('new');
    await beat();
    expect((await finding('vady.detector_stale', 'no_recent_run')).occurrences).toBe(2);
    await run();
    expect(await beat()).toMatchObject({ stale: false });
    expect((await finding('vady.detector_stale', 'no_recent_run')).cleared_at).not.toBeNull();
  });

  it('before the first pass ever it counts from the installation', async () => {
    await db.root(`create table private.vady_runs_kept as select * from private.vady_runs`);
    await db.root('delete from private.vady_runs');
    expect(await beat()).toMatchObject({ stale: false, last_run_at: null });
    await db.root(
      `update private.vady_events set at = at - interval '1 hour' where kind = 'installed'`
    );
    expect(await beat()).toMatchObject({ stale: true });
    await db.root('insert into private.vady_runs select * from private.vady_runs_kept');
    await db.root('drop table private.vady_runs_kept');
    await run();
    await beat();
  });

  it('three failed runs of the cron job in a row are a finding of their own', async () => {
    await db.db.exec(`
      create table cron.job_run_details(jobid bigint, runid bigserial, status text, return_message text,
        start_time timestamptz);
      insert into cron.job(jobid, jobname) values (901, 'soty-vady-checks');
      insert into cron.job_run_details(jobid, status, return_message, start_time) values
        (901, 'succeeded', '1 row', now() - interval '20 minutes'),
        (901, 'failed', 'ERROR: canceling statement due to statement timeout', now() - interval '15 minutes'),
        (901, 'failed', 'ERROR: canceling statement due to statement timeout', now() - interval '10 minutes');`);
    expect(await beat()).toMatchObject({ runs_failing: false });
    await db.root(
      `insert into cron.job_run_details(jobid, status, return_message, start_time)
       values (901, 'failed', 'ERROR: canceling statement due to statement timeout', now() - interval '5 minutes')`
    );
    expect(await beat()).toMatchObject({ runs_failing: true });
    const f = await finding('vady.detector_stale', 'runs_failing');
    expect(f.open_subjects).toBe(1);
    await db.root(
      `insert into cron.job_run_details(jobid, status, return_message, start_time) values (901, 'succeeded', '1 row', now())`
    );
    expect(await beat()).toMatchObject({ runs_failing: false });
    expect((await finding('vady.detector_stale', 'runs_failing')).cleared_at).not.toBeNull();
  });

  it('still reports a silent detector when the history of pg_cron cannot be read', async () => {
    await db.root('alter table cron.job_run_details rename column status to status_was');
    try {
      await db.root(`update private.vady_runs set at = at - interval '35 minutes'`);
      expect(await beat()).toMatchObject({ stale: true, runs_failing: false });
      expect(
        (await finding('vady.detector_stale', 'no_recent_run')).cleared_at,
        'the first witness does not depend on the second'
      ).toBeNull();
    } finally {
      await db.root('alter table cron.job_run_details rename column status_was to status');
    }
  });
});

describe('20261231922000 catalog.r2_reconciliation_stuck', () => {
  const OWNER = '09220000-0000-4000-8000-000000000001';
  const R2 = '09220000-0000-4000-8000-000000000011';
  const DRIVE = '09220000-0000-4000-8000-000000000012';
  const catalog = (n: number) => `09220000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
  const found = () =>
    db.root<{
      cause_key: string;
      subject_key: string;
      team_id: string;
      evidence: Record<string, unknown>;
    }>(
      `select cause_key, subject_key, team_id, evidence
       from private.vady_check_catalog_r2_reconciliation_stuck() where team_id = $1 order by subject_key`,
      [R2]
    );

  beforeAll(async () => {
    // Only the rows the check reads; the catalogs' own rules are not what is under test.
    await db.root('set session_replication_role = replica');
    try {
      await db.root(
        `insert into public.teams(id, name, owner_id, storage_backend) values
           ($1, 'Vady R2', $3, 'r2'), ($2, 'Vady Drive', $3, 'drive')`,
        [R2, DRIVE, OWNER]
      );
      await db.root(
        `insert into public.team_catalog_updater_items
           (catalog_material_id, team_id, round_due_at, next_attempt_at, reconciliation_required) values
           ($1, $5, now() - interval '2 hours', 'infinity', true),   -- parked, the readback never settles it
           ($2, $5, now() - interval '2 hours', 'infinity', true),   -- parked with nothing to settle it
           ($3, $5, now() - interval '10 minutes', 'infinity', true),-- parked a moment ago
           ($4, $5, null, now(), false),                             -- healthy
           ($6, $7, now() - interval '2 hours', 'infinity', true)    -- a Drive space: its readback works`,
        [catalog(1), catalog(2), catalog(3), catalog(4), R2, catalog(5), DRIVE]
      );
      await db.root(
        `insert into private.catalog_update_reconciliations
           (catalog_material_id, marker, expected_count, product_count, settings_snapshot, created_at) values
           ($1, gen_random_uuid(), 3, 3, '{}', now() - interval '90 minutes'),
           ($2, gen_random_uuid(), 3, 3, '{}', now() - interval '5 minutes'),
           ($3, gen_random_uuid(), 3, 3, '{}', now() - interval '90 minutes')`,
        [catalog(1), catalog(3), catalog(5)]
      );
      await db.root(
        `insert into public.team_catalog_update_attempts
           (attempt_id, catalog_material_id, team_id, round_due_at, trigger_kind, started_at, ended_at, result) values
           ('09220000-0000-4000-8000-000000000201', $1, $3, now() - interval '2 hours', 'schedule',
            now() - interval '100 minutes', now() - interval '95 minutes', 'unknown'),
           ('09220000-0000-4000-8000-000000000202', $2, $3, now() - interval '2 hours', 'schedule',
            now() - interval '100 minutes', now() - interval '95 minutes', 'unknown')`,
        [catalog(1), catalog(2), R2]
      );
    } finally {
      await db.root('set session_replication_role = origin');
    }
  });

  it('reports the R2 catalogs parked for more than twenty minutes, and why', async () => {
    const rows = await found();
    expect(rows.map(row => row.subject_key)).toEqual([
      `catalog:${catalog(1)}`,
      `catalog:${catalog(2)}`
    ]);
    expect(rows.every(row => row.cause_key === 'r2_reconciliation' && row.team_id === R2)).toBe(
      true
    );
    expect(rows[0]!.evidence).toMatchObject({
      reason: 'readback_never_settles',
      never_retried: true,
      attempt_result: 'unknown',
      attempt_id: '09220000-0000-4000-8000-000000000201'
    });
    expect(rows[1]!.evidence).toMatchObject({ reason: 'no_reconciliation_row' });
  });

  it('20261231926000: a Drive catalog parked for more than thirty minutes is a cause of its own', async () => {
    const drive = await db.root<{ cause_key: string; subject_key: string }>(
      `select cause_key, subject_key from private.vady_check_catalog_r2_reconciliation_stuck()
       where team_id = $1`,
      [DRIVE]
    );
    expect(drive).toEqual([
      { cause_key: 'drive_reconciliation', subject_key: `catalog:${catalog(5)}` }
    ]);
    await db.root(
      `update private.catalog_update_reconciliations set created_at = now() - interval '25 minutes'
       where catalog_material_id = $1`,
      [catalog(5)]
    );
    expect(
      await db.root(
        'select 1 from private.vady_check_catalog_r2_reconciliation_stuck() where team_id = $1',
        [DRIVE]
      )
    ).toEqual([]);
  });

  it('through a pass: one finding of two catalogs in one space, sharpest severity', async () => {
    await run();
    const f = await finding('catalog.r2_reconciliation_stuck', 'r2_reconciliation');
    expect(f).toMatchObject({ status: 'new', open_subjects: 2, teams: 1 });
    const listed = await one<{ severity: number; notify_reason: string; area: string }>(
      'select severity, notify_reason, area from public.analytics_vady_findings where id = $1',
      [f.id]
    );
    expect(listed).toEqual({ severity: 3, notify_reason: 'new', area: 'catalogs' });
    const hash = f.evidence_hash;
    await run();
    // The evidence holds nothing that moves between passes: the report is not asked for again.
    expect(
      (await finding('catalog.r2_reconciliation_stuck', 'r2_reconciliation')).evidence_hash
    ).toBe(hash);
  });

  it('released by hand, the catalogs leave and the finding clears', async () => {
    await db.root('set session_replication_role = replica');
    await db.root(
      `update public.team_catalog_updater_items set reconciliation_required = false, next_attempt_at = now()
       where team_id = $1`,
      [R2]
    );
    await db.root('set session_replication_role = origin');
    expect(await found()).toEqual([]);
    await run();
    expect(
      (await finding('catalog.r2_reconciliation_stuck', 'r2_reconciliation')).cleared_at
    ).not.toBeNull();
  });
});

/**
 * 20261231923000–927000: the catalog watchdog's checks (fleur WATCHDOG.md C01–C17) and the space
 * whose status says «Усе працює» while its background work stopped. Each class is driven by a
 * fixture that just crosses its threshold and one that just does not; each block uses spaces of
 * its own and reads only their rows, so the classes do not see each other's fixtures.
 */
describe('20261231923000–927000 the watchdog classes', () => {
  const OWNER = '09230000-0000-4000-8000-0000000000f1';
  let seq = 0;
  const id = (block: number) =>
    `0923${String(block).padStart(4, '0')}-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
  interface Raw {
    raw: string;
  }
  const raw = (sql: string): Raw => ({ raw: sql });
  const ago = (interval: string) => raw(`now() - interval '${interval}'`);
  const columns = new Map<string, { name: string; type: string; required: boolean }[]>();
  const allowed = new Map<string, Map<string, string>>();

  /** Inserts one row, filling every required column the caller did not name with a harmless value. */
  async function insertRow(table: string, values: Record<string, unknown>) {
    if (!columns.has(table))
      columns.set(
        table,
        await db.root<{ name: string; type: string; required: boolean }>(
          `select a.attname as name, format_type(a.atttypid, a.atttypmod) as type,
                    a.attnotnull and not a.atthasdef and a.attidentity = '' and a.attgenerated = '' as required
             from pg_attribute a where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped`,
          [table]
        )
      );
    if (!allowed.has(table)) {
      // The first value a `col in (…)` check allows, for the required text columns left unnamed.
      const firsts = new Map<string, string>();
      for (const { def } of await db.root<{ def: string }>(
        `select pg_get_constraintdef(oid) as def from pg_constraint where conrelid = $1::regclass and contype = 'c'`,
        [table]
      )) {
        const match = /^CHECK \(\(?\(?([a-z_]+)\)?(?:::text)? = ANY \(\(?ARRAY\['([^']*)'/u.exec(
          def
        );
        if (match && !firsts.has(match[1]!)) firsts.set(match[1]!, match[2]!);
      }
      allowed.set(table, firsts);
    }
    const names: string[] = [];
    const exprs: string[] = [];
    const params: unknown[] = [];
    for (const column of columns.get(table)!) {
      if (!column.required && !(column.name in values)) continue;
      let value = column.name in values ? values[column.name] : undefined;
      if (value === undefined) {
        if (!column.required) continue;
        value =
          allowed.get(table)!.get(column.name) ??
          (/(url|link)$/u.test(column.name) ? 'https://vady.test/x' : dummy(column.type));
      }
      names.push(`"${column.name}"`);
      if (value !== null && typeof value === 'object' && 'raw' in (value as Raw))
        exprs.push(`(${(value as Raw).raw})::${column.type}`);
      else {
        params.push(value === null || typeof value !== 'object' ? value : JSON.stringify(value));
        exprs.push(`$${params.length}::${column.type}`);
      }
    }
    for (const name of Object.keys(values))
      if (!columns.get(table)!.some(column => column.name === name))
        throw new Error(`${table} has no column ${name}`);
    await db.root(`insert into ${table}(${names.join(', ')}) values (${exprs.join(', ')})`, params);
  }
  function dummy(type: string): unknown {
    if (type === 'uuid') return raw('gen_random_uuid()');
    if (type === 'bytea') return raw('extensions.gen_random_bytes(32)');
    if (type.startsWith('timestamp')) return raw('now()');
    if (type === 'date') return raw('current_date');
    if (type === 'jsonb' || type === 'json') return {};
    if (type === 'boolean') return false;
    if (/^(integer|bigint|smallint|numeric|real|double)/u.test(type)) return 1;
    if (type.endsWith('[]')) return raw(`'{}'`);
    if (type === 'interval') return '1 hour';
    return 'x';
  }

  /** A space; allowed to work unless told otherwise (its owner is an admin). */
  async function space(team: string, options: { r2?: boolean; allowed?: boolean } = {}) {
    await insertRow('public.teams', {
      id: team,
      name: 'Vady watchdog',
      owner_id: options.allowed === false ? id(99) : OWNER,
      storage_backend: options.r2 === false ? 'drive' : 'r2',
      status: 'active',
      storage_pilot: false
    });
  }
  /** A catalog: its video, its sheet, the catalog row, its profile and its schedule item. */
  async function catalog(
    team: string,
    options: {
      interval?: string | null;
      nextRunAt?: Raw | null;
      roundDueAt?: Raw | null;
      lastUpdatedAt?: Raw | null;
      restitch?: boolean;
      videoLifecycle?: string;
      reconciliation?: boolean;
    } = {}
  ) {
    const video = id(98);
    const sheet = id(97);
    await insertRow('public.team_materials', {
      id: video,
      team_id: team,
      kind: 'file',
      category: 'video',
      space_object_id: raw('gen_random_uuid()'),
      parent_folder_id: raw('gen_random_uuid()'),
      lifecycle: options.videoLifecycle ?? 'active',
      trashed_at: options.videoLifecycle === 'trashed' ? raw('now()') : null
    });
    await insertRow('public.team_materials', {
      id: sheet,
      team_id: team,
      kind: 'file',
      parent_folder_id: raw('gen_random_uuid()'),
      mime_type: 'text/csv',
      lifecycle: 'active',
      companion_kind: 'product_catalog',
      companion_of: video
    });
    await insertRow('public.team_product_catalogs', {
      material_id: sheet,
      team_id: team,
      video_material_id: video,
      video_link: 'https://vady.test/video',
      last_updated_at: options.lastUpdatedAt ?? raw('now()'),
      created_at: ago('30 days')
    });
    await insertRow('public.team_catalog_update_profiles', {
      catalog_material_id: sheet,
      team_id: team,
      restitch: options.restitch ?? false
    });
    await insertRow('public.team_catalog_updater_items', {
      catalog_material_id: sheet,
      team_id: team,
      update_interval: options.interval === undefined ? '1h' : options.interval,
      next_run_at:
        options.nextRunAt !== undefined
          ? options.nextRunAt
          : options.interval === null
            ? null
            : raw("now() + interval '30 minutes'"),
      round_due_at: options.roundDueAt ?? null,
      next_attempt_at: raw('now()'),
      reconciliation_required: options.reconciliation ?? false
    });
    return sheet;
  }
  async function attempt(
    catalogId: string,
    team: string,
    started: Raw,
    result: string,
    options: {
      trigger?: string;
      ended?: Raw | null;
      stage?: string;
      code?: string;
      roundDueAt?: Raw;
      changes?: Record<string, unknown>;
    } = {}
  ) {
    const attemptId = id(96);
    await insertRow('public.team_catalog_update_attempts', {
      attempt_id: attemptId,
      catalog_material_id: catalogId,
      team_id: team,
      round_due_at: options.roundDueAt ?? started,
      trigger_kind: options.trigger ?? 'schedule',
      started_at: started,
      ended_at:
        options.ended !== undefined
          ? options.ended
          : result === 'running'
            ? null
            : raw(`(${started.raw}) + interval '2 minutes'`),
      result,
      failure_code: options.code ?? null,
      actual_changes: options.changes ?? null,
      stage_history: options.stage
        ? raw(`jsonb_build_array(jsonb_build_object('stage', '${options.stage}', 'at', now()))`)
        : raw(`'[]'::jsonb`)
    });
    return attemptId;
  }
  const rowsOf = async (fn: string, team: string) =>
    db.root<{ cause_key: string; subject_key: string; evidence: Record<string, unknown> }>(
      `select cause_key, subject_key, evidence from private.${fn}() where team_id = $1
       order by cause_key, subject_key`,
      [team]
    );
  /** A computer of the space that claimed this long ago (inside `replica`). */
  async function agentOnline(
    team: string,
    lastClaim = '1 minute',
    extra: Record<string, unknown> = {}
  ) {
    await insertRow('private.team_recovery_delegations', {
      team_id: team,
      actor_id: OWNER,
      expires_at: raw("now() + interval '20 days'"),
      last_claim_at: ago(lastClaim),
      ...extra
    });
  }
  const replica = async (work: () => Promise<void>) => {
    await db.root('set session_replication_role = replica');
    try {
      await work();
    } finally {
      await db.root('set session_replication_role = origin');
    }
  };

  // The catalog lane's self-healing (20261231931000–940000), as this tree has it. Moved aside the
  // database is the one before it, which is what the older thresholds are held against.
  const SWEEPS = [
    'close_stalled_catalog_rounds',
    'retry_stale_catalog_publications',
    'settle_catalog_schedule_holds'
  ];
  const rename = (from: string, to: string) =>
    db.db.exec(
      [
        ...SWEEPS.map(
          name => `alter function private.${name}${from}(integer) rename to ${name}${to};`
        ),
        `alter table private.creation_closures${from} rename to creation_closures${to};`
      ].join('\n')
    );
  const mechanismsAside = () => rename('', '_aside');
  const mechanismsBack = () => rename('_aside', '');

  beforeAll(async () => {
    await mechanismsAside();
    await replica(async () => {
      await insertRow('public.admin_users', { user_id: OWNER });
    });
  });
  afterAll(mechanismsBack);

  it('every class is registered with its check, its severity and its area', async () => {
    const classes = await db.root<{
      class: string;
      severity: number;
      area: string;
      check_fn: string;
    }>(
      `select class, severity, area, check_fn from private.vady_classes
       where class like 'catalog.%' or class like 'space.%' order by class`
    );
    expect(classes.map(row => `${row.class} ${row.severity} ${row.area}`)).toEqual([
      'catalog.agent_work_waiting 2 agent',
      'catalog.attempt_stuck 3 catalogs',
      'catalog.consecutive_failures 2 catalogs',
      'catalog.creation_closed_while_agent_working 2 catalogs',
      'catalog.creation_failed 1 catalogs',
      'catalog.creation_stuck 2 catalogs',
      'catalog.new_error_fingerprint 1 catalogs',
      'catalog.no_recent_success 3 catalogs',
      'catalog.publication_overdue 3 catalogs',
      'catalog.r2_reconciliation_stuck 3 catalogs',
      'catalog.restitch_prep_mismatch 3 restitch',
      'catalog.retry_storm 2 catalogs',
      'catalog.schedule_not_opened 3 catalogs',
      'catalog.schedule_slots_missed 2 catalogs',
      'catalog.sync_stuck 2 storage',
      'catalog.trash_operation_stuck 2 storage',
      'catalog.trashed_but_scheduled 2 catalogs',
      'catalog.updater_tick_degraded 2 catalogs',
      'catalog.updater_tick_drive_down 3 catalogs',
      'catalog.video_not_refreshed 3 restitch',
      'catalog.video_work_unfinished 2 restitch',
      'space.background_status_mismatch 2 agent'
    ]);
    // Every check runs on a database with nothing wrong in it, inside the pass's budget.
    const result = (await run()) as { checks_failed: { class: string }[] };
    expect(result.checks_failed.filter(row => !row.class.startsWith('test.'))).toEqual([]);
  });

  describe('C01 catalog.attempt_stuck', () => {
    const team = id(1);
    let stuck = '';
    beforeAll(async () => {
      await replica(async () => {
        await space(team);
        // One instant for the item's round and its attempt's: each statement has its own now().
        const { at } = (
          await db.root<{ at: string }>("select (now() - interval '3 hours')::text as at")
        )[0]!;
        const round = raw(`'${at}'::timestamptz`);
        const a = await catalog(team, { roundDueAt: round });
        stuck = await attempt(a, team, round, 'running', { stage: 'finalizing' });
        const b = await catalog(team);
        await attempt(b, team, ago('100 minutes'), 'running', { stage: 'finalizing' });
        const c = await catalog(team, { reconciliation: true, roundDueAt: ago('3 hours') });
        await attempt(c, team, ago('3 hours'), 'unknown');
      });
    });
    it('reports an attempt running for more than two hours, by stage, and not one at 100 minutes', async () => {
      const rows = await rowsOf('vady_check_catalog_attempt_stuck', team);
      expect(rows.map(row => `${row.cause_key} ${row.subject_key}`)).toEqual([
        `running:finalizing attempt:${stuck}`
      ]);
      expect(rows[0]!.evidence).toMatchObject({ item_holds_round: true, trigger: 'schedule' });
    });
  });

  describe('C02 + C12 catalog.schedule_not_opened', () => {
    const team = id(2);
    const blocked = id(2);
    let due = '';
    let held = '';
    beforeAll(async () => {
      await replica(async () => {
        await space(team);
        await space(blocked, { allowed: false });
        due = await catalog(team, { nextRunAt: ago('15 minutes') });
        await catalog(team, { nextRunAt: ago('5 minutes') });
        await catalog(blocked, { nextRunAt: ago('2 hours') });
        held = await catalog(team, { roundDueAt: ago('7 hours') });
        await attempt(held, team, ago('7 hours'), 'failed', { code: 'PROCESS_FAILED' });
        // The pulse: the opener started a scheduled round elsewhere a moment ago.
        const pulse = await catalog(team);
        await attempt(pulse, team, ago('2 minutes'), 'success');
      });
    });
    it('due ten minutes ago and not opened; a held round with no live attempt; not a stopped space', async () => {
      expect(
        (await rowsOf('vady_check_catalog_schedule_not_opened', team)).map(
          row => `${row.cause_key} ${row.subject_key}`
        )
      ).toEqual([`not_opened catalog:${due}`, `round_held_without_attempt catalog:${held}`]);
      expect(await rowsOf('vady_check_catalog_schedule_not_opened', blocked)).toEqual([]);
    });
    it('with no scheduled start anywhere for half an hour the cause is the scheduler itself', async () => {
      await db.db.exec('begin');
      try {
        await db.root(
          `update public.team_catalog_update_attempts set started_at = started_at - interval '1 day'
           where trigger_kind = 'schedule' and started_at > now() - interval '30 minutes'`
        );
        const rows = await rowsOf('vady_check_catalog_schedule_not_opened', team);
        expect(rows.find(row => row.subject_key === `catalog:${due}`)?.cause_key).toBe(
          'scheduler_silent'
        );
      } finally {
        await db.db.exec('rollback');
      }
    });
  });

  describe('C03 catalog.schedule_slots_missed', () => {
    const team = id(3);
    let missed = '';
    beforeAll(async () => {
      await replica(async () => {
        await space(team);
        // Every two hours, next at +30 min: the past slots are -1h30, -3h30 … -23h30.
        missed = await catalog(team, { interval: '2h' });
        const once = await catalog(team, { interval: '2h' });
        for (let k = 2; k <= 12; k++)
          await attempt(
            once,
            team,
            raw(`now() + interval '30 minutes' - interval '${2 * k} hours' + interval '1 minute'`),
            'success'
          );
      });
    });
    it('reports a catalog with two or more slots missed, and not one late round', async () => {
      const rows = await rowsOf('vady_check_catalog_schedule_slots_missed', team);
      expect(rows.map(row => `${row.cause_key} ${row.subject_key}`)).toEqual([
        `not_started catalog:${missed}`
      ]);
      expect(rows[0]!.evidence).toEqual({ interval: '2h', missed_band: '10+' });
    });
  });

  describe('C04 catalog.no_recent_success', () => {
    const team = id(4);
    let stale = '';
    beforeAll(async () => {
      await replica(async () => {
        await space(team);
        stale = await catalog(team, { lastUpdatedAt: ago('4 hours') });
        await attempt(stale, team, ago('20 minutes'), 'failed', { code: 'DRIVE_UNAVAILABLE' });
        // 20261231996970: the person's own move and a silent computer are not ours to fix.
        const sourceChanged = await catalog(team, { lastUpdatedAt: ago('4 hours') });
        await attempt(sourceChanged, team, ago('20 minutes'), 'failed', { code: 'SOURCE_CHANGED' });
        const silent = await catalog(team, { lastUpdatedAt: ago('4 hours') });
        await attempt(silent, team, ago('20 minutes'), 'partial', {
          changes: { _videoKeptReason: 'COMPUTER_SILENT' }
        });
        await catalog(team, { lastUpdatedAt: ago('150 minutes') });
        const hanging = await catalog(team, { lastUpdatedAt: ago('5 hours') });
        await attempt(hanging, team, ago('3 hours'), 'running');
      });
    });
    it('hourly and nothing successful for more than three hours; not at two and a half; not a stuck attempt', async () => {
      expect(
        (await rowsOf('vady_check_catalog_no_recent_success', team)).map(
          row => `${row.cause_key} ${row.subject_key}`
        )
      ).toEqual([`latest_failed:drive_unavailable catalog:${stale}`]);
    });
  });

  describe('C04 counts from the schedule (20270103130000)', () => {
    const team = id(44);
    let overdue = '';
    beforeAll(async () => {
      const turnedOn = (catalogId: string, at: Raw, transaction: number) =>
        insertRow('private.catalog_settings_journal', {
          team_id: team,
          catalog_material_id: catalogId,
          observed_at: at,
          actor_kind: 'system_unknown',
          source: 'change',
          transaction_id: transaction,
          before_state: raw(`'{"updateInterval":null}'::jsonb`),
          after_state: raw(`'{"updateInterval":"1h"}'::jsonb`),
          changed_fields: raw(`array['updateInterval']`)
        });
      await replica(async () => {
        await space(team);
        // Old, never successful since: but the schedule is five minutes old.
        const fresh = await catalog(team, { lastUpdatedAt: ago('9 hours') });
        await turnedOn(fresh, ago('5 minutes'), 1);
        overdue = await catalog(team, { lastUpdatedAt: ago('9 hours') });
        await turnedOn(overdue, ago('4 hours'), 2);
      });
    });
    it('nothing is overdue before the schedule has had its time', async () => {
      expect(
        (await rowsOf('vady_check_catalog_no_recent_success', team)).map(row => row.subject_key)
      ).toEqual([`catalog:${overdue}`]);
    });
  });

  describe('C05 catalog.consecutive_failures and C17 catalog.video_not_refreshed', () => {
    const team = id(5);
    let failing = '';
    let videoStale = '';
    beforeAll(async () => {
      await replica(async () => {
        await space(team);
        failing = await catalog(team);
        await attempt(failing, team, ago('10 hours'), 'success');
        for (const at of ['3 hours', '2 hours', '1 hour'])
          await attempt(failing, team, ago(at), 'failed', { code: 'DRIVE_UNAVAILABLE' });
        const twice = await catalog(team);
        await attempt(twice, team, ago('10 hours'), 'success');
        for (const at of ['2 hours', '1 hour']) await attempt(twice, team, ago(at), 'failed');
        videoStale = await catalog(team, { restitch: true });
        await attempt(videoStale, team, ago('30 hours'), 'success');
        for (const at of ['20 hours', '10 hours', '1 hour'])
          await attempt(videoStale, team, ago(at), 'partial');
        const once = await catalog(team, { restitch: true });
        await attempt(once, team, ago('30 hours'), 'success');
        await attempt(once, team, ago('1 hour'), 'partial');
      });
    });
    it('three in a row is reported with its code, two is not; the partial-only restitch shape is left to C17', async () => {
      const rows = await rowsOf('vady_check_catalog_consecutive_failures', team);
      expect(rows.map(row => `${row.cause_key} ${row.subject_key}`)).toEqual([
        `failed:drive_unavailable catalog:${failing}`
      ]);
      expect(rows[0]!.evidence).toMatchObject({ band: '3+', codes: ['DRIVE_UNAVAILABLE'] });
    });
    it('C17: two partial rounds in a day and no full success for a day; not one partial', async () => {
      expect(
        (await rowsOf('vady_check_catalog_video_not_refreshed', team)).map(
          row => `${row.cause_key} ${row.subject_key}`
        )
      ).toEqual([`partial:no_video_replacement catalog:${videoStale}`]); // R2: no restitch job by design
    });
  });

  describe('20261231996000 C05/C17: a round that kept the video on purpose, and R2 versus Drive', () => {
    const r2 = id(5);
    const drive = id(5);
    const kept = (reason: string) => ({ changes: { _videoKeptReason: reason } });
    const cats: Record<string, string> = {};
    /** A restitching catalog: a success 30 hours ago, then these partial rounds. */
    async function partials(
      team: string,
      name: string,
      rounds: [string, Record<string, unknown>?][]
    ) {
      cats[name] = await catalog(team, { restitch: true });
      await attempt(cats[name], team, ago('30 hours'), 'success');
      for (const [at, changes] of rounds)
        await attempt(cats[name], team, ago(at), 'partial', changes ? { changes } : {});
    }
    beforeAll(async () => {
      await replica(async () => {
        await space(r2);
        await space(drive, { r2: false });
        const interval = { _videoKeptReason: 'RESTITCH_INTERVAL' };
        const unchanged = { _videoKeptReason: 'RESTITCH_UNCHANGED' };
        const silent = { _videoKeptReason: 'COMPUTER_SILENT' };
        const inProgress = { _videoKeptReason: 'RESTITCH_IN_PROGRESS' };
        // A reason the list does not know (the flow may invent one before Vady is told) is a failure.
        const unknownReason = { _videoKeptReason: 'RESTITCH_TIMED_OUT' };
        await partials(r2, 'inprogress', [
          ['20 hours', inProgress],
          ['10 hours', inProgress],
          ['1 hour', inProgress]
        ]);
        await partials(r2, 'unknown', [
          ['20 hours', unknownReason],
          ['10 hours', unknownReason],
          ['1 hour', unknownReason]
        ]);
        await partials(r2, 'interval', [
          ['20 hours', interval],
          ['10 hours', interval],
          ['1 hour', interval]
        ]);
        await partials(r2, 'unchanged', [
          ['20 hours', unchanged],
          ['10 hours', unchanged],
          ['1 hour', unchanged]
        ]);
        await partials(r2, 'nokey', [['20 hours'], ['10 hours'], ['1 hour']]);
        // The computer was silent: a neutral reason, so nothing is reported.
        await partials(r2, 'silent', [
          ['20 hours', silent],
          ['10 hours', silent],
          ['1 hour', silent]
        ]);
        // Three failures that are the person's own move are not ours to fix.
        cats.sourceChanged = await catalog(r2);
        await attempt(cats.sourceChanged, r2, ago('30 hours'), 'success');
        for (const at of ['3 hours', '2 hours', '1 hour'])
          await attempt(cats.sourceChanged, r2, ago(at), 'failed', { code: 'SOURCE_CHANGED' });
        // Only the failures that are ours count, and the codes tell only those.
        cats.mixedCodes = await catalog(r2);
        await attempt(cats.mixedCodes, r2, ago('30 hours'), 'success');
        for (const [at, code] of [
          ['6 hours', 'SOURCE_CHANGED'],
          ['5 hours', 'SOURCE_CHANGED'],
          ['4 hours', 'DRIVE_UNAVAILABLE'],
          ['3 hours', 'DRIVE_UNAVAILABLE'],
          ['2 hours', 'DRIVE_UNAVAILABLE']
        ] as const)
          await attempt(cats.mixedCodes, r2, ago(at), 'failed', { code });
        // Two real partials, then the video kept on purpose: the kept round is the last success.
        await partials(r2, 'keptlast', [['20 hours'], ['10 hours'], ['1 hour', interval]]);
        // Kept rounds amid real ones: only the real ones after the last kept one count.
        await partials(r2, 'keptmid', [
          ['20 hours'],
          ['10 hours', unchanged],
          ['5 hours'],
          ['1 hour']
        ]);
        // A failure streak that a kept round cuts in two: 2 + 1 failures, not 3.
        cats.cut = await catalog(r2);
        await attempt(cats.cut, r2, ago('30 hours'), 'success');
        for (const at of ['10 hours', '9 hours'])
          await attempt(cats.cut, r2, ago(at), 'failed', { code: 'DRIVE_UNAVAILABLE' });
        await attempt(cats.cut, r2, ago('8 hours'), 'partial', kept('RESTITCH_UNCHANGED'));
        await attempt(cats.cut, r2, ago('1 hour'), 'failed', { code: 'DRIVE_UNAVAILABLE' });
        // The same streak with a kept round of a reason the list does not know is still three failures.
        cats.notCut = await catalog(r2);
        await attempt(cats.notCut, r2, ago('30 hours'), 'success');
        for (const at of ['10 hours', '9 hours'])
          await attempt(cats.notCut, r2, ago(at), 'failed', { code: 'DRIVE_UNAVAILABLE' });
        await attempt(cats.notCut, r2, ago('8 hours'), 'partial', kept('RESTITCH_TIMED_OUT'));
        await attempt(cats.notCut, r2, ago('1 hour'), 'failed', { code: 'DRIVE_UNAVAILABLE' });
        // Failures after a kept round are failures: three of them are reported, from the kept one.
        cats.after = await catalog(r2);
        await attempt(cats.after, r2, ago('30 hours'), 'success');
        await attempt(cats.after, r2, ago('10 hours'), 'partial', kept('RESTITCH_INTERVAL'));
        for (const at of ['3 hours', '2 hours', '1 hour'])
          await attempt(cats.after, r2, ago(at), 'failed', { code: 'DRIVE_UNAVAILABLE' });
        // An R2 catalog that has a job anyway is still R2.
        await partials(r2, 'withjob', [['20 hours'], ['10 hours'], ['1 hour']]);
        await insertRow('private.catalog_restitch_jobs', {
          catalog_material_id: cats.withjob,
          team_id: r2,
          state: 'queued',
          next_attempt_at: ago('2 hours')
        });
        // Drive: its keys are unchanged, and a kept round is not a failure there either.
        await partials(drive, 'drivenojob', [['20 hours'], ['10 hours'], ['1 hour']]);
        await partials(drive, 'drivequeued', [['20 hours'], ['10 hours'], ['1 hour']]);
        await insertRow('private.catalog_restitch_jobs', {
          catalog_material_id: cats.drivequeued,
          team_id: drive,
          state: 'queued',
          next_attempt_at: ago('2 hours')
        });
        await partials(drive, 'drivekept', [
          ['20 hours', unchanged],
          ['10 hours', unchanged],
          ['1 hour', unchanged]
        ]);
      });
    });
    const labels = async (fn: string, team: string) =>
      (await rowsOf(fn, team)).map(row => `${row.cause_key} ${row.subject_key}`);

    it('C17: a kept video is not stale; a partial without the key, or with another reason, is', async () => {
      // keptmid: a kept round ten hours ago is the last success, so the day has not run out yet.
      expect(await labels('vady_check_catalog_video_not_refreshed', r2)).toEqual(
        [
          `partial:no_video_replacement catalog:${cats.nokey}`,
          `partial:no_video_replacement catalog:${cats.unknown}`,
          `partial:no_video_replacement catalog:${cats.withjob}`
        ].sort()
      );
    });
    it('C17: R2 names no job; Drive keeps partial:no_restitch_job and partial:queued', async () => {
      const r2Rows = await rowsOf('vady_check_catalog_video_not_refreshed', r2);
      expect(r2Rows.every(row => row.cause_key === 'partial:no_video_replacement')).toBe(true);
      expect(await labels('vady_check_catalog_video_not_refreshed', drive)).toEqual(
        [
          `partial:no_restitch_job catalog:${cats.drivenojob}`,
          `partial:queued catalog:${cats.drivequeued}`
        ].sort()
      );
    });
    it('C05: the partial-only shape stays with C17; a kept round resets the tail and counts as the last success', async () => {
      const rows = await rowsOf('vady_check_catalog_consecutive_failures', r2);
      expect(rows.map(row => `${row.cause_key} ${row.subject_key}`)).toEqual(
        [
          `failed:drive_unavailable catalog:${cats.after}`,
          `failed:drive_unavailable catalog:${cats.mixedCodes}`,
          `failed:drive_unavailable catalog:${cats.notCut}`
        ].sort()
      );
      // Failures after the kept round, counted from it: three, its codes only.
      expect(rows.find(row => row.subject_key === `catalog:${cats.after}`)!.evidence).toMatchObject(
        {
          band: '3+',
          codes: ['DRIVE_UNAVAILABLE']
        }
      );
      // Drive: a kept round is no more a failure there; the partial tail is C17's.
      expect(await labels('vady_check_catalog_consecutive_failures', drive)).toEqual([]);
    });
    it('each of the seven neutral reasons is no failure; a re-stitch failure under any of them is; an unknown reason is', async () => {
      const own = id(5);
      const names = [
        'RESTITCH_IN_PROGRESS',
        'RESTITCH_UNCHANGED',
        'RESTITCH_INTERVAL',
        'COMPUTER_SILENT',
        'VIDEO_NOT_READY',
        'PUBLICATION_HELD',
        'RESTITCH_STORAGE_FULL'
      ];
      const sheets: Record<string, string> = {};
      await replica(async () => {
        await space(own);
        for (const reason of [...names, 'RESTITCH_SOMETHING_NEW']) {
          sheets[reason] = await catalog(own, { restitch: true });
          await attempt(sheets[reason], own, ago('30 hours'), 'success');
          for (const at of ['20 hours', '10 hours', '1 hour'])
            await attempt(sheets[reason], own, ago(at), 'partial', {
              changes: { _videoKeptReason: reason }
            });
        }
        // A neutral reason, but a variation's re-stitch failed with a code: that is a failure.
        sheets.failed = await catalog(own, { restitch: true });
        await attempt(sheets.failed, own, ago('30 hours'), 'success');
        for (const at of ['20 hours', '10 hours', '1 hour'])
          await attempt(sheets.failed, own, ago(at), 'partial', {
            changes: {
              _videoKeptReason: 'RESTITCH_UNCHANGED',
              _restitchFailedAt: '2026-12-12T10:00:00Z',
              _restitchFailureCode: 'RESTITCH_AUDIO_MISSING'
            }
          });
      });
      expect(await labels('vady_check_catalog_video_not_refreshed', own)).toEqual(
        [sheets.RESTITCH_SOMETHING_NEW, sheets.failed]
          .map(sheet => `partial:no_video_replacement catalog:${sheet}`)
          .sort()
      );
      const tails = await db.root<{ catalog_material_id: string; fails: string }>(
        'select catalog_material_id, fails::text from private.vady_catalog_failure_tails() where team_id = $1',
        [own]
      );
      expect(tails.map(row => row.catalog_material_id).sort()).toEqual(
        [sheets.RESTITCH_SOMETHING_NEW!, sheets.failed!].sort()
      );
      for (const name of names)
        expect(tails.some(row => row.catalog_material_id === sheets[name])).toBe(false);
    });
    it('the neutral reasons are one list a later migration replaces', async () => {
      expect(
        (await one<{ r: string[] }>('select private.vady_neutral_kept_reasons() as r')).r
      ).toEqual([
        'RESTITCH_IN_PROGRESS',
        'RESTITCH_UNCHANGED',
        'RESTITCH_INTERVAL',
        'COMPUTER_SILENT',
        'VIDEO_NOT_READY',
        'PUBLICATION_HELD',
        'RESTITCH_STORAGE_FULL'
      ]);
    });
    it('without the key every rule is the old one: the partial rounds are failures and only success is a success', async () => {
      const tails = await db.root<{
        catalog_material_id: string;
        fails: string;
        partial_24h: string;
        codes: string[];
      }>(
        `select catalog_material_id, fails::text, partial_24h::text, codes from private.vady_catalog_failure_tails()
         where team_id = $1`,
        [r2]
      );
      const by = new Map(tails.map(row => [row.catalog_material_id, row]));
      expect(by.get(cats.nokey!)).toMatchObject({ fails: '3', partial_24h: '3' });
      expect(by.has(cats.silent!), 'a silent computer is not a failure').toBe(false);
      expect(by.has(cats.sourceChanged!), 'nor is the person changing the source').toBe(false);
      expect(by.get(cats.mixedCodes!)).toMatchObject({ fails: '3', codes: ['DRIVE_UNAVAILABLE'] });
      expect(by.get(cats.unknown!)).toMatchObject({ fails: '3', partial_24h: '3' });
      expect(by.has(cats.inprogress!)).toBe(false);
      expect(by.get(cats.keptmid!)).toMatchObject({ fails: '2', partial_24h: '2' });
      expect(by.has(cats.interval!)).toBe(false);
      expect(by.has(cats.unchanged!)).toBe(false);
      expect(by.has(cats.keptlast!)).toBe(false);
    });
  });

  describe('C07 catalog.publication_overdue', () => {
    const team = id(7);
    let late = '';
    async function publication(catalogId: string, due: Raw, state: string, reason: string | null) {
      await insertRow('private.catalog_video_publication_policies', {
        catalog_material_id: catalogId,
        team_id: team,
        actor_id: OWNER,
        revision: 1,
        mode: 'scheduled',
        due_at: due,
        time_zone: 'Europe/Kyiv',
        legacy_delivery_unverified: false,
        updated_at: ago('1 day')
      });
      await insertRow('private.catalog_video_publication_jobs', {
        catalog_material_id: catalogId,
        team_id: team,
        revision: 1,
        actor_id: OWNER,
        state,
        blocked_reason: reason,
        created_at: ago('1 day')
      });
    }
    beforeAll(async () => {
      await replica(async () => {
        await space(team);
        late = await catalog(team);
        await publication(late, ago('20 minutes'), 'blocked', 'stale_job');
        await publication(await catalog(team), ago('10 minutes'), 'blocked', 'stale_job');
      });
    });
    it('scheduled links fifteen minutes past due are reported by state and reason; ten minutes are not', async () => {
      expect(
        (await rowsOf('vady_check_catalog_publication_overdue', team)).map(
          row => `${row.cause_key} ${row.subject_key}`
        )
      ).toEqual([`blocked:stale_job catalog:${late}`]);
    });
  });

  describe('C08 catalog.video_work_unfinished', () => {
    const team = id(8);
    const drive = id(8);
    const off = id(8);
    let slow = '';
    let orphan = '';
    const hex = 'a'.repeat(64);
    const VIDEO_SET = {
      actor_id: OWNER,
      update_attempt_id: raw('gen_random_uuid()'),
      source_material_id: raw('gen_random_uuid()'),
      source_version: 'v1',
      settings_snapshot: {},
      settings_digest: hex,
      requested_count: 1,
      product_count: 1,
      recipe_revision: 1,
      assignment_seed: hex,
      assignment_version: 1
    };
    beforeAll(async () => {
      await replica(async () => {
        await space(team);
        await agentOnline(team);
        slow = await catalog(team);
        orphan = id(8);
        await insertRow('private.catalog_video_sets', {
          ...VIDEO_SET,
          team_id: team,
          catalog_material_id: slow,
          state: 'preparing',
          updated_at: ago('3 hours')
        });
        await insertRow('private.catalog_video_sets', {
          ...VIDEO_SET,
          id: orphan,
          team_id: team,
          catalog_material_id: null,
          state: 'preparing',
          updated_at: ago('3 hours')
        });
        await insertRow('private.catalog_video_sets', {
          ...VIDEO_SET,
          team_id: team,
          catalog_material_id: await catalog(team),
          state: 'preparing',
          updated_at: ago('1 hour')
        });
        // 20261231996950: the same stuck sets in a Drive space, by its catalog and by the space.
        await space(drive, { r2: false });
        for (const catalogId of [await catalog(drive), null])
          await insertRow('private.catalog_video_sets', {
            ...VIDEO_SET,
            team_id: drive,
            catalog_material_id: catalogId,
            state: 'preparing',
            updated_at: ago('3 hours')
          });
      });
    });
    it('while the computer is off or asleep a set it is making is not reported; the server own R2 copy is', async () => {
      // A computer asleep: its last claim is older than the half hour.
      await replica(async () => {
        await space(off);
        await agentOnline(off, '2 hours');
        const sheet = await catalog(off);
        await insertRow('private.catalog_video_sets', {
          ...VIDEO_SET,
          team_id: off,
          catalog_material_id: sheet,
          state: 'preparing',
          updated_at: ago('3 hours')
        });
        await insertRow('private.catalog_video_r2_copies', {
          team_id: off,
          source_material_id: id(8),
          requested_by_catalog: sheet,
          source_version: 'v1',
          state: 'failed',
          size_bytes: 1000,
          part_bytes: 5242880,
          created_at: ago('1 hour')
        });
      });
      const waiting = async () =>
        (await rowsOf('vady_check_catalog_video_work_unfinished', off)).map(row => row.cause_key);
      expect(await waiting()).toEqual(['r2_copy_failed']);
      await replica(async () => {
        await agentOnline(off, '29 minutes');
      });
      expect(await waiting()).toEqual(['r2_copy_failed', 'video_set_preparing']);
    });
    describe('a failed R2 copy (76e72ff6)', () => {
      const lone = id(8);
      const failed = async (code: string | null, more: Record<string, unknown> = {}) => {
        const copyId = id(8);
        await replica(() =>
          insertRow('private.catalog_video_r2_copies', {
            id: copyId,
            team_id: lone,
            source_material_id: id(8),
            source_version: copyId,
            state: 'failed',
            last_error: code,
            size_bytes: 1000,
            part_bytes: 5242880,
            created_at: ago('1 hour'),
            ...more
          })
        );
        return copyId;
      };
      const video = async (lifecycle: string) => {
        const material = id(8);
        await replica(() =>
          insertRow('public.team_materials', {
            id: material,
            team_id: lone,
            kind: 'file',
            category: 'video',
            space_object_id: raw('gen_random_uuid()'),
            parent_folder_id: raw('gen_random_uuid()'),
            lifecycle,
            trashed_at: lifecycle === 'trashed' ? raw('now()') : null
          })
        );
        return material;
      };
      const told = async (copyId: string) =>
        (await rowsOf('vady_check_catalog_video_work_unfinished', lone)).some(row =>
          (row.evidence.ids as string[]).includes(copyId)
        );
      let sheet = '';
      const GONE = 'VIDEO_R2_SOURCE_UNAVAILABLE';
      const use = (copy_id: string) =>
        replica(() =>
          insertRow('private.catalog_video_r2_uses', {
            catalog_material_id: sheet,
            source_material_id: id(8),
            copy_id,
            team_id: lone
          })
        );
      beforeAll(async () => {
        await replica(async () => {
          await space(lone);
          sheet = await catalog(lone);
        });
      });
      afterEach(async () => {
        await replica(async () => {
          await db.root('delete from private.catalog_video_r2_uses where team_id = $1', [lone]);
          await db.root('delete from private.catalog_video_r2_copies where team_id = $1', [lone]);
        });
      });

      it('called off, and nobody needs it: not reported', async () => {
        expect(await told(await failed('VIDEO_R2_CANCELED'))).toBe(false);
      });
      it('its video is in the trash or erased, and nobody needs it: not reported', async () => {
        const trashed = await video('trashed');
        expect(await told(await failed(GONE, { source_material_id: trashed }))).toBe(false);
        expect(await told(await failed(GONE))).toBe(false);
      });
      it('its video is gone, or it was called off, and a catalog needs it: reported', async () => {
        for (const code of [GONE, 'VIDEO_R2_CANCELED']) {
          const used = await failed(code);
          await use(used);
          expect(await told(used), `${code}, used`).toBe(true);
          expect(await told(await failed(code, { requested_by_catalog: sheet })), code).toBe(true);
        }
      });
      it('its video is gone and a launch still makes a catalog from it: reported', async () => {
        const source = await video('trashed');
        const copyId = await failed(GONE, { source_material_id: source });
        const intent = id(8);
        await replica(() =>
          insertRow('private.catalog_generation_intents', {
            id: intent,
            team_id: lone,
            video_material_id: source,
            actor_id: OWNER,
            request_key: `launch:${id(8)}:catalog`,
            request_digest: 'x',
            request_payload: {},
            variant: 1,
            state: 'planning'
          })
        );
        expect(await told(copyId)).toBe(true);
        await replica(async () => {
          await db.root(
            "update private.catalog_generation_intents set state = 'canceled' where id = $1",
            [intent]
          );
        });
        expect(await told(copyId), 'the launch gave it up').toBe(false);
      });
      it('a real failure: the video is there, or the code is another, unknown or none', async () => {
        const active = await video('active');
        expect(await told(await failed(GONE, { source_material_id: active }))).toBe(true);
        for (const code of ['R2_UNAVAILABLE', 'SOMETHING_NEW', null])
          expect(await told(await failed(code)), String(code)).toBe(true);
      });
    });
    it('a Drive space is frozen: its stuck sets are not reported, those of R2 are', async () => {
      expect(await rowsOf('vady_check_catalog_video_work_unfinished', drive)).toEqual([]);
      expect(await rowsOf('vady_check_catalog_video_work_unfinished', team)).toHaveLength(2);
    });
    it('a set without movement for two hours, by its catalog or its space; not one at an hour', async () => {
      const rows = await rowsOf('vady_check_catalog_video_work_unfinished', team);
      expect(rows.map(row => `${row.cause_key} ${row.subject_key}`)).toEqual([
        `video_set_preparing catalog:${slow}`,
        `video_set_preparing space:${team}`
      ]);
      expect(rows[1]!.evidence).toEqual({ ids: [orphan], count_band: '1' });
    });
  });

  describe('C09 catalog.agent_work_waiting', () => {
    const offline = id(9);
    const none = id(9);
    const alive = id(9);
    const drive = id(9);
    const r2Long = id(9);
    const edge = id(9);
    const asleep = id(9);
    const cats: Record<string, string> = {};
    async function job(catalogId: string, team: string, due: Raw) {
      await insertRow('private.catalog_restitch_jobs', {
        catalog_material_id: catalogId,
        team_id: team,
        state: 'queued',
        next_attempt_at: due
      });
    }
    async function agent(team: string, lastClaim: Raw) {
      await insertRow('private.team_recovery_delegations', {
        team_id: team,
        actor_id: OWNER,
        expires_at: raw("now() + interval '20 days'"),
        last_claim_at: lastClaim
      });
    }
    beforeAll(async () => {
      await replica(async () => {
        for (const team of [offline, none, alive]) await space(team);
        cats.offline = await catalog(offline);
        await job(cats.offline, offline, ago('20 minutes'));
        await agent(offline, ago('1 hour'));
        cats.none = await catalog(none);
        await job(cats.none, none, ago('20 minutes'));
        cats.blocked = await catalog(alive);
        await job(cats.blocked, alive, ago('90 minutes'));
        cats.waiting = await catalog(alive);
        await job(cats.waiting, alive, ago('30 minutes'));
        await agent(alive, ago('1 minute'));
        // 20261231996950: a Drive space with the same three troubles in its catalogs.
        await space(drive, { r2: false });
        cats.driveNone = await catalog(drive);
        await job(cats.driveNone, drive, ago('20 minutes'));
        cats.driveBlocked = await catalog(drive);
        await job(cats.driveBlocked, drive, ago('90 minutes'));
        await agent(drive, ago('1 minute'));
        cats.driveRunning = await catalog(drive);
        await attempt(cats.driveRunning, drive, ago('50 minutes'), 'running');
        // The same long round in an R2 space is work waiting for the agent.
        await space(r2Long);
        cats.r2Running = await catalog(r2Long);
        await attempt(cats.r2Running, r2Long, ago('50 minutes'), 'running');
        // An agent that claimed 25 minutes ago is online; one that claimed 40 minutes ago is not.
        await space(edge);
        cats.edge = await catalog(edge);
        await job(cats.edge, edge, ago('90 minutes'));
        await agent(edge, ago('25 minutes'));
        await space(asleep);
        cats.asleep = await catalog(asleep);
        await job(cats.asleep, asleep, ago('90 minutes'));
        await agent(asleep, ago('40 minutes'));
      });
    });
    it('a Drive space is frozen: no agent, a blocked queue and a long round are not reported there', async () => {
      expect(await rowsOf('vady_check_catalog_agent_work_waiting', drive)).toEqual([]);
      expect(
        (await rowsOf('vady_check_catalog_agent_work_waiting', r2Long)).map(
          row => `${row.cause_key} ${row.subject_key}`
        )
      ).toEqual([]);
    });
    it('only an agent that is online and does not take the work is told; a sleeping one is not', async () => {
      expect(
        (await rowsOf('vady_check_catalog_agent_work_waiting', edge)).map(row => row.cause_key)
      ).toEqual(['queue_blocked']);
      expect(await rowsOf('vady_check_catalog_agent_work_waiting', asleep)).toEqual([]);
    });
    it('no agent and an agent off line are not findings; a blocked queue past an hour is; not a queue at half an hour', async () => {
      expect(await rowsOf('vady_check_catalog_agent_work_waiting', offline)).toEqual([]);
      expect(await rowsOf('vady_check_catalog_agent_work_waiting', none)).toEqual([]);
      const blocked = await rowsOf('vady_check_catalog_agent_work_waiting', alive);
      expect(blocked.map(row => `${row.cause_key} ${row.subject_key}`)).toEqual([
        `queue_blocked catalog:${cats.blocked}`
      ]);
      expect(Array.isArray(blocked[0]!.evidence.blockers)).toBe(true);
      expect(blocked[0]!.evidence.last_claim_at).toBeNull();
    });
  });

  describe('20270212230000 the recovery watchdog', () => {
    const watched = id(9);
    const noProgram = id(9);
    const videos = id(9);
    let stuck = '';
    let silent = '';
    let set = '';
    const watch = async () =>
      (await one<{ n: number }>('select private.recovery_watchdog() as n')).n;
    const age = () =>
      db.root(
        "update private.vady_waiting set first_seen_at = first_seen_at - interval '11 minutes' where class = 'recovery.watchdog'"
      );
    const told = async (team: string) =>
      (await rowsOf('vady_check_catalog_agent_work_waiting', team)).map(
        row => `${row.cause_key} ${row.subject_key}`
      );
    const job = (catalogId: string, team: string) =>
      insertRow('private.catalog_restitch_jobs', {
        catalog_material_id: catalogId,
        team_id: team,
        state: 'queued',
        next_attempt_at: ago('20 minutes')
      });
    const member = async (team: string) => {
      await space(team);
      await insertRow('public.team_members', {
        team_id: team,
        user_id: OWNER,
        status: 'active'
      });
      await insertRow('public.team_catalog_updaters', { team_id: team, state: 'running' });
    };
    beforeAll(async () => {
      await createUser(db, { id: OWNER, email: 'watchdog@vady.test' });
      await replica(async () => {
        for (const team of [watched, noProgram, videos]) await member(team);
        stuck = await catalog(watched, { restitch: true });
        await job(stuck, watched);
        // Signed up again nowhere: the only trace is a withdrawn delegation that probed just now.
        await agentOnline(watched, '1 minute', { revoked_at: raw('now()') });
        silent = await catalog(noProgram, { restitch: true });
        await job(silent, noProgram);
        await agentOnline(videos, '1 minute');
        set = id(96);
        await insertRow('private.space_catalog_variant_sets', {
          id: set,
          team_id: videos,
          actor_id: OWNER,
          catalog_intent_id: raw('gen_random_uuid()'),
          source_material_id: raw('gen_random_uuid()'),
          source_content_id: 'b'.repeat(64),
          settings: {},
          settings_digest: 'c'.repeat(64),
          variant_count: 1,
          state: 'preparing',
          created_at: ago('20 minutes')
        });
        await insertRow('private.space_catalog_variants', {
          set_id: set,
          ordinal: 0,
          request_id: raw('gen_random_uuid()'),
          team_id: videos,
          attempt: 0,
          updated_at: ago('20 minutes'),
          silent_retry_at: raw("now() + interval '1 hour'")
        });
      });
    });

    it('first wakes and remembers, tells Vady ten minutes later, and forgets once work moves', async () => {
      expect(await watch()).toBeGreaterThanOrEqual(2);
      expect(await told(watched)).toEqual([]);
      // The requeue pause of a computer that is back ends.
      expect(
        (
          await one<{ p: string | null }>(
            'select silent_retry_at as p from private.space_catalog_variants where set_id = $1',
            [set]
          )
        ).p
      ).toBeNull();
      await age();
      expect(await told(watched)).toEqual([`no_delegation catalog:${stuck}`]);
      expect(await told(videos)).toEqual([`stalled_after_wake space:${videos}`]);
      expect(await told(noProgram)).toEqual([]);
      await replica(async () => {
        await db.root(
          "update private.catalog_restitch_jobs set state = 'leased', lease_owner = gen_random_uuid(), lease_token_hash = sha256('lease'), lease_expires_at = now() + interval '2 minutes' where catalog_material_id = $1",
          [stuck]
        );
      });
      expect(await told(watched)).toEqual([]);
      await watch();
      expect(
        (
          await one<{ n: number }>(
            "select count(*)::int as n from private.vady_waiting where class = 'recovery.watchdog' and key = $1",
            [watched]
          )
        ).n
      ).toBe(0);
    });

    // 20270421130000, finding 59c0c9aa: a variation is handed to its author's program only.
    it('asks the program of the person whose variations stand, not of another member', async () => {
      const team = id(9);
      const author = id(9);
      await createUser(db, { id: author, email: 'watchdog-author@vady.test' });
      await replica(async () => {
        await member(team);
        await insertRow('public.team_members', {
          team_id: team,
          user_id: author,
          status: 'active'
        });
        const own = id(96);
        await insertRow('private.space_catalog_variant_sets', {
          id: own,
          team_id: team,
          actor_id: author,
          catalog_intent_id: raw('gen_random_uuid()'),
          source_material_id: raw('gen_random_uuid()'),
          source_content_id: 'b'.repeat(64),
          settings: {},
          settings_digest: 'c'.repeat(64),
          variant_count: 1,
          state: 'preparing',
          created_at: ago('20 minutes')
        });
        await insertRow('private.space_catalog_variants', {
          set_id: own,
          ordinal: 0,
          request_id: raw('gen_random_uuid()'),
          team_id: team,
          attempt: 0,
          updated_at: ago('20 minutes')
        });
        // The author quit Soty; the other member's program is on line and may not take the work.
        await agentOnline(team, '1 minute');
        await agentOnline(team, '45 minutes', { actor_id: author });
      });
      await watch();
      await age();
      expect(await told(team)).toEqual([]);
      // Their own program is on line and takes nothing: that is the failure.
      await db.root(
        "update private.team_recovery_delegations set last_claim_at = now() - interval '27 minutes' where team_id = $1 and actor_id = $2",
        [team, author]
      );
      await watch();
      await age();
      expect(await told(team)).toEqual([`stalled_after_wake space:${team}`]);
      // The other member's permission does not stand in for the author's.
      await db.root(
        'update private.team_recovery_delegations set revoked_at = now() where team_id = $1 and actor_id = $2',
        [team, author]
      );
      expect(await told(team)).toEqual([`no_delegation space:${team}`]);
    });
  });

  describe('20261231996970 private.vady_agent_online', () => {
    const team = id(7);
    const online = async (within?: string) =>
      (
        await one<{ ok: boolean }>(
          within === undefined
            ? 'select private.vady_agent_online($1) as ok'
            : 'select private.vady_agent_online($1, $2::interval) as ok',
          within === undefined ? [team] : [team, within]
        )
      ).ok;
    it('a claim or a probe within the half hour; not older, not revoked, not expired, not another space', async () => {
      await replica(async () => {
        await space(team);
      });
      expect(await online()).toBe(false);
      await replica(async () => {
        await agentOnline(team, '31 minutes');
        await agentOnline(team, '1 minute', { revoked_at: raw('now()') });
        await agentOnline(team, '1 minute', { expires_at: raw("now() - interval '1 day'") });
      });
      expect(await online()).toBe(false);
      await replica(async () => {
        await agentOnline(team, '29 minutes');
      });
      expect(await online()).toBe(true);
      expect(await online('10 minutes')).toBe(false);
      await replica(async () => {
        await insertRow('private.team_recovery_delegations', {
          team_id: team,
          actor_id: OWNER,
          expires_at: raw("now() + interval '20 days'"),
          last_probe_at: ago('1 minute')
        });
      });
      expect(await online('10 minutes'), 'a probe is a heartbeat too').toBe(true);
    });
  });

  describe('C06 catalog.retry_storm', () => {
    const team = id(6);
    let stormy = '';
    beforeAll(async () => {
      await replica(async () => {
        await space(team);
        stormy = await catalog(team);
        for (const attempts of [6, 4])
          await insertRow('private.catalog_video_r2_copies', {
            team_id: team,
            source_material_id: id(6),
            requested_by_catalog: stormy,
            source_version: `v${attempts}`,
            state: 'uploading',
            size_bytes: 1000,
            part_bytes: 5242880,
            attempts,
            last_error: 'R2_UNAVAILABLE',
            created_at: ago('1 hour')
          });
      });
    });
    it('five retries without success are a storm; four are not', async () => {
      const rows = await rowsOf('vady_check_catalog_retry_storm', team);
      expect(rows.map(row => `${row.cause_key} ${row.subject_key}`)).toEqual([
        `r2_copy catalog:${stormy}`
      ]);
      expect((rows[0]!.evidence.ids as string[]).length).toBe(1);
      expect(rows[0]!.evidence).toMatchObject({ attempts_band: '5+', codes: ['r2_unavailable'] });
    });
  });

  describe('C10 catalog.creation_stuck and catalog.creation_failed', () => {
    const team = id(10);
    const drive = id(10);
    const trashedTeam = id(10);
    const r2Stuck = id(10);
    const waits = id(10);
    let variants = 0;
    const intents: Record<string, string> = {};
    /** A generation of a catalog video; the intent's own columns are what the analytics view reads. */
    async function generation(
      teamId: string,
      name: string,
      video: string | null,
      state: string,
      code: string | null,
      updated: string
    ) {
      intents[name] = id(10);
      await insertRow('private.catalog_generation_intents', {
        id: intents[name],
        team_id: teamId,
        video_material_id: video ?? raw('gen_random_uuid()'),
        actor_id: OWNER,
        request_key: `vady-${name}`,
        variant: ++variants,
        state,
        safe_error_code: code,
        next_attempt_at: raw("'infinity'::timestamptz"),
        updated_at: ago(updated)
      });
    }
    const videoOf = async (sheet: string) =>
      (
        await one<{ companion_of: string }>(
          'select companion_of from public.team_materials where id = $1',
          [sheet]
        )
      ).companion_of;
    beforeAll(async () => {
      await replica(async () => {
        await space(team);
        const attemptId = id(10);
        await insertRow('private.quick_catalog_attempts', {
          id: attemptId,
          team_id: team,
          actor_id: OWNER
        });
        const rows: [number, string, string, string | null][] = [
          [1, 'pending', '20 minutes', null],
          [2, 'pending', '10 minutes', null],
          [3, 'failed', '1 hour', 'PROCESS_FAILED'],
          [4, 'failed', '25 hours', 'PROCESS_FAILED'],
          // 20270128600000: a full space is the person's to fix.
          [5, 'failed', '1 hour', 'STORAGE_QUOTA_EXCEEDED'],
          [6, 'failed', '1 hour', 'RATE_LIMITED']
        ];
        for (const [ordinal, state, at, code] of rows)
          await insertRow('private.quick_catalog_rows', {
            attempt_id: attemptId,
            team_id: team,
            ordinal,
            state,
            error_code: code,
            updated_at: ago(at)
          });
        // 20261231996950: a Drive space has the same stuck row and a stuck generation.
        await space(drive, { r2: false });
        const driveAttempt = id(10);
        await insertRow('private.quick_catalog_attempts', {
          id: driveAttempt,
          team_id: drive,
          actor_id: OWNER
        });
        await insertRow('private.quick_catalog_rows', {
          attempt_id: driveAttempt,
          team_id: drive,
          ordinal: 1,
          state: 'pending',
          updated_at: ago('20 minutes')
        });
        await generation(drive, 'driveReserved', null, 'reserved', null, '2 hours');
        await space(r2Stuck);
        await generation(r2Stuck, 'r2Reserved', null, 'reserved', null, '2 hours');
        // 20261231996970: the same generation in a space whose videos the computer is making.
        await space(waits);
        await generation(waits, 'waitsReserved', null, 'reserved', null, '2 hours');
        await insertRow('private.space_catalog_variant_sets', {
          team_id: waits,
          actor_id: OWNER,
          source_content_id: 'c'.repeat(64),
          settings_digest: 'c'.repeat(64),
          state: 'preparing'
        });
        // The person's own move is not a failure of ours (20261231996970).
        await generation(trashedTeam, 'needsReauth', null, 'interrupted', 'NEEDS_REAUTH', '1 hour');
        // 20261231996960: generations interrupted by NOT_FOUND, with the source video away or not.
        await space(trashedTeam);
        const trashedVideo = await videoOf(
          await catalog(trashedTeam, { videoLifecycle: 'trashed' })
        );
        const activeVideo = await videoOf(await catalog(trashedTeam));
        await generation(
          trashedTeam,
          'notFoundTrashed',
          trashedVideo,
          'interrupted',
          'NOT_FOUND',
          '1 hour'
        );
        await generation(
          trashedTeam,
          'notFoundActive',
          activeVideo,
          'interrupted',
          'NOT_FOUND',
          '1 hour'
        );
        await generation(
          trashedTeam,
          'otherTrashed',
          trashedVideo,
          'interrupted',
          'RATE_LIMITED',
          '1 hour'
        );
        await generation(trashedTeam, 'notFoundOld', null, 'interrupted', 'NOT_FOUND', '25 hours');
      });
    });
    it('a Drive space is frozen: its stuck row and generation are not reported, those of R2 are', async () => {
      expect(await rowsOf('vady_check_catalog_creation_stuck', drive)).toEqual([]);
      expect(
        (await rowsOf('vady_check_catalog_creation_stuck', r2Stuck)).map(row => row.cause_key)
      ).toEqual(['generation_reserved']);
    });
    it('a creation waiting for videos the computer is making is stuck only while the computer is online', async () => {
      expect(await rowsOf('vady_check_catalog_creation_stuck', waits)).toEqual([]);
      await replica(async () => {
        await agentOnline(waits);
      });
      expect(
        (await rowsOf('vady_check_catalog_creation_stuck', waits)).map(row => row.cause_key)
      ).toEqual(['generation_reserved']);
    });
    it('a generation interrupted by NOT_FOUND over a video the person trashed is not a failure', async () => {
      const rows = await rowsOf('vady_check_catalog_creation_failed', trashedTeam);
      expect(rows.map(row => `${row.cause_key} ${row.subject_key}`)).toEqual([
        `generation_interrupted:not_found space:${trashedTeam}`,
        `generation_interrupted:rate_limited space:${trashedTeam}`
      ]);
      // NOT_FOUND with the video in place is reported; the same code over a trashed video is not;
      // another code over a trashed video is; NOT_FOUND of a day and an hour ago is out of the window.
      expect(rows[0]!.evidence.ids).toEqual([intents.notFoundActive]);
      expect(rows[1]!.evidence.ids).toEqual([intents.otherTrashed]);
    });
    it('a row pending past fifteen minutes; not one at ten', async () => {
      const rows = await rowsOf('vady_check_catalog_creation_stuck', team);
      expect(rows.map(row => `${row.cause_key} ${row.subject_key}`)).toEqual([
        `quick_row_pending space:${team}`
      ]);
      expect((rows[0]!.evidence.ids as string[]).map(row => row.split('#')[1])).toEqual(['1']);
    });
    it('a row failed within a day, by its code; not one a day and an hour ago, nor a full space', async () => {
      const rows = await rowsOf('vady_check_catalog_creation_failed', team);
      expect(rows.map(row => `${row.cause_key} ${row.subject_key}`)).toEqual([
        `quick_row_failed:process_failed space:${team}`,
        `quick_row_failed:rate_limited space:${team}`
      ]);
      expect(
        rows.map(row => (row.evidence.ids as string[]).map(entry => entry.split('#')[1]))
      ).toEqual([['3'], ['6']]);
      // The refused row is there, as fresh as the others: it is its code that is not counted.
      expect(
        await one(
          "select count(*)::int as rows from public.analytics_quick_catalog_rows where team_id = $1 and state = 'failed' and error_code = 'STORAGE_QUOTA_EXCEEDED'",
          [team]
        )
      ).toEqual({ rows: 1 });
    });
    // 20270113110000 (production 2026-12-17, RARA: the Mac slept two hours in the middle of a
    // batch, and everything was made once it woke).
    it('a creation that waited for a computer that was away is not a failed creation', async () => {
      const away = id(10);
      await replica(async () => {
        await space(away);
        const attempt = id(10);
        await insertRow('private.quick_catalog_attempts', {
          id: attempt,
          team_id: away,
          actor_id: OWNER
        });
        await insertRow('private.quick_catalog_rows', {
          attempt_id: attempt,
          team_id: away,
          ordinal: 1,
          state: 'failed',
          error_code: 'AGENT_REQUIRED',
          updated_at: ago('1 hour')
        });
        // No closure and nothing to wait for: this one did break off.
        await generation(away, 'brokeOff', null, 'interrupted', null, '2 hours');
        await db.root(
          "update private.catalog_generation_intents set created_at = now() - interval '2 hours' where id = $1",
          [intents.brokeOff]
        );
      });
      const rows = await rowsOf('vady_check_catalog_creation_failed', away);
      expect(rows.map(row => row.cause_key)).toEqual(['generation_interrupted:none']);
      expect(rows[0]!.evidence.ids).toEqual([intents.brokeOff]);
    });
    // 20270118200000 (production 2026-12-18, DreamTeam: the person canceled a creation that was
    // waiting for its videos and started it again).
    it('a creation the person canceled while it waited is not a failed creation', async () => {
      const canceled = id(10);
      await replica(async () => {
        await space(canceled);
        const attempt = id(10);
        await insertRow('private.quick_catalog_attempts', {
          id: attempt,
          team_id: canceled,
          actor_id: OWNER,
          canceled_at: ago('2 hours')
        });
        const child = id(10);
        await insertRow('private.quick_catalog_rows', {
          attempt_id: attempt,
          team_id: canceled,
          ordinal: 1,
          child_key: child,
          state: 'canceled',
          updated_at: ago('2 hours')
        });
        await generation(canceled, 'canceledByPerson', null, 'interrupted', null, '2 hours');
        await generation(canceled, 'notCanceled', null, 'interrupted', null, '2 hours');
        for (const name of ['canceledByPerson', 'notCanceled'])
          await db.root(
            "update private.catalog_generation_intents set created_at = now() - interval '2 hours', request_key = $2 where id = $1",
            [
              intents[name],
              name === 'canceledByPerson' ? `product-catalog:${child}` : `vady-${name}`
            ]
          );
      });
      const rows = await rowsOf('vady_check_catalog_creation_failed', canceled);
      expect(rows.map(row => row.cause_key)).toEqual(['generation_interrupted:none']);
      expect(rows[0]!.evidence.ids).toEqual([intents.notCanceled]);
    });

    // 20270118500000 (production 2026-12-18, Ksander Alee: broke off with INVALID_RESPONSE, tried
    // again 24 s later and made the catalog).
    it('a creation that broke off with a code while its row is tried again is not a failure', async () => {
      const retried = id(10);
      await replica(async () => {
        await space(retried);
        const attempt = id(10);
        await insertRow('private.quick_catalog_attempts', {
          id: attempt,
          team_id: retried,
          actor_id: OWNER
        });
        const children: Record<string, string> = {};
        for (const [ordinal, name, state, claims] of [
          [1, 'tryingAgain', 'pending', 2],
          [2, 'running', 'running', 1],
          [3, 'usedUp', 'pending', 24],
          [4, 'rowFailed', 'failed', 3]
        ] as const) {
          children[name] = id(10);
          await insertRow('private.quick_catalog_rows', {
            attempt_id: attempt,
            team_id: retried,
            ordinal,
            child_key: children[name],
            state,
            claims,
            updated_at: ago('5 minutes')
          });
          await generation(retried, name, null, 'interrupted', 'INVALID_RESPONSE', '5 minutes');
          await db.root(
            'update private.catalog_generation_intents set request_key = $2 where id = $1',
            [intents[name], `product-catalog:${children[name]}`]
          );
        }
        await generation(retried, 'noRow', null, 'interrupted', 'INVALID_RESPONSE', '5 minutes');
      });
      const rows = await rowsOf('vady_check_catalog_creation_failed', retried);
      const reported = rows.flatMap(row => row.evidence.ids as string[]);
      // Not what is being tried again. Reported: the row that used up its claims, the row that
      // failed (its own branch names the row too), and a creation with no row.
      expect(reported).not.toContain(intents.tryingAgain);
      expect(reported).not.toContain(intents.running);
      expect(reported).toEqual(
        expect.arrayContaining([intents.usedUp, intents.rowFailed, intents.noRow])
      );
    });
  });

  describe('C11 catalog.new_error_fingerprint', () => {
    const people = [id(11), id(11)];
    beforeAll(async () => {
      await replica(async () => {
        const events: [string, string][] = [
          ['team:vady:watch_new', people[0]!],
          ['team:vady:watch_new', people[0]!],
          ['team:vady:watch_new', people[1]!],
          ['team:vady:watch_rare', people[0]!],
          ['team:vady:watch_rare', people[0]!]
        ];
        for (const [fingerprint, user] of events)
          await insertRow('public.analytics_events', {
            event_name: 'operation_failed',
            user_id: user,
            error_fingerprint: fingerprint,
            error_code: 'WATCH_NEW',
            created_at: ago('1 hour'),
            occurred_at: ago('1 hour')
          });
      });
    });
    it('three events of a fingerprint never seen before, by the people it happened to; not two of one person', async () => {
      const rows = await db.root<{
        cause_key: string;
        subject_key: string;
        evidence: Record<string, unknown>;
      }>(
        `select cause_key, subject_key, evidence from private.vady_check_catalog_new_error_fingerprint()
         where cause_key like 'team:vady:%' order by subject_key`
      );
      expect(rows.map(row => `${row.cause_key} ${row.subject_key}`)).toEqual(
        [`user:${people[0]}`, `user:${people[1]}`]
          .sort()
          .map(subject => `team:vady:watch_new ${subject}`)
      );
      expect(rows[0]!.evidence).toMatchObject({ kind: 'new', code: 'watch_new' });
    });

    // 20270421120000: the board's read that lost the line, finding a7d873ae.
    describe('the dropped line of the task board', () => {
      const LINE = 'tasks:task_list:TEAM_TRANSPORT_UNAVAILABLE';
      const crowd = Array.from({ length: 12 }, () => id(11));
      const told = async (events: readonly (readonly [string, number])[], fingerprint = LINE) => {
        await db.root('delete from public.analytics_events where error_fingerprint = $1', [
          fingerprint
        ]);
        await replica(async () => {
          // It is known for long: one drop a day before the last one. The hours are whole ones back
          // from the middle of an hour, so the clock of the run decides nothing.
          for (const [user, minutes] of [
            ...Array.from({ length: 13 }, (_, day) => [crowd[day % 3]!, (day + 2) * 1440] as const),
            ...events
          ])
            await db.root(
              `insert into public.analytics_events
                 (event_id, event_name, user_id, error_fingerprint, error_code, created_at, occurred_at)
               select gen_random_uuid(), 'error_occurred', $1, $2, 'TEAM_TRANSPORT_UNAVAILABLE', at, at
                 from (select date_trunc('hour', now()) - interval '1 hour' + interval '32 minutes'
                              - $3 * interval '1 minute' as at) as moment`,
              [user, fingerprint, minutes]
            );
        });
        const rows = await db.root<{ kind: string }>(
          `select evidence ->> 'kind' as kind from private.vady_check_catalog_new_error_fingerprint()
           where cause_key = lower($1) limit 1`,
          [fingerprint]
        );
        return rows[0]?.kind ?? null;
      };
      // Six people, each at a time of their own, each drop three events: a try and two retries.
      const scattered = Array.from({ length: 18 }, (_, n) => {
        const drop = Math.floor(n / 3);
        return [crowd[drop]!, drop * 180 + (n % 3) / 30] as const;
      });

      it('people losing the line each on their own are no finding', async () => {
        expect(await told(scattered)).toBeNull();
      });
      it('the same events under another fingerprint are, as before', async () => {
        expect(await told(scattered, 'team:vady:watch_line')).toBe('growing');
      });
      it('three people within ten minutes are', async () => {
        expect(await told([0, 4, 8].map((minute, n) => [crowd[n]!, minute] as const))).toBe(
          'growing'
        );
        expect(await told([0, 4].map((minute, n) => [crowd[n]!, minute] as const))).toBeNull();
      });
      it('one person in six different hours is', async () => {
        const hours = (count: number) =>
          Array.from({ length: count }, (_, hour) => [crowd[0]!, hour * 60] as const);
        expect(await told(hours(6))).toBe('growing');
        expect(await told(hours(5))).toBeNull();
      });
      it('ten people in a day are, however apart', async () => {
        const people = (count: number) =>
          Array.from({ length: count }, (_, n) => [crowd[n]!, n * 60] as const);
        expect(await told(people(10))).toBe('growing');
        expect(await told(people(9))).toBeNull();
      });
    });
  });

  describe('C13 catalog.sync_stuck', () => {
    const team = id(13);
    const calm = id(13);
    const drive = id(13);
    beforeAll(async () => {
      await replica(async () => {
        // One active connection per space: the job at twenty minutes is another space's.
        for (const [space_, at] of [
          [team, '40 minutes'],
          [calm, '20 minutes'],
          // 20261231996980: Google-space sync is switched off, its stale task is not a finding.
          [drive, '40 minutes']
        ] as const) {
          await space(space_, { r2: space_ !== drive });
          const connection = id(13);
          await insertRow('public.team_drive_connections', {
            id: connection,
            team_id: space_,
            drive_kind: 'my_drive',
            drive_id: null,
            state: 'connected',
            initial_sync_state: 'ready'
          });
          await insertRow('private.catalog_sync_jobs', {
            connection_id: connection,
            state: 'leased',
            job_kind: 'incremental',
            no_progress_runs: 0,
            last_progress_at: ago(at),
            updated_at: ago(at),
            lease_expires_at: raw("now() + interval '5 minutes'")
          });
        }
      });
    });
    it('a job without progress for half an hour; not one at twenty minutes', async () => {
      const rows = await rowsOf('vady_check_catalog_sync_stuck', team);
      expect(rows.map(row => `${row.cause_key} ${row.subject_key}`)).toEqual([
        `no_progress space:${team}`
      ]);
      expect((rows[0]!.evidence.ids as string[]).length).toBe(1);
      expect(await rowsOf('vady_check_catalog_sync_stuck', calm)).toEqual([]);
      // The same stale task in a Drive space: sync is switched off there, no finding.
      expect(await rowsOf('vady_check_catalog_sync_stuck', drive)).toEqual([]);
    });
  });

  describe('C14 catalog.trash_operation_stuck', () => {
    const team = id(14);
    const drive = id(14);
    beforeAll(async () => {
      await replica(async () => {
        await space(team);
        // 20261231996950: the same waiting cleanup in a Drive space.
        await space(drive, { r2: false });
        await insertRow('private.task_attachment_cleanup', {
          team_id: drive,
          actor_id: OWNER,
          state: 'waiting',
          updated_at: ago('2 hours'),
          detached_at: ago('2 hours')
        });
        for (const at of ['2 hours', '10 minutes'])
          await insertRow('private.task_attachment_cleanup', {
            team_id: team,
            actor_id: OWNER,
            state: 'waiting',
            updated_at: ago(at),
            detached_at: ago(at)
          });
      });
    });
    it('a Drive space is frozen: its waiting cleanup is not reported', async () => {
      expect(await rowsOf('vady_check_catalog_trash_operation_stuck', drive)).toEqual([]);
      expect(await rowsOf('vady_check_catalog_trash_operation_stuck', team)).toHaveLength(1);
    });
    it('a cleanup waiting for more than thirty minutes; not one at ten', async () => {
      const rows = await rowsOf('vady_check_catalog_trash_operation_stuck', team);
      expect(rows.map(row => `${row.cause_key} ${row.subject_key}`)).toEqual([
        `task_cleanup:waiting space:${team}`
      ]);
      expect(rows[0]!.evidence).toMatchObject({ count_band: '1' });
    });
  });

  describe('C15 catalog.trashed_but_scheduled', () => {
    const team = id(15);
    let trashed = '';
    beforeAll(async () => {
      await replica(async () => {
        await space(team);
        trashed = await catalog(team, { videoLifecycle: 'trashed' });
        await catalog(team, { videoLifecycle: 'trashed', interval: null });
        await catalog(team);
      });
    });
    it('a catalog whose video is in the trash and whose schedule stayed; not an unscheduled one, not a live one', async () => {
      expect(
        (await rowsOf('vady_check_catalog_trashed_but_scheduled', team)).map(
          row => `${row.cause_key} ${row.subject_key}`
        )
      ).toEqual([`video_trashed catalog:${trashed}`]);
    });
    it('and the classes of live catalogs do not report it twice', async () => {
      for (const fn of [
        'vady_check_catalog_schedule_not_opened',
        'vady_check_catalog_no_recent_success',
        'vady_check_catalog_schedule_slots_missed'
      ])
        expect(
          (await rowsOf(fn, team)).filter(row => row.subject_key === `catalog:${trashed}`),
          fn
        ).toEqual([]);
    });
  });

  describe('space.background_status_mismatch', () => {
    const lying = id(20);
    const fresh = id(20);
    const covered = id(20);
    const quiet = id(20);
    async function delegation(team: string, options: { blockedFor?: string; lastClaim?: Raw }) {
      await insertRow('private.team_recovery_delegations', {
        team_id: team,
        actor_id: OWNER,
        installation_id: id(20),
        expires_at: raw("now() + interval '20 days'"),
        last_probe_at: ago('5 minutes'),
        last_claim_at: options.lastClaim ?? ago('2 hours'),
        agent_block_reason: options.blockedFor ? 'needs_agent_setup' : null,
        agent_block_code: options.blockedFor ? 'AUTH_REQUIRED' : null,
        agent_block_at: options.blockedFor ? ago(options.blockedFor) : null
      });
    }
    beforeAll(async () => {
      await replica(async () => {
        for (const team of [lying, fresh, covered, quiet]) await space(team);
        for (const team of [lying, fresh, covered]) await catalog(team);
        await catalog(quiet, { interval: null });
        await delegation(lying, { blockedFor: '40 minutes' });
        await delegation(fresh, { blockedFor: '20 minutes' });
        await delegation(covered, { blockedFor: '40 minutes' });
        await delegation(covered, { lastClaim: ago('1 minute') });
        await delegation(quiet, { blockedFor: '40 minutes' });
      });
    });
    it('blocked for setup for more than thirty minutes with schedules on, and no other computer working', async () => {
      const rows = await rowsOf('vady_check_space_background_status_mismatch', lying);
      expect(rows.map(row => `${row.cause_key} ${row.subject_key}`)).toEqual([
        `needs_agent_setup:auth_required space:${lying}`
      ]);
      expect(rows[0]!.evidence).toMatchObject({ schedules_band: '1', restitch_schedules: false });
      for (const team of [fresh, covered, quiet])
        expect(await rowsOf('vady_check_space_background_status_mismatch', team), team).toEqual([]);
    });
  });

  describe('20261231928000 catalog.updater_tick_degraded and catalog.updater_tick_drive_down', () => {
    const answer = (steps: string[] | null, drive = 'available') =>
      JSON.stringify({
        ok: true,
        value: { claimed: 0, drive, ...(steps === null ? {} : { degradedSteps: steps }) }
      });
    /** Answers of the tick, newest last, one a minute up to `minutesAgo` of the first. */
    async function answers(bodies: string[], firstMinutesAgo = bodies.length) {
      for (const [index, body] of bodies.entries())
        await db.root(
          `insert into net._http_response(status_code, content, created)
           values (200, $1, now() - make_interval(mins => $2))`,
          [body, firstMinutesAgo - index]
        );
    }
    const tick = async () =>
      db.root<{
        class: string;
        cause_key: string;
        subject_key: string;
        evidence: Record<string, unknown>;
      }>(
        `select 'degraded' as class, * from private.vady_check_catalog_updater_tick_degraded()
         union all select 'drive_down', * from private.vady_check_catalog_updater_tick_drive_down()`
      );
    beforeAll(async () => {
      await db.db.exec(`create table if not exists net._http_response(
        id bigserial primary key, status_code integer, content_type text, headers jsonb, content text,
        timed_out boolean, error_msg text, created timestamptz not null default now())`);
    });
    beforeEach(async () => {
      await db.root('delete from net._http_response');
    });

    it('an answer of the code before the change has no degradedSteps and is never counted', async () => {
      await answers(
        Array.from({ length: 10 }, () => JSON.stringify({ ok: true, value: { claimed: 1 } }))
      );
      await answers(Array.from({ length: 3 }, () => answer(null, 'DRIVE_OAUTH_MISSING')));
      expect(await tick()).toEqual([]);
    });

    it('six answers in a row that skipped steps, by the steps; not five and a clean one', async () => {
      await answers([
        answer(['task cleanup']),
        ...Array.from({ length: 5 }, () => answer(['publication scheduler']))
      ]);
      const rows = await tick();
      expect(rows.map(row => `${row.class} ${row.cause_key} ${row.subject_key}`)).toEqual([
        'degraded steps:publication_scheduler:task_cleanup tick:catalog-updater'
      ]);
      expect((rows[0]!.evidence.last_answers as unknown[]).length).toBe(3);
      await answers([answer([])], 0);
      expect(await tick()).toEqual([]);
    });

    it('a body that is not JSON or was cut short is skipped, not an error', async () => {
      await answers([
        ...Array.from({ length: 5 }, () => answer(['publication scheduler'])),
        '{"ok":true,"value":{"degradedSteps":["publication sch',
        '<html>"degradedSteps"</html>'
      ]);
      expect(await tick()).toEqual([]);
    });

    it('Drive away in every answer of fifteen minutes is degraded; for thirty, the sharper class', async () => {
      await answers(
        Array.from({ length: 3 }, () => answer([], 'DRIVE_OAUTH_MISSING')),
        12
      );
      expect((await tick()).map(row => `${row.class} ${row.cause_key}`)).toEqual([
        'degraded drive:drive_oauth_missing'
      ]);
      await db.root('delete from net._http_response');
      await answers(
        Array.from({ length: 28 }, () => answer([], 'DRIVE_OAUTH_MISSING')),
        28
      );
      expect((await tick()).map(row => `${row.class} ${row.cause_key}`)).toEqual([
        'drive_down drive:drive_oauth_missing'
      ]);
      await answers([answer([])], 0);
      expect(await tick()).toEqual([]);
    });
  });

  describe('20261231928500 catalog.restitch_prep_mismatch', () => {
    const r2 = id(29);
    const drive = id(29);
    const quiet = id(29);
    const stale = id(29);
    const m: Record<string, string> = {};
    const hex = () =>
      [...crypto.getRandomValues(new Uint8Array(32))]
        .map(b => b.toString(16).padStart(2, '0'))
        .join('');
    async function r2Material(team: string, bytes: number) {
      const object = id(29);
      const content = hex();
      await insertRow('public.space_objects', {
        id: object,
        team_id: team,
        kind: 'original',
        content_id: content,
        byte_size: bytes,
        content_type: 'video/mp4',
        r2_key: `t/${team}/o/${content}`,
        state: 'committed'
      });
      const material = id(29);
      await insertRow('public.team_materials', {
        id: material,
        team_id: team,
        kind: 'file',
        category: 'video',
        space_object_id: object,
        parent_folder_id: raw('gen_random_uuid()'),
        lifecycle: 'active'
      });
      return material;
    }
    async function driveMaterial(team: string, connection: string, bytes: number) {
      const material = id(29);
      await insertRow('public.team_materials', {
        id: material,
        team_id: team,
        kind: 'file',
        category: 'video',
        connection_id: connection,
        drive_file_id: `file-${material}`,
        size_bytes: bytes,
        lifecycle: 'active'
      });
      return material;
    }
    async function prep(team: string, material: string, sizeBytes: unknown) {
      await insertRow('public.team_material_restitch_prep', {
        material_id: material,
        team_id: team,
        drive_version: 'v1',
        source_profile: { sizeBytes, durationSeconds: 20 },
        prepared_at: ago('2 days'),
        prepared_by: OWNER
      });
    }
    async function rejections(team: string, times: string[]) {
      const installation = id(29);
      const instance = id(29);
      await insertRow('private.team_recovery_delegations', {
        team_id: team,
        actor_id: OWNER,
        installation_id: installation,
        expires_at: raw("now() + interval '20 days'")
      });
      for (const [index, at] of times.entries())
        await insertRow('public.agent_journal_records', {
          user_id: OWNER,
          installation_id: installation,
          agent_instance_id: instance,
          seq: index + 1,
          recorded_at: ago(at),
          category: 'stitcher',
          code: 'restitch_prep_rejected',
          props: { runId: `run-${index}`, reason: 'size', preparedBytes: 1, sourceBytes: 2 }
        });
    }
    beforeAll(async () => {
      await replica(async () => {
        await space(r2);
        await space(drive, { r2: false });
        await space(quiet);
        await space(stale);
        m.own = await r2Material(r2, 1000);
        await prep(r2, m.own, 1000);
        m.crossed = await r2Material(r2, 2000);
        await prep(r2, m.crossed, 1000);
        m.text = await r2Material(r2, 3000);
        await prep(r2, m.text, '1000');
        const connection = id(29);
        await insertRow('public.team_drive_connections', {
          id: connection,
          team_id: drive,
          drive_kind: 'my_drive',
          drive_id: null,
          state: 'connected',
          initial_sync_state: 'ready'
        });
        m.driveOwn = await driveMaterial(drive, connection, 500);
        await prep(drive, m.driveOwn, 500);
        m.driveCrossed = await driveMaterial(drive, connection, 700);
        await prep(drive, m.driveCrossed, 500);
        await rejections(r2, ['20 hours', '3 hours', '1 hour']);
        await rejections(quiet, ['3 hours', '1 hour']);
        await rejections(stale, ['20 hours', '10 hours', '7 hours']);
      });
    });
    const rowsFor = (team: string) => rowsOf('vady_check_catalog_restitch_prep_mismatch', team);

    it('a profile of another size, by the R2 original; not its own size, not a size that is not a number', async () => {
      const rows = await rowsFor(r2);
      expect(rows.map(row => `${row.cause_key} ${row.subject_key}`)).toEqual([
        `prep_rejected space:${r2}`,
        `size_mismatch material:${m.crossed}`
      ]);
      expect(rows[1]!.evidence).toMatchObject({
        own_bytes: 2000,
        profile_bytes: 1000,
        prepared_by: OWNER,
        donors: [m.own]
      });
      expect(JSON.stringify(rows[1]!.evidence)).not.toMatch(/file-|name/u);
    });
    it('in a Drive space the material size is its own', async () => {
      const rows = await rowsFor(drive);
      expect(rows.map(row => `${row.cause_key} ${row.subject_key}`)).toEqual([
        `size_mismatch material:${m.driveCrossed}`
      ]);
      expect(rows[0]!.evidence).toMatchObject({
        own_bytes: 700,
        profile_bytes: 500,
        donors: [m.driveOwn]
      });
    });
    it('three rejections in a day, the last within six hours; not two, not three that stopped', async () => {
      expect((await rowsFor(r2)).find(row => row.cause_key === 'prep_rejected')?.evidence).toEqual({
        events_band: '3+',
        runs_band: '3+',
        reasons: ['size']
      });
      expect(await rowsFor(quiet)).toEqual([]);
      expect(await rowsFor(stale)).toEqual([]);
    });
  });

  it('a pass writes the watchdog findings: one per class and cause, subjects under it', async () => {
    const result = (await run()) as { checks_failed: { class: string }[] };
    expect(result.checks_failed.filter(row => !row.class.startsWith('test.'))).toEqual([]);
    const found = await db.root<{ class: string; cause_key: string }>(
      `select class, cause_key from public.vady_findings
       where (class like 'catalog.%' or class like 'space.%') and cleared_at is null order by class, cause_key`
    );
    for (const expected of [
      'catalog.attempt_stuck running:finalizing',
      'catalog.agent_work_waiting queue_blocked',
      'catalog.publication_overdue blocked:stale_job',
      'catalog.trashed_but_scheduled video_trashed',
      'space.background_status_mismatch needs_agent_setup:auth_required'
    ])
      expect(found.map(row => `${row.class} ${row.cause_key}`)).toContain(expected);
    const hash = (await finding('catalog.attempt_stuck', 'running:finalizing')).evidence_hash;
    await run();
    expect((await finding('catalog.attempt_stuck', 'running:finalizing')).evidence_hash).toBe(hash);
  });

  // 20261231929700 and 929750: both sides of every threshold, without the catalog lane's mechanisms
  // and with them.
  describe('thresholds under the catalog lane self-healing', () => {
    const teams = {
      rounds: id(40),
      held: id(41),
      slots: id(42),
      success: id(43),
      video: id(44),
      agent: id(45),
      links: id(46),
      trash: id(47),
      creations: id(48)
    };
    const cats: Record<string, string> = {};
    const attempts: Record<string, string> = {};
    const hex = 'b'.repeat(64);
    const keys = async (fn: string, team: string) =>
      (await rowsOf(fn, team)).map(row => `${row.cause_key} ${row.subject_key}`);
    const subjects = async (fn: string, team: string) =>
      (await rowsOf(fn, team)).map(row => row.subject_key).sort();
    const names = (map: Record<string, string>, prefix: string, ...wanted: string[]) =>
      wanted.map(name => `${prefix}:${map[name]}`).sort();

    /** A round the item holds, started `started` ago, its last stage `silent` ago. */
    async function round(
      name: string,
      team: string,
      started: string,
      silent: string,
      options: { trigger?: string; retryAhead?: boolean } = {}
    ) {
      const { at } = (
        await db.root<{ at: string }>(`select (now() - interval '${started}')::text as at`)
      )[0]!;
      const since = raw(`'${at}'::timestamptz`);
      const catalogId = await catalog(team, { roundDueAt: since });
      attempts[name] = await attempt(catalogId, team, since, 'running', {
        trigger: options.trigger ?? 'schedule'
      });
      await db.root(
        `update public.team_catalog_update_attempts
         set stage_history = jsonb_build_array(jsonb_build_object('stage', 'finalizing',
           'at', now() - $2::interval)) where attempt_id = $1`,
        [attempts[name], silent]
      );
      // The next try is part of the round's life: ahead for a retry, else as old as the round.
      await db.root(
        `update public.team_catalog_updater_items
         set next_attempt_at = case when $2 then now() + interval '5 minutes' else $3::timestamptz end
         where catalog_material_id = $1`,
        [catalogId, options.retryAhead ?? false, at]
      );
      cats[name] = catalogId;
      return catalogId;
    }
    async function videoRound(name: string, started: string) {
      const catalogId = await round(name, teams.video, started, '5 minutes');
      const set = id(40);
      await insertRow('private.catalog_video_sets', {
        id: set,
        actor_id: OWNER,
        update_attempt_id: raw('gen_random_uuid()'),
        source_material_id: raw('gen_random_uuid()'),
        source_version: 'v1',
        settings_snapshot: {},
        settings_digest: hex,
        requested_count: 1,
        product_count: 1,
        recipe_revision: 1,
        assignment_seed: hex,
        assignment_version: 1,
        team_id: teams.video,
        catalog_material_id: catalogId,
        state: 'preparing',
        updated_at: ago('3 hours')
      });
      await insertRow('private.catalog_updater_variant_requests', {
        team_id: teams.video,
        catalog_material_id: catalogId,
        attempt_id: attempts[name],
        set_id: set,
        created_at: ago('3 hours')
      });
    }
    async function publication(name: string, state: string, reason: string) {
      cats[name] = await catalog(teams.links);
      await insertRow('private.catalog_video_publication_policies', {
        catalog_material_id: cats[name],
        team_id: teams.links,
        actor_id: OWNER,
        revision: 1,
        mode: 'scheduled',
        due_at: ago('2 days'),
        time_zone: 'Europe/Kyiv',
        legacy_delivery_unverified: false,
        updated_at: ago('2 days')
      });
      await insertRow('private.catalog_video_publication_jobs', {
        catalog_material_id: cats[name],
        team_id: teams.links,
        revision: 1,
        actor_id: OWNER,
        state,
        blocked_reason: reason,
        created_at: ago('2 days')
      });
    }

    beforeAll(async () => {
      await replica(async () => {
        for (const team of Object.values(teams)) await space(team);
        await agentOnline(teams.video);

        await round('quiet55', teams.rounds, '110 minutes', '55 minutes');
        await round('quiet65', teams.rounds, '110 minutes', '65 minutes');
        await round('working3h', teams.rounds, '3 hours', '5 minutes');
        await round('working6h10', teams.rounds, '6 hours 10 minutes', '5 minutes');
        await round('working6h20', teams.rounds, '6 hours 20 minutes', '5 minutes');
        await round('manual6h10', teams.rounds, '6 hours 10 minutes', '5 hours', {
          trigger: 'manual'
        });
        await round('manual6h20', teams.rounds, '6 hours 20 minutes', '5 minutes', {
          trigger: 'manual'
        });
        await round('retrying', teams.rounds, '3 hours', '3 hours', { retryAhead: true });

        for (const [name, since] of [
          ['held6h05', '6 hours 5 minutes'],
          ['held6h20', '6 hours 20 minutes']
        ] as const) {
          cats[name] = await catalog(teams.held, { roundDueAt: ago(since) });
          await attempt(cats[name], teams.held, ago(since), 'failed', { code: 'PROCESS_FAILED' });
        }

        // Every two hours, next at +30 min; successes cover the slots older than 5 h 30.
        for (const [name, started] of [
          ['slotsInWindow', '4 hours'],
          ['slotsLate', '6 hours 20 minutes']
        ] as const) {
          cats[name] = await catalog(teams.slots, { interval: '2h' });
          for (let k = 3; k <= 12; k++)
            await attempt(
              cats[name],
              teams.slots,
              raw(
                `now() + interval '30 minutes' - interval '${2 * k} hours' + interval '1 minute'`
              ),
              'success'
            );
          await attempt(cats[name], teams.slots, ago(started), 'running', {
            trigger: 'manual',
            stage: 'applying'
          });
        }

        cats.running = await catalog(teams.success, { lastUpdatedAt: ago('4 hours') });
        await attempt(cats.running, teams.success, ago('90 minutes'), 'running', {
          stage: 'applying'
        });
        cats.failed = await catalog(teams.success, { lastUpdatedAt: ago('4 hours') });
        await attempt(cats.failed, teams.success, ago('20 minutes'), 'failed');

        await videoRound('videoInWindow', '3 hours');
        await videoRound('videoLate', '6 hours 20 minutes');

        await round('waitingInWindow', teams.agent, '40 minutes', '5 minutes');
        await round('waitingLate', teams.agent, '6 hours 20 minutes', '5 minutes');

        await publication('stale', 'blocked', 'stale_job');
        await publication('unavailable', 'blocked', 'target_unavailable');

        cats.trashed = await catalog(teams.trash, { videoLifecycle: 'trashed' });
      });
    });

    const ROUNDS = 'vady_check_catalog_attempt_stuck';
    const waiting = async (klass: string) =>
      (
        await db.root<{ key: string }>(
          'select key from private.vady_waiting where class = $1 order by key',
          [klass]
        )
      ).map(row => row.key);
    // The other suites' wrong rows wait beside these: only this catalog's are counted.
    const waitingStale = async () => {
      const own = (
        await db.root<{ id: string }>(
          'select id::text from private.catalog_video_publication_jobs where catalog_material_id = $1',
          [cats.stale]
        )
      )[0]!.id;
      return (await waiting('catalog.publication_overdue')).filter(key => key.startsWith(own));
    };
    const waitingTrashed = async () =>
      (await waiting('catalog.trashed_but_scheduled')).filter(key => key === cats.trashed);

    describe('without the mechanisms: as before', () => {
      it('C01 two hours, whatever the round is doing', async () => {
        expect(await subjects(ROUNDS, teams.rounds)).toEqual(
          names(
            attempts,
            'attempt',
            'working3h',
            'working6h10',
            'working6h20',
            'manual6h10',
            'manual6h20',
            'retrying'
          )
        );
      });
      it('C02 a held round after six hours', async () => {
        expect(await subjects('vady_check_catalog_schedule_not_opened', teams.held)).toEqual(
          names(cats, 'catalog', 'held6h05', 'held6h20')
        );
      });
      it('C03, C04, C08, C09 speak of a round that is running', async () => {
        expect(await subjects('vady_check_catalog_schedule_slots_missed', teams.slots)).toEqual(
          names(cats, 'catalog', 'slotsInWindow', 'slotsLate')
        );
        expect(await subjects('vady_check_catalog_no_recent_success', teams.success)).toEqual(
          names(cats, 'catalog', 'running', 'failed')
        );
        expect(await keys('vady_check_catalog_video_work_unfinished', teams.video)).toHaveLength(4);
        // No agent online and no queued job: nothing the agent owes (20261231996970).
        expect(await subjects('vady_check_catalog_agent_work_waiting', teams.agent)).toEqual([]);
      });
      it('C07 a stale job and C15 a trashed catalog are told at once, with nothing kept waiting', async () => {
        expect(await subjects('vady_check_catalog_publication_overdue', teams.links)).toEqual(
          names(cats, 'catalog', 'stale', 'unavailable')
        );
        expect(await subjects('vady_check_catalog_trashed_but_scheduled', teams.trash)).toEqual(
          names(cats, 'catalog', 'trashed')
        );
        expect(await waiting('catalog.publication_overdue')).toEqual([]);
        expect(await waiting('catalog.trashed_but_scheduled')).toEqual([]);
      });
      it('the closures class is silent where there is no closures table', async () => {
        expect(
          await db.root(
            'select * from private.vady_check_catalog_creation_closed_while_agent_working()'
          )
        ).toEqual([]);
        const result = (await run()) as { checks_failed: { class: string }[] };
        expect(result.checks_failed.filter(row => !row.class.startsWith('test.'))).toEqual([]);
      });
    });

    describe('with the mechanisms', () => {
      beforeAll(mechanismsBack);
      afterAll(mechanismsAside);

      it('C01 only what the sweep has not taken: 6 h 15 of life, an hour of a scheduled silence', async () => {
        expect(await subjects(ROUNDS, teams.rounds)).toEqual(
          names(attempts, 'attempt', 'quiet65', 'working6h20', 'manual6h20')
        );
      });
      it('C02 a held round after 6 h 15', async () => {
        expect(await subjects('vady_check_catalog_schedule_not_opened', teams.held)).toEqual(
          names(cats, 'catalog', 'held6h20')
        );
      });
      it('C03, C04, C08, C09 say nothing of a round inside the window', async () => {
        expect(await subjects('vady_check_catalog_schedule_slots_missed', teams.slots)).toEqual(
          names(cats, 'catalog', 'slotsLate')
        );
        expect(await subjects('vady_check_catalog_no_recent_success', teams.success)).toEqual(
          names(cats, 'catalog', 'failed')
        );
        expect(await subjects('vady_check_catalog_video_work_unfinished', teams.video)).toEqual(
          names(cats, 'catalog', 'videoLate', 'videoLate')
        );
        expect(await subjects('vady_check_catalog_agent_work_waiting', teams.agent)).toEqual([]);
      });

      it('C07 a stale job after an hour of being seen, or with its retries spent', async () => {
        const check = () => keys('vady_check_catalog_publication_overdue', teams.links);
        const stale = `blocked:stale_job catalog:${cats.stale}`;
        const other = `blocked:target_unavailable catalog:${cats.unavailable}`;
        const seen = (age: string) =>
          db.root(
            `update private.vady_waiting set first_seen_at = now() - $1::interval
             where class = 'catalog.publication_overdue'`,
            [age]
          );
        const set = (retries: number, state = 'blocked') =>
          replica(async () => {
            await db.root(
              `update private.catalog_video_publication_jobs
               set stale_retries = $2, state = $3 where catalog_material_id = $1`,
              [cats.stale, retries, state]
            );
          });

        expect(await check()).toEqual([other]);
        expect(await waitingStale()).toHaveLength(1);
        await seen('59 minutes');
        expect(await check()).toEqual([other]);
        await seen('61 minutes');
        expect(await check()).toEqual([stale, other]);

        // Taken up by the self-retry: forgotten, and its next blocking starts a new hour.
        await set(1, 'retry_wait');
        expect(await check()).toEqual([other]);
        expect(await waitingStale()).toEqual([]);
        await set(2);
        expect(await check()).toEqual([other]);
        await set(3);
        expect(await check()).toEqual([stale, other]);
        await set(0);
      });

      it('C15 a schedule still there ten minutes after it was first seen', async () => {
        const check = () => keys('vady_check_catalog_trashed_but_scheduled', teams.trash);
        const told = `video_trashed catalog:${cats.trashed}`;
        const seen = (age: string) =>
          db.root(
            `update private.vady_waiting set first_seen_at = now() - $1::interval
             where class = 'catalog.trashed_but_scheduled'`,
            [age]
          );
        expect(await check()).toEqual([]);
        await seen('9 minutes');
        expect(await check()).toEqual([]);
        await seen('11 minutes');
        expect(await check()).toEqual([told]);
        // The hold took the schedule: nothing is left waiting.
        await replica(async () => {
          await db.root(
            `update public.team_catalog_updater_items set update_interval = null, next_run_at = null
             where catalog_material_id = $1`,
            [cats.trashed]
          );
        });
        expect(await check()).toEqual([]);
        expect(await waitingTrashed()).toEqual([]);
      });

      it('a creation closed for a silent computer that was working, and none that was not', async () => {
        const intents: Record<string, string> = {};
        const actor = id(48);
        async function closure(
          name: string,
          options: {
            closed?: string;
            ready?: string;
            work?: { at: string; code?: string; stage?: string; key?: string; user?: string };
            reopened?: string;
            code?: string;
            reason?: string;
          }
        ) {
          const intent = id(48);
          const set = id(48);
          const operation = id(48);
          const request = id(48);
          const closed = options.closed ?? '3 hours';
          intents[name] = intent;
          await insertRow('private.catalog_generation_intents', {
            id: intent,
            team_id: teams.creations,
            actor_id: actor,
            request_key: `launch:${intent}:catalog`
          });
          await insertRow('private.space_catalog_variant_sets', {
            id: set,
            team_id: teams.creations,
            actor_id: actor,
            catalog_intent_id: intent,
            source_content_id: hex,
            settings: {},
            settings_digest: hex,
            variant_count: 1,
            state: options.ready ? 'ready' : 'preparing',
            updated_at: options.ready ? ago(options.ready) : ago(closed)
          });
          await insertRow('private.space_catalog_variants', {
            set_id: set,
            ordinal: 0,
            request_id: request,
            team_id: teams.creations,
            operation_id: operation
          });
          await insertRow('private.creation_closures', {
            intent_id: intent,
            team_id: teams.creations,
            origin: 'launch',
            reason: options.reason ?? 'no_computer',
            code: options.code ?? 'AGENT_REQUIRED',
            closed_at: ago(closed),
            reopened_at: options.reopened ? ago(options.reopened) : null
          });
          for (const work of options.work ? [options.work] : []) {
            const key = work.key ?? 'runId';
            const value = { runId: operation, operationId: set, requestId: request }[key];
            await insertRow('public.agent_journal_records', {
              user_id: work.user ?? actor,
              agent_instance_id: raw('gen_random_uuid()'),
              seq: 1,
              recorded_at: ago(work.at),
              category: key === 'runId' ? 'stitcher' : 'team',
              code: work.code ?? 'pipeline_stage_completed',
              props: { [key]: value, ...(work.stage ? { stage: work.stage } : {}) }
            });
          }
        }
        await replica(async () => {
          await closure('ready', { ready: '150 minutes' });
          await closure('readyTooLate', { ready: '10 minutes' });
          await closure('pipeline', { work: { at: '170 minutes' } });
          await closure('processing', {
            work: {
              at: '170 minutes',
              code: 'catalog_variant_stage',
              stage: 'processing',
              key: 'operationId'
            }
          });
          await closure('byRequest', {
            work: {
              at: '170 minutes',
              code: 'catalog_variant_stage',
              stage: 'registered',
              key: 'requestId'
            }
          });
          await closure('canceling', {
            work: {
              at: '170 minutes',
              code: 'catalog_variant_stage',
              stage: 'canceled',
              key: 'operationId'
            }
          });
          await closure('before', { work: { at: '190 minutes' } });
          await closure('after2h', { work: { at: '50 minutes' } });
          await closure('someoneElse', { work: { at: '170 minutes', user: OWNER } });
          await closure('afterRetry', { reopened: '175 minutes', work: { at: '170 minutes' } });
          await closure('silent', {});
          await closure('otherCode', { code: 'PROCESS_FAILED', ready: '150 minutes' });
          await closure('videoFailed', { reason: 'video_failed', ready: '150 minutes' });
          await closure('old', { closed: '8 days', ready: '191 hours' });
        });
        const rows = await rowsOf(
          'vady_check_catalog_creation_closed_while_agent_working',
          teams.creations
        );
        expect(rows.map(row => row.subject_key).sort()).toEqual(
          names(intents, 'creation', 'ready', 'pipeline', 'processing', 'byRequest')
        );
        expect(rows.every(row => row.cause_key === 'launch')).toBe(true);
        expect(rows.find(row => row.subject_key.endsWith(intents.ready!))?.evidence).toMatchObject({
          set_ready: true,
          first_work_at: null
        });
        expect(
          rows.find(row => row.subject_key.endsWith(intents.pipeline!))?.evidence
        ).toMatchObject({ set_ready: false, work_codes: ['pipeline_stage_completed'] });

        const result = (await run()) as { checks_failed: { class: string }[] };
        expect(result.checks_failed.filter(row => !row.class.startsWith('test.'))).toEqual([]);
        expect(
          (await finding('catalog.creation_closed_while_agent_working', 'launch')).open_subjects
        ).toBe(4);
      });

      // 20270113110000 (production 2026-12-17, RARA): the server's own closure for a silent
      // computer is not a creation that broke off; one a person reopened and that stands again is.
      it('a creation the server closed for a silent computer is not a failed creation', async () => {
        const closedIntent = id(48);
        const reopenedIntent = id(48);
        const videoFailed = id(48);
        await replica(async () => {
          for (const [intent, reason, reopened] of [
            [closedIntent, 'no_computer', null],
            [reopenedIntent, 'no_computer', ago('90 minutes')],
            [videoFailed, 'video_failed', null]
          ] as const) {
            await insertRow('private.catalog_generation_intents', {
              id: intent,
              team_id: teams.creations,
              video_material_id: raw('gen_random_uuid()'),
              actor_id: id(48),
              request_key: `away:${intent}`,
              state: 'interrupted',
              next_attempt_at: raw("'infinity'::timestamptz"),
              created_at: ago('2 hours'),
              updated_at: ago('1 hour')
            });
            await insertRow('private.creation_closures', {
              intent_id: intent,
              team_id: teams.creations,
              origin: 'quick',
              reason,
              code: 'AGENT_REQUIRED',
              reopened_at: reopened
            });
          }
          await agentOnline(teams.creations);
        });
        const rows = await rowsOf('vady_check_catalog_creation_failed', teams.creations);
        const ids = rows.flatMap(row => row.evidence.ids as string[]);
        expect(ids).not.toContain(closedIntent);
        expect(ids).toEqual(expect.arrayContaining([reopenedIntent, videoFailed]));
      });
    });
  });
});

describe('20261231996800 private.vady_retention', () => {
  let seq = 0;
  const KEPT = 'kept';
  const GONE = 'gone';
  const outcome = new Map<string, string>();
  /** A finding of the heartbeat's class, cleared this long ago (null: open), with a subject and an event. */
  async function made(
    name: string,
    status: string,
    cleared: string | null,
    expected: string,
    laterUntil: string | null = null
  ) {
    const row = await one<{ id: string }>(
      `insert into public.vady_findings(fingerprint, class, cause_key, status, first_seen_at, last_seen_at,
         cleared_at, later_until)
       values ($1, 'vady.detector_stale', $2, $3, now() - interval '60 days', now() - interval '40 days',
         case when $4::text is null then null else now() - $4::interval end,
         case when $5::text is null then null else now() + $5::interval end)
       returning id`,
      [`retention-${name}-${++seq}`, `ret_${name.toLowerCase()}`, status, cleared, laterUntil]
    );
    await db.root(
      `insert into public.vady_finding_subjects(finding_id, subject_key, first_seen_at, last_seen_at, cleared_at)
       values ($1, 'ret:subject', now() - interval '60 days', now() - interval '40 days', null)`,
      [row.id]
    );
    await db.root(
      `insert into private.vady_events(finding_id, kind, at) values ($1, 'opened', now() - interval '40 days')`,
      [row.id]
    );
    outcome.set(row.id, expected);
    return row.id;
  }
  const exists = async (table: string, id: string) =>
    (await one<{ n: number }>(`select count(*)::int as n from ${table} where id = $1`, [id])).n ===
    1;

  it('removes what is cleared for more than 14 days and keeps the rest, whatever the status', async () => {
    await made('open', 'new', null, KEPT);
    await made('openlater', 'later', null, KEPT, '1 day');
    await made('new15', 'new', '15 days', GONE);
    await made('fixed15', 'fixed', '15 days', GONE);
    await made('ignored15', 'ignored', '15 days', GONE);
    await made('fixed13', 'fixed', '13 days', KEPT);
    await made('laterRunning', 'later', '20 days', KEPT, '1 day');
    await made('laterNoEnd', 'later', '20 days', KEPT);
    await made('laterOver', 'later', '20 days', GONE, '-1 day');
    await made('approved', 'approved', '20 days', KEPT);
    await made('inProgress', 'in_progress', '20 days', KEPT);
    const answer = await one<{ r: Record<string, unknown> }>(
      'select private.vady_retention() as r'
    );
    expect(answer.r).toMatchObject({ skipped: false, findings: 4, problems: [] });
    for (const [id, expected] of outcome)
      expect(await exists('public.vady_findings', id), `${expected} ${id}`).toBe(expected === KEPT);
  });

  it('takes the subjects of a removed finding with it and its journal on the same run or the next', async () => {
    const [gone] = [...outcome].filter(([, v]) => v === GONE).map(([id]) => id);
    expect(
      (
        await one<{ n: number }>(
          'select count(*)::int as n from public.vady_finding_subjects where finding_id = $1',
          [gone]
        )
      ).n
    ).toBe(0);
    // The foreign key set the journal line free in the first run; the line is 40 days old and goes in the same run.
    expect(
      (
        await one<{ n: number }>(
          'select count(*)::int as n from private.vady_events where finding_id = $1',
          [gone]
        )
      ).n
    ).toBe(0);
    const kept = [...outcome].find(([, v]) => v === KEPT)![0];
    expect(
      (
        await one<{ n: number }>(
          'select count(*)::int as n from private.vady_events where finding_id = $1',
          [kept]
        )
      ).n,
      'the journal of a finding that stays stays'
    ).toBe(1);
  });

  it('keeps the journal the product still reads, and removes the rest after 14 days', async () => {
    const ids = await db.root<{ kind: string; id: string }>(
      `insert into private.vady_events(finding_id, kind, at, cost_usd) values
         (null, 'ret_plain_old', now() - interval '20 days', null),
         (null, 'ret_plain_new', now() - interval '5 days', null),
         (null, 'report_attempt', now() - interval '20 days', 0.01),
         (null, 'report_attempt', now() - interval '200 days', 0.01),
         (null, 'budget_exhausted', now() - interval '20 days', null),
         (null, 'installed', now() - interval '200 days', null)
       returning kind, id::text`
    );
    const at = (kind: string, i = 0) => ids.filter(row => row.kind === kind)[i]!.id;
    await one('select private.vady_retention() as r');
    const there = async (id: string) =>
      (
        await one<{ n: number }>(
          'select count(*)::int as n from private.vady_events where id = $1',
          [id]
        )
      ).n;
    expect(await there(at('ret_plain_old'))).toBe(0);
    expect(await there(at('ret_plain_new'))).toBe(1);
    expect(await there(at('report_attempt', 0)), 'the month spend is summed from these').toBe(1);
    expect(await there(at('report_attempt', 1)), 'but not those of two months ago').toBe(0);
    expect(await there(at('budget_exhausted'))).toBe(1);
    expect(await there(at('installed')), 'the heartbeat counts from the installation').toBe(1);
    await db.root(`delete from private.vady_events where id = $1`, [at('installed')]);
  });

  it('removes pass records and digests older than 14 days, not younger ones', async () => {
    await db.root(
      `insert into private.vady_runs(at, duration_ms, checks_ok) values
         (now() - interval '20 days', 5, 1), (now() - interval '13 days', 5, 1)`
    );
    await db.root(
      `insert into private.vady_digests(kind, period, opened_at) values
         ('daily', ((now() at time zone 'Europe/Kyiv')::date - 20), now() - interval '20 days'),
         ('daily', ((now() at time zone 'Europe/Kyiv')::date - 10), now() - interval '10 days')`
    );
    const answer = (
      await one<{ r: Record<string, number> }>('select private.vady_retention() as r')
    ).r;
    expect(answer).toMatchObject({ runs: 1, digests: 1 });
    expect(
      (
        await one<{ n: number }>(
          `select count(*)::int as n from private.vady_runs where at < now() - interval '14 days'`
        )
      ).n
    ).toBe(0);
    expect(
      (
        await one<{ n: number }>(
          `select count(*)::int as n from private.vady_runs where at < now() - interval '12 days'`
        )
      ).n
    ).toBeGreaterThanOrEqual(1);
    await db.root(`delete from private.vady_digests`);
  });

  it('works in bounded batches: at most batch × batches rows a run, the rest the next time', async () => {
    await db.root(
      `insert into private.vady_runs(at, duration_ms, checks_ok)
         select now() - interval '30 days' - n * interval '1 minute', 5, 1 from generate_series(1, 45) as n`
    );
    const first = (
      await one<{ r: Record<string, number> }>('select private.vady_retention(10, 2) as r')
    ).r;
    expect(first.runs).toBe(20);
    const second = (
      await one<{ r: Record<string, number> }>('select private.vady_retention(10, 5) as r')
    ).r;
    expect(second.runs).toBe(25);
    const third = (await one<{ r: Record<string, number> }>('select private.vady_retention() as r'))
      .r;
    expect(third.runs).toBe(0);
  });

  it('writes one journal line per run with the counts, which the retention itself removes after 14 days', async () => {
    const line = await one<{ detail: Record<string, unknown> }>(
      `select detail from private.vady_events where kind = 'retention' order by id desc limit 1`
    );
    expect(line.detail).toMatchObject({
      runs: 0,
      findings: 0,
      events: 0,
      digests: 0,
      problems: []
    });
    const later = (
      await one<{ r: Record<string, number> }>(
        `select private.vady_retention(1000, 50, now() + interval '15 days') as r`
      )
    ).r;
    expect(later.events).toBeGreaterThanOrEqual(1);
    expect(
      (
        await one<{ n: number }>(
          `select count(*)::int as n from private.vady_events where kind = 'retention' and at < now()`
        )
      ).n
    ).toBe(0);
  });

  it('never removes an open finding, however old, and is closed to every role of the product', async () => {
    const open = [...outcome].filter(([, v]) => v === KEPT).map(([id]) => id)[0]!;
    await db.root(
      `update public.vady_findings set last_seen_at = now() - interval '300 days' where id = $1`,
      [open]
    );
    await one(`select private.vady_retention(1000, 50, now() + interval '400 days') as r`);
    expect(await exists('public.vady_findings', open)).toBe(true);
    for (const role of ['anon', 'authenticated', 'service_role'])
      expect(
        (
          await one<{ ok: boolean }>(
            `select has_function_privilege($1, 'private.vady_retention(integer, integer, timestamptz)', 'execute') as ok`,
            [role]
          )
        ).ok,
        role
      ).toBe(false);
  });
});

describe('20261231996900 the cadence of the detector', () => {
  it('schedules the pass every ten minutes, the heartbeat every thirty and the retention daily', () => {
    const cadence = readFileSync(
      'supabase/migrations/20261231996900_vady_detector_every_ten_minutes.sql',
      'utf8'
    );
    expect(cadence).toContain(`'soty-vady-checks', '*/10 * * * *'`);
    expect(cadence).toContain(`'soty-vady-heartbeat', '*/30 * * * *'`);
    expect(cadence).toContain(`silent_after constant interval := interval '30 minutes'`);
    const retention = readFileSync('supabase/migrations/20261231996800_vady_retention.sql', 'utf8');
    expect(retention).toContain(`'soty-vady-retention', '17 3 * * *'`);
  });
});

describe('20261231996985 Google (Drive) spaces are not served by any check', () => {
  const OWNER = '09698500-0000-4000-8000-000000000001';
  const R2 = '09698500-0000-4000-8000-000000000011';
  const DRIVE = '09698500-0000-4000-8000-000000000012';
  const NO_SPACE = '09698500-0000-4000-8000-000000000013';
  // No space in their subjects: a user, and the updater tick itself.
  const SPACELESS = [
    'catalog.new_error_fingerprint',
    'catalog.updater_tick_degraded',
    'catalog.updater_tick_drive_down'
  ];
  const row = (cause: string, subject: string, team: string | null) => ({
    cause_key: cause,
    subject_key: subject,
    team_id: team,
    evidence: { code: 'X' },
    since: new Date('2026-12-01T00:00:00Z').toISOString()
  });
  const apply = (klass: string, rows: unknown[]) =>
    db.root('select private.vady_apply($1, $2::jsonb, now())', [klass, JSON.stringify(rows)]);
  const open = (klass: string, cause: string) =>
    db.root<{ subject_key: string; team_id: string | null }>(
      `select s.subject_key, s.team_id from public.vady_finding_subjects s
       join public.vady_findings f on f.id = s.finding_id
       where f.class = $1 and f.cause_key = $2 and s.cleared_at is null order by s.subject_key`,
      [klass, cause]
    );
  const classes = async () =>
    (
      await db.root<{ class: string }>(
        `select class from private.vady_classes where check_fn is not null and class like 'catalog.%'
           or class like 'space.%' order by class`
      )
    ).map(entry => entry.class);

  beforeAll(async () => {
    await db.root('set session_replication_role = replica');
    try {
      await db.root(
        `insert into public.teams(id, name, owner_id, storage_backend) values
           ($1, 'Google R2', $3, 'r2'), ($2, 'Google Drive', $3, 'drive')`,
        [R2, DRIVE, OWNER]
      );
    } finally {
      await db.root('set session_replication_role = origin');
    }
  });
  afterAll(async () => {
    await db.root(`delete from public.vady_findings where cause_key like 'google\\_%'`);
    await db.root('delete from public.teams where id in ($1, $2)', [R2, DRIVE]);
  });

  it('covers every class that has a check and a space', async () => {
    const all = await classes();
    expect(all.length).toBeGreaterThanOrEqual(19);
    expect(all).toEqual(expect.arrayContaining(SPACELESS));
  });

  it('drops the rows of a Drive space in every class, and keeps the R2 ones', async () => {
    for (const klass of (await classes()).filter(name => !SPACELESS.includes(name))) {
      await apply(klass, [
        row('google_one', `catalog:${DRIVE}`, DRIVE),
        row('google_one', `catalog:${R2}`, R2),
        row('google_two', `space:${DRIVE}`, DRIVE),
        row('google_three', `space:${NO_SPACE}`, NO_SPACE)
      ]);
      expect(await open(klass, 'google_one'), klass).toEqual([
        { subject_key: `catalog:${R2}`, team_id: R2 }
      ]);
      // A cause that only a Drive space reported is not a finding at all.
      expect(await open(klass, 'google_two'), klass).toEqual([]);
      expect(
        await db.root(
          `select 1 from public.vady_findings where class = $1 and cause_key = 'google_two'`,
          [klass]
        ),
        klass
      ).toEqual([]);
      // A team_id that is not a space is not Drive: it stays.
      expect(await open(klass, 'google_three'), klass).toEqual([
        { subject_key: `space:${NO_SPACE}`, team_id: NO_SPACE }
      ]);
    }
  });

  it('keeps rows that have no space at all, for the classes whose subject is not a space', async () => {
    for (const klass of SPACELESS) {
      await apply(klass, [row('google_none', 'user:someone', null)]);
      expect(await open(klass, 'google_none'), klass).toEqual([
        { subject_key: 'user:someone', team_id: null }
      ]);
    }
  });

  it('clears a finding on the next pass when its space turns out to be Google', async () => {
    const swing = '09698500-0000-4000-8000-000000000014';
    await db.root('set session_replication_role = replica');
    try {
      await db.root(
        `insert into public.teams(id, name, owner_id, storage_backend) values ($1, 'Swing', $2, 'r2')`,
        [swing, OWNER]
      );
    } finally {
      await db.root('set session_replication_role = origin');
    }
    const klass = 'catalog.attempt_stuck';
    const rows = [row('google_swing', `catalog:${swing}`, swing)];
    await apply(klass, rows);
    expect(await open(klass, 'google_swing')).toHaveLength(1);
    // The product forbids switching a space's storage; the fixture does it behind the guard.
    await db.root('set session_replication_role = replica');
    try {
      await db.root(`update public.teams set storage_backend = 'drive' where id = $1`, [swing]);
    } finally {
      await db.root('set session_replication_role = origin');
    }
    await apply(klass, rows);
    expect(await open(klass, 'google_swing')).toEqual([]);
    const gone = await one<{ cleared_at: string | null; open_subjects: number }>(
      `select cleared_at, open_subjects from public.vady_findings
       where class = $1 and cause_key = 'google_swing'`,
      [klass]
    );
    expect(gone.cleared_at).not.toBeNull();
    expect(gone.open_subjects).toBe(0);
    await db.root('delete from public.teams where id = $1', [swing]);
  });

  it('still refuses a malformed answer before it filters anything', async () => {
    await expect(apply('catalog.attempt_stuck', [row('Bad Cause', 'x', DRIVE)])).rejects.toThrow(
      /VADY_CHECK_CONTRACT/u
    );
  });

  it('is the one place: a whole pass goes through private.vady_apply', async () => {
    const def = (
      await one<{ d: string }>(
        `select pg_get_functiondef('private.vady_run_checks()'::regprocedure) as d`
      )
    ).d;
    expect(def).toContain('private.vady_apply(k.class, answer, started)');
    expect(def).not.toMatch(/insert into public\.vady_findings/u);
  });
});

describe('dossiers: what the report of each class is written from', () => {
  const DIR = 'supabase/functions/vady/dossiers';

  it('every class has a dossier and every dossier a class', async () => {
    const classes = (
      await db.root<{ class: string }>('select class from private.vady_classes order by class')
    )
      .map(row => row.class)
      .filter(name => !name.startsWith('test.'));
    const files = readdirSync(DIR)
      .filter(name => name.endsWith('.md'))
      .map(name => name.slice(0, -3))
      .sort();
    expect(files).toEqual(classes);
  });

  it('names its class, stays short, and every code location exists', () => {
    for (const file of readdirSync(DIR).filter(name => name.endsWith('.md'))) {
      const text = readFileSync(`${DIR}/${file}`, 'utf8');
      const lines = text.split('\n');
      expect(lines[0], file).toBe(`# ${file.slice(0, -3)}`);
      expect(lines.length, file).toBeLessThanOrEqual(61);
      for (const heading of [
        '## Що означає',
        '## code_locations',
        '## Відомі причини',
        '## Безпечно',
        '## Не робити'
      ])
        expect(text, `${file}: ${heading}`).toContain(heading);
      const section = text.split('## code_locations')[1]!.split('\n## ')[0]!;
      const paths = [...section.matchAll(/^- `([^`]+)`/gmu)].map(match => match[1]!);
      expect(paths.length, file).toBeGreaterThan(0);
      for (const path of paths) {
        expect(path, file).not.toMatch(/^\/|\.\./u);
        expect(existsSync(path), `${file}: ${path}`).toBe(true);
      }
    }
  });
});
