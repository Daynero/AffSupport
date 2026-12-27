import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { digestText, type Digest } from '../supabase/functions/vady/telegram.ts';
import { createTeamTestDb, type TeamTestDb } from './support/team-db';

/**
 * Vady, phase 4a (20261231929400): the daily and weekly summaries and the quiet closing. The
 * moment is passed in, so 08:00 in Kyiv is driven in winter and in summer alike. The texts are
 * made from what the database answers, as the edge function makes them.
 */
let db: TeamTestDb;
let counter = 0;
const CHAT = 424242;
const R2 = 'catalog.r2_reconciliation_stuck'; // severity 3
const BROKEN = 'vady.check_broken'; // severity 2

// 2026-12-14 is a Monday in winter (Kyiv is UTC+2), 2027-07-05 one in summer (UTC+3).
const MONDAY = '2026-12-14T06:00:00Z';
const TUESDAY = '2026-12-15T06:00:00Z';

type Json = Record<string, unknown>;
const call = async <T = Json>(sql: string, params: unknown[] = []): Promise<T> =>
  (await db.root<{ r: T }>(`select ${sql} as r`, params))[0]!.r;

const slots = async (at: string) =>
  (
    await db.root<{ slot: string }>(
      `select kind || ' ' || period::text as slot from private.vady_digest_slots($1) order by 1`,
      [at]
    )
  ).map(row => row.slot);
const claim = async (at: string) =>
  (
    await call<{ chat_id: number | null; digests: Digest[] }>('private.vady_claim_digests($1)', [
      at
    ])
  ).digests;
const done = (digest: Digest, sent: boolean) =>
  db.root('select private.vady_digest_done($1, $2, $3, 5)', [digest.kind, digest.period, sent]);
const connect = () => db.root('update private.vady_settings set tg_chat_id = $1 where id', [CHAT]);
const daily = async (at: string) => (await claim(at)).find(d => d.kind === 'daily') ?? null;
const weekly = async (at: string) => (await claim(at)).find(d => d.kind === 'weekly') ?? null;
const rows = () =>
  db.root<{ kind: string; period: string; outcome: string | null }>(
    'select kind, period::text, outcome from private.vady_digests order by kind, period'
  );

async function finding(
  opts: {
    klass?: string;
    status?: string;
    line?: string | null;
    subjects?: number;
    cleared?: string | null;
    fixed?: [at: string, sha: string | null];
    statusAt?: string;
  } = {}
): Promise<string> {
  counter += 1;
  const result = await db.root<{ id: string }>(
    `insert into public.vady_findings (fingerprint, class, cause_key, status, first_seen_at,
       last_seen_at, open_subjects, peak_subjects, teams, owner_line, cleared_at, fixed_at, fix_sha,
       status_at)
     values ($1, $2, $3, $4, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z', $5, $5, 1, $6, $7,
       $8, $9, $10) returning id`,
    [
      `d-${counter}`,
      opts.klass ?? R2,
      `cause_${counter}`,
      opts.status ?? 'new',
      opts.subjects ?? 1,
      opts.line === undefined ? `Рядок ${counter}` : opts.line,
      opts.cleared ?? null,
      opts.fixed?.[0] ?? null,
      opts.fixed?.[1] ?? null,
      opts.statusAt ?? null
    ]
  );
  return result[0]!.id;
}
const event = (id: string | null, kind: string, at: string, detail: Json = {}, cost = 0) =>
  db.root(
    `insert into private.vady_events (at, finding_id, kind, detail, cost_usd)
     values ($1, $2, $3, $4, $5)`,
    [at, id, kind, JSON.stringify(detail), cost]
  );
const subject = (id: string, key: string, cleared: string | null) =>
  db.root(
    `insert into public.vady_finding_subjects (finding_id, subject_key, first_seen_at,
       last_seen_at, cleared_at) values ($1, $2, now(), now(), $3)`,
    [id, key, cleared]
  );

beforeAll(async () => {
  db = await createTeamTestDb();
}, 300_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  await db.db.exec(`
    delete from private.vady_events where kind <> 'installed';
    delete from public.vady_findings;
    delete from private.vady_digests;
    update private.vady_classes set enabled = true;
    update private.vady_settings set tg_chat_id = null, digest_hour = 8;`);
});

