import { createHash, createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TeamFunctionError } from '../supabase/functions/_shared/errors.ts';
import {
  handleVadyRequest,
  runTick,
  type VadyDeps,
  type VadyRpc
} from '../supabase/functions/vady/handler.ts';
import {
  deliver,
  type Card,
  type CardAnswer,
  type DeliveryClaim,
  type OwnerDeps,
  type OwnerRpc
} from '../supabase/functions/vady/owner.ts';
import {
  splitMessage,
  TELEGRAM_LIMIT,
  type ReportData
} from '../supabase/functions/vady/report.ts';
import {
  createFakeTelegram,
  createTelegramTransport,
  findingText,
  keyboard,
  webhookSecret,
  type Digest,
  type VadyMessage
} from '../supabase/functions/vady/telegram.ts';

/**
 * Vady, phase 3: the edge function's routes on a stand-in Telegram and a recording database. What
 * must hold: the webhook and the agent door open only to their own secret, a foreign chat gets no
 * answer, the bot token is never in a log or an error, and a message that was not sent is given
 * back. One-time codes, claims and transitions are the database's: tests/vady-phase3-sql.test.ts.
 */
const BOT_TOKEN = '12345:made-up-bot-token-for-tests-only';
const WORKER = 'w'.repeat(40);
const CHAT = 424242;
const ID = '11111111-1111-4111-8111-111111111111';
const SITE = 'https://soty.example';
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const SECRET = createHmac('sha256', BOT_TOKEN).update('vady-webhook').digest('hex');

const message = (over: Partial<VadyMessage> = {}): VadyMessage => ({
  finding_id: ID,
  severity: 3,
  owner_line: 'Каталоги R2: 9 каталогів не оновлюються з 09:12.',
  status: 'new',
  status_at: null,
  reopened_count: 0,
  fix_sha: null,
  reason: 'new',
  ...over
});

interface Recorded {
  calls: Array<[string, unknown]>;
  owner: OwnerDeps;
  fake: ReturnType<typeof createFakeTelegram>;
}

function harness(
  options: {
    claim?: Partial<DeliveryClaim>;
    digests?: Digest[];
    admin?: boolean | 'anonymous';
    foreign?: boolean;
    telegram?: OwnerDeps['telegram'];
    report?: Partial<ReportData>;
    /** What the agent door answers. */
    agent?: Record<string, unknown>;
    card?: Partial<Card> | null;
    stale?: Card[];
  } = {}
): Recorded {
  const calls: Recorded['calls'] = [];
  const fake = createFakeTelegram();
  const record = <T>(name: string, input: unknown, answer: T): Promise<T> => {
    calls.push([name, input]);
    return Promise.resolve(answer);
  };
  const rpc: OwnerRpc = {
    connectBegin: hash => record('connectBegin', hash, '2026-12-11T10:15:00Z'),
    connectRedeem: (hash, chat) => record('connectRedeem', { hash, chat }, hash === sha(CODE)),
    claimDelivery: limit =>
      record('claimDelivery', limit, {
        chat_id: CHAT,
        test: false,
        budget: null,
        findings: [],
        ...options.claim
      } as DeliveryClaim),
    deliveryDone: input => record('deliveryDone', input, undefined),
    claimDigests: () =>
      record('claimDigests', null, { chat_id: CHAT, digests: options.digests ?? [] }),
    digestDone: input => record('digestDone', input, undefined),
    ownerAction: (chat, finding, to) =>
      record(
        'ownerAction',
        { chat, finding, to },
        options.foreign || chat !== CHAT
          ? ({ ok: false, code: 'VADY_CHAT_FOREIGN' } as const)
          : ({
              ...message({ status: to, status_at: '2026-12-11T12:03:00Z' }),
              ok: true,
              reason: null
            } as const)
      ),
    report: (chat, finding) =>
      record(
        'report',
        { chat, finding },
        options.foreign || chat !== CHAT
          ? ({ ok: false, code: 'VADY_CHAT_FOREIGN' } as const)
          : finding === MISSING
            ? ({ ok: false, code: 'VADY_FINDING_NOT_FOUND' } as const)
            : ({ ...reportData(options.report), ok: true } as const)
      ),
    card: finding =>
      record(
        'card',
        finding,
        options.card === null
          ? ({ ok: false, code: 'VADY_NO_CARD' } as CardAnswer)
          : ({
              ...message({ status: 'in_progress', status_at: '2026-12-11T12:03:00Z' }),
              ok: true,
              chat_id: CHAT,
              message_id: 77,
              card_status: 'approved',
              ...options.card
            } as CardAnswer)
      ),
    cardsStale: limit => record('cardsStale', limit, { chat_id: CHAT, cards: options.stale ?? [] }),
    cardDone: (finding, status) => record('cardDone', { finding, status }, undefined),
    agent: input =>
      record(
        'agent',
        input,
        input.tokenHash === sha(AGENT)
          ? { ok: true, status: 'in_progress', ...options.agent }
          : { ok: false, code: 'VADY_AGENT_UNAUTHORIZED' }
      )
  };
  const owner: OwnerDeps = {
    rpc,
    telegram:
      options.telegram === undefined
        ? { transport: fake, webhookSecret: SECRET }
        : options.telegram,
    isAdmin: () =>
      options.admin === 'anonymous'
        ? Promise.reject(new TeamFunctionError('AUTH_REQUIRED'))
        : Promise.resolve(options.admin ?? true),
    siteUrl: SITE,
    functionsUrl: 'https://ref.supabase.co/functions/v1'
  };
  return { calls, owner, fake };
}

