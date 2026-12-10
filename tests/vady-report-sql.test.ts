import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, type TeamTestDb } from './support/team-db';

/**
 * Vady, phase 2 (20261231929100): what the report writer needs from the database. Findings are
 * written straight into the tables here (the detector's own rules are tests/vady-sql.test.ts);
 * what is under test is which of them are handed to the model, what the model's answer may change,
 * how the month's spend is counted, and who may call what.
 */
let db: TeamTestDb;

const one = async <T>(sql: string, params: unknown[] = []): Promise<T> =>
  (await db.root<T>(sql, params))[0]!;
let counter = 0;

async function finding(
  klass: string,
  opts: { hash?: string; reportHash?: string | null; status?: string; cleared?: boolean } = {}
): Promise<string> {
  counter += 1;
  const row = await one<{ id: string }>(
    `insert into public.vady_findings (fingerprint, class, cause_key, status, first_seen_at, last_seen_at,
       cleared_at, open_subjects, peak_subjects, teams, evidence_hash, report_hash)
     values ($1, $2, $3, $4, now() - interval '2 hours', now() - ($5 || ' minutes')::interval,
       case when $6 then now() else null end, 2, 2, 1, $7, $8) returning id`,
    [
      `fp-${counter}`,
      klass,
      `cause_${counter}`,
      opts.status ?? 'new',
      String(counter),
      opts.cleared ?? false,
      opts.hash ?? `h${counter}`,
      opts.reportHash === undefined ? null : opts.reportHash
    ]
  );
  return row.id;
}
const candidates = async (limit = 5) =>
  (
    await db.root<{ c: string }>('select private.vady_tick_candidates($1) as c', [limit])
  ).map(row => row.c);
const attempt = (id: string, hash: string, outcome: string, cost = 0, at = 'now()') =>
  db.root(
    `insert into private.vady_events (at, finding_id, kind, detail, cost_usd)
     values (${at}, $1, 'report_attempt', jsonb_build_object('outcome', $2::text, 'evidence_hash', $3::text), $4)`,
    [id, outcome, hash, cost]
  );
const clear = () =>
  db.db.exec(`delete from private.vady_events where kind in ('report_attempt','tick_begin','tick_end','budget_exhausted');
    delete from public.vady_findings;`);

beforeAll(async () => {
  db = await createTeamTestDb();
}, 300_000);
afterAll(async () => {
  await db?.close();
});

describe('which findings are handed to the model', () => {
  it('takes stale ones only: open, not ignored, report out of date', async () => {
    await clear();
    const stale = await finding('catalog.attempt_stuck');
    const fresh = await finding('catalog.attempt_stuck', { hash: 'same', reportHash: 'same' });
    const gone = await finding('catalog.attempt_stuck', { cleared: true });
    const ignored = await finding('catalog.attempt_stuck', { status: 'ignored' });
    const rewritten = await finding('catalog.attempt_stuck', { hash: 'new', reportHash: 'old' });
    const got = await candidates();
    expect(got).toContain(stale);
    expect(got).toContain(rewritten);
    expect(got).not.toContain(fresh);
    expect(got).not.toContain(gone);
    expect(got).not.toContain(ignored);
  });

  it('never more than asked, the sharpest first', async () => {
    await clear();
    const low = await one<{ class: string }>(
      'select class from private.vady_classes where severity = 1 limit 1'
    ).catch(() => null);
    const calm = await finding(low?.class ?? 'vady.check_broken');
    const sharp = await finding('catalog.attempt_stuck');
    for (let i = 0; i < 6; i += 1) await finding('catalog.attempt_stuck');
    const got = await candidates(5);
    expect(got).toHaveLength(5);
    expect(got).not.toContain(calm);
    expect(got).toContain(sharp);
    expect(await candidates(2)).toHaveLength(2);
  });

  it('stops after three failed attempts at the same evidence, and starts again when it changes', async () => {
    await clear();
    const id = await finding('catalog.attempt_stuck', { hash: 'e1' });
    await attempt(id, 'e1', 'failed');
    await attempt(id, 'e1', 'refused');
    expect(await candidates()).toContain(id);
    await attempt(id, 'e1', 'completed', 0.001);
    expect(await candidates()).toContain(id);
    await attempt(id, 'e1', 'failed');
    expect(await candidates()).not.toContain(id);
    await db.root("update public.vady_findings set evidence_hash = 'e2' where id = $1", [id]);
    expect(await candidates()).toContain(id);
  });
});

