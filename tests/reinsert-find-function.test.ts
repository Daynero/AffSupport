import { describe, expect, it } from 'vitest';
import { reinsertFindPrice } from '@video-compressor/shared';
import {
  findInsertsJob,
  parseReinsertFindJob,
  REINSERT_MODEL,
  type ReinsertFindJob
} from '../supabase/functions/reinsert-find/handler';
import type {
  ClaudeClient,
  ClaudeRawResult,
  ClaudeRequest
} from '../supabase/functions/_shared/claude';
import { TeamFunctionError } from '../supabase/functions/_shared/errors';

/** The answer of `get_my_space_access` to a person with a bought space, and to one without. */
const access = (bought: boolean) => async () => ({
  data: { mode: 'workspace', canCreate: bought, teams: [], pendingTariff: null },
  error: null
});

const USER = '64900000-0000-4000-8000-000000000002';

const body = {
  durationMs: 70_000,
  frames: [
    { n: 7, jpeg: 'QUFB' },
    { n: 2, jpeg: 'QkJC' },
    { n: 9, jpeg: 'Q0ND' }
  ],
  jobKey: 'find-00000001',
  expectedPrice: 3,
  priceVersion: 'v1'
};

const answer = JSON.stringify({
  presenter: 'a man at a desk',
  frames: [
    { n: 2, kind: 'insert' },
    { n: 7, kind: 'main' },
    { n: 9, kind: 'card' }
  ]
});

function model(reply: Partial<ClaudeRawResult> | Error) {
  const calls: ClaudeRequest[] = [];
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
    { user: string; state: string; result?: unknown; price: number; subject: unknown }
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
          const paid = same.find(entry => entry.state === 'done');
          if (paid) return { data: { state: 'done', result: paid.result }, error: null };
          const price = Number(args.p_full_price);
          if (price > Number(args.p_expected_price))
            return { data: { state: 'price', price }, error: null };
          jobs.set(key, {
            user: String(args.p_user),
            state: 'running',
            price,
            subject: args.p_subject
          });
          return { data: { state: 'claimed', price, result: null }, error: null };
        }
        if (row.user !== args.p_user || row.subject !== args.p_subject)
          return { data: null, error: { message: 'KEY_REUSED' } };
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

const job = (overrides: Record<string, unknown> = {}): ReinsertFindJob =>
  parseReinsertFindJob({ ...body, ...overrides });

async function code(promise: Promise<unknown>): Promise<string> {
  return promise.then(
    () => 'ok',
    (error: unknown) => (error instanceof TeamFunctionError ? error.code : String(error))
  );
}

describe('reinsert-find request', () => {
  it('takes the pictures as sent and refuses a bad body or job key', () => {
    expect(job().find.frames.map(frame => frame.n)).toEqual([7, 2, 9]);
    for (const bad of [{ jobKey: 'short' }, { frames: [] }, { durationMs: 0 }]) {
      expect(() => job(bad)).toThrow(TeamFunctionError);
    }
    expect(() => parseReinsertFindJob(null)).toThrow(TeamFunctionError);
  });
});

