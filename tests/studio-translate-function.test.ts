import { describe, expect, it } from 'vitest';
import type { ShadowAsk } from '@video-compressor/shared';
import { shadowAskPrice } from '@video-compressor/shared';
import { createFakeClient } from '../supabase/functions/transcript-translate/fake-provider';
import { userPrompt } from '../supabase/functions/transcript-translate/translate';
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
  const [, asked] = /Translate (?:only )?lines ([\d–, ]+) \(/u.exec(request.user)!;
  const [from, to] = asked!.split('–').map(Number);
  const wanted = new Set(asked!.split(', ').map(Number));
  const lines = [...request.user.matchAll(/^(\d+)\. (.*)$/gmu)]
    .filter(({ 1: at }) => (to ? Number(at) >= from! && Number(at) <= to : wanted.has(Number(at))))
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
    expect(job.calls).toHaveLength(1);
    expect(job.calls[0]!.user).toContain('3. Üç.');
    expect(job.calls[0]!.user).toContain('Translate only lines 2, 5 (2 lines).');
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

  it('makes as many calls as the size of what is paid for, however it is scattered', () => {
    expect(shadowChunks({ ...ask, wanted: [0, 1, 3] })).toEqual([[0, 1, 3]]);
    const letters = Array.from({ length: 1_000 }, () => 'a');
    const scattered = letters.map((_, at) => at).filter(at => at % 2 === 0);
    expect(shadowChunks({ ...ask, lines: letters, wanted: scattered })).toHaveLength(1);
    const long = Array.from({ length: 30 }, () => 'a'.repeat(299));
    const chunks = shadowChunks({ ...ask, lines: long, wanted: long.map((_, at) => at) });
    expect(chunks.map(chunk => chunk.length)).toEqual([5, 5, 5, 5, 5, 5]);
    expect(chunks.flat()).toEqual(long.map((_, at) => at));
  });

  it('is understood by the beta stand-in, scattered or not', async () => {
    const client = createFakeClient('fake', 1);
    const said = async (wanted: number[]) =>
      (
        await client.create(
          { system: 'Ukrainian (uk)', user: userPrompt(ask.lines, wanted, null) } as ClaudeRequest,
          new AbortController().signal
        )
      ).text;
    expect(JSON.parse((await said([1, 4]))!)).toEqual({ translations: ['[uk] İki.', '[uk] Beş.'] });
    expect(JSON.parse((await said([0, 1]))!).translations).toHaveLength(2);
  });
});