describe('when a summary may go out', () => {
  it('at 08:00 Kyiv in winter and in summer, not a minute before', async () => {
    await connect();
    expect(await slots('2026-12-15T05:59:00Z')).toEqual([]);
    expect(await slots(TUESDAY)).toEqual(['daily 2026-12-15', 'weekly 2026-12-14']);
    expect(await slots('2027-07-06T04:59:00Z')).toEqual([]);
    expect(await slots('2027-07-06T05:00:00Z')).toEqual(['daily 2027-07-06', 'weekly 2027-07-05']);
  });

  it('never in the quiet hours, so a missed morning is not sent at night', async () => {
    await connect();
    expect(await slots('2026-12-15T20:59:00Z')).toHaveLength(2); // 22:59
    expect(await slots('2026-12-15T21:00:00Z')).toEqual([]); // 23:00
    expect(await slots('2026-12-16T01:00:00Z')).toEqual([]); // 03:00
  });

  it('is owed to nobody without a chat, nor for a morning before the chat was connected', async () => {
    expect(await slots(TUESDAY)).toEqual([]);
    expect(await claim(TUESDAY)).toEqual([]);
    expect(await rows()).toEqual([]);
    await connect();
    await event(null, 'telegram_connected', '2026-12-15T07:00:00Z');
    expect(await slots('2026-12-15T08:00:00Z')).toEqual([]);
    expect(await slots('2026-12-16T06:00:00Z')).toEqual(['daily 2026-12-16']);
  });
});

describe('exactly once', () => {
  it('is claimed by one tick, given back when the send failed, and gone when sent', async () => {
    await connect();
    await finding();
    const first = await claim(TUESDAY);
    expect(first.map(d => `${d.kind} ${d.period}`)).toEqual([
      'weekly 2026-12-14',
      'daily 2026-12-15'
    ]);
    // A tick beside it finds nothing.
    expect(await claim('2026-12-15T06:01:00Z')).toEqual([]);
    for (const item of first) await done(item, false);
    expect(await call('private.vady_digest_due($1)', ['2026-12-15T06:02:00Z'])).toBe(true);
    const again = await claim('2026-12-15T06:02:00Z');
    expect(again).toHaveLength(2);
    for (const item of again) await done(item, true);
    // Whatever restarts in between: the state is the table's.
    for (const later of ['2026-12-15T06:10:00Z', '2026-12-15T18:00:00Z'])
      expect(await claim(later)).toEqual([]);
    expect(await call('private.vady_digest_due($1)', ['2026-12-15T09:00:00Z'])).toBe(false);
    expect((await claim('2026-12-16T06:00:00Z')).map(d => d.kind)).toEqual(['daily']);
    expect(
      await call("(select count(*)::int from private.vady_events where kind = 'digest_sent')")
    ).toBe(2);
  });

  it('a claim that was never settled runs out', async () => {
    await connect();
    await finding();
    await claim(TUESDAY);
    expect(await claim('2026-12-15T06:04:00Z')).toEqual([]);
    expect(await claim('2026-12-15T06:05:00Z')).toHaveLength(2);
  });

  it('an unsent day is not sent on the next one; an unsent week is, until it ends', async () => {
    await connect();
    await finding();
    for (const item of await claim(MONDAY)) await done(item, false);
    const next = await claim(TUESDAY);
    expect(next.map(d => `${d.kind} ${d.period}`)).toEqual([
      'weekly 2026-12-14',
      'daily 2026-12-15'
    ]);
  });

  it('a morning with nothing to say stays silent for the whole day', async () => {
    await connect();
    const answered = await claim(TUESDAY);
    expect(answered.map(d => d.kind)).toEqual(['weekly']);
    expect((await rows()).find(r => r.kind === 'daily')).toMatchObject({ outcome: 'empty' });
    await finding();
    expect(await daily('2026-12-15T12:00:00Z')).toBeNull();
    expect(await daily('2026-12-16T06:00:00Z')).not.toBeNull();
  });
});

