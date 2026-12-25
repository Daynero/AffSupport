import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  handleReferralNoticesRequest,
  type ReferralNoticesDeps
} from '../supabase/functions/referral-notices/handler.ts';
import {
  buildReferralEmail,
  parseReferralNotice,
  REFERRAL_NOTICE_KINDS,
  type ReferralLetter,
  type ReferralNoticeKind
} from '../supabase/functions/referral-notices/templates.ts';

/**
 * 099: the referral messages worker with the database, Resend and Telegram replaced by recording
 * fakes. What must hold: only the worker secret opens it; nothing goes out in beta; a channel with
 * no key skips; the wallet, the address and the token never reach a log, `p_error` or the response.
 */

const SECRET = 'catalog-sync-secret-0123456789abcdef-xyz';
const TOKEN = '123456:telegram-bot-token';
const WALLET = 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE';
const EMAIL = 'person@example.test';
const NOW = Date.parse('2026-12-24T09:00:00Z');

function row(kind: ReferralNoticeKind, overrides: Record<string, unknown> = {}) {
  const id = `10000000-0000-4000-8000-${String(REFERRAL_NOTICE_KINDS.indexOf(kind) + 1).padStart(12, '0')}`;
  const person = { recipientEmail: EMAIL, recipientName: 'Roman <script>', locale: 'uk' };
  const payout = { number: 1042, amountUsd: 100, feeUsd: 1.5 };
  if (kind === 'request_support') return { id, kind, ...payout, wallet: WALLET, ...overrides };
  if (kind === 'request_letter') return { id, kind, ...payout, ...person, ...overrides };
  return { id, kind, cells: 5, expiresOn: '2027-03-24', ...person, ...overrides };
}

function request(secret: string | null = SECRET, method = 'POST') {
  return new Request('http://localhost/functions/v1/referral-notices', {
    method,
    headers: secret === null ? {} : { 'x-catalog-sync-secret': secret },
    body: method === 'POST' ? '{}' : undefined
  });
}

function deps(rows: unknown[], overrides: Partial<ReferralNoticesDeps> = {}) {
  const batches = [rows];
  const finished: Array<[string, boolean, string | null, boolean]> = [];
  const logs: Array<[string, Record<string, unknown>]> = [];
  const value: ReferralNoticesDeps = {
    secret: SECRET,
    environment: 'production',
    siteUrl: 'https://soty.pp.ua',
    sender: { apiKey: 're_test_key_0123456789', from: 'Soty <team@example.test>' },
    telegram: { token: TOKEN, chatId: '-100500' },
    claim: vi.fn(async () => batches.shift() ?? []),
    payoutsTopic: vi.fn(async () => null),
    finish: vi.fn(async (id, sent, error, skipped) => {
      finished.push([id, sent, error, skipped]);
      return true;
    }),
    send: vi.fn(async () => ({ state: 'sent' as const, reason: null })),
    fetch: vi.fn(async () => new Response('{"ok":true}', { status: 200 })),
    now: () => NOW,
    log: (message, detail) => logs.push([message, detail]),
    ...overrides
  };
  return { value, finished, logs };
}

const consoles = (['log', 'info', 'warn', 'error', 'debug'] as const).map(name =>
  vi.spyOn(console, name)
);
afterEach(() => consoles.forEach(spy => spy.mockClear()));

/** Everything that leaves the run other than the messages themselves. */
async function traces(response: Response, fakes: ReturnType<typeof deps>) {
  return JSON.stringify([
    await response.text(),
    fakes.finished,
    fakes.logs,
    consoles.flatMap(spy => spy.mock.calls)
  ]);
}

function expectNoSecrets(value: string) {
  for (const secret of [TOKEN, WALLET, EMAIL, 're_test_key']) expect(value).not.toContain(secret);
}

async function summary(response: Response) {
  return ((await response.json()) as { value: unknown }).value;
}

describe('referral-notices access', () => {
  it.each([
    ['missing', null],
    ['wrong', 'catalog-sync-secret-0123456789abcdef-NOPE']
  ])('refuses a %s worker secret without claiming anything', async (_label, secret) => {
    const { value } = deps([row('cells_given')]);
    const response = await handleReferralNoticesRequest(request(secret), value);
    expect(response.status).toBe(401);
    expect(value.claim).not.toHaveBeenCalled();
  });

  it('refuses anything but POST', async () => {
    const { value } = deps([]);
    const response = await handleReferralNoticesRequest(request(SECRET, 'GET'), value);
    expect(response.ok).toBe(false);
    expect(value.claim).not.toHaveBeenCalled();
  });
});

