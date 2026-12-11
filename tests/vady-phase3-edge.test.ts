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
  type DeliveryClaim,
  type OwnerDeps,
  type OwnerRpc
} from '../supabase/functions/vady/owner.ts';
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
    agent: input =>
      record(
        'agent',
        input,
        input.tokenHash === sha(AGENT)
          ? { ok: true, status: 'in_progress' }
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
    expect(r.calls).toEqual([['ownerAction', { chat: CHAT, finding: ID, to: 'approved' }]]);
    expect(r.fake.calls.map(c => c.method)).toEqual(['answerCallback', 'editMessage']);
    const edit = r.fake.calls[1]!.input;
    expect(edit.messageId).toBe(7);
    expect(edit.text).toBe(
      '🔴 Каталоги R2: 9 каталогів не оновлюються з 09:12.\n✅ Фіксимо · 14:03'
    );
    expect(edit.buttons).toEqual(keyboard(ID, SITE));
    await telegram(r, press(`v:l:${ID}`));
    await telegram(r, press(`v:i:${ID}`));
    expect(r.calls.slice(1).map(c => (c[1] as { to: string }).to)).toEqual(['later', 'ignored']);
  });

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
    expect(rows[1]).toEqual([{ text: 'Звіт ↗', url: `${SITE}/admin?vady=${ID}` }]);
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
    expect(r.calls.at(-1)).toEqual(['deliveryDone', { kind: 'finding', sent: false, finding: ID }]);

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