const MISSING = '22222222-2222-4222-8222-222222222222';
const reportData = (over: Partial<ReportData> = {}): ReportData => ({
  finding_id: ID,
  class: 'catalog.r2_reconciliation_stuck',
  title: 'R2-каталоги не оновлюються',
  status: 'approved',
  status_at: '2026-12-11T12:03:00Z',
  owner_line: 'Каталоги R2: 9 каталогів у 2 просторах не оновлюються з 09:12.',
  open_subjects: 9,
  teams: 2,
  peak_subjects: 9,
  first_seen_at: '2026-12-10T07:12:00Z',
  last_seen_at: '2026-12-10T08:55:00Z',
  cleared_at: null,
  reopened_count: 0,
  fix_sha: null,
  report_model: 'claude-haiku-5-5',
  report_at: '2026-12-10T07:20:00Z',
  report_json: {
    summary: 'Раунди застрягли.',
    hypothesis: 'finalizeImageUses ловить lock timeout.',
    confidence: 'high',
    next_steps: ['Перевірити блокування', 'Лише на слово власника: розв’язати вручну']
  },
  catalogs: 9,
  spaces: [
    { name: 'Alpha', count: 5 },
    { name: 'Beta', count: 4 }
  ],
  spaces_total: 2,
  ...over
});

const CODE = 'c'.repeat(32);
const AGENT = 'a'.repeat(64);

const tickRpc: VadyRpc = {
  tickBegin: () => Promise.resolve({ busy: false, finding_ids: [] }),
  tickEnd: () => Promise.resolve(),
  packet: () => Promise.resolve(null),
  recordAttempt: () => Promise.resolve(),
  saveReport: () => Promise.resolve(true)
};
const depsOf = (owner: OwnerDeps, log?: VadyDeps['log']): VadyDeps => ({
  secret: WORKER,
  client: null,
  provider: 'none',
  rpc: tickRpc,
  dossier: () => null,
  now: () => Date.now(),
  owner,
  log
});

const request = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://ref.supabase.co/functions/v1/vady${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  });
const telegram = (r: Recorded, update: unknown, secret: string | null = SECRET) =>
  handleVadyRequest(
    request('/telegram', update, secret ? { 'x-telegram-bot-api-secret-token': secret } : {}),
    depsOf(r.owner)
  );
const start = (text: string, type = 'private') => ({
  message: { text, chat: { id: CHAT, type } }
});
const press = (data: string, chat = CHAT, from = chat) => ({
  callback_query: {
    id: 'cb1',
    data,
    from: { id: from },
    message: { message_id: 7, chat: { id: chat, type: 'private' } }
  }
});

afterEach(() => vi.restoreAllMocks());

