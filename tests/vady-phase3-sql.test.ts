import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * Vady, phase 3 (20261231929200 and 929300): the owner's chat, what is sent and when, the agent's
 * door and the admin screen's calls. Findings are written straight into the tables; the detector's
 * own rules are tests/vady-sql.test.ts.
 */
let db: TeamTestDb;
let counter = 0;

const ADMIN = '09292000-0000-4000-8000-000000000001';
const MEMBER = '09292000-0000-4000-8000-000000000002';
const CHAT = 424242;
const sha = (value: string) => createHash('sha256').update(value).digest('hex');

type Json = Record<string, unknown>;
const call = async <T = Json>(sql: string, params: unknown[] = []): Promise<T> =>
  (await db.root<{ r: T }>(`select ${sql} as r`, params))[0]!.r;
const asAdmin = async <T = Json>(sql: string, params: unknown[] = []): Promise<T> =>
  (await db.asUser<{ r: T }>(ADMIN, `select ${sql} as r`, params))[0]!.r;

async function finding(
  opts: { line?: string | null; status?: string; severity3?: boolean; subjects?: number } = {}
): Promise<string> {
  counter += 1;
  const klass = opts.severity3 === false ? 'vady.check_broken' : 'catalog.r2_reconciliation_stuck';
  const rows = await db.root<{ id: string }>(
    `insert into public.vady_findings (fingerprint, class, cause_key, status, first_seen_at, last_seen_at,
       open_subjects, peak_subjects, teams, evidence_hash, report_hash, owner_line)
     values ($1, $2, $3, $4, now() - interval '1 hour', now(), $5, $5, 1, 'h', 'h', $6) returning id`,
    [
      `p3-${counter}`,
      klass,
      `cause_${counter}`,
      opts.status ?? 'new',
      opts.subjects ?? 2,
      opts.line === undefined ? `Рядок ${counter}` : opts.line
    ]
  );
  return rows[0]!.id;
}
interface Claim {
  chat_id: number | null;
  test: boolean;
  budget: Json | null;
  findings: Array<Json & { finding_id: string; reason: string }>;
}
const claim = () => call<Claim>('private.vady_claim_delivery(10)');
const done = (
  kind: string,
  sent: boolean,
  id: string | null = null,
  message: number | null = null
) => db.root('select private.vady_delivery_done($1, $2, $3, $4)', [kind, sent, id, message]);
const connect = () => db.root('update private.vady_settings set tg_chat_id = $1 where id', [CHAT]);
const statusOf = async (id: string) =>
  (
    await db.root<{ status: string }>('select status from public.vady_findings where id = $1', [id])
  )[0]!.status;

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: ADMIN, email: 'admin@example.test' });
  await createUser(db, { id: MEMBER, email: 'member@example.test' });
  await db.root('insert into public.admin_users(user_id) values ($1)', [ADMIN]);
}, 300_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  await db.db.exec(`
    delete from private.vady_events where kind <> 'installed';
    delete from public.vady_findings;
    delete from private.vady_runs;
    -- Today's summaries are done already: they are tests/vady-digest-sql.test.ts's.
    delete from private.vady_digests;
    insert into private.vady_digests (kind, period, opened_at, done_at, outcome)
      select kind, case kind when 'daily' then local::date else date_trunc('week', local)::date end,
             now(), now(), 'sent'
      from unnest(array['daily', 'weekly']) as kind,
           (select now() at time zone 'Europe/Kyiv' as local) as clock;
    update private.vady_settings set tg_chat_id = null, connect_code_hash = null, connect_expires_at = null,
      test_requested_at = null, test_claimed_at = null, budget_claimed_at = null, agent_token_sha256 = null;`);
});

