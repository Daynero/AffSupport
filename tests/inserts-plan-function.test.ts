import { describe, expect, it } from 'vitest';
import {
  INSERTS_FOLDER_NAME_MAX_CHARS,
  INSERTS_MAX_FOLDERS,
  INSERTS_MAX_SLOTS,
  insertsJobPrice
} from '@video-compressor/shared';
import {
  INSERTS_PLAN_MAX_TOKENS,
  INSERTS_PLAN_MODEL,
  insertsPlanCall,
  insertsPlanSubject,
  parseInsertsPlanRequest,
  planInsertsJob,
  type InsertsJobRequest
} from '../supabase/functions/inserts-plan/handler';
import type { ClaudeClient, ClaudeRawResult } from '../supabase/functions/_shared/claude';
import { TeamFunctionError } from '../supabase/functions/_shared/errors';

/** The answer of `get_my_space_access` to a person with a bought space, and to one without. */
const access = (bought: boolean) => async () => ({
  data: { mode: 'workspace', canCreate: bought, teams: [], pendingTariff: null },
  error: null
});

const USER = '64900000-0000-4000-8000-000000000001';

const body = {
  folders: [{ name: 'гроші' }, { name: 'ліки', description: 'таблетки, аптека' }],
  phrases: [
    { text: 'я заробив перші гроші', atSeconds: 0 },
    { text: 'лікар сказав пити воду', atSeconds: 3.2 },
    { text: 'і от що сталося', atSeconds: 5.8 }
  ],
  wish: 'гроші 70 ліки 30',
  jobKey: 'job-00000001',
  voiceoverMs: 40_000,
  variations: 3,
  expectedPrice: 4,
  priceVersion: 'v1'
};

// Folders are answered by their number in the list the message gave: 0 гроші, 1 ліки.
const answer = JSON.stringify({
  wish: [
    { folder: 0, share: 70 },
    { folder: 1, share: 30 }
  ],
  without: [{ folder: 1, first: 0, last: 9 }],
  parts: [
    { first: 0, last: 0, about: 'перші гроші', folders: [0], fit: 'shows' },
    { first: 1, last: 1, about: 'порада лікаря', folders: [1, 0], fit: 'shows' },
    { first: 2, last: 2, about: 'що сталося', folders: [7], fit: 'shows' },
    { first: 3, last: 3, about: 'зайве', folders: [0], fit: 'shows' }
  ]
});

function model(reply: Partial<ClaudeRawResult> | Error) {
  const calls: unknown[] = [];
  const client: ClaudeClient = {
    create: async request => {
      calls.push(request);
      if (reply instanceof Error) throw reply;
      return {
        stopReason: 'end_turn',
        text: answer,
        usage: { input: 900, output: 120, cacheRead: 0, cacheWrite: 0 },
        ...reply
      };
    }
  };
  return { client, calls };
}