describe('the webhook', () => {
  it('opens to the webhook secret alone', async () => {
    const r = harness();
    for (const secret of [null, 'x'.repeat(64), SECRET.slice(1)])
      expect((await telegram(r, press(`v:a:${ID}`), secret)).status).toBe(401);
    const unwired = harness({ telegram: null });
    expect((await telegram(unwired, press(`v:a:${ID}`))).status).toBe(401);
    expect([...r.calls, ...unwired.calls]).toEqual([]);
  });

  it('derives the secret from the bot token', async () => {
    expect(await webhookSecret(BOT_TOKEN)).toBe(SECRET);
  });

  it('/start binds with the code’s sha256 and says «Підключено»; anything else is silent', async () => {
    const r = harness();
    await telegram(r, start(`/start ${'z'.repeat(32)}`));
    await telegram(r, start('/start'));
    await telegram(r, start('привіт'));
    await telegram(r, start(`/start ${CODE}`, 'group'));
    expect(r.fake.calls).toEqual([]);
    expect((await telegram(r, start(`/start ${CODE}`))).status).toBe(200);
    expect(r.calls.at(-1)).toEqual(['connectRedeem', { hash: sha(CODE), chat: CHAT }]);
    expect(r.fake.calls).toEqual([
      { method: 'sendMessage', input: { chatId: CHAT, text: 'Підключено' } }
    ]);
  });

  it('a button changes the status, shows it and keeps the buttons', async () => {
    const r = harness();
    expect((await telegram(r, press(`v:a:${ID}`))).status).toBe(200);
    expect(r.calls).toEqual([
      ['report', { chat: CHAT, finding: ID }],
      ['ownerAction', { chat: CHAT, finding: ID, to: 'approved' }],
      ['cardDone', { finding: ID, status: 'approved' }]
    ]);
    expect(r.fake.calls.map(c => c.method)).toEqual(['answerCallback', 'editMessage']);
    const edit = r.fake.calls[1]!.input;
    expect(edit.messageId).toBe(7);
    expect(edit.text).toBe(
      '🔴 Каталоги R2: 9 каталогів не оновлюються з 09:12.\n✅ Фіксимо · 14:03'
    );
    expect(edit.buttons).toEqual(keyboard(ID, SITE));
    await telegram(r, press(`v:l:${ID}`));
    await telegram(r, press(`v:i:${ID}`));
    expect(
      r.calls.filter(c => c[0] === 'ownerAction').map(c => (c[1] as { to: string }).to)
    ).toEqual(['approved', 'later', 'ignored']);
  });

  it.each([
    ['fixed', '2026-12-10T09:05:00Z', 'Вже виправлено'],
    ['in_progress', null, 'Вже в роботі'],
    ['in_progress', '2026-12-10T09:05:00Z', 'Вже в роботі']
  ])(
    '«Фіксити» on a finding that is %s (cleared %s) says «%s» and moves nothing',
    async (status, cleared_at, text) => {
      const r = harness({ report: { status, cleared_at } });
      expect((await telegram(r, press(`v:a:${ID}`))).status).toBe(200);
      expect(r.calls).toEqual([['report', { chat: CHAT, finding: ID }]]);
      expect(r.fake.calls).toEqual([
        { method: 'answerCallback', input: { callbackId: 'cb1', text } }
      ]);
      // The other two buttons are the owner's word as before.
      await telegram(r, press(`v:i:${ID}`));
      expect(r.calls.at(-2)).toEqual(['ownerAction', { chat: CHAT, finding: ID, to: 'ignored' }]);
    }
  );

  it.each([
    ['new', 1],
    ['fixed', 0]
  ])(
    '«Фіксити» on a finding that is seen again (%s) takes it as before',
    async (status, reopened_count) => {
      const r = harness({
        report: { status, cleared_at: null, reopened_count, fix_sha: 'abcdef1' }
      });
      await telegram(r, press(`v:a:${ID}`));
      expect(r.calls[1]).toEqual(['ownerAction', { chat: CHAT, finding: ID, to: 'approved' }]);
      expect(r.fake.calls[0]!.input.text).toBe('✅ Фіксимо');
    }
  );

  it('a foreign chat gets no answer at all', async () => {
    const r = harness();
    expect((await telegram(r, press(`v:a:${ID}`, 999))).status).toBe(200);
    await telegram(r, press(`v:a:${ID}`, CHAT, 999));
    await telegram(r, press('v:x:oops'));
    await telegram(r, press('v:a:not-a-uuid'));
    await telegram(r, 'not json');
    expect(r.fake.calls).toEqual([]);
  });

  it('the test message’s button changes nothing but shows', async () => {
    const r = harness();
    await telegram(r, press('v:i:test'));
    expect(r.calls).toEqual([['ownerAction', { chat: CHAT, finding: null, to: 'ignored' }]]);
    expect(r.fake.calls[1]!.input.text).toContain('🚫 Ігнор');
  });
});

describe('the message', () => {
  it('carries the severity, why it is told and where the finding stands', () => {
    expect(findingText(message({ severity: 2, reason: 'growth' }))).toMatch(/^🟠 Росте: /u);
    expect(findingText(message({ reopened_count: 1, fix_sha: 'abcdef1234567' }))).toContain(
      'Знову після abcdef1: '
    );
    expect(
      findingText(
        message({ status: 'later', status_at: '2026-12-08T07:00:00Z', reason: 'later_expired' })
      )
    ).toContain('\n⏸ Пізніше · 09:00');
  });

  it('keeps callback_data within 64 bytes and links the report', () => {
    const rows = keyboard(ID, `${SITE}/`);
    for (const button of rows[0]!)
      expect(Buffer.byteLength((button as { callback_data: string }).callback_data)).toBeLessThan(
        65
      );
    // The report is sent into the chat; only the test message still links to the admin.
    expect(rows[1]).toEqual([{ text: 'Звіт', callback_data: `v:r:${ID}` }]);
    expect(rows[0]!.map(b => b.text)).toEqual(['Фіксити', 'Пізніше', 'Ігнор']);
    expect(keyboard('test', SITE)[1]).toEqual([{ text: 'Звіт ↗', url: `${SITE}/admin?vady` }]);
  });
});

