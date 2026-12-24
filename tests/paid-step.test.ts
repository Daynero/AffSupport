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

function run(answer: PaidStep<{ said: unknown }>['answer']) {
  const asked: string[] = [];
  const rpcs: string[] = [];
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
      ...(answer ? { answer } : {})
    },
    {
      userId: 'u',
      callerRpc: async () => ({
        data: { mode: 'workspace', canCreate: true, teams: [], pendingTariff: null },
        error: null
      }),
      serviceRpc: async name => {
        rpcs.push(name);
        return { data: name === 'service_ai_job_claim' ? { state: 'claimed' } : {}, error: null };
      },
      client
    }
  );
  const usage = () => rpcs.filter(name => name === 'service_ai_usage_record_v2').length;
  return { done, asked, rpcs, usage };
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
});