describe('connecting a chat', () => {
  const redeem = (code: string, chat = CHAT) =>
    call<boolean>('private.vady_connect_redeem($1, $2)', [sha(code), chat]);
  const chatId = async () =>
    (await db.root<{ tg_chat_id: unknown }>('select tg_chat_id from private.vady_settings'))[0]!
      .tg_chat_id;

  it('a code binds one chat, once, and only while it lives', async () => {
    await call('private.vady_connect_begin($1)', [sha('first')]);
    expect(await redeem('wrong')).toBe(false);
    expect(await redeem('first')).toBe(true);
    expect(Number(await chatId())).toBe(CHAT);
    expect(await redeem('first', 999)).toBe(false);
    expect(Number(await chatId())).toBe(CHAT);

    await call('private.vady_connect_begin($1)', [sha('late')]);
    await db.root(
      "update private.vady_settings set connect_expires_at = now() - interval '1 second'"
    );
    expect(await redeem('late', 999)).toBe(false);
    const stored = await db.root<{ connect_code_hash: string }>(
      'select connect_code_hash from private.vady_settings'
    );
    expect(stored[0]!.connect_code_hash).not.toBe('late');
  });
});

describe('what is sent', () => {
  it('nothing is taken without a bound chat', async () => {
    await finding();
    await db.root('update private.vady_settings set test_requested_at = now()');
    expect(await claim()).toEqual({ chat_id: null, test: false, budget: null, findings: [] });
    expect(await call('private.vady_delivery_due()')).toBe(false);
  });

  it('a finding is taken once, told once, and given back when the send failed', async () => {
    await connect();
    const id = await finding();
    const first = await claim();
    expect(first.findings.map(f => f.finding_id)).toEqual([id]);
    expect(first.findings[0]).toMatchObject({ reason: 'new', severity: 3, status: 'new' });
    // A second tick meanwhile finds nothing.
    expect((await claim()).findings).toEqual([]);
    await done('finding', false, id);
    expect((await claim()).findings).toHaveLength(1);
    await done('finding', true, id, 77);
    expect((await claim()).findings).toEqual([]);
    const row = await db.root<{ tg_message_id: unknown; notify_claimed_at: unknown }>(
      'select tg_message_id, notify_claimed_at from public.vady_findings where id = $1',
      [id]
    );
    expect(Number(row[0]!.tg_message_id)).toBe(77);
    expect(row[0]!.notify_claimed_at).toBeNull();
  });

  it('a claim that was never settled runs out', async () => {
    await connect();
    const id = await finding();
    await claim();
    await db.root(
      "update public.vady_findings set notify_claimed_at = now() - interval '6 minutes' where id = $1",
      [id]
    );
    expect((await claim()).findings).toHaveLength(1);
  });

  it('a finding waits for its line', async () => {
    await connect();
    await finding({ line: null });
    expect((await claim()).findings).toEqual([]);
    expect(await call('private.vady_delivery_due()')).toBe(false);
  });

  it('the quiet hours of the view are kept for all but the sharpest', async () => {
    await connect();
    await finding({ severity3: false });
    const view = await db.root<{ deliver_now: boolean }>(
      'select deliver_now from private.vady_pending_notifications'
    );
    expect((await claim()).findings).toHaveLength(view[0]!.deliver_now ? 1 : 0);
  });

  it('a queued test is taken once and is gone when sent', async () => {
    await connect();
    expect(await asAdmin('public.admin_vady_send_test()')).toEqual({ ok: true });
    expect(await call('private.vady_delivery_due()')).toBe(true);
    expect((await claim()).test).toBe(true);
    expect((await claim()).test).toBe(false);
    await done('test', true);
    expect((await claim()).test).toBe(false);
    expect(await call('private.vady_delivery_due()')).toBe(false);
  });

  it('the budget being gone is said once a month', async () => {
    await connect();
    await db.root("insert into private.vady_events (kind) values ('budget_exhausted')");
    const hour = await call<number>("extract(hour from now() at time zone 'Europe/Kyiv')::int");
    const day = hour >= 8 && hour <= 22;
    expect((await claim()).budget !== null).toBe(day);
    await done('budget', true);
    expect((await claim()).budget).toBeNull();
  });
});