/** The four service functions and the debit, as the migration behaves; enough to follow the money. */
function ledger(options: { refuse?: string } = {}) {
  const jobs = new Map<
    string,
    {
      user: string;
      state: string;
      result?: unknown;
      price: number;
      subject?: unknown;
      units?: number;
    }
  >();
  const debits = new Map<string, number>();
  const calls: string[] = [];
  let balance = 100;
  const rpc = async (name: string, args: Record<string, unknown>) => {
    calls.push(name);
    const key = String(args.p_op_key);
    switch (name) {
      case 'service_ai_job_claim_units': {
        const row = jobs.get(key);
        if (!row) {
          const same = [...jobs.values()].filter(
            entry => entry.user === args.p_user && entry.subject === args.p_subject
          );
          if (same.some(entry => entry.state === 'running'))
            return { data: { state: 'running' }, error: null };
          const units = Number(args.p_units);
          const paid = same
            .filter(entry => entry.state === 'done')
            .sort((a, b) => b.units! - a.units!)[0];
          if (paid && paid.units! >= units)
            return { data: { state: 'done', result: paid.result }, error: null };
          const price = paid
            ? (units - paid.units!) * Number(args.p_unit_price)
            : Number(args.p_full_price);
          if (price > Number(args.p_expected_price))
            return { data: { state: 'price', price }, error: null };
          jobs.set(key, {
            user: String(args.p_user),
            state: 'running',
            price,
            subject: args.p_subject,
            units
          });
          return { data: { state: 'claimed', price, result: paid?.result ?? null }, error: null };
        }
        if (row.user !== args.p_user) return { data: null, error: { message: 'KEY_REUSED' } };
        if (row.state === 'done')
          return { data: { state: 'done', result: row.result }, error: null };
        return { data: { state: row.state === 'running' ? 'running' : 'spent' }, error: null };
      }
      case 'service_ai_credit_debit': {
        if (options.refuse)
          return {
            data: null,
            error: { code: 'PT409', message: options.refuse, details: '{"needed":4,"available":1}' }
          };
        if (debits.has(key)) return { data: { replayed: true, credits: null }, error: null };
        debits.set(key, Number(args.p_amount));
        balance -= Number(args.p_amount);
        return { data: { replayed: false, credits: { available: balance } }, error: null };
      }
      case 'service_ai_job_finish':
        jobs.set(key, { ...jobs.get(key)!, state: 'done', result: args.p_result });
        return { data: null, error: null };
      case 'service_ai_job_fail':
        jobs.set(key, { ...jobs.get(key)!, state: 'failed' });
        balance += debits.get(key) ?? 0;
        return { data: { available: balance }, error: null };
      case 'service_ai_job_release':
        if (!debits.has(key)) jobs.delete(key);
        return { data: null, error: null };
      default:
        return { data: null, error: null };
    }
  };
  return { rpc, calls, balance: () => balance, jobs };
}

const job = (overrides: Record<string, unknown> = {}): InsertsJobRequest =>
  parseInsertsPlanRequest({ ...body, ...overrides });

async function code(promise: Promise<unknown>): Promise<string> {
  return promise.then(
    () => 'ok',
    (error: unknown) => (error instanceof TeamFunctionError ? error.code : String(error))
  );
}

describe('auto-inserts price', () => {
  it('charges a credit per started voiceover minute and one per variation', () => {
    expect(insertsJobPrice(40_000, 3)).toBe(4);
    expect(insertsJobPrice(60_000, 1)).toBe(2);
    expect(insertsJobPrice(61_000, 2)).toBe(4);
    expect(insertsJobPrice(0, 1)).toBeNull();
    expect(insertsJobPrice(30_000, 0)).toBeNull();
    expect(insertsJobPrice(30_000, 21)).toBeNull();
  });
});