describe('reinsert-find paid in чарунки', () => {
  it('sends the pictures in the order of the frames and returns the labels', async () => {
    const { client, calls } = model({});
    const money = ledger();
    const result = await findInsertsJob(job(), {
      userId: USER,
      callerRpc: access(true),
      serviceRpc: money.rpc,
      client
    });
    expect(reinsertFindPrice(70_000)).toBe(3);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.model).toBe(REINSERT_MODEL);
    expect(calls[0]!.model).toBe('claude-haiku-5-5');
    expect(calls[0]!.images).toEqual([
      { mediaType: 'image/jpeg', data: 'QUFB', label: 'Frame 7' },
      { mediaType: 'image/jpeg', data: 'QkJC', label: 'Frame 2' },
      { mediaType: 'image/jpeg', data: 'Q0ND', label: 'Frame 9' }
    ]);
    expect(calls[0]!.user).toBe('Label every frame.');
    expect(result).toMatchObject({
      presenter: 'a man at a desk',
      labels: [
        { n: 7, kind: 'main' },
        { n: 2, kind: 'insert' },
        { n: 9, kind: 'card' }
      ],
      price: 3,
      reused: false
    });
    expect(money.balance()).toBe(97);
  });

  it('gives the kept answer back for free on a replay of the same job key', async () => {
    const { client, calls } = model({});
    const money = ledger();
    const deps = { userId: USER, callerRpc: access(true), serviceRpc: money.rpc, client };
    await findInsertsJob(job(), deps);
    const again = await findInsertsJob(job(), deps);
    expect(again).toMatchObject({ price: 0, reused: true });
    expect(again.labels).toHaveLength(3);
    expect(calls).toHaveLength(1);
    expect(money.balance()).toBe(97);
  });

  it('answers the same pictures again for nothing under another key, and charges for others', async () => {
    const { client, calls } = model({});
    const money = ledger();
    const deps = { userId: USER, callerRpc: access(true), serviceRpc: money.rpc, client };
    // The button may say «no price» only of what was paid for: here nothing was.
    expect(await code(findInsertsJob(job({ expectedPrice: 0 }), deps))).toBe('PRICE_CHANGED');
    expect(money.balance()).toBe(100);
    await findInsertsJob(job(), deps);
    const again = await findInsertsJob(job({ jobKey: 'find-00000002', expectedPrice: 0 }), deps);
    expect(again).toMatchObject({ price: 0, reused: true, presenter: 'a man at a desk' });
    expect(calls).toHaveLength(1);
    expect(money.balance()).toBe(97);
    // One picture of another content is another search, and so is another person's.
    const frames = [...body.frames.slice(0, 2), { n: 9, jpeg: 'RERE' }];
    const other = { jobKey: 'find-00000003', expectedPrice: 0 };
    expect(await code(findInsertsJob(job({ ...other, frames }), deps))).toBe('PRICE_CHANGED');
    const stranger = { ...deps, userId: '64900000-0000-4000-8000-000000000003' };
    expect(await code(findInsertsJob(job(other), stranger))).toBe('PRICE_CHANGED');
    expect(money.balance()).toBe(97);
  });

  it('refuses a stale label, an old client and a missing model before charging', async () => {
    const money = ledger();
    const { client } = model({});
    const deps = { userId: USER, callerRpc: access(true), serviceRpc: money.rpc, client };
    expect(await code(findInsertsJob(job({ expectedPrice: 2 }), deps))).toBe('PRICE_CHANGED');
    expect(await code(findInsertsJob(job({ priceVersion: 'v0' }), deps))).toBe('PRICE_CHANGED');
    expect(await code(findInsertsJob(job({ expectedPrice: undefined }), deps))).toBe(
      'CLIENT_UPGRADE'
    );
    expect(await code(findInsertsJob(job(), { ...deps, client: null }))).toBe('MODEL_UNAVAILABLE');
    // Only the stale label reached the journal, which names the price; it wrote nothing.
    expect(money.calls).toEqual(['service_ai_job_claim_units']);
    expect(money.jobs.size).toBe(0);
    expect(money.balance()).toBe(100);
  });

  it('keeps the key free when there are not enough credits', async () => {
    const money = ledger({ refuse: 'INSUFFICIENT_CREDITS' });
    const { client, calls } = model({});
    const error = await findInsertsJob(job(), {
      userId: USER,
      callerRpc: access(true),
      serviceRpc: money.rpc,
      client
    }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'INSUFFICIENT_CREDITS' });
    expect(calls).toHaveLength(0);
    expect(money.jobs.size).toBe(0);
  });

  it('gives the money back when an answer lacks a label, has an extra one or the model fails', async () => {
    const short = JSON.stringify({
      presenter: 'x',
      frames: [
        { n: 7, kind: 'main' },
        { n: 2, kind: 'insert' }
      ]
    });
    const extra = JSON.stringify({
      presenter: 'x',
      frames: [2, 7, 9, 11].map(n => ({ n, kind: 'main' }))
    });
    for (const [reply, expected] of [
      [{ text: short }, 'MODEL_OUTPUT_REJECTED'],
      [{ text: extra }, 'MODEL_OUTPUT_REJECTED'],
      [{ stopReason: 'refusal', text: null }, 'MODEL_OUTPUT_REJECTED'],
      [{ stopReason: 'max_tokens', text: '{' }, 'MODEL_OUTPUT_REJECTED'],
      [new Error('network'), 'MODEL_UNAVAILABLE']
    ] as const) {
      const money = ledger();
      const { client } = model(reply as Partial<ClaudeRawResult> | Error);
      const deps = { userId: USER, callerRpc: access(true), serviceRpc: money.rpc, client };
      const error = await findInsertsJob(job(), deps).catch((caught: unknown) => caught);
      expect(error).toMatchObject({ code: expected, details: { refunded: true } });
      expect(money.balance()).toBe(100);
      expect(await code(findInsertsJob(job(), deps))).toBe('KEY_REUSED');
    }
  });

  it('refuses a person without a bought space before the model and the money', async () => {
    const { client, calls } = model({});
    const money = ledger();
    const balance = money.balance();
    const deps = { userId: USER, serviceRpc: money.rpc, client };
    await expect(
      findInsertsJob(job(), { ...deps, callerRpc: access(false) })
    ).rejects.toMatchObject({
      code: 'PERMISSION_DENIED'
    });
    // Nobody to ask as: it cannot be told, and nothing is spent on a guess.
    await expect(findInsertsJob(job(), deps)).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    expect(calls).toHaveLength(0);
    expect(money.jobs.size).toBe(0);
    expect(money.balance()).toBe(balance);
  });
});