describe('sending', () => {
  it('sends the test, each finding and the budget note once, and marks them', async () => {
    const r = harness({
      claim: {
        test: true,
        findings: [message() as DeliveryClaim['findings'][number]],
        budget: { cap_usd: '15.00', spent_usd: '15.1' }
      }
    });
    const summary = await runTick(depsOf(r.owner));
    expect(summary).toMatchObject({ sent: 3, sendFailed: 0 });
    expect(r.fake.calls).toHaveLength(3);
    expect(r.calls.filter(c => c[0] === 'deliveryDone').map(c => c[1])).toEqual([
      { kind: 'test', sent: true, finding: undefined, messageId: 1 },
      { kind: 'finding', sent: true, finding: ID, messageId: 2 },
      { kind: 'budget', sent: true, finding: undefined, messageId: 3 }
    ]);
  });

  it('a busy tick still sends', async () => {
    const r = harness({ claim: { test: true } });
    const deps = depsOf(r.owner);
    deps.rpc = { ...tickRpc, tickBegin: () => Promise.resolve({ busy: true }) };
    expect(await runTick(deps)).toMatchObject({ busy: true, sent: 1 });
  });

  it('without a token nothing is claimed; without a chat nothing is sent', async () => {
    const none = harness({ telegram: null });
    await runTick(depsOf(none.owner));
    expect(none.calls).toEqual([]);
    const unbound = harness({ claim: { chat_id: null, test: true } });
    await runTick(depsOf(unbound.owner));
    expect(unbound.fake.calls).toEqual([]);
  });

  it('gives a failed send back and never lets the token into a log', async () => {
    const logged: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args) => void logged.push(args.join(' ')));
    const fetcher = vi.fn((url: string | URL | Request) =>
      Promise.reject(new TypeError(`error sending request for url (${String(url)})`))
    );
    const transport = createTelegramTransport(BOT_TOKEN, fetcher as typeof fetch);
    const r = harness({
      telegram: { transport, webhookSecret: SECRET },
      claim: { findings: [message() as DeliveryClaim['findings'][number]] }
    });
    const deps = depsOf(
      r.owner,
      (text, detail) => void logged.push(`${text} ${JSON.stringify(detail)}`)
    );
    expect(await runTick(deps)).toMatchObject({ sent: 0, sendFailed: 1 });
    expect(r.calls.filter(c => c[0] === 'deliveryDone').at(-1)).toEqual([
      'deliveryDone',
      { kind: 'finding', sent: false, finding: ID }
    ]);

    // The same transport behind the webhook and the connect route.
    await handleVadyRequest(
      request('/telegram', press(`v:a:${ID}`), { 'x-telegram-bot-api-secret-token': SECRET }),
      deps
    );
    const connect = await handleVadyRequest(
      request('/connect', {}, { origin: 'http://localhost:5173' }),
      deps
    );
    expect(connect.status).toBe(503);
    expect(fetcher).toHaveBeenCalled();
    expect(logged.length).toBeGreaterThan(1);
    expect([...logged, await connect.text()].join('\n')).not.toContain(BOT_TOKEN);
    await expect(transport.sendMessage({ chatId: 1, text: 'x' })).rejects.toThrow(
      /^VADY_TELEGRAM_sendMessage 0$/u
    );
  });

  it('an error answer from Telegram says only the method and the status', async () => {
    const transport = createTelegramTransport(BOT_TOKEN, () =>
      Promise.resolve(
        new Response(JSON.stringify({ ok: false, description: BOT_TOKEN }), { status: 403 })
      )
    );
    await expect(transport.answerCallback({ callbackId: 'x', text: 'y' })).rejects.toThrow(
      /^VADY_TELEGRAM_answerCallbackQuery 403$/u
    );
  });

  it('does not repeat a send whose mark failed within the tick', async () => {
    const r = harness({ claim: { findings: [message() as DeliveryClaim['findings'][number]] } });
    r.owner.rpc.deliveryDone = () => Promise.reject(new Error('VADY_RPC_x'));
    expect(await deliver(r.owner)).toEqual({ sent: 1, sendFailed: 0 });
    expect(r.fake.calls).toHaveLength(1);
  });
});

