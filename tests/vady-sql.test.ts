import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTeamTestDb, type TeamTestDb } from './support/team-db';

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
      'select class, has_check, severity from public.analytics_vady_classes order by class'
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
      ).toBe(3);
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

  it('twenty minutes without a pass is a finding; the next pass clears it', async () => {
    await db.root(`update private.vady_runs set at = at - interval '25 minutes'`);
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
      await db.root(`update private.vady_runs set at = at - interval '25 minutes'`);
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
      'select cause_key, subject_key, team_id, evidence from private.vady_check_catalog_r2_reconciliation_stuck() order by subject_key'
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