describe('saving a report', () => {
  const save = (id: string, line: string, model = 'claude-haiku-5-5', final = true, hash = 'h') =>
    one<{ ok: boolean }>('select private.vady_save_report($1, $2, $3, $4, $5, $6, $7) as ok', [
      id,
      hash,
      line,
      '# report',
      JSON.stringify({ a: 1 }),
      model,
      final
    ]);

  it('cuts the owner line to 110 characters and keeps fingerprint and status', async () => {
    await clear();
    const id = await finding('catalog.attempt_stuck', { hash: 'h' });
    const before = await one<{ fingerprint: string; status: string }>(
      'select fingerprint, status from public.vady_findings where id = $1',
      [id]
    );
    expect((await save(id, `  ${'я'.repeat(300)}  `)).ok).toBe(true);
    const row = await one<{
      owner_line: string;
      report_hash: string;
      report_model: string;
      fingerprint: string;
      status: string;
    }>('select * from public.vady_findings where id = $1', [id]);
    expect(row.owner_line).toHaveLength(110);
    expect(row.report_hash).toBe('h');
    expect(row.report_model).toBe('claude-haiku-5-5');
    expect(row.fingerprint).toBe(before.fingerprint);
    expect(row.status).toBe(before.status);
    expect(await candidates()).not.toContain(id);
  });

  it('a non-final template keeps the finding in the queue; evidence that moved on stays stale', async () => {
    await clear();
    const id = await finding('catalog.attempt_stuck', { hash: 'h2' });
    await save(id, 'шаблон', 'template', false, 'h2');
    expect(await candidates()).toContain(id);
    await db.root("update public.vady_findings set evidence_hash = 'h3' where id = $1", [id]);
    await save(id, 'готово', 'claude-haiku-5-5', true, 'h2');
    expect(await candidates()).toContain(id);
  });

  it('refuses an empty line, an unknown model, and answers false for a missing finding', async () => {
    await clear();
    const id = await finding('catalog.attempt_stuck');
    await expect(save(id, '   ')).rejects.toThrow(/INVALID_INPUT/u);
    await expect(save(id, 'x', 'gpt-4')).rejects.toThrow(/INVALID_INPUT/u);
    expect(
      (await save('00000000-0000-4000-8000-000000000001', 'x')).ok
    ).toBe(false);
  });
});

describe('the month budget', () => {
  it('sums this month only and is exhausted at the cap', async () => {
    await clear();
    const id = await finding('catalog.attempt_stuck');
    const budget = async () =>
      (await one<{ b: { cap_usd: string; spent_usd: string; exhausted: boolean } }>(
        'select private.vady_budget() as b'
      )).b;
    expect(await budget()).toMatchObject({ cap_usd: 15, spent_usd: 0, exhausted: false });
    await attempt(id, 'h', 'completed', 14.5);
    await attempt(id, 'h', 'completed', 100, "now() - interval '40 days'");
    expect(Number((await budget()).spent_usd)).toBeCloseTo(14.5, 5);
    expect((await budget()).exhausted).toBe(false);
    await attempt(id, 'h', 'completed', 0.5);
    expect((await budget()).exhausted).toBe(true);
    await db.root('update private.vady_settings set monthly_claude_cap_usd = 0');
    await clear();
    expect((await budget()).exhausted).toBe(true);
    await db.root('update private.vady_settings set monthly_claude_cap_usd = 15');
  });

  it('writes one budget-exhausted event per month, and only when there is something to write', async () => {
    await clear();
    await db.root('update private.vady_settings set monthly_claude_cap_usd = 0');
    const begin = () =>
      one<{ r: { busy: boolean; exhausted: boolean; finding_ids: string[] } }>(
        'select private.vady_tick_begin(5) as r'
      );
    const events = async () =>
      (
        await one<{ n: number }>(
          "select count(*)::int as n from private.vady_events where kind = 'budget_exhausted'"
        )
      ).n;
    expect((await begin()).r.exhausted).toBe(true);
    expect(await events()).toBe(0);
    await db.root("delete from private.vady_events where kind = 'tick_begin'");
    await finding('catalog.attempt_stuck');
    const first = (await begin()).r;
    expect(first.finding_ids).toHaveLength(1);
    await db.root('select private.vady_tick_end()');
    await begin();
    await db.root('select private.vady_tick_end()');
    expect(await events()).toBe(1);
    await db.root('update private.vady_settings set monthly_claude_cap_usd = 15');
  });

  it('refuses a second tick while the first has not ended', async () => {
    await clear();
    await finding('catalog.attempt_stuck');
    const begin = () =>
      one<{ r: { busy: boolean } }>('select private.vady_tick_begin(5) as r').then(x => x.r.busy);
    expect(await begin()).toBe(false);
    expect(await begin()).toBe(true);
    await db.root('select private.vady_tick_end()');
    expect(await begin()).toBe(false);
  });
});