describe('the summaries', () => {
  const quietWeek: Digest = {
    kind: 'weekly',
    period: '2026-12-14',
    data: {
      new: 0,
      fixed: 0,
      fixed_list: [],
      ignored: 0,
      gone: 0,
      open: 0,
      week_usd: 0,
      month_usd: 0,
      cap_usd: 15
    }
  };
  const marks = (r: Recorded) => r.calls.filter(c => c[0] === 'digestDone').map(c => c[1]);

  it('sends each with the way to the admin and marks it', async () => {
    const r = harness({ digests: [quietWeek] });
    expect(await deliver(r.owner)).toEqual({ sent: 1, sendFailed: 0 });
    expect(r.fake.calls).toEqual([
      {
        method: 'sendMessage',
        input: {
          chatId: CHAT,
          text: '🟢 За тиждень збоїв не було.',
          buttons: [[{ text: 'Усі вади ↗', url: `${SITE}/admin?vady` }]]
        }
      }
    ]);
    expect(marks(r)).toEqual([{ kind: 'weekly', period: '2026-12-14', sent: true, messageId: 1 }]);
  });

  it('gives a failed one back for the next tick', async () => {
    const transport = createTelegramTransport(BOT_TOKEN, () => Promise.reject(new TypeError('x')));
    const r = harness({ digests: [quietWeek], telegram: { transport, webhookSecret: SECRET } });
    expect(await deliver(r.owner)).toEqual({ sent: 0, sendFailed: 1 });
    expect(marks(r)).toEqual([{ kind: 'weekly', period: '2026-12-14', sent: false }]);
  });

  it('writes a sent one down again when the database did not answer', async () => {
    const r = harness({ digests: [quietWeek] });
    let calls = 0;
    r.owner.rpc.digestDone = () =>
      ++calls < 3 ? Promise.reject(new Error('VADY_RPC_x')) : Promise.resolve();
    await deliver(r.owner);
    expect(calls).toBe(3);
    expect(r.fake.calls).toHaveLength(1);
  });

  it('a summary that cannot be taken does not keep the findings back', async () => {
    const r = harness({ claim: { findings: [message() as DeliveryClaim['findings'][number]] } });
    r.owner.rpc.claimDigests = () => Promise.reject(new Error('VADY_RPC_x'));
    expect(await deliver(r.owner)).toEqual({ sent: 1, sendFailed: 0 });
  });
});

describe('connect', () => {
  const connect = (r: Recorded, origin = 'http://localhost:5173', method = 'POST') =>
    handleVadyRequest(
      new Request('https://ref.supabase.co/functions/v1/vady/connect', {
        method,
        headers: { origin }
      }),
      depsOf(r.owner)
    );

  it('is the admin’s from the app alone', async () => {
    const r = harness();
    expect((await connect(r, 'http://localhost:5173', 'OPTIONS')).status).toBe(204);
    expect((await connect(r, 'https://elsewhere.example')).status).toBe(403);
    expect((await connect(harness({ admin: 'anonymous' }))).status).toBe(401);
    expect((await connect(harness({ admin: false }))).status).toBe(403);
    expect((await connect(harness({ telegram: null }))).status).toBe(503);
    expect(r.calls).toEqual([]);
    expect(r.fake.calls).toEqual([]);
  });

  it('sets the webhook and answers a one-time link whose hash alone is kept', async () => {
    const r = harness();
    const ok = await connect(r, SITE);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('access-control-allow-origin')).toBe(SITE);
    const body = (await ok.json()) as { url: string; expires_at: string };
    expect(body.expires_at).toBe('2026-12-11T10:15:00Z');
    const code = /^https:\/\/t\.me\/soty_vady_bot\?start=([A-Za-z0-9_-]{32})$/u.exec(body.url)![1]!;
    expect(r.calls).toEqual([['connectBegin', sha(code)]]);
    expect(r.fake.calls[0]).toEqual({
      method: 'setWebhook',
      input: {
        url: 'https://ref.supabase.co/functions/v1/vady/telegram',
        secretToken: SECRET
      }
    });
  });

  it('tells Telegram to send messages and button presses only', async () => {
    let sent: Record<string, unknown> = {};
    const transport = createTelegramTransport(BOT_TOKEN, (_url, init) => {
      sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return Promise.resolve(new Response('{"ok":true,"result":true}'));
    });
    await transport.setWebhook({ url: 'https://x.test', secretToken: SECRET });
    expect(sent).toEqual({
      url: 'https://x.test',
      secret_token: SECRET,
      allowed_updates: ['message', 'callback_query']
    });
  });
});

describe('the agent route', () => {
  const agent = (r: Recorded, body: unknown, token: string | null = AGENT) =>
    handleVadyRequest(
      request('/agent', body, token ? { 'x-vady-agent-token': token } : {}),
      depsOf(r.owner)
    );

  it('refuses a missing or wrong token and never passes the token on', async () => {
    const r = harness();
    expect((await agent(r, { action: 'check', id: ID }, null)).status).toBe(401);
    expect(r.calls).toEqual([]);
    expect((await agent(r, { action: 'check', id: ID }, 'b'.repeat(64))).status).toBe(401);
    expect(JSON.stringify(r.calls)).not.toContain('b'.repeat(64));
  });

  it('speaks as agent:<label> only', async () => {
    const r = harness();
    const ok = await agent(r, {
      action: 'fixed',
      id: ID,
      agent: 'owner.tg',
      sha: 'abc1234',
      note: 'n'
    });
    expect(ok.status).toBe(200);
    expect(r.calls[0]![1]).toMatchObject({ actor: 'agent:owner.tg', sha: 'abc1234', note: 'n' });
    for (const bad of [
      { action: 'approve', id: ID },
      { action: 'take', id: 'x' },
      { action: 'take', id: ID, agent: 'owner:tg' },
      { action: 'fixed', id: ID, sha: 'HEAD' }
    ])
      expect((await agent(r, bad)).status, JSON.stringify(bad)).toBe(400);
    expect(r.calls).toHaveLength(1);
  });
});

