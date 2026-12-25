import { describe, expect, it } from 'vitest';
import type { ShadowAsk } from '@video-compressor/shared';
import { shadowAskPrice } from '@video-compressor/shared';
import type { ClaudeClient, ClaudeRequest } from '../supabase/functions/_shared/claude';
import {
  parseStudioTranslateJob,
  shadowChunks,
  studioTranslateJob
} from '../supabase/functions/studio-translate/handler';

const TEAM = '11111111-1111-4111-8111-111111111111';
const ask: ShadowAsk = {
  language: 'uk',
  source: 'tr',
  lines: ['Bir.', 'İki.', 'Üç.', 'Dört.', 'Beş.'],
  wanted: [1, 4]
};
const price = shadowAskPrice(ask);
const body = {
  ...ask,
  teamId: TEAM,
  jobKey: 'shadow-0000001',
  expectedPrice: price,
  priceVersion: 'v1'
};

/** Answers each wanted line with «UK» before it, as the prompt numbers them. */
function translated(request: ClaudeRequest): string {
  const [, from, to] = /Translate lines (\d+)–(\d+)/u.exec(request.user)!;
  const lines = [...request.user.matchAll(/^(\d+)\. (.*)$/gmu)]
    .filter(line => Number(line[1]) >= Number(from) && Number(line[1]) <= Number(to))
    .map(line => `UK ${line[2]}`);
  return JSON.stringify({ translations: lines });
}

function run(
  over: {
    body?: object;
    member?: boolean;
    bought?: boolean;
    claim?: object;
    reply?: (request: ClaudeRequest) => string;
  } = {}
) {
  const calls: ClaudeRequest[] = [];
  const rpcs: [name: string, args: unknown][] = [];
  const client: ClaudeClient = {
    create: async request => {
      calls.push(request);
      return {
        stopReason: 'end_turn',
        text: (over.reply ?? translated)(request),
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }
      };
    }
  };
  const done = (async () =>
    studioTranslateJob(parseStudioTranslateJob({ ...body, ...over.body }), {
      userId: 'u',
      callerRpc: async name => ({
        data:
          name === 'get_my_space_access'
            ? {
                mode: over.bought === false ? 'none' : 'workspace',
                canCreate: over.bought !== false,
                teams: [],
                pendingTariff: null
              }
            : (over.member ?? true),
        error: null
      }),
      serviceRpc: async (name, args) => {
        rpcs.push([name, args]);
        return {
          data: name === 'service_ai_job_claim' ? (over.claim ?? { state: 'claimed' }) : {},
          error: null
        };
      },
      client
    }))();
  const named = (name: string) => rpcs.filter(([one]) => one === name).map(([, args]) => args);
  return { done, calls, rpcs, named };
}

describe('studio-translate', () => {
  it('translates the wanted sentences alone, each with the speech around it', async () => {
    const job = run();
    await expect(job.done).resolves.toMatchObject({
      translations: ['UK İki.', 'UK Beş.'],
      price,
      reused: false
    });
    expect(job.calls).toHaveLength(2);
    for (const call of job.calls) expect(call.user).toContain('3. Üç.');
    expect(JSON.stringify(job.named('service_ai_job_claim'))).toContain('studio:shadow-0000001');
    // The result the server keeps is the whole of it: nothing goes to a transcript or a project.
    const names = new Set(job.rpcs.map(([name]) => name));
    expect([...names].filter(name => !/^service_ai_/u.test(name))).toEqual([]);
  });

  it('asks nothing of the model and charges nothing without a bought space of theirs', async () => {
    for (const job of [run({ bought: false }), run({ member: false })]) {
      await expect(job.done).rejects.toBeTruthy();
      expect(job.calls).toEqual([]);
      expect(job.rpcs).toEqual([]);
    }
  });

  it('charges the price the button showed or nothing', async () => {
    const job = run({ body: { expectedPrice: price + 1 } });
    await expect(job.done).rejects.toMatchObject({ code: 'PRICE_CHANGED', details: { price } });
    expect(job.calls).toEqual([]);
  });

  it('gives the credits back when the model answers something else', async () => {
    const job = run({ reply: () => '{"translations":[]}' });
    await expect(job.done).rejects.toMatchObject({ details: { refunded: true } });
    expect(job.named('service_ai_job_finish')).toEqual([]);
    expect(job.named('service_ai_job_fail')).toHaveLength(1);
  });

  it('gives a paid answer again for free, and only to its own question', async () => {
    const first = run();
    await first.done;
    const [finish] = job(first);
    const again = run({ claim: { state: 'done', result: finish } });
    await expect(again.done).resolves.toMatchObject({
      translations: ['UK İki.', 'UK Beş.'],
      reused: true
    });
    expect(again.calls).toEqual([]);
    const other = run({
      claim: { state: 'done', result: finish },
      body: { lines: ['Bir.', 'Başka.', 'Üç.', 'Dört.', 'Beş.'] }
    });
    await expect(other.done).rejects.toMatchObject({ code: 'KEY_REUSED' });

    function job(run: typeof first) {
      return run
        .named('service_ai_job_finish')
        .map(args => (args as { p_result: unknown }).p_result);
    }
  });

  it('refuses a body that is not a question', () => {
    for (const wrong of [
      null,
      { ...body, teamId: 'x' },
      { ...body, jobKey: 'a b' },
      { ...body, lines: 'text' },
      { ...body, language: 'tlh' }
    ])
      expect(() => parseStudioTranslateJob(wrong)).toThrow();
  });

  it('asks for sentences that stand together in one call', () => {
    expect(shadowChunks({ ...ask, wanted: [0, 1, 3] })).toEqual([
      { start: 0, end: 2 },
      { start: 3, end: 4 }
    ]);
  });
});
