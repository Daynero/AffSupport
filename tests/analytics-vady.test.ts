import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { createTeamTestDb, type TeamTestDb } from './support/team-db';
import { CommandError, executeCommand, parseArgs } from '../scripts/analytics/cli';
import { assertReadOnlySql, setQueryExecutor } from '../scripts/analytics/db';
import { COVERAGE_REGISTRY } from '../scripts/analytics/coverage-registry';
import { buildCommandEnvelope } from '../scripts/analytics/types';
import { getVady, type VadyData } from '../scripts/analytics/vady';

/**
 * `npm run analytics -- vady` against the projections the migration itself creates
 * (20261231920000): the detector runs a stand-in check, and the command must show what it found
 * the way an agent reads it — the default list, `--approved`, `--status`, one finding by `--id`
 * with its subjects and journal — without a single write, and `unsupported` (never «nothing
 * found») on a database that has no detector.
 */
const TEAM = '09210000-0000-4000-8000-00000000000a';
let db: TeamTestDb;
const statements: string[] = [];

const command = async (...argv: string[]) => {
  const result = await executeCommand(parseArgs(['vady', ...argv]));
  return { data: result.data as VadyData, human: result.human, period: result.period };
};
const run = () => db.root('select private.vady_run_checks()');
const idOf = async (cause: string) =>
  (
    await db.root<{ id: string }>(
      `select id from public.vady_findings where class = 'test.cli' and cause_key = $1`,
      [cause]
    )
  )[0]!.id;
const setStatus = (id: string, to: string, actor: string, sha: string | null = null) =>
  db.root('select private.vady_set_status($1, $2, $3, $4)', [id, to, actor, sha]);

beforeAll(async () => {
  db = await createTeamTestDb();
  await db.db.exec(`
    create table private.vady_test_rows(cause_key text, subject_key text);
    create function private.vady_check_test_cli()
    returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
    language sql stable as $$
      select r.cause_key, r.subject_key, '${TEAM}'::uuid, '{"reason":"stand_in"}'::jsonb,
             '2026-12-10T09:12:00Z'::timestamptz
      from private.vady_test_rows r $$;
    insert into private.vady_classes(class, area, title_uk, check_fn, severity)
      values ('test.cli', 'catalogs', 'Каталоги стоять', 'vady_check_test_cli', 3);
    insert into private.vady_test_rows
      select 'stuck', 'catalog:' || n from generate_series(1, 35) n;
    insert into private.vady_test_rows values ('approved_one', 'catalog:a'), ('ignored_one', 'catalog:i'),
      ('gone_in_progress', 'catalog:g'), ('gone_new', 'catalog:n');`);
  await run();
  await setStatus(await idOf('approved_one'), 'approved', 'owner:tg');
  await setStatus(await idOf('ignored_one'), 'ignored', 'owner:admin');
  await setStatus(await idOf('gone_in_progress'), 'approved', 'owner:tg');
  await setStatus(await idOf('gone_in_progress'), 'in_progress', 'agent:cli-test');
  await db.root(`delete from private.vady_test_rows where cause_key like 'gone%'`);
  await run();
  // The CLI's exact SQL, through its own read-only guard, against this database.
  setQueryExecutor(async (sql, params) => {
    statements.push(sql);
    return (await db.db.query<Record<string, unknown>>(sql, params)).rows;
  });
}, 300_000);
afterAll(async () => {
  setQueryExecutor(null);
  await db?.close();
});

