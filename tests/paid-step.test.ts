import { describe, expect, it } from 'vitest';
import { runPaidStep, type PaidStep } from '../supabase/functions/_shared/paid-step';
import type { ClaudeClient, ClaudeRequest } from '../supabase/functions/_shared/claude';

const request: ClaudeRequest = {
  model: 'claude-haiku-5-5',
  effort: 'low',
  system: 's',
  user: 'first',
  schema: {},
  maxTokens: 100
};

function run(
  answer: PaidStep<{ said: unknown }>['answer'],
  over: Partial<PaidStep<{ said: unknown }>> = {}
) {
  const asked: string[] = [];
  const rpcs: string[] = [];
  const kept: unknown[] = [];
  const client: ClaudeClient = {
    create: async sent => {
      asked.push(sent.user);
      return {
        stopReason: 'end_turn',
        text: JSON.stringify(sent.user),
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }
      };
    }
  };
  const done = runPaidStep<{ said: unknown }>(
    {
      feature: 'clip_looks',
      jobKey: 'paid-0000001',
      price: 1,
      expectedPrice: 1,
      priceVersion: 'v1',
      request,
      maxInputTokens: 10,
      read: said => ({ said }),
      revive: () => ({ said: null }),
      ...(answer ? { answer } : {}),
      ...over
    },
    {
      userId: 'u',
      callerRpc: async () => ({
        data: { mode: 'workspace', canCreate: true, teams: [], pendingTariff: null },
        error: null
      }),
      serviceRpc: async (name, args) => {
        rpcs.push(name);
        if (name.startsWith('service_ai_job_finish')) kept.push([name, args]);
        return { data: name === 'service_ai_job_claim' ? { state: 'claimed' } : {}, error: null };
      },
      client
    }
  );
  const usage = () => rpcs.filter(name => name === 'service_ai_usage_record_v2').length;
  return { done, asked, rpcs, kept, usage };
}

describe('paid step', () => {
  it('asks its request once when the step has no asking of its own', async () => {
    const step = run(undefined);
    await expect(step.done).resolves.toMatchObject({ result: { said: 'first' }, price: 1 });
    expect(step.asked).toEqual(['first']);
    expect(step.usage()).toBe(1);
  });

  it('lets a step ask several times, records every call and refunds its failure', async () => {
    const two = run(async ask => {
      const answers = [await ask({ ...request, user: 'a' }), await ask({ ...request, user: 'b' })];
      return { ok: true, value: answers.map(one => (one.ok ? one.value : null)) };
    });
    await expect(two.done).resolves.toMatchObject({ result: { said: ['a', 'b'] } });
    expect(two.asked).toEqual(['a', 'b']);
    expect(two.usage()).toBe(2);

    const failed = run(async () => ({ ok: false, reason: 'unavailable' }));
    await expect(failed.done).rejects.toMatchObject({
      code: 'MODEL_UNAVAILABLE',
      details: { refunded: true }
    });
    expect(failed.rpcs).toContain('service_ai_job_fail');
  });

  it('charges less than the price for a part of the job, and the price for the whole', async () => {
    const op = { p_op_key: 'clip_looks:paid-0000001', p_result: { said: 'first' } };
    const three = { price: 3, expectedPrice: 3 };
    const part = run(undefined, { ...three, charged: () => 1 });
    await expect(part.done).resolves.toMatchObject({ price: 1 });
    // Kept and given back in one step: one without the other would be paid for, or free.
    expect(part.kept).toEqual([
      ['service_ai_job_finish_part', { p_user: 'u', p_charge: 1, ...op }]
    ]);

    const whole = run(undefined, { ...three, charged: () => 3 });
    await expect(whole.done).resolves.toMatchObject({ price: 3 });
    expect(whole.kept).toEqual([['service_ai_job_finish', op]]);

    // Never more than the button said, and never nothing: that would be a failure.
    await expect(run(undefined, { ...three, charged: () => 9 }).done).resolves.toMatchObject({
      price: 3
    });
    await expect(run(undefined, { ...three, charged: () => 0 }).done).resolves.toMatchObject({
      price: 1
    });
  });
});