describe('the buttons', () => {
  const press = (chat: number, id: string | null, to: string) =>
    call<Json>('private.vady_owner_action($1, $2, $3)', [chat, id, to]);

  it('only the bound chat moves a status, from any to any', async () => {
    const id = await finding();
    expect(await press(CHAT, id, 'approved')).toMatchObject({ code: 'VADY_CHAT_FOREIGN' });
    await connect();
    expect(await press(1, id, 'approved')).toMatchObject({ ok: false, code: 'VADY_CHAT_FOREIGN' });
    expect(await statusOf(id)).toBe('new');
    for (const to of ['approved', 'ignored', 'later', 'approved', 'later', 'ignored'])
      expect(await press(CHAT, id, to)).toMatchObject({ ok: true, status: to });
    const actor = await db.root<{ status_by: string }>(
      'select status_by from public.vady_findings where id = $1',
      [id]
    );
    expect(actor[0]!.status_by).toBe('owner:tg');
    expect(await press(CHAT, null, 'approved')).toMatchObject({ ok: true, status: 'approved' });
    await expect(press(CHAT, id, 'fixed')).rejects.toThrow(/INVALID_INPUT/u);
  });

  it('«Пізніше» pressed after the three days postpones again, and is told again', async () => {
    await connect();
    const id = await finding();
    await press(CHAT, id, 'later');
    await db.root(
      `update public.vady_findings set later_until = now() - interval '1 minute',
         notified_at = now() - interval '3 days' where id = $1`,
      [id]
    );
    expect((await claim()).findings[0]).toMatchObject({ reason: 'later_expired' });
    await done('finding', true, id);
    await press(CHAT, id, 'later');
    const row = await db.root<{ ahead: boolean }>(
      "select later_until > now() + interval '2 days' as ahead from public.vady_findings where id = $1",
      [id]
    );
    expect(row[0]!.ahead).toBe(true);
  });
});

describe('the agent door', () => {
  const TOKEN = sha('agent-token-for-tests');
  const agent = (
    token: string | null,
    action: string,
    id: string,
    actor = 'agent:t1',
    commit: string | null = null
  ) => call<Json>('private.vady_agent($1, $2, $3, $4, $5)', [token, action, id, actor, commit]);

  it('refuses everything while no hash is stored, and a wrong one after', async () => {
    const id = await finding();
    expect(await agent(TOKEN, 'check', id)).toMatchObject({ code: 'VADY_AGENT_UNAUTHORIZED' });
    expect(await agent(null, 'check', id)).toMatchObject({ code: 'VADY_AGENT_UNAUTHORIZED' });
    await db.root('update private.vady_settings set agent_token_sha256 = $1', [TOKEN]);
    expect(await agent(sha('other'), 'check', id)).toMatchObject({
      code: 'VADY_AGENT_UNAUTHORIZED'
    });
    expect(await agent(TOKEN, 'check', id)).toMatchObject({ ok: true, status: 'new' });
  });

  it('only takes an approved finding and closes the one in progress; the owner overrides', async () => {
    await db.root('update private.vady_settings set agent_token_sha256 = $1', [TOKEN]);
    const id = await finding();
    for (const from of ['new', 'later', 'ignored', 'fixed']) {
      await db.root('update public.vady_findings set status = $2, status_by = null where id = $1', [
        id,
        from
      ]);
      expect(await agent(TOKEN, 'take', id), from).toMatchObject({ code: 'VADY_STATUS_CHANGED' });
    }
    await asAdmin("public.admin_vady_set_status($1, 'approved')", [id]);
    expect(await agent(TOKEN, 'fixed', id, 'agent:t1', 'abc1234')).toMatchObject({
      code: 'VADY_STATUS_CHANGED'
    });
    expect(await agent(TOKEN, 'take', id)).toMatchObject({ ok: true, status: 'in_progress' });
    await asAdmin("public.admin_vady_set_status($1, 'ignored')", [id]);
    expect(await agent(TOKEN, 'fixed', id, 'agent:t1', 'abc1234')).toMatchObject({
      code: 'VADY_STATUS_CHANGED',
      status: 'ignored'
    });
    await asAdmin("public.admin_vady_set_status($1, 'approved')", [id]);
    await agent(TOKEN, 'take', id);
    expect(await agent(TOKEN, 'fixed', id)).toMatchObject({ code: 'VADY_SHA_REQUIRED' });
    expect(await agent(TOKEN, 'fixed', id, 'agent:t1', 'abc1234')).toMatchObject({
      ok: true,
      status: 'fixed'
    });
    await expect(agent(TOKEN, 'take', id, 'owner:tg')).rejects.toThrow(/INVALID_INPUT/u);
  });
});