describe('the morning summary', () => {
  it('counts the night, the open ones, the five sharpest and what mended itself', async () => {
    await connect();
    const night = await finding({ subjects: 9, line: 'Каталоги R2 стоять' });
    await event(night, 'opened', '2026-12-14T22:00:00Z'); // 00:00 Kyiv
    const evening = await finding({ klass: BROKEN, line: 'Перевірка не працює' });
    await event(evening, 'opened', '2026-12-14T20:00:00Z'); // 22:00: not the night
    await finding({ status: 'approved', subjects: 3, line: 'Друга' });
    await finding({ status: 'later', subjects: 50, line: 'Відкладена' });
    await finding({ status: 'in_progress', klass: BROKEN, subjects: 4, line: 'У роботі' });
    await finding({ klass: BROKEN, subjects: 2, line: null });
    await finding({ status: 'ignored', line: 'Ігнорована' });
    await finding({ status: 'fixed', line: 'Виправлена' });

    const healing = await finding({ klass: BROKEN, cleared: '2026-12-15T01:00:00Z' });
    await event(healing, 'cleared', '2026-12-15T01:00:00Z');
    // Mended: acted on and gone. Not: the healer did nothing, or it is still there.
    for (const [key, acted, cleared] of [
      ['catalog:a', true, '2026-12-15T01:00:00Z'],
      ['catalog:b', true, '2026-12-15T01:00:00Z'],
      ['catalog:c', false, '2026-12-15T01:00:00Z'],
      ['catalog:d', true, null]
    ] as const) {
      await subject(healing, key, cleared);
      await event(healing, 'heal', '2026-12-15T00:30:00Z', { subject_key: key, acted });
    }

    const digest = (await daily(TUESDAY))!;
    expect(digest.data).toMatchObject({ new: 1, open: 6, healed: 2, gone: 1 });
    expect(digestText(digest)).toBe(
      [
        '🗓 Вади · ранок 15.12',
        'Нових за ніч: 1. Відкритих: 6.',
        '',
        'Найгостріші:',
        '🔴 Каталоги R2 стоять',
        '🔴 Друга · ✅ Фіксимо',
        '🟠 У роботі · 🛠 У роботі',
        '🟠 Перевірка Вад не працює',
        '🟠 Перевірка не працює',
        'Ще 1.',
        '',
        'Вилікувались самі: 2',
        '• Перевірка Вад не працює — 2',
        '',
        'Зникли за добу: 1'
      ].join('\n')
    );
  });

  it('is sent for a change alone, and leaves out a switched-off class', async () => {
    await connect();
    const gone = await finding({ cleared: '2026-12-14T12:00:00Z' });
    await event(gone, 'cleared', '2026-12-14T12:00:00Z');
    await db.root('update private.vady_classes set enabled = false where class = $1', [BROKEN]);
    await finding({ klass: BROKEN });
    const digest = (await daily(TUESDAY))!;
    expect(digestText(digest)).toBe(
      '🗓 Вади · ранок 15.12\nНових за ніч: 0. Відкритих: 0.\n\nЗникли за добу: 1'
    );
  });
});

describe('the weekly summary', () => {
  it('says in one line that the week was quiet', async () => {
    await connect();
    const digest = (await weekly(MONDAY))!;
    expect(digestText(digest)).toBe('🟢 За тиждень збоїв не було.');
  });

  it('counts the week: new, fixed with the commit, ignored, gone by itself and Claude', async () => {
    await connect();
    const inside = '2026-12-10T10:00:00Z';
    const before = '2026-12-07T05:00:00Z'; // before last Monday 08:00
    const fixed = await finding({
      status: 'fixed',
      line: 'Стрічка',
      fixed: [inside, 'abcdef1234567']
    });
    await event(fixed, 'opened', inside);
    await finding({ status: 'fixed', line: 'Кнопка', fixed: ['2026-12-11T10:00:00Z', null] });
    await finding({ status: 'fixed', fixed: [before, 'abc1234'] });
    await finding({ status: 'ignored', statusAt: inside });
    await finding({ status: 'ignored', statusAt: before });
    const quiet = await finding({ cleared: inside });
    await event(quiet, 'quiet_closed', '2026-12-11T10:00:00Z');
    const old = await finding({ cleared: before });
    await event(old, 'opened', before);
    await event(old, 'quiet_closed', before);
    await finding({ status: 'approved' });
    await event(fixed, 'report_attempt', inside, { outcome: 'completed' }, 0.42);
    await event(fixed, 'report_attempt', before, { outcome: 'completed' }, 9);

    const digest = (await weekly(MONDAY))!;
    expect(digest.data).toMatchObject({ new: 1, fixed: 2, ignored: 1, gone: 1, open: 1 });
    // The month's spend is the real clock's month, so only its shape is held here.
    expect(digestText(digest)).toContain(
      [
        '📊 Вади за тиждень · 07.12–13.12',
        'З’явилось: 1',
        'Виправлено: 2',
        '• Стрічка — abcdef1',
        '• Кнопка — без SHA',
        'Проігноровано: 1',
        'Зникло саме: 1',
        'Відкритих зараз: 1',
        'Claude: $0.42 за тиждень, '
      ].join('\n')
    );
    expect(digestText(digest)).toMatch(/з \$15\.00 за місяць$/u);
  });

  it('keeps the week across a clock change', async () => {
    await connect();
    // Clocks go forward on Sunday 2027-03-28; Monday 08:00 is 05:00Z, the week before was 06:00Z.
    const late = await finding();
    await event(late, 'opened', '2027-03-22T06:00:00Z');
    const early = await finding();
    await event(early, 'opened', '2027-03-22T05:59:00Z');
    expect(await slots('2027-03-29T04:59:00Z')).toEqual([]);
    expect((await weekly('2027-03-29T05:00:00Z'))!.data).toMatchObject({ new: 1 });
  });
});