describe('analytics vady', () => {
  it('lists what is wrong now and what agents still owe, sharpest first, not the ignored', async () => {
    const { data, period } = await command('--json');
    expect(data.status).toBe('ok');
    expect(data.filter).toEqual({ status: null, id: null });
    expect(data.findings.map(row => `${row.cause_key}:${row.status}:${row.open}`)).toEqual(
      expect.arrayContaining([
        'stuck:new:true',
        'approved_one:approved:true',
        'gone_in_progress:in_progress:false'
      ])
    );
    const causes = data.findings.map(row => row.cause_key);
    expect(causes).not.toContain('ignored_one');
    expect(causes).not.toContain('gone_new'); // cleared and nobody took it
    // Open before cleared.
    expect(data.findings.at(-1)!.cause_key).toBe('gone_in_progress');
    const stuck = data.findings.find(row => row.cause_key === 'stuck')!;
    expect(stuck).toMatchObject({
      class: 'test.cli',
      area: 'catalogs',
      title: 'Каталоги стоять',
      severity: 3,
      open_subjects: 35,
      teams: 1,
      peak_subjects: 35,
      occurrences: 2,
      notify_reason: 'new',
      report: null,
      auto_heal: false
    });
    expect(stuck.subjects).toHaveLength(30);
    expect(stuck.subjects_truncated).toBe(true);
    expect(stuck.subjects[0]).toMatchObject({
      team_id: TEAM,
      open: true,
      since: '2026-12-10T09:12:00.000Z',
      evidence: { reason: 'stand_in' }
    });
    expect(stuck.events).toBeUndefined();
    const envelope = buildCommandEnvelope('vady', period, data);
    expect(Object.keys(envelope)).toEqual(['ok', 'command', 'generated_at', 'period', 'data']);
    expect(envelope).toMatchObject({ ok: true, command: 'vady' });
  });

  it('reports the detector next to the findings', async () => {
    const { data } = await command();
    expect(data.detector).toMatchObject({ silent: false, checks_failed: [] });
    expect(data.detector!.minutes_since_last_run).toBeLessThan(20);
    expect(data.detector!.checks_ok).toBeGreaterThanOrEqual(2);
    const later = await getVady({}, new Date(Date.now() + 45 * 60_000).toISOString());
    expect(later.detector!.silent).toBe(true);
    expect(later.detector!.minutes_since_last_run).toBeGreaterThanOrEqual(45);
    expect(later.blind_spots[0]).toMatch(/silent for more than 20 minutes/u);
  });

  it('--approved is what the owner told agents to fix, and only that', async () => {
    const { data } = await command('--approved', '--json');
    expect(data.filter.status).toBe('approved');
    expect(data.findings.map(row => row.cause_key)).toEqual(['approved_one']);
    expect(data.findings[0]).toMatchObject({ status: 'approved', status_by: 'owner:tg' });
  });

  it('--status reads any one status, cleared findings included', async () => {
    expect((await command('--status', 'ignored')).data.findings.map(row => row.cause_key)).toEqual([
      'ignored_one'
    ]);
    const fresh = (await command('--status', 'new')).data.findings.map(row => row.cause_key);
    expect(fresh).toEqual(expect.arrayContaining(['stuck', 'gone_new']));
  });

  it('--id is one finding with every subject and its journal, newest first', async () => {
    const id = await idOf('gone_in_progress');
    const { data } = await command('--id', id, '--json');
    expect(data.findings).toHaveLength(1);
    const row = data.findings[0]!;
    expect(row).toMatchObject({
      id,
      status: 'in_progress',
      open: false,
      status_by: 'agent:cli-test'
    });
    expect(row.subjects).toEqual([
      expect.objectContaining({ subject_key: 'catalog:g', open: false })
    ]);
    expect(row.events!.map(event => event.kind)).toEqual(['cleared', 'status', 'status', 'opened']);
    expect(row.events![1]!.detail).toMatchObject({
      from: 'approved',
      to: 'in_progress',
      actor: 'agent:cli-test'
    });
    const all = (await command('--id', await idOf('stuck'))).data.findings[0]!;
    expect(all.subjects).toHaveLength(35);
    expect(all.subjects_truncated).toBe(false);
  });

  it('shows a written report and says when the evidence has moved on since', async () => {
    const id = await idOf('approved_one');
    await db.root(
      `update public.vady_findings set owner_line = 'Каталоги: 1 стоїть', report_md = '# звіт',
         report_json = '{"confidence":"high"}', report_model = 'template', report_at = now(),
         report_hash = evidence_hash where id = $1`,
      [id]
    );
    let row = (await command('--id', id)).data.findings[0]!;
    expect(row.owner_line).toBe('Каталоги: 1 стоїть');
    expect(row.report).toMatchObject({
      model: 'template',
      stale: false,
      md: '# звіт',
      json: { confidence: 'high' }
    });
    await db.root(`update public.vady_findings set evidence_hash = 'moved' where id = $1`, [id]);
    row = (await command('--id', id)).data.findings[0]!;
    expect(row.report!.stale).toBe(true);
  });

  it('prints the facts an agent needs as text', async () => {
    const { human } = await command();
    expect(human).toMatch(/^Детектор: останній прогін .* впало 0/u);
    expect(human).toContain('# test.cli · ');
    expect(human).toContain('· new · severity 3');
    expect(human).toContain('Що: Каталоги стоять (причина stuck)');
    expect(human).toContain('Скільки: 35 зараз, просторів 1. Пік 35.');
    expect(human).toContain('власнику ще не сказано: new');
    expect(human).toContain('Id для перевірки: catalog:1, ');
    expect((await command('--status', 'fixed')).human).toContain('Знахідок за цим фільтром немає.');
  });

  it('refuses flags it cannot read, and its flags on other commands', async () => {
    await expect(command('--status', 'done')).rejects.toThrow(CommandError);
    await expect(command('--id', 'not-a-uuid')).rejects.toThrow(/--id needs a finding id/u);
    await expect(command('--approved', '--status', 'new')).rejects.toThrow(/different statuses/u);
    await expect(command('--as-of', '2026-12-01T00:00:00Z')).rejects.toThrow(
      /--as-of is unavailable/u
    );
    await expect(command('extra')).rejects.toThrow(/Usage: vady/u);
    await expect(executeCommand(parseArgs(['overview', '--approved']))).rejects.toThrow(
      /supported only by vady/u
    );
    expect(() => parseArgs(['vady', '--status'])).toThrow(/--status needs a status/u);
    expect(() => parseArgs(['vady', '--id', '--json'])).toThrow(/--id needs a finding id/u);
  });

  it('only ever reads: every statement passed the guard and names a projection', () => {
    expect(statements.length).toBeGreaterThan(10);
    for (const sql of statements) {
      expect(() => assertReadOnlySql(sql)).not.toThrow();
      expect(sql).toMatch(/analytics_vady_|information_schema/u);
      expect(sql).not.toMatch(/private\.|public\.vady_/u);
    }
  });

  it('is registered as a capability read from the detector tables', () => {
    const capability = COVERAGE_REGISTRY.find(entry => entry.id === 'team.vady_detector');
    expect(capability).toMatchObject({ source: 'authoritative_table', producerStatus: 'emitted' });
    expect(capability!.unobservable.length).toBeGreaterThan(0);
  });
});

describe('analytics vady on a database without the detector', () => {
  it('is unsupported, not an empty list', async () => {
    const bare = await PGlite.create();
    setQueryExecutor(
      async (sql, params) => (await bare.query<Record<string, unknown>>(sql, params)).rows
    );
    try {
      const data = await getVady();
      expect(data).toMatchObject({ status: 'unsupported', detector: null, findings: [] });
      expect(data.blind_spots[0]).toMatch(/cannot be said/u);
    } finally {
      setQueryExecutor(async (sql, params) => {
        statements.push(sql);
        return (await db.db.query<Record<string, unknown>>(sql, params)).rows;
      });
      await bare.close();
    }
  });
});