describe('the report button', () => {
  const texts = (r: Recorded) =>
    r.fake.calls.filter(c => c.method === 'sendMessage').map(c => c.input.text as string);

  it('answers the press and sends the report: what, where, how many, since when, cause, advice', async () => {
    const r = harness();
    expect((await telegram(r, press(`v:r:${ID}`))).status).toBe(200);
    expect(r.calls).toEqual([['report', { chat: CHAT, finding: ID }]]);
    expect(r.fake.calls.map(c => c.method)).toEqual(['answerCallback', 'sendMessage']);
    const [text] = texts(r);
    expect(text).toContain('📋 Звіт: R2-каталоги не оновлюються');
    expect(text).toContain('Де: простори: Alpha (5), Beta (4); каталогів: 9');
    expect(text).toContain("Скільки: 9 об'єктів (пік 9), у 2 просторах");
    expect(text).toContain('Відколи: 10.12, 09:12 (Київ), востаннє 10.12, 10:55');
    expect(text).toContain('Ймовірна причина (впевненість висока): finalizeImageUses');
    expect(text).toContain('1. Перевірити блокування');
    expect(text).toContain('Стан: ✅ Фіксимо · 14:03');
    // The admin link is the last line, and no button comes with the message.
    expect(text!.split('\n').at(-1)).toBe(`Повний звіт: ${SITE}/admin?vady=${ID}`);
    expect(r.fake.calls[1]!.input.buttons).toBeUndefined();
  });

  it('never changes the status, and pressing twice only sends it twice', async () => {
    const r = harness();
    await telegram(r, press(`v:r:${ID}`));
    await telegram(r, press(`v:r:${ID}`));
    expect(r.calls.map(c => c[0])).toEqual(['report', 'report']);
    expect(r.fake.calls.filter(c => c.method === 'editMessage')).toEqual([]);
    expect(texts(r)).toHaveLength(2);
    expect(texts(r)[0]).toBe(texts(r)[1]);
  });

  it('is for the bound chat alone: a foreign chat or presser gets nothing', async () => {
    const r = harness();
    await telegram(r, press(`v:r:${ID}`, 999));
    await telegram(r, press(`v:r:${ID}`, CHAT, 999));
    await telegram(r, press('v:r:test'));
    await telegram(r, press('v:r:not-a-uuid'));
    expect(r.fake.calls).toEqual([]);
    // Even when the chat id is right in Telegram's eyes, the database says no.
    const foreign = harness({ foreign: true });
    await telegram(foreign, press(`v:r:${ID}`));
    expect(foreign.fake.calls).toEqual([]);
  });

  it('says so when the finding is gone', async () => {
    const r = harness();
    await telegram(r, press(`v:r:${MISSING}`));
    expect(r.fake.calls).toEqual([
      { method: 'answerCallback', input: { callbackId: 'cb1', text: 'Знахідку не знайдено' } }
    ]);
  });

  it('a report that is only a template says so and still gives what is known', async () => {
    const r = harness({
      report: { report_model: 'template', report_json: { template: true, failed_attempts: 0 } }
    });
    await telegram(r, press(`v:r:${ID}`));
    const [text] = texts(r);
    expect(text).toContain('Звіт без моделі');
    expect(text).toContain('причина поки невідома');
    expect(text).toContain('Де: простори: Alpha (5), Beta (4)');
    expect(text).not.toContain('Ймовірна причина');
    const none = harness({ report: { report_model: null, report_json: null } });
    await telegram(none, press(`v:r:${ID}`));
    expect(texts(none)[0]).toContain('Звіт ще не написано');
  });

  it('keeps emails and control characters out, and writes plain text (no parse mode)', async () => {
    const r = harness({
      report: {
        spaces: [{ name: 'Owner (boss@example.com) <b>x</b>', count: 1 }],
        report_json: {
          hypothesis: 'написав boss@example.com\u0007 _не_ *жирний*',
          confidence: 'low',
          next_steps: []
        }
      }
    });
    await telegram(r, press(`v:r:${ID}`));
    const [text] = texts(r);
    expect(text).not.toContain('boss@example.com');
    expect(text).not.toContain('\u0007');
    // Nothing is escaped, because Telegram is told nothing about markup.
    expect(text).toContain('<b>x</b>');
    expect(text).toContain('_не_ *жирний*');
    expect(JSON.stringify(r.fake.calls)).not.toContain('parse_mode');
  });

  it('splits a long report into numbered messages, the link last', async () => {
    const steps = Array.from({ length: 5 }, (_, i) => `${'крок '.repeat(200)}${i}`);
    const r = harness({
      report: {
        report_json: {
          hypothesis: 'слово '.repeat(900).trim(),
          confidence: 'medium',
          next_steps: steps
        }
      }
    });
    await telegram(r, press(`v:r:${ID}`));
    const sent = texts(r);
    expect(sent.length).toBeGreaterThan(1);
    sent.forEach((text, i) => {
      expect(text.length).toBeLessThanOrEqual(TELEGRAM_LIMIT);
      expect(text.startsWith(`(${i + 1}/${sent.length})\n`)).toBe(true);
    });
    expect(sent.at(-1)!.split('\n').at(-1)).toBe(`Повний звіт: ${SITE}/admin?vady=${ID}`);
    // Nothing is lost and no word is cut: the words come back in order.
    const body = sent.map(t => t.replace(/^\(\d+\/\d+\)\n/u, '')).join(' ');
    expect(body.match(/слово/gu)).toHaveLength(900);
    expect(body.split(/\s+/u).filter(word => word === 'сло' || word === 'лово')).toEqual([]);
  });

  it('stops at the first message that cannot be sent', async () => {
    const r = harness({
      report: { report_json: { hypothesis: 'слово '.repeat(1800).trim(), next_steps: [] } }
    });
    let calls = 0;
    r.fake.sendMessage = () => {
      calls += 1;
      return Promise.reject(new Error('x'));
    };
    expect((await telegram(r, press(`v:r:${ID}`))).status).toBe(200);
    expect(calls).toBe(1);
  });
});

