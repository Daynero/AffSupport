import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AI_PRICE_VERSION } from '@video-compressor/shared';
import { askPaid, paidFailure, paidJobKey, type PaidJob } from '../apps/web/src/studio/ai/paidStep';

const ask = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/api/team', () => ({ invokeTeamFunction: ask }));
beforeEach(() => ask.mockReset());

const job: PaidJob = {
  fn: 'inserts-plan',
  price: 3,
  body: { wish: 'a', variations: 2 },
  about: ['space', 'video']
};

describe('a paid step', () => {
  it('has one key for one thing that is paid for, and another for any other', async () => {
    const key = await paidJobKey(job);
    expect(key).toMatch(/^[A-Za-z0-9_-]{8,100}$/u);
    expect(await paidJobKey({ ...job, body: { ...job.body } })).toBe(key);
    const others = await Promise.all([
      paidJobKey({ ...job, body: { ...job.body, wish: 'b' } }),
      paidJobKey({ ...job, about: ['space', 'another'] }),
      paidJobKey({ ...job, fn: 'other' }),
      paidJobKey({ ...job, price: 4 }),
      paidJobKey(job, 'salt')
    ]);
    expect(new Set([key, ...others]).size).toBe(6);
  });

  it('sends the price the button said, its key, and not what it is about', async () => {
    ask.mockResolvedValue({ price: 3, reused: false });
    await askPaid(job);
    expect(ask).toHaveBeenCalledWith(
      'inserts-plan',
      {
        wish: 'a',
        variations: 2,
        jobKey: await paidJobKey(job),
        expectedPrice: 3,
        priceVersion: AI_PRICE_VERSION
      },
      expect.any(Function)
    );
    const fits = ask.mock.calls[0][2] as (answer: unknown) => boolean;
    expect([fits({ price: 0, reused: true }), fits({ price: 0 }), fits(null)]).toEqual([
      true,
      false,
      false
    ]);
  });

  it('takes another key only when the server says the old one is spent', () => {
    expect(paidFailure('MODEL_UNAVAILABLE', { refunded: true })).toEqual({
      copy: 'aiUnavailable',
      freshKey: true
    });
    expect(paidFailure('MODEL_OUTPUT_REJECTED', { refunded: true })).toEqual({
      copy: 'aiRejected',
      freshKey: true
    });
    expect(paidFailure('KEY_REUSED')).toEqual({ copy: 'aiSpent', freshKey: true });
    // Nothing said to be refunded: no word of a refund, and the key stays for the server to settle.
    for (const code of ['MODEL_UNAVAILABLE', 'MODEL_OUTPUT_REJECTED'])
      for (const details of [undefined, null, {}, { refunded: false }])
        expect(paidFailure(code, details)).toEqual({ copy: 'aiUnavailableRetry', freshKey: false });
    expect(paidFailure('IDEMPOTENCY_CONFLICT')).toEqual({ copy: 'aiBusy', freshKey: false });
    expect(paidFailure('INSUFFICIENT_CREDITS')).toEqual({ copy: null, freshKey: false });
    expect(paidFailure(null)).toEqual({ copy: null, freshKey: false });
  });
});