describe('inserts-plan request', () => {
  it('bounds and cleans what the caller sent', () => {
    const parsed = parseInsertsPlanRequest({
      ...body,
      folders: [
        { name: '  гроші ', clips: ['купа  доларів', 7, '', 'x'.repeat(500), ...'abcdefgh'] },
        { name: 'гроші' },
        { name: '', clips: 'junk' },
        'junk'
      ],
      phrases: [{ text: 'x'.repeat(5000), atSeconds: 4.26 }],
      wish: '  еротика   70 ',
      extra: 'ignored'
    });
    expect(parsed.plan.folders).toEqual([
      { name: 'гроші', clips: ['купа доларів', 'x'.repeat(48), ...'abcd'] }
    ]);
    expect(parsed.plan.phrases).toEqual([
      { text: expect.stringMatching(/^x{400}$/u), atSeconds: 4.3 }
    ]);
    expect(parsed.plan.wish).toBe('еротика 70');
    expect(parsed.jobKey).toBe('job-00000001');
  });

  it('reads the language of the page, and asks for no new payment when it changes', async () => {
    const [plain, uk, en] = [{}, { aboutIn: 'uk' }, { aboutIn: 'en' }].map(more =>
      parseInsertsPlanRequest({ ...body, ...more })
    );
    expect(plain.plan).not.toHaveProperty('aboutIn');
    expect(uk.plan.aboutIn).toBe('uk');
    const subjects = await Promise.all([plain, uk, en].map(insertsPlanSubject));
    expect(new Set(subjects).size).toBe(1);
  });

  it('takes every folder a picked folder brings, named by its path, and no more', () => {
    const paths = Array.from(
      { length: INSERTS_MAX_FOLDERS },
      (_, index) => `Вставки / Природа / Гори / ${'Світанок над морем '.repeat(4)}${index}`
    );
    const parsed = parseInsertsPlanRequest({ ...body, folders: paths.map(name => ({ name })) });
    expect(INSERTS_MAX_FOLDERS).toBe(60);
    expect(INSERTS_FOLDER_NAME_MAX_CHARS).toBe(120);
    expect(parsed.plan.folders.map(folder => folder.name)).toEqual(
      paths.map(name => name.replace(/\s+/gu, ' ').trim())
    );
    expect(() =>
      parseInsertsPlanRequest({
        ...body,
        folders: [...paths, 'one more'].map(name => ({ name }))
      })
    ).toThrow(TeamFunctionError);
    const long = parseInsertsPlanRequest({ ...body, folders: [{ name: 'x'.repeat(300) }] });
    expect(long.plan.folders[0]!.name).toHaveLength(INSERTS_FOLDER_NAME_MAX_CHARS);
  });

  it('keeps the place of every phrase, as it is its number, however bad the phrase is', () => {
    const { plan } = parseInsertsPlanRequest({
      ...body,
      phrases: [{ text: 'a', atSeconds: -3 }, null, { text: 7, atSeconds: 'soon' }, { text: 'd' }]
    });
    expect(plan.phrases.map(phrase => phrase.text)).toEqual(['a', '', '', 'd']);
    expect(plan.phrases.every(phrase => phrase.atSeconds === 0)).toBe(true);
    // A video without words still has folders, a rhythm and a wish.
    expect(parseInsertsPlanRequest({ ...body, phrases: [] }).plan.phrases).toEqual([]);
  });

  it('refuses a request with no folders, no list of phrases, no job key or an impossible job', () => {
    for (const bad of [
      { folders: [] },
      { phrases: undefined },
      { phrases: Array.from({ length: INSERTS_MAX_SLOTS + 1 }, () => ({ text: 'x' })) },
      { jobKey: 'short' },
      { voiceoverMs: -1 },
      { variations: 50 }
    ]) {
      expect(() => parseInsertsPlanRequest({ ...body, ...bad })).toThrow(TeamFunctionError);
    }
    expect(() => parseInsertsPlanRequest(null)).toThrow(TeamFunctionError);
  });

  it('does not take an hour of words at the price of a minute', () => {
    const hour = Array.from({ length: 360 }, (_, index) => ({
      text: 'сто сорок знаків за десять секунд, як говорить людина, що поспішає. '.repeat(2),
      atSeconds: index * 10
    }));
    expect(() => parseInsertsPlanRequest({ ...body, phrases: hour, voiceoverMs: 40_000 })).toThrow(
      TeamFunctionError
    );
    expect(
      parseInsertsPlanRequest({ ...body, phrases: hour, voiceoverMs: 3_600_000 }).plan.phrases
    ).toHaveLength(360);
  });

  it('asks the shared Haiku client for strict JSON, with the effort to judge', () => {
    const call = insertsPlanCall(job().plan);
    expect(call.model).toBe(INSERTS_PLAN_MODEL);
    expect(INSERTS_PLAN_MODEL).toBe('claude-haiku-5-5');
    expect(call.effort).toBe('medium');
    expect(call.schema).toHaveProperty('type', 'object');
  });
});