describe('splitting a message', () => {
  it('leaves what fits, up to exactly the limit', () => {
    expect(splitMessage('a'.repeat(TELEGRAM_LIMIT))).toEqual(['a'.repeat(TELEGRAM_LIMIT)]);
    expect(splitMessage('короткий')).toEqual(['короткий']);
  });

  it('one character over the limit is two messages, cut at a space', () => {
    const words = `${'а'.repeat(2000)} ${'б'.repeat(2000)} ${'в'.repeat(95)}`;
    expect(words.length).toBe(TELEGRAM_LIMIT + 1);
    const parts = splitMessage(words);
    expect(parts).toHaveLength(2);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(TELEGRAM_LIMIT);
    expect(parts.map(p => p.replace(/^\(\d\/\d\)\n/u, '')).join(' ')).toBe(words);
  });

  it('prefers a blank line, then a line, and keeps a link whole', () => {
    const link = `https://soty.example/admin?vady=${ID}`;
    const text = [`${'а'.repeat(3500)}`, `${'б'.repeat(1000)}\n${link}`].join('\n\n');
    const parts = splitMessage(text);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toBe(`(1/2)\n${'а'.repeat(3500)}`);
    expect(parts[1]!.endsWith(link)).toBe(true);
    const lines = Array.from({ length: 300 }, (_, i) => `рядок ${i} ${'ж'.repeat(20)}`).join('\n');
    for (const part of splitMessage(lines)) {
      expect(part.length).toBeLessThanOrEqual(TELEGRAM_LIMIT);
      expect(
        part
          .split('\n')
          .slice(1)
          .every(l => l.startsWith('рядок'))
      ).toBe(true);
    }
  });

  it('cuts inside a single word longer than a message, never inside a character', () => {
    const emoji = '😀'.repeat(2500);
    const parts = splitMessage(emoji);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(TELEGRAM_LIMIT);
      expect(part).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/u);
    }
    expect(parts.map(p => p.replace(/^\(\d+\/\d+\)\n/u, '')).join('')).toBe(emoji);
  });
});

