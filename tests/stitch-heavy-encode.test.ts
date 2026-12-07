import { describe, expect, it } from 'vitest';
import { heavyEncodeTurn } from '../apps/agent/src/stitcher/heavy-encode';

/**
 * Several re-stitch runs are with the agent at once now. The steps that re-encode a whole video
 * (a body recovery, an HEVC conversion) take turns: each already uses every thread it may.
 */

function held() {
  let release = () => {};
  const promise = new Promise<void>(resolve => (release = resolve));
  return { promise, release };
}
const settle = async () => {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
};

describe('whole-video encodes take turns', () => {
  it('runs one at a time, in the order they asked', async () => {
    const order: string[] = [];
    const gates = [held(), held(), held()];
    const runs = gates.map((gate, index) =>
      heavyEncodeTurn(undefined, async () => {
        order.push(`start ${index}`);
        await gate.promise;
        order.push(`end ${index}`);
        return index;
      })
    );
    await settle();
    expect(order).toEqual(['start 0']);
    gates[0]!.release();
    await settle();
    expect(order).toEqual(['start 0', 'end 0', 'start 1']);
    gates[1]!.release();
    gates[2]!.release();
    expect(await Promise.all(runs)).toEqual([0, 1, 2]);
    expect(order).toEqual(['start 0', 'end 0', 'start 1', 'end 1', 'start 2', 'end 2']);
  });

  it('lets the next one in after one that failed', async () => {
    const failed = heavyEncodeTurn(undefined, async () => {
      throw new Error('ENCODE_FAILED');
    });
    const next = heavyEncodeTurn(undefined, async () => 'made');
    await expect(failed).rejects.toThrow('ENCODE_FAILED');
    expect(await next).toBe('made');
  });

  it('gives up a wait when its run is cancelled, without letting the one behind it jump in', async () => {
    const order: string[] = [];
    const first = held();
    const running = heavyEncodeTurn(undefined, async () => {
      order.push('first');
      await first.promise;
    });
    const cancel = new AbortController();
    const waiting = heavyEncodeTurn(cancel.signal, async () => {
      order.push('cancelled one ran');
    });
    const behind = heavyEncodeTurn(undefined, async () => {
      order.push('behind');
    });
    await settle();
    cancel.abort(new Error('PROCESS_CANCELED'));
    // Its work never starts, and it does not wait for the encode in front of it to end.
    expect(await waiting).toBeNull();
    await settle();
    // The one behind still waits for the encode that is really running.
    expect(order).toEqual(['first']);
    first.release();
    await Promise.all([running, behind]);
    expect(order).toEqual(['first', 'behind']);
  });

  it('never starts work for a run that was cancelled before its turn came', async () => {
    const cancel = new AbortController();
    cancel.abort();
    let ran = false;
    expect(
      await heavyEncodeTurn(cancel.signal, async () => {
        ran = true;
      })
    ).toBeNull();
    expect(ran).toBe(false);
    expect(await heavyEncodeTurn(undefined, async () => 'next')).toBe('next');
  });
});