describe('referral-notices delivery', () => {
  it('sends the request to Telegram and the letters by mail', async () => {
    const fakes = deps(REFERRAL_NOTICE_KINDS.map(kind => row(kind)));
    const response = await handleReferralNoticesRequest(request(), fakes.value);
    expect(await summary(response.clone())).toEqual({
      claimed: 5,
      sent: 5,
      skipped: 0,
      failed: 0
    });
    expect(fakes.value.send).toHaveBeenCalledTimes(4);
    expect(fakes.value.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = vi.mocked(fakes.value.fetch).mock.calls[0];
    expect(url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const sent = JSON.parse(init?.body as string) as { chat_id: string; text: string };
    expect(Object.keys(sent).sort()).toEqual(['chat_id', 'text']);
    for (const part of [
      'Заявка на виплату № 1042',
      '$100',
      'Комісія: $1.50',
      'До переказу: $98.50',
      `USDT TRC-20: ${WALLET}`,
      'Перед переказом звірте заявку в адмінці: https://soty.pp.ua/admin'
    ])
      expect(sent.text).toContain(part);
    expect(sent.text).not.toContain(EMAIL);
    expectNoSecrets(await traces(response, fakes));
  });

  const bodies = (fetch: typeof globalThis.fetch) =>
    vi.mocked(fetch).mock.calls.map(([, init]) => JSON.parse(init?.body as string) as object);

  it('writes the request into the topic «Виплати» the bot made', async () => {
    const fakes = deps([row('request_support')], { payoutsTopic: async () => 77 });
    await handleReferralNoticesRequest(request(), fakes.value);
    expect(bodies(fakes.value.fetch)).toMatchObject([{ message_thread_id: 77 }]);
  });

  it.each([
    ['nothing kept', async () => null],
    [
      'no such door',
      async () => {
        throw new Error('PGRST202');
      }
    ]
  ])('writes into the group itself with %s', async (_label, payoutsTopic) => {
    const fakes = deps([row('request_support')], { payoutsTopic });
    await handleReferralNoticesRequest(request(), fakes.value);
    expect(Object.keys(bodies(fakes.value.fetch)[0]).sort()).toEqual(['chat_id', 'text']);
    expect(fakes.finished[0].slice(1)).toEqual([true, null, false]);
  });

  it('writes into the group when the topic was deleted', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('{"ok":false}', { status: 400 }))
      .mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
    const fakes = deps([row('request_support')], { payoutsTopic: async () => 77, fetch });
    await handleReferralNoticesRequest(request(), fakes.value);
    const [first, second, ...rest] = bodies(fetch);
    expect(first).toMatchObject({ message_thread_id: 77 });
    expect(second).not.toHaveProperty('message_thread_id');
    expect(rest).toHaveLength(0);
    expect(fakes.finished[0].slice(1)).toEqual([true, null, false]);
  });

  it.each([{ token: '' }, { chatId: '' }])('skips support with no bot: %j', async missing => {
    const fakes = deps([row('request_support')], {
      telegram: { token: TOKEN, chatId: '-100500', ...missing }
    });
    await handleReferralNoticesRequest(request(), fakes.value);
    expect(fakes.value.fetch).not.toHaveBeenCalled();
    expect(fakes.finished[0].slice(1)).toEqual([false, 'NO_BOT', true]);
  });

  it('skips letters with no mail key', async () => {
    const fakes = deps([row('request_letter')], { sender: { apiKey: '', from: '' } });
    await handleReferralNoticesRequest(request(), fakes.value);
    expect(fakes.value.send).not.toHaveBeenCalled();
    expect(fakes.finished[0].slice(1)).toEqual([false, 'NO_MAIL', true]);
  });

  it('sends nothing outside production', async () => {
    const fakes = deps(
      REFERRAL_NOTICE_KINDS.map(kind => row(kind)),
      { environment: 'beta' }
    );
    await handleReferralNoticesRequest(request(), fakes.value);
    expect(fakes.value.send).not.toHaveBeenCalled();
    expect(fakes.value.fetch).not.toHaveBeenCalled();
    expect(fakes.finished).toHaveLength(5);
    for (const entry of fakes.finished) expect(entry.slice(1)).toEqual([false, 'BETA', true]);
  });

  it.each([
    ['a refusal', async () => new Response(`${TOKEN} ${WALLET}`, { status: 403 }), 'TELEGRAM_403'],
    [
      'a timeout',
      async () => {
        throw Object.assign(new Error(TOKEN), { name: 'TimeoutError' });
      },
      'TIMEOUT'
    ],
    [
      'a network error',
      async () => {
        throw new TypeError(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
      },
      'TELEGRAM_FAILED'
    ]
  ])('records %s from Telegram as a code only', async (_label, answer, code) => {
    const fakes = deps([row('request_support')], { fetch: vi.fn(answer) });
    const response = await handleReferralNoticesRequest(request(), fakes.value);
    expect(fakes.finished[0].slice(1)).toEqual([false, code, false]);
    expectNoSecrets(await traces(response, fakes));
  });

  it('records a failed letter as a code only', async () => {
    const fakes = deps([row('request_letter')], {
      send: vi.fn(async () => {
        throw new Error(EMAIL);
      })
    });
    const response = await handleReferralNoticesRequest(request(), fakes.value);
    expect(fakes.finished[0].slice(1)).toEqual([false, 'EMAIL_FAILED', false]);
    expectNoSecrets(await traces(response, fakes));
  });

  it('records again what the database did not take, and sends it once', async () => {
    const fakes = deps([row('request_support')]);
    const finish = vi
      .fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValue(true);
    const response = await handleReferralNoticesRequest(request(), { ...fakes.value, finish });
    expect(await summary(response)).toMatchObject({ claimed: 1, sent: 1, failed: 0 });
    expect(fakes.value.fetch).toHaveBeenCalledTimes(1);
    expect(finish).toHaveBeenCalledTimes(3);
  });

  it('fails an unusable row without sending it', async () => {
    const fakes = deps([row('cells_3', { expiresOn: '2027-02-30' })]);
    await handleReferralNoticesRequest(request(), fakes.value);
    expect(fakes.value.send).not.toHaveBeenCalled();
    expect(fakes.finished[0].slice(1)).toEqual([false, 'INVALID_NOTICE', false]);
  });
});

describe('referral-notices letters', () => {
  const context = { siteUrl: 'https://soty.pp.ua', now: NOW };
  const letter = (kind: ReferralNoticeKind, overrides: Record<string, unknown> = {}) =>
    buildReferralEmail(parseReferralNotice(row(kind, overrides)) as ReferralLetter, context);

  const expected = {
    request_letter: {
      uk: ['Заявку № 1042 прийнято.', 'Отримаєте ≈ $98.50.', 'Хеш переказу'],
      en: ['payout request No. 1042', 'You will get ≈ $98.50.', 'transfer hash']
    },
    cells_given: {
      uk: ['Вам нараховано 5 бонусних чарунок, діють до 24 березня 2027 р.'],
      en: ['You got 5 bonus cells, valid through March 24, 2027.']
    },
    cells_14: {
      uk: ['5 бонусних чарунок згорять після 24 березня 2027 р.'],
      en: ['5 bonus cells will expire after March 24, 2027.']
    },
    cells_3: {
      uk: ['5 бонусних чарунок згорять після 24 березня 2027 р.'],
      en: ['5 bonus cells will expire after March 24, 2027.']
    }
  } as const;

  for (const kind of ['request_letter', 'cells_given', 'cells_14', 'cells_3'] as const) {
    for (const locale of ['uk', 'en'] as const) {
      it(`renders ${kind} in ${locale} with the name escaped`, () => {
        const message = letter(kind, { locale });
        for (const phrase of expected[kind][locale]) expect(message.text).toContain(phrase);
        expect(message.html).toContain(`lang="${locale}"`);
        expect(message.html).toContain('href="https://soty.pp.ua/account"');
        expect(message.html).toContain('Roman script');
        expect(message.html).not.toContain('<script');
        expect(`${message.text} ${message.html}`).not.toContain(WALLET);
        expect(message.text).not.toContain('р..');
      });
    }
  }

  it('escapes an ampersand in the name', () => {
    expect(letter('cells_3', { recipientName: 'A & "B"' }).html).toContain('A &amp; &quot;B&quot;');
  });

  it.each([
    [1, '1 бонусна чарунка згорить', '1 бонусну чарунку, діє'],
    [3, '3 бонусні чарунки згорять', '3 бонусні чарунки, діють'],
    [11, '11 бонусних чарунок згорять', '11 бонусних чарунок, діють'],
    [21, '21 бонусна чарунка згорить', '21 бонусну чарунку, діє']
  ])('declines %i cells', (cells, burning, given) => {
    expect(letter('cells_14', { cells }).text).toContain(burning);
    expect(letter('cells_given', { cells }).text).toContain(given);
  });
});