describe('the card follows the work', () => {
  const agent = (r: Recorded, body: unknown) =>
    handleVadyRequest(request('/agent', body, { 'x-vady-agent-token': AGENT }), depsOf(r.owner));
  const edits = (r: Recorded) => r.fake.calls.filter(c => c.method === 'editMessage');

  it('take edits the finding’s message to «У роботі» and keeps its buttons', async () => {
    const r = harness({ agent: { changed: true, status: 'in_progress' } });
    expect((await agent(r, { action: 'take', id: ID })).status).toBe(200);
    expect(r.calls.map(c => c[0])).toEqual(['agent', 'card', 'cardDone']);
    const [edit] = edits(r);
    expect(edit!.input).toMatchObject({ chatId: CHAT, messageId: 77, buttons: keyboard(ID, SITE) });
    expect(edit!.input.text).toBe(
      '🔴 Каталоги R2: 9 каталогів не оновлюються з 09:12.\n🛠 У роботі · 14:03'
    );
    expect(r.calls.at(-1)).toEqual(['cardDone', { finding: ID, status: 'in_progress' }]);
  });

  it('fixed edits it to «Виправлено»', async () => {
    const r = harness({
      agent: { changed: true, status: 'fixed' },
      card: { status: 'fixed', card_status: 'in_progress' }
    });
    await agent(r, { action: 'fixed', id: ID, sha: 'abc1234' });
    expect(edits(r)[0]!.input.text).toContain('✔️ Виправлено');
  });

  it('a status that did not change, a check, or a card that is already right edit nothing', async () => {
    const same = harness({ agent: { changed: false } });
    await agent(same, { action: 'take', id: ID });
    const check = harness({ agent: { changed: true } });
    await agent(check, { action: 'check', id: ID });
    const current = harness({
      agent: { changed: true },
      card: { status: 'in_progress', card_status: 'in_progress' }
    });
    await agent(current, { action: 'take', id: ID });
    expect([same, check, current].flatMap(edits)).toEqual([]);
  });

  it('an unknown message id is skipped quietly', async () => {
    const r = harness({ agent: { changed: true }, card: null });
    expect((await agent(r, { action: 'take', id: ID })).status).toBe(200);
    expect(edits(r)).toEqual([]);
    expect(r.calls.map(c => c[0])).toEqual(['agent', 'card']);
  });

  it('a failing edit never fails the status change; the next tick tries again', async () => {
    const logged: string[] = [];
    const r = harness({ agent: { changed: true, status: 'in_progress' } });
    r.fake.editMessage = () => Promise.reject(new Error('VADY_TELEGRAM_editMessageText 400'));
    const deps = depsOf(r.owner, (m, d) => void logged.push(`${m} ${JSON.stringify(d)}`));
    const response = await handleVadyRequest(
      request('/agent', { action: 'take', id: ID }, { 'x-vady-agent-token': AGENT }),
      deps
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, status: 'in_progress' });
    // Not written down as shown, so it stays stale.
    expect(r.calls.some(c => c[0] === 'cardDone')).toBe(false);
    expect(logged.join('\n')).toContain('vady card edit failed');
    // A database that does not answer is no better.
    const broken = harness({ agent: { changed: true } });
    broken.owner.rpc.card = () => Promise.reject(new Error('VADY_RPC_service_vady_card'));
    expect((await agent(broken, { action: 'take', id: ID })).status).toBe(200);
  });

  it('an unchanged edit is not an error', async () => {
    const transport = createTelegramTransport(BOT_TOKEN, () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            ok: false,
            description: 'Bad Request: message is not modified: specified new message content …'
          }),
          { status: 400 }
        )
      )
    );
    await expect(
      transport.editMessage({ chatId: 1, messageId: 2, text: 'x' })
    ).resolves.toBeUndefined();
    await expect(transport.sendMessage({ chatId: 1, text: 'x' })).rejects.toThrow(
      /^VADY_TELEGRAM_sendMessage 400$/u
    );
  });

  it('a tick edits the cards the admin page left stale, and writes down what they show', async () => {
    const stale = [
      {
        ...message({ status: 'fixed', status_at: '2026-12-11T12:03:00Z', fix_sha: 'abc1234' }),
        message_id: 31,
        card_status: 'in_progress'
      }
    ] as Card[];
    const r = harness({ stale });
    await runTick(depsOf(r.owner));
    expect(edits(r)).toHaveLength(1);
    expect(edits(r)[0]!.input).toMatchObject({ chatId: CHAT, messageId: 31 });
    expect(edits(r)[0]!.input.text).toContain('✔️ Виправлено');
    expect(r.calls.at(-1)).toEqual(['cardDone', { finding: ID, status: 'fixed' }]);
    // Edits that fail are left for the next tick and do not stop the others.
    const failing = harness({ stale: [...stale, ...stale] });
    let n = 0;
    failing.fake.editMessage = () =>
      ++n === 1 ? Promise.reject(new Error('x')) : Promise.resolve();
    await runTick(depsOf(failing.owner));
    expect(n).toBe(2);
    expect(failing.calls.filter(c => c[0] === 'cardDone')).toHaveLength(1);
  });

  it('a card that is sent is marked as showing the status it was sent with', async () => {
    const r = harness({
      claim: { findings: [message({ status: 'approved' }) as DeliveryClaim['findings'][number]] }
    });
    await deliver(r.owner);
    expect(r.calls.filter(c => c[0] === 'cardDone')).toEqual([
      ['cardDone', { finding: ID, status: 'approved' }]
    ]);
  });
});