describe('the admin screen', () => {
  const calls = [
    'public.admin_vady_findings()',
    "public.admin_vady_finding('00000000-0000-4000-8000-000000000001')",
    "public.admin_vady_set_status('00000000-0000-4000-8000-000000000001', 'new')",
    'public.admin_vady_state()',
    'public.admin_vady_send_test()'
  ];

  it('refuses everyone who is not an admin', async () => {
    for (const sql of calls) {
      await expect(db.asUser(MEMBER, `select ${sql}`), sql).rejects.toThrow(/Administrator/u);
      await expect(db.asUser(null, `select ${sql}`), sql).rejects.toThrow(/Administrator/u);
    }
  });

  it('the owner moves from any status to any other', async () => {
    const id = await finding();
    const all = ['new', 'approved', 'later', 'in_progress', 'fixed', 'ignored'];
    for (const from of all)
      for (const to of all) {
        await db.root('update public.vady_findings set status = $2 where id = $1', [id, from]);
        expect(
          await asAdmin('public.admin_vady_set_status($1, $2)', [id, to]),
          `${from}->${to}`
        ).toMatchObject({ ok: true, status: to });
      }
  });

  it('lists everything with the contract’s fields, and one finding with subjects and journal', async () => {
    const id = await finding({ line: 'Видно' });
    await finding({ status: 'ignored', severity3: false });
    await db.root(
      `insert into public.vady_finding_subjects (finding_id, subject_key, first_seen_at, last_seen_at)
       select $1, 'catalog:' || n, now(), now() from generate_series(1, 60) n`,
      [id]
    );
    await db.root(
      "insert into private.vady_events (finding_id, kind) select $1, 'opened' from generate_series(1, 40)",
      [id]
    );
    const list = await asAdmin<Json[]>('public.admin_vady_findings()');
    expect(list).toHaveLength(2);
    expect(Object.keys(list[0]!).sort()).toEqual(
      [
        'id',
        'class',
        'class_title',
        'area',
        'severity',
        'status',
        'status_by',
        'status_at',
        'owner_line',
        'open_subjects',
        'teams',
        'first_seen_at',
        'last_seen_at',
        'cleared_at',
        'reopened_count'
      ].sort()
    );
    expect(list[0]!.id).toBe(id);
    expect(await asAdmin<Json[]>("public.admin_vady_findings('ignored')")).toHaveLength(1);
    const one = await asAdmin<Json & { subjects: Json[]; events: Json[] }>(
      'public.admin_vady_finding($1)',
      [id]
    );
    expect(one).toMatchObject({ id, report_md: null, report_model: null });
    expect(one.subjects).toHaveLength(50);
    expect(Object.keys(one.subjects[0]!).sort()).toEqual(
      ['cleared_at', 'first_seen_at', 'space_name', 'subject_key', 'team_id'].sort()
    );
    expect(one.events).toHaveLength(30);
    expect(
      await asAdmin("public.admin_vady_finding('00000000-0000-4000-8000-000000000001')")
    ).toBeNull();
  });

  it('tells the state: chat, last pass, budget', async () => {
    expect(await asAdmin('public.admin_vady_state()')).toMatchObject({
      telegram_connected: false,
      last_run: null,
      budget: { cap_usd: 15, exhausted: false }
    });
    await connect();
    await db.root(
      `insert into private.vady_runs (at, duration_ms, checks_ok, checks_failed)
       values (now(), 5, 17, '[{"class":"a"}]')`
    );
    expect(await asAdmin('public.admin_vady_state()')).toMatchObject({
      telegram_connected: true,
      last_run: { checks_ok: 17, checks_failed: 1 }
    });
  });

  it('the test message needs a chat', async () => {
    expect(await asAdmin('public.admin_vady_send_test()')).toEqual({ ok: false });
  });
});

