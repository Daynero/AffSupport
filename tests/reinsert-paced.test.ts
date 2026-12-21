import { describe, expect, it } from 'vitest';
import { PACED_SLICE_MS, runPaced } from '../apps/agent/src/reinsert/paced.js';
import {
  CUT_FRAME_BYTES,
  refineSlots,
  refineSlotsSteps,
  type SegmentLabel
} from '../packages/shared/src/reinsert/index.js';

/** Work that holds the thread for about `ms` and does nothing else. */
function busy(ms: number) {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    /* Holding the thread is the point. */
  }
}

/** The longest the thread was held between two turns of the event loop while `work` ran. */
async function longestHold<T>(
  work: () => Promise<T>
): Promise<{ value: T; hold: number; turns: number }> {
  let last = performance.now();
  let hold = 0;
  let turns = 0;
  const ticker = setInterval(() => {
    const now = performance.now();
    hold = Math.max(hold, now - last);
    last = now;
    turns += 1;
  }, 1);
  try {
    const value = await work();
    hold = Math.max(hold, performance.now() - last);
    return { value, hold, turns };
  } finally {
    clearInterval(ticker);
  }
}

describe('work done in turns with the rest of the program (2026-12-21)', () => {
  it('lets the event loop through while half a second of work runs', async () => {
    function* halfSecond(): Generator<void, string, void> {
      for (let i = 0; i < 250; i += 1) {
        busy(2);
        yield;
      }
      return 'done';
    }
    const { value, hold, turns } = await longestHold(() =>
      runPaced(halfSecond(), new AbortController().signal)
    );
    expect(value).toBe('done');
    // The program answered many times meanwhile, and never kept anyone a second.
    expect(turns).toBeGreaterThan(10);
    expect(hold).toBeLessThan(1000);
  });

  it('hears a stop between two slices, and the work does nothing more', async () => {
    const controller = new AbortController();
    let done = 0;
    let closed = false;
    function* work(): Generator<void, string, void> {
      try {
        for (let i = 0; i < 100_000; i += 1) {
          busy(1);
          done += 1;
          if (done === 40) controller.abort(new Error('STOPPED'));
          yield;
        }
        return 'finished';
      } finally {
        closed = true;
      }
    }
    await expect(runPaced(work(), controller.signal)).rejects.toThrow('STOPPED');
    // One slice at most after the stop.
    expect(done).toBeLessThan(40 + PACED_SLICE_MS * 4);
    expect(closed).toBe(true);
  });

  it('refines a video without holding the thread, with the result of one go', async () => {
    // The presenter for ten seconds, then an insert of two, five times over: a minute.
    const main = 300;
    const insert = 60;
    const flat = new Uint8Array(CUT_FRAME_BYTES);
    const input = {
      fps: 30,
      frames: 5 * (main + insert),
      segments: Array.from({ length: 10 }, (_, i) => {
        const start = Math.floor(i / 2) * (main + insert) + (i % 2) * main;
        const frames = i % 2 === 0 ? main : insert;
        return { i, start, end: start + frames, frames, tail: false };
      }),
      labels: new Map<number, SegmentLabel>(
        Array.from({ length: 10 }, (_, i) => [i, i % 2 === 0 ? 'main' : 'insert'])
      ),
      frameAt: (n: number) => {
        const at = n % (main + insert);
        return flat.fill(at < main ? 100 + (n % 3) : 200 + Math.floor(n / (main + insert)));
      },
      // Without the shortcuts, so there is work enough to be in the way.
      plain: true
    };
    const { value, hold, turns } = await longestHold(() =>
      runPaced(refineSlotsSteps(input), new AbortController().signal)
    );
    // Whoever asked the program something meanwhile had the answer within a second.
    expect(turns).toBeGreaterThan(10);
    expect(hold).toBeLessThan(1000);
    expect(value).toEqual(refineSlots(input));
    expect(value.slots).toHaveLength(5);
    // The work is run twice here (in turns, then in one go) and is slow on purpose: under
    // coverage on a shared runner the default five seconds are not enough for it.
  }, 60_000);
});