describe('quiet closing', () => {
  const NOW = '2026-12-15T12:00:00Z';
  const close = (at: string) => call<number>('private.vady_close_quiet($1)', [at]);

  it('writes down once what stayed new and gone for a day, and keeps its status', async () => {
    const gone = await finding({ cleared: '2026-12-14T11:00:00Z' });
    await finding({ cleared: '2026-12-14T13:00:00Z' }); // 23 hours
    await finding({ cleared: '2026-12-13T00:00:00Z', status: 'approved' });
    await finding();
    expect(await close(NOW)).toBe(1);
    expect(await close('2026-12-15T12:05:00Z')).toBe(0);
    expect(
      await db.root(
        "select finding_id, (select status from public.vady_findings where id = finding_id) as status from private.vady_events where kind = 'quiet_closed'"
      )
    ).toEqual([{ finding_id: gone, status: 'new' }]);
    // Back and gone again: a new episode.
    await db.root(
      "update public.vady_findings set cleared_at = '2026-12-16T00:00:00Z' where id = $1",
      [gone]
    );
    await close('2026-12-17T01:00:00Z');
    expect(
      await call(
        '(select count(*)::int from private.vady_events where kind = $1 and finding_id = $2)',
        ['quiet_closed', gone]
      )
    ).toBe(2);
    expect(
      await call(
        "(select count(*)::int from public.analytics_vady_events where kind = 'quiet_closed')"
      )
    ).toBeGreaterThan(0);
  });
});

describe('waking with no finding at all', () => {
  beforeAll(async () => {
    await db.db.exec(`
      -- Not among the product's tables: whoever counts those (task_cleanup_coverage_verified) would meet it.
      create schema vady_test;
      create table vady_test.posts(url text);
      drop function if exists net.http_post(text, jsonb, jsonb, jsonb, integer);
      create or replace function net.http_post(url text, body jsonb default null, params jsonb default '{}',
        headers jsonb default '{}', timeout_milliseconds integer default 1000)
      returns bigint language sql as $$ insert into vady_test.posts(url) values ($1) returning 7::bigint $$;
      select vault.create_secret('https://x.test/functions/v1/catalog-sync', 'wishly_catalog_sync_url', '');
      select vault.create_secret(repeat('s', 40), 'wishly_catalog_sync_secret', '');`);
  });
  const posts = () => call<number>('(select count(*)::int from vady_test.posts)');

  it('the pass wakes the function for a summary until it is sent', async () => {
    await db.root('delete from vady_test.posts');
    await call('private.vady_invoke_tick()');
    expect(await posts()).toBe(0);
    await connect();
    // This very hour is the summary's hour, so the real clock is inside the slot.
    await db.root(
      "update private.vady_settings set digest_hour = extract(hour from now() at time zone 'Europe/Kyiv')"
    );
    await call('private.vady_invoke_tick()');
    expect(await posts()).toBe(1);
    const claimed = (await call<{ digests: Digest[] }>('public.service_vady_claim_digests()'))
      .digests;
    expect(claimed.map(d => d.kind)).toEqual(['weekly']);
    await db.root('select public.service_vady_digest_done($1, $2, true, 1)', [
      'weekly',
      claimed[0]!.period
    ]);
    await call('private.vady_invoke_tick()');
    expect(await posts()).toBe(1);
  });

  it('closes quietly on the way, chat or not', async () => {
    await finding({ cleared: '2020-01-01T00:00:00Z' });
    await call('private.vady_invoke_tick()');
    expect(
      await call("(select count(*)::int from private.vady_events where kind = 'quiet_closed')")
    ).toBe(1);
  });
});

describe('what the migration leaves', () => {
  it('opens the two service doors to the service key alone and nothing else', async () => {
    const granted = await db.root<{ f: string; r: string; ok: boolean }>(
      `select f, r, has_function_privilege(r, f, 'execute') as ok
       from unnest(array['anon','authenticated','service_role']) r,
            unnest(array[
              'public.service_vady_claim_digests()',
              'public.service_vady_digest_done(text,date,boolean,bigint)',
              'private.vady_claim_digests(timestamptz)', 'private.vady_digest_done(text,date,boolean,bigint)',
              'private.vady_digest_data(text,date)', 'private.vady_digest_slots(timestamptz)',
              'private.vady_digest_settle(timestamptz)', 'private.vady_digest_due(timestamptz)',
              'private.vady_close_quiet(timestamptz)']) f`
    );
    for (const row of granted)
      expect(row.ok, `${row.r} ${row.f}`).toBe(
        row.f.startsWith('public.service_') && row.r === 'service_role'
      );
    expect(
      await call(
        "has_table_privilege('service_role', 'private.vady_digests', 'select') or has_table_privilege('authenticated', 'private.vady_digests', 'select')"
      )
    ).toBe(false);
    expect(await call('private.task_cleanup_coverage_verified()')).toBe(true);
  });
});