describe('who may call what', () => {
  it('service doors for the service key, admin calls for signed-in people, private for nobody', async () => {
    const rows = await db.root<{ f: string; r: string; ok: boolean }>(
      `select f, r, has_function_privilege(r, f, 'execute') as ok
       from unnest(array['anon','authenticated','service_role']) r,
            unnest(array[
              'public.service_vady_connect_begin(text)', 'public.service_vady_connect_redeem(text,bigint)',
              'public.service_vady_claim_delivery(integer)',
              'public.service_vady_delivery_done(text,boolean,uuid,bigint)',
              'public.service_vady_owner_action(bigint,uuid,text)',
              'public.service_vady_agent(text,text,uuid,text,text,text)',
              'public.admin_vady_findings(text)', 'public.admin_vady_finding(uuid)',
              'public.admin_vady_set_status(uuid,text)', 'public.admin_vady_state()',
              'public.admin_vady_send_test()',
              'private.vady_agent(text,text,uuid,text,text,text)', 'private.vady_claim_delivery(integer)',
              'private.vady_owner_action(bigint,uuid,text)', 'private.vady_set_status(uuid,text,text,text,text)',
              'private.vady_admin_row(uuid)', 'private.vady_heartbeat_pass()']) f`
    );
    for (const row of rows) {
      const expected = row.f.startsWith('public.service_')
        ? row.r === 'service_role'
        : row.f.startsWith('public.admin_') && row.r === 'authenticated';
      expect(row.ok, `${row.r} ${row.f}`).toBe(expected);
    }
  });
});

describe('waking the edge function', () => {
  beforeAll(async () => {
    await db.db.exec(`
      create table if not exists private.vady_test_posts(url text, at timestamptz default now());
      drop function if exists net.http_post(text, jsonb, jsonb, jsonb, integer);
      create or replace function net.http_post(url text, body jsonb default null, params jsonb default '{}',
        headers jsonb default '{}', timeout_milliseconds integer default 1000)
      returns bigint language sql as $$ insert into private.vady_test_posts(url) values ($1) returning 7::bigint $$;
      select vault.create_secret('https://x.test/functions/v1/catalog-sync', 'wishly_catalog_sync_url', '');
      select vault.create_secret(repeat('s', 40), 'wishly_catalog_sync_secret', '');`);
  });
  const posts = async () =>
    (await db.root<{ n: number }>('select count(*)::int as n from private.vady_test_posts'))[0]!.n;

  it('wakes for a message alone, not without a chat', async () => {
    await db.root('delete from private.vady_test_posts');
    await finding();
    await call('private.vady_invoke_tick()');
    expect(await posts()).toBe(0);
    await connect();
    await call('private.vady_invoke_tick()');
    expect(await posts()).toBe(1);
  });

  it('the heartbeat wakes it only when the detector is silent', async () => {
    await db.root('delete from private.vady_test_posts');
    await connect();
    await finding();
    await db.root(
      'insert into private.vady_runs (at, duration_ms, checks_ok) values (now(), 1, 1)'
    );
    await call('private.vady_heartbeat_pass()');
    expect(await posts()).toBe(0);
    await db.root("update private.vady_runs set at = now() - interval '1 hour'");
    await call('private.vady_heartbeat_pass()');
    expect(await posts()).toBe(1);
  });
});
