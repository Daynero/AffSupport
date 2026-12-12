import { describe, expect, it } from 'vitest';
import {
  INSERTS_PLAN_MODEL,
  InsertsPlanError,
  insertsPlanParams,
  parseInsertsPlanRequest,
  planInserts,
  type InsertsMessagesClient
} from '../supabase/functions/inserts-plan/handler';

const request = {
  folders: [{ name: 'гроші' }, { name: 'ліки', description: 'таблетки, аптека' }],
  slots: [
    { index: 0, phrase: 'я заробив перші гроші' },
    { index: 1, phrase: 'лікар сказав пити воду' },
    { index: 2, phrase: 'і от що сталося' }
  ],
  wish: 'гроші 70 ліки 30'
};

function client(reply: { stop_reason: string | null; text?: string } | Error) {
  const calls: Record<string, unknown>[] = [];
  const fake: InsertsMessagesClient = {
    beta: {
      messages: {
        create: async params => {
          calls.push(params);
          if (reply instanceof Error) throw reply;
          return {
            stop_reason: reply.stop_reason,
            content: reply.text === undefined ? [] : [{ type: 'text', text: reply.text }]
          };
        }
      }
    }
  };
  return { fake, calls };
}

describe('inserts-plan request', () => {
  it('bounds and cleans what the caller sent', () => {
    const parsed = parseInsertsPlanRequest({
      folders: [{ name: '  гроші ' }, { name: 'гроші' }, { name: '' }, 'junk'],
      slots: [{ index: 0, phrase: 'x'.repeat(5000) }, { index: -1 }, { index: 1.5 }],
      wish: '  еротика   70 ',
      extra: 'ignored'
    });
    expect(parsed.folders).toEqual([{ name: 'гроші' }]);
    expect(parsed.slots).toHaveLength(1);
    expect(parsed.slots[0]!.phrase.length).toBeLessThanOrEqual(400);
    expect(parsed.wish).toBe('еротика 70');
  });

  it('refuses a request with no folders or no slots', () => {
    expect(() => parseInsertsPlanRequest({ folders: [], slots: [{ index: 0 }] })).toThrow(
      InsertsPlanError
    );
    expect(() => parseInsertsPlanRequest(null)).toThrow(InsertsPlanError);
  });

  it('asks for strict JSON with a server-side fallback on refusal', () => {
    const params = insertsPlanParams(request);
    expect(params.model).toBe(INSERTS_PLAN_MODEL);
    expect(params.fallbacks).toBe('default');
    expect(params.betas).toEqual(['server-side-fallback-2026-07-01']);
    expect((params.output_config as { format: { type: string } }).format.type).toBe('json_schema');
    expect(params).not.toHaveProperty('thinking');
  });
});

describe('inserts-plan answer', () => {
  it('returns only listed folders and requested slots', async () => {
    const { fake, calls } = client({
      stop_reason: 'end_turn',
      text: JSON.stringify({
        slots: [
          { index: 0, folder: 'Гроші', kind: 'theme' },
          { index: 1, folder: 'ліки', kind: 'theme' },
          { index: 2, folder: 'фантазія', kind: 'theme' }
        ],
        wish: [
          { folder: 'гроші', share: 70 },
          { folder: 'ліки', share: 30 }
        ]
      })
    });
    const plan = await planInserts(request, fake);
    expect(calls).toHaveLength(1);
    expect(plan.slots).toEqual([
      { index: 0, folder: 'гроші', kind: 'theme' },
      { index: 1, folder: 'ліки', kind: 'theme' },
      { index: 2, folder: '', kind: 'fill' }
    ]);
    expect(plan.wish).toHaveLength(2);
  });

  it('reports a refusal, a cut-off answer, bad JSON and a failed call distinctly', async () => {
    const code = (promise: Promise<unknown>) =>
      promise.then(
        () => 'ok',
        (error: InsertsPlanError) => error.code
      );
    expect(await code(planInserts(request, client({ stop_reason: 'refusal' }).fake))).toBe(
      'INSERTS_AI_REFUSED'
    );
    expect(
      await code(planInserts(request, client({ stop_reason: 'max_tokens', text: '{' }).fake))
    ).toBe('INSERTS_AI_INVALID_RESPONSE');
    expect(
      await code(planInserts(request, client({ stop_reason: 'end_turn', text: 'not json' }).fake))
    ).toBe('INSERTS_AI_INVALID_RESPONSE');
    expect(await code(planInserts(request, client(new Error('network')).fake))).toBe(
      'INSERTS_AI_UNAVAILABLE'
    );
  });
});