describe('inserts-plan paid in чарунки', () => {
  it('charges the shown price once and returns only listed folders and the phrases asked about', async () => {
    const { client, calls } = model({});
    const money = ledger();
    const result = await planInsertsJob(job(), {
      userId: USER,
      callerRpc: access(true),
      serviceRpc: money.rpc,
      client
    });
    expect(calls).toHaveLength(1);
    expect(result.price).toBe(4);
    expect(money.balance()).toBe(96);
    expect(result.plan).toEqual({
      parts: [
        { first: 0, last: 0, folder: 'гроші', kind: 'theme', about: 'перші гроші' },
        {
          first: 1,
          last: 1,
          folder: 'ліки',
          also: ['гроші'],
          kind: 'theme',
          about: 'порада лікаря'
        },
        { first: 2, last: 2, folder: '', kind: 'fill', about: 'що сталося' }
      ],
      wish: [
        { folder: 'гроші', share: 70 },
        { folder: 'ліки', share: 30 }
      ],
      without: [{ folder: 'ліки', first: 0, last: 2 }]
    });
    expect(money.calls).toContain('service_ai_credit_settle');
    // What is kept for a replay names the folders, as the page reads them.
    expect(money.jobs.get('video_inserts:job-00000001')?.result).toEqual(result.plan);
  });

  it('reads a number for a parent the message listed as everything under it', async () => {
    const answerParent = JSON.stringify({
      wish: [{ folder: 3, share: 1 }],
      without: [],
      parts: [
        { first: 0, last: 0, about: '', folders: [2], fit: 'wished' },
        { first: 1, last: 1, about: '', folders: [0], fit: 'shows' },
        { first: 2, last: 2, about: '', folders: [-1], fit: 'nothing' }
      ]
    });
    const { client, calls } = model({ text: answerParent });
    const money = ledger();
    const result = await planInsertsJob(
      job({
        folders: [{ name: 'Вставки / Природа / Гори' }, { name: 'Вставки/Місто' }]
      }),
      { userId: USER, callerRpc: access(true), serviceRpc: money.rpc, client }
    );
    const sent = (calls[0] as { user: string }).user;
    expect(sent).toContain('[0] Вставки / Природа / Гори');
    expect(sent).toContain('[1] Вставки / Місто');
    expect(sent).toContain('[2] Вставки (everything under it)');
    expect(sent).toContain('[3] Вставки / Природа (everything under it)');
    expect(result.plan.parts).toEqual([
      { first: 0, last: 0, folder: 'Вставки', kind: 'placed' },
      { first: 1, last: 1, folder: 'Вставки / Природа / Гори', kind: 'theme' },
      { first: 2, last: 2, folder: '', kind: 'fill' }
    ]);
    expect(result.plan.wish).toEqual([{ folder: 'Вставки / Природа', share: 1 }]);
  });

  it('keeps the longest talk well inside the output limit', () => {
    // A subject rarely lasts one phrase: half as many parts as phrases is already a lot.
    const widest = JSON.stringify({
      wish: Array.from({ length: INSERTS_MAX_FOLDERS }, () => ({ folder: 99, share: 0.33 })),
      without: Array.from({ length: INSERTS_MAX_FOLDERS }, () => ({
        folder: 99,
        first: 100,
        last: 399
      })),
      parts: Array.from({ length: INSERTS_MAX_SLOTS / 2 }, () => ({
        first: 398,
        last: 399,
        about: 'what is said here, in six words',
        folders: [97, 98, 99],
        fit: 'nothing'
      }))
    });
    // A token is at least three characters of this JSON; a third of the limit is left to think.
    expect(widest.length / 3).toBeLessThan((INSERTS_PLAN_MAX_TOKENS * 2) / 3);
  });

  it('gives the kept plan back for free on a replay of the same job key', async () => {
    const { client, calls } = model({});
    const money = ledger();
    await planInsertsJob(job(), {
      userId: USER,
      callerRpc: access(true),
      serviceRpc: money.rpc,
      client
    });
    const again = await planInsertsJob(job(), {
      userId: USER,
      callerRpc: access(true),
      serviceRpc: money.rpc,
      client
    });
    expect(again).toMatchObject({ price: 0, reused: true });
    expect(calls).toHaveLength(1);
    expect(money.balance()).toBe(96);
  });

  it('charges a variation more by itself, with the plan that was paid for', async () => {
    const { client, calls } = model({});
    const money = ledger();
    const deps = { userId: USER, callerRpc: access(true), serviceRpc: money.rpc, client };
    const first = await planInsertsJob(job(), deps);
    const more = (over: Record<string, unknown> = {}) =>
      job({ variations: 4, jobKey: 'job-00000002', expectedPrice: 1, ...over });
    const second = await planInsertsJob(more(), deps);
    expect(second).toMatchObject({ price: 1, reused: false, plan: first.plan });
    // The model was asked once, and the added one cost one чарунка.
    expect(calls).toHaveLength(1);
    expect(money.balance()).toBe(95);
    // The answer was lost and the same request came again: nothing more is taken.
    expect(await planInsertsJob(more(), deps)).toMatchObject({ price: 0, reused: true });
    // A new file in a folder and another order of folders are the same work.
    const clips = [{ ...body.folders[1], clips: ['new.mp4'] }, body.folders[0]];
    expect(
      await planInsertsJob(more({ jobKey: 'job-00000003', folders: clips, expectedPrice: 5 }), deps)
    ).toMatchObject({ price: 0, reused: true });
    expect(money.balance()).toBe(95);
  });

  it('asks the whole price for other work, however much the caller says it has paid', async () => {
    const { client, calls } = model({});
    const money = ledger();
    const deps = { userId: USER, callerRpc: access(true), serviceRpc: money.rpc, client };
    await planInsertsJob(job(), deps);
    for (const other of [
      { wish: 'лише ліки' },
      { folders: [{ name: 'гроші' }] },
      { folders: [{ name: 'гроші', description: 'купюри' }, body.folders[1]] },
      { phrases: body.phrases.slice(0, 2) },
      { voiceoverMs: 41_000 }
    ]) {
      const asked = job({ ...other, variations: 4, jobKey: 'job-00000004', expectedPrice: 1 });
      await expect(planInsertsJob(asked, deps)).rejects.toMatchObject({
        code: 'PRICE_CHANGED',
        details: { price: 5 }
      });
    }
    expect(calls).toHaveLength(1);
    expect(money.balance()).toBe(96);
  });

  it('gives an added variation back when the kept plan cannot be read', async () => {
    const { client } = model({});
    const money = ledger();
    const deps = { userId: USER, callerRpc: access(true), serviceRpc: money.rpc, client };
    await planInsertsJob(job(), deps);
    for (const row of money.jobs.values()) row.result = 7;
    const more = job({ variations: 4, jobKey: 'job-00000005', expectedPrice: 1 });
    await expect(planInsertsJob(more, deps)).rejects.toMatchObject({
      code: 'MODEL_OUTPUT_REJECTED',
      details: { refunded: true }
    });
    expect(money.balance()).toBe(96);
  });

  it('refuses a stale label, an old client and a missing model before charging', async () => {
    const money = ledger();
    const { client } = model({});
    const deps = { userId: USER, callerRpc: access(true), serviceRpc: money.rpc, client };
    expect(await code(planInsertsJob(job({ expectedPrice: 3 }), deps))).toBe('PRICE_CHANGED');
    expect(await code(planInsertsJob(job({ priceVersion: 'v0' }), deps))).toBe('PRICE_CHANGED');
    expect(await code(planInsertsJob(job({ expectedPrice: undefined }), deps))).toBe(
      'CLIENT_UPGRADE'
    );
    expect(await code(planInsertsJob(job(), { ...deps, client: null }))).toBe('MODEL_UNAVAILABLE');
    // Only the stale label reached the journal, which names the price; it wrote nothing.
    expect(money.calls).toEqual(['service_ai_job_claim_units']);
    expect(money.jobs.size).toBe(0);
    expect(money.balance()).toBe(100);
  });

  it('keeps the key free when there are not enough credits', async () => {
    const money = ledger({ refuse: 'INSUFFICIENT_CREDITS' });
    const { client, calls } = model({});
    const error = await planInsertsJob(job(), {
      userId: USER,
      callerRpc: access(true),
      serviceRpc: money.rpc,
      client
    }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'INSUFFICIENT_CREDITS', details: { price: 4, needed: 4 } });
    expect(calls).toHaveLength(0);
    expect(money.calls).toContain('service_ai_job_release');
    expect(money.jobs.size).toBe(0);
  });

  it('gives the money back and spends the key when the model fails', async () => {
    for (const [reply, expected] of [
      [{ stopReason: 'refusal', text: null }, 'MODEL_OUTPUT_REJECTED'],
      [{ stopReason: 'max_tokens', text: '{' }, 'MODEL_OUTPUT_REJECTED'],
      [{ text: 'not json' }, 'MODEL_OUTPUT_REJECTED'],
      [new Error('network'), 'MODEL_UNAVAILABLE']
    ] as const) {
      const money = ledger();
      const { client } = model(reply as Partial<ClaudeRawResult> | Error);
      const deps = { userId: USER, callerRpc: access(true), serviceRpc: money.rpc, client };
      const error = await planInsertsJob(job(), deps).catch((caught: unknown) => caught);
      expect(error).toMatchObject({ code: expected, details: { refunded: true } });
      expect(money.balance()).toBe(100);
      // The refunded key cannot run again for free.
      expect(await code(planInsertsJob(job(), deps))).toBe('KEY_REUSED');
    }
  });

  it('does not say the money is back when the refund failed, or when nothing was charged', async () => {
    const money = ledger();
    const failing = async (name: string, args: Record<string, unknown>) =>
      name === 'service_ai_job_fail'
        ? { data: null, error: { code: '08006', message: 'down' } }
        : money.rpc(name, args);
    const { client } = model(new Error('network'));
    const error = await planInsertsJob(job(), {
      userId: USER,
      callerRpc: access(true),
      serviceRpc: failing,
      client
    }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'MODEL_UNAVAILABLE', details: { refunded: false } });
    const before = await planInsertsJob(job(), {
      userId: USER,
      callerRpc: access(true),
      serviceRpc: ledger().rpc,
      client: null
    }).catch((caught: unknown) => caught);
    expect(before).toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    expect((before as TeamFunctionError).details).toBeUndefined();
  });

  it('tells a second request for a running key to ask again', async () => {
    const money = ledger();
    await money.rpc('service_ai_job_claim_units', {
      p_user: USER,
      p_feature: 'video_inserts',
      p_op_key: 'video_inserts:job-00000001',
      p_subject: 'f'.repeat(64),
      p_units: 3,
      p_full_price: 4,
      p_unit_price: 1,
      p_expected_price: 4
    });
    const { client } = model({});
    const error = await planInsertsJob(job(), {
      userId: USER,
      callerRpc: access(true),
      serviceRpc: money.rpc,
      client
    }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT', retryable: true });
  });

  it('refuses a person without a bought space before the model and the money', async () => {
    const { client, calls } = model({});
    const money = ledger();
    const balance = money.balance();
    const deps = { userId: USER, serviceRpc: money.rpc, client };
    await expect(
      planInsertsJob(job(), { ...deps, callerRpc: access(false) })
    ).rejects.toMatchObject({
      code: 'PERMISSION_DENIED'
    });
    // Nobody to ask as: it cannot be told, and nothing is spent on a guess.
    await expect(planInsertsJob(job(), deps)).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    expect(calls).toHaveLength(0);
    expect(money.jobs.size).toBe(0);
    expect(money.balance()).toBe(balance);
  });
});
