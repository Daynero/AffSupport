// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { overLink } from '../apps/web/src/api/over-link';
import {
  analyzeVoiceover,
  scanReinsert,
  type ReinsertScanHandlers
} from '../apps/web/src/inserts/api';

/*
 * Soty restarted while it was reading a voiceover or looking for the old inserts. It is back, it
 * answers, and it knows nothing of the job: 404. That is the break in the link, not a refusal,
 * and the work begins again. Only `fetch` is played here; the client is the page's own.
 */

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  });
const forgotten = () => json({ error: 'NOT_FOUND' }, 404);

/** The requests the page made, and what the app answers to each kind of them in turn. */
function app(answers: Record<string, (() => Response)[]>) {
  const asked: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const line = `${init?.method ?? 'GET'} ${new URL(url).pathname}`;
      asked.push(line);
      const next = answers[line]?.shift();
      if (!next) throw new Error(`not expected: ${line}`);
      return next();
    })
  );
  return asked;
}

const transfer = { transferUrl: 'https://files.test/x', grant: 'grant' } as never;

describe('a job the restarted Soty does not know', () => {
  // Only the waits are played: reading a response's body needs the real rest.
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
  beforeEach(() => localStorage.setItem('agentToken', 'a'.repeat(64)));
  afterEach(() => {
    localStorage.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('reads the voiceover again', async () => {
    const asked = app({
      'POST /api/inserts/analyze': [() => json({ id: 'a1' }), () => json({ id: 'a2' })],
      'GET /api/inserts/analyze/a1': [
        () => json({ state: 'running', stage: 'listening', progress: 0.4 }),
        forgotten
      ],
      'GET /api/inserts/analyze/a2': [() => json({ state: 'done', analysis: { words: [] } })]
    });
    const signal = new AbortController().signal;
    const result = overLink(
      () => analyzeVoiceover({ contentKey: 'c', transfer }, () => undefined, signal),
      { signal }
    );
    result.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(result).resolves.toEqual({ words: [] });
    expect(asked.filter(line => line === 'POST /api/inserts/analyze')).toHaveLength(2);
  });

  it.each(['while looking', 'when the answers are brought'])(
    'looks for the old inserts again, forgotten %s',
    async moment => {
      const asking = () => json({ state: 'asking', grid: {}, durationMs: 1, frames: [] });
      const found = { version: 1, slots: [] };
      const asked = app({
        'POST /api/reinsert/scan': [() => json({ id: 's1' }), () => json({ id: 's2' })],
        'GET /api/reinsert/scan/s1': [moment === 'while looking' ? forgotten : asking],
        'POST /api/reinsert/scan/s1/labels': [forgotten],
        'GET /api/reinsert/scan/s2': [() => json({ state: 'done', found })]
      });
      const signal = new AbortController().signal;
      const handlers = {
        onProgress: () => undefined,
        ask: async () => []
      } as unknown as ReinsertScanHandlers;
      const result = overLink(() => scanReinsert({ contentKey: 'c', transfer }, handlers, signal), {
        signal
      });
      result.catch(() => undefined);
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(result).resolves.toEqual(found);
      expect(asked.filter(line => line === 'POST /api/reinsert/scan')).toHaveLength(2);
    }
  );

  it('a stop does not wait for the model: the search ends at once, its late answer goes nowhere', async () => {
    const asked = app({
      'POST /api/reinsert/scan': [() => json({ id: 's1' })],
      'GET /api/reinsert/scan/s1': [
        () => json({ state: 'asking', grid: {}, durationMs: 1, frames: [] })
      ],
      'POST /api/reinsert/scan/s1/cancel': [() => json({})]
    });
    const stopping = new AbortController();
    let answer!: (labels: never[]) => void;
    const ask = vi.fn(() => new Promise<never[]>(resolve => (answer = resolve)));
    const handlers = { onProgress: () => undefined, ask } as unknown as ReinsertScanHandlers;
    const result = scanReinsert({ contentKey: 'c', transfer }, handlers, stopping.signal);
    result.catch(() => undefined);
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    stopping.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    answer([]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(asked).toContain('POST /api/reinsert/scan/s1/cancel');
    expect(asked).not.toContain('POST /api/reinsert/scan/s1/labels');
  });

  it.each([
    ['asking', undefined],
    ['failed', 'CONNECTION_FAILED']
  ])('says after a wait whether the answer is wanted yet: %s', async (state, error) => {
    const asking = () => json({ state: 'asking', grid: {}, durationMs: 1, frames: [] });
    app({
      'POST /api/reinsert/scan': [() => json({ id: 's1' })],
      'GET /api/reinsert/scan/s1': [
        asking,
        state === 'asking'
          ? asking
          : () => json({ state: 'failed', errorCode: 'REINSERT_ASK_TIMEOUT' }),
        () => json({ state: 'done', found: { slots: [] } })
      ],
      'POST /api/reinsert/scan/s1/labels': [() => json({})]
    });
    let paid = 0;
    const handlers: ReinsertScanHandlers = {
      onProgress: () => undefined,
      ask: async (_, stillAsked) => {
        await stillAsked();
        paid++;
        return [];
      }
    };
    const signal = new AbortController().signal;
    const result = scanReinsert({ contentKey: 'c', transfer }, handlers, signal);
    result.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(5_000);
    if (error) await expect(result).rejects.toThrow(error);
    else await expect(result).resolves.toEqual({ slots: [] });
    expect(paid).toBe(error ? 0 : 1);
  });

  it('does not take another refusal for a restart', async () => {
    const asked = app({
      'POST /api/inserts/analyze': [() => json({ id: 'a1' })],
      'GET /api/inserts/analyze/a1': [() => json({ error: 'AGENT_UPDATE_REQUIRED' }, 409)]
    });
    const signal = new AbortController().signal;
    const result = overLink(
      () => analyzeVoiceover({ contentKey: 'c', transfer }, () => undefined, signal),
      { signal }
    );
    result.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(result).rejects.toThrow('AGENT_UPDATE_REQUIRED');
    expect(asked).toHaveLength(2);
  });
});