describe('the packet', () => {
  it('holds thirty subjects and counts the rest, ids and space names only', async () => {
    await clear();
    const id = await finding('catalog.r2_reconciliation_stuck');
    for (let i = 0; i < 33; i += 1)
      await db.root(
        `insert into public.vady_finding_subjects (finding_id, subject_key, first_seen_at, last_seen_at)
         values ($1, $2, now(), now())`,
        [id, `catalog:00000000-0000-4000-8000-${String(i).padStart(12, '0')}`]
      );
    const packet = (
      await one<{ p: Record<string, unknown> & { subjects: unknown[]; finding: Record<string, unknown> } }>(
        'select private.vady_packet($1) as p',
        [id]
      )
    ).p;
    expect(packet.subjects).toHaveLength(30);
    expect(packet.subjects_more).toBe(3);
    expect(packet.finding).toMatchObject({ class: 'catalog.r2_reconciliation_stuck', failed_attempts: 0 });
    expect(JSON.stringify(packet)).not.toMatch(/@/u);
    expect(packet.drill).toMatchObject({ kind: 'attempts' });
  });

  it('drills the class when it has a drill and falls back to the finding\'s journal', async () => {
    await clear();
    const stuck = await finding('catalog.attempt_stuck');
    expect((await one<{ d: { kind: string } }>('select private.vady_drill($1) as d', [stuck])).d.kind).toBe('stages');
    const other = await finding('vady.detector_stale');
    await db.root(
      "insert into private.vady_events (finding_id, kind, detail) values ($1, 'opened', '{}')",
      [other]
    );
    const d = (await one<{ d: { kind: string; events: unknown[] } }>('select private.vady_drill($1) as d', [other])).d;
    expect(d.kind).toBe('journal');
    expect(d.events).toHaveLength(1);
  });
});

describe('who may call what', () => {
  it('opens the service doors to the service key alone and the private ones to nobody', async () => {
    const rows = await db.root<{ f: string; r: string; ok: boolean }>(
      `select f, r, has_function_privilege(r, f, 'execute') as ok
       from unnest(array['anon','authenticated','service_role']) r,
            unnest(array[
              'public.service_vady_tick_begin(integer)', 'public.service_vady_tick_end(jsonb)',
              'public.service_vady_packet(uuid)',
              'public.service_vady_record_attempt(uuid,text,text,text,numeric,jsonb,text)',
              'public.service_vady_save_report(uuid,text,text,text,jsonb,text,boolean)',
              'private.vady_save_report(uuid,text,text,text,jsonb,text,boolean)',
              'private.vady_record_attempt(uuid,text,text,text,numeric,jsonb,text)',
              'private.vady_packet(uuid)', 'private.vady_invoke_tick()', 'private.vady_run_pass()']) f`
    );
    for (const row of rows)
      expect(row.ok, `${row.r} ${row.f}`).toBe(row.r === 'service_role' && row.f.startsWith('public.'));
  });
});

describe('waking the edge function', () => {
  const wake = async () => {
    await db.db.exec(`
      create table if not exists private.vady_test_posts(url text, headers jsonb, at timestamptz default now());
      create or replace function net.http_post(url text, body jsonb, params jsonb, headers jsonb, timeout_milliseconds integer)
      returns bigint language sql as $$ insert into private.vady_test_posts(url, headers) values ($1, $4) returning 7::bigint $$;`);
  };
  const posts = async () =>
    db.root<{ url: string; headers: Record<string, string> }>('select url, headers from private.vady_test_posts');

  it('does nothing without the settings, and the pass still runs', async () => {
    await clear();
    await wake();
    await finding('catalog.attempt_stuck');
    await db.root('delete from vault.secrets');
    const r = (await one<{ r: { skipped: boolean } }>('select private.vady_run_pass() as r')).r;
    expect(r.skipped).toBe(false);
    expect(await posts()).toHaveLength(0);
  });

  it('calls /vady/tick once per pass, with the worker secret, only when there is something to write', async () => {
    await clear();
    await wake();
    await db.root(
      `select vault.create_secret('https://x.supabase.co/functions/v1/catalog-sync', 'wishly_catalog_sync_url', '');
       select vault.create_secret('${'s'.repeat(40)}', 'wishly_catalog_sync_secret', '')`
    ).catch(async () => {
      await db.db.exec(`
        select vault.create_secret('https://x.supabase.co/functions/v1/catalog-sync', 'wishly_catalog_sync_url', '');
        select vault.create_secret('${'s'.repeat(40)}', 'wishly_catalog_sync_secret', '');`);
    });
    await db.root('delete from private.vady_test_posts');
    await one('select private.vady_run_pass()');
    expect(await posts()).toHaveLength(0);
    const id = await finding('catalog.attempt_stuck');
    await one('select private.vady_run_pass()');
    const sent = await posts();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe('https://x.supabase.co/functions/v1/vady/tick');
    expect(sent[0]!.headers['x-catalog-sync-secret']).toBe('s'.repeat(40));
    await db.root("update public.vady_findings set report_hash = evidence_hash where id = $1", [id]);
    await db.root('delete from private.vady_test_posts');
    await one('select private.vady_run_pass()');
    expect(await posts()).toHaveLength(0);
  });
});
