import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeepAwake, WINDOWS_KEEP_AWAKE_SCRIPT } from '../apps/agent/src/power/keep-awake';

/**
 * Production 2026-11-26..12-03: Soty never asked the system to stay awake, so a computer left
 * working slept on its idle timer and the work stopped (229 catalog variants in one week).
 */
class FakeHelper extends EventEmitter {
  killed = false;
  stdinEnded = false;
  stdin = Object.assign(new EventEmitter(), {
    end: () => {
      this.stdinEnded = true;
    }
  });
  unref = vi.fn();
  kill = vi.fn(() => {
    this.killed = true;
    return true;
  });
}
function fixture(
  options: {
    enabled?: () => boolean;
    spawnThrows?: boolean;
    chosen?: boolean;
    persist?: (enabled: boolean) => Promise<void>;
    onChange?: () => void;
  } = {}
) {
  let working = false;
  const helpers: FakeHelper[] = [];
  const record = vi.fn();
  const keepAwake = new KeepAwake({
    working: () => working,
    enabled: options.enabled,
    chosen: options.chosen,
    persist: options.persist,
    onChange: options.onChange,
    spawnHelper: () => {
      if (options.spawnThrows) throw new Error('ENOENT');
      const helper = new FakeHelper();
      helpers.push(helper);
      return helper as unknown as ChildProcess;
    },
    record
  });
  return {
    keepAwake,
    helpers,
    record,
    work: (value: boolean) => {
      working = value;
    },
    states: () => record.mock.calls.map(([state]) => state as string)
  };
}
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('keeping the computer awake while Soty works', () => {
  it('asks nothing of the system while there is no work', () => {
    const f = fixture();
    f.keepAwake.start();
    vi.advanceTimersByTime(600_000);
    expect(f.helpers).toHaveLength(0);
    expect(f.keepAwake.holding()).toBe(false);
    f.keepAwake.stop();
  });

  it('holds from the first poll that sees work until a minute after the last one', () => {
    const f = fixture();
    f.keepAwake.start();
    f.work(true);
    vi.advanceTimersByTime(5_000);
    expect(f.helpers).toHaveLength(1);
    expect(f.keepAwake.holding()).toBe(true);
    // A long job is one helper, not one per poll.
    vi.advanceTimersByTime(3_600_000);
    expect(f.helpers).toHaveLength(1);
    f.work(false);
    vi.advanceTimersByTime(55_000);
    expect(f.keepAwake.holding()).toBe(true);
    vi.advanceTimersByTime(10_000);
    expect(f.keepAwake.holding()).toBe(false);
    expect(f.helpers[0]!.killed).toBe(true);
    expect(f.helpers[0]!.stdinEnded).toBe(true);
    expect(f.states()).toEqual(['held', 'released']);
    expect(f.record.mock.calls[1]![1]).toEqual({ reason: 'idle', held: 'over_1h' });
    f.keepAwake.stop();
  });

  it('keeps one hold across background sets that arrive thirty seconds apart', () => {
    const f = fixture();
    f.keepAwake.start();
    for (let set = 0; set < 10; set += 1) {
      f.work(true);
      vi.advanceTimersByTime(20_000);
      f.work(false);
      vi.advanceTimersByTime(30_000);
    }
    expect(f.helpers).toHaveLength(1);
    expect(f.keepAwake.holding()).toBe(true);
    f.keepAwake.stop();
  });

  it('holds at once when work says it has started, without waiting out the poll', () => {
    // A set claimed in a dark wake has seconds before the system sleeps again.
    const f = fixture();
    f.keepAwake.start();
    f.work(true);
    f.keepAwake.poke();
    expect(f.keepAwake.holding()).toBe(true);
    f.keepAwake.stop();
  });

  it('cannot be left holding by work that ends without telling anyone', () => {
    // The state is derived from the predicate: there is no release call to forget.
    const f = fixture();
    f.keepAwake.start();
    f.work(true);
    f.keepAwake.poke();
    f.work(false);
    vi.advanceTimersByTime(65_000);
    expect(f.keepAwake.holding()).toBe(false);
    f.keepAwake.stop();
  });

  it('starts another helper when the first is ended from outside while work goes on', () => {
    const f = fixture();
    f.keepAwake.start();
    f.work(true);
    f.keepAwake.poke();
    vi.advanceTimersByTime(30_000);
    f.helpers[0]!.emit('exit', 0);
    expect(f.keepAwake.holding()).toBe(false);
    vi.advanceTimersByTime(5_000);
    expect(f.helpers).toHaveLength(2);
    expect(f.keepAwake.holding()).toBe(true);
    f.keepAwake.stop();
  });

  it('gives up on a helper that never takes, and says so once', () => {
    const f = fixture();
    f.keepAwake.start();
    f.work(true);
    for (let attempt = 0; attempt < 6; attempt += 1) {
      vi.advanceTimersByTime(5_000);
      f.helpers.at(-1)?.emit('exit', 1);
    }
    expect(f.helpers).toHaveLength(3);
    expect(f.keepAwake.unavailable()).toBe(true);
    expect(f.states().filter(state => state === 'unavailable')).toHaveLength(1);
    f.keepAwake.stop();
  });

  it('survives a helper that cannot be spawned at all', () => {
    const f = fixture({ spawnThrows: true });
    f.keepAwake.start();
    f.work(true);
    expect(() => vi.advanceTimersByTime(60_000)).not.toThrow();
    expect(f.keepAwake.holding()).toBe(false);
    expect(f.keepAwake.unavailable()).toBe(true);
    f.keepAwake.stop();
  });

  it('does nothing on a platform without a helper', () => {
    const keepAwake = new KeepAwake({ working: () => true, spawnHelper: null, record: () => {} });
    keepAwake.start();
    vi.advanceTimersByTime(60_000);
    expect(keepAwake.holding()).toBe(false);
    expect(keepAwake.unavailable()).toBe(true);
    keepAwake.stop();
  });

  it('releases at once when the person switches it off, and holds nothing while off', () => {
    let enabled = true;
    const f = fixture({ enabled: () => enabled });
    f.keepAwake.start();
    f.work(true);
    f.keepAwake.poke();
    expect(f.keepAwake.holding()).toBe(true);
    enabled = false;
    f.keepAwake.poke();
    expect(f.keepAwake.holding()).toBe(false);
    vi.advanceTimersByTime(600_000);
    expect(f.helpers).toHaveLength(1);
    f.keepAwake.stop();
  });

  it('honours the choice the person made before the last restart', () => {
    const f = fixture({ chosen: false });
    f.work(true);
    f.keepAwake.start();
    vi.advanceTimersByTime(60_000);
    expect(f.helpers).toHaveLength(0);
    expect(f.keepAwake.state()).toEqual({ enabled: false, holding: false, supported: true });
  });

  it('stores the choice before applying it, and applies it at once', async () => {
    const stored: boolean[] = [];
    const changes = vi.fn();
    const f = fixture({
      persist: async enabled => {
        stored.push(enabled);
      },
      onChange: changes
    });
    f.work(true);
    f.keepAwake.start();
    expect(f.keepAwake.state()).toEqual({ enabled: true, holding: true, supported: true });
    changes.mockClear();

    await f.keepAwake.setEnabled(false);
    expect(stored).toEqual([false]);
    expect(f.helpers[0]?.killed).toBe(true);
    expect(f.keepAwake.state()).toEqual({ enabled: false, holding: false, supported: true });
    expect(f.record).toHaveBeenLastCalledWith(
      'released',
      expect.objectContaining({ reason: 'switched_off' })
    );
    expect(changes).toHaveBeenCalled();

    // Work is still running: turning it back on holds again without waiting for a poll.
    await f.keepAwake.setEnabled(true);
    expect(stored).toEqual([false, true]);
    expect(f.helpers).toHaveLength(2);
    expect(f.keepAwake.state()).toEqual({ enabled: true, holding: true, supported: true });
  });

  it('keeps the old choice when the new one could not be stored', async () => {
    const f = fixture({
      persist: async () => {
        throw new Error('EACCES');
      }
    });
    f.work(true);
    f.keepAwake.start();
    await expect(f.keepAwake.setEnabled(false)).rejects.toThrow('EACCES');
    expect(f.keepAwake.state()).toEqual({ enabled: true, holding: true, supported: true });
    expect(f.helpers[0]?.killed).toBe(false);
  });

  it('tries the helper again when the person turns the switch back on', async () => {
    const f = fixture();
    f.work(true);
    f.keepAwake.start();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      f.helpers.at(-1)?.emit('exit', 1);
      vi.advanceTimersByTime(5_000);
    }
    expect(f.keepAwake.state().supported).toBe(false);
    const before = f.helpers.length;
    await f.keepAwake.setEnabled(true);
    expect(f.helpers.length).toBe(before + 1);
    expect(f.keepAwake.state()).toEqual({ enabled: true, holding: true, supported: true });
  });

  it('offers no switch where the installation turned it off or the computer cannot ask', () => {
    expect(fixture({ enabled: () => false }).keepAwake.state().supported).toBe(false);
    const none = new KeepAwake({ working: () => true, spawnHelper: null, record: vi.fn() });
    expect(none.state()).toEqual({ enabled: true, holding: false, supported: false });
  });

  it('says so when a hold begins and when it ends', () => {
    const changes = vi.fn();
    const f = fixture({ onChange: changes });
    f.keepAwake.start();
    expect(changes).not.toHaveBeenCalled();
    f.work(true);
    f.keepAwake.poke();
    expect(changes).toHaveBeenCalledTimes(1);
    f.work(false);
    vi.advanceTimersByTime(65_000);
    expect(changes).toHaveBeenCalledTimes(2);
    // A listener that throws must not break the hold itself.
    const loud = fixture({
      onChange: () => {
        throw new Error('listener');
      }
    });
    loud.work(true);
    loud.keepAwake.start();
    expect(loud.keepAwake.holding()).toBe(true);
  });

  it('ends the helper when the agent shuts down, and holds nothing afterwards', () => {
    const f = fixture();
    f.keepAwake.start();
    f.work(true);
    f.keepAwake.poke();
    f.keepAwake.stop();
    expect(f.helpers[0]!.killed).toBe(true);
    expect(f.record.mock.calls.at(-1)![1]).toMatchObject({ reason: 'shutdown' });
    f.keepAwake.poke();
    vi.advanceTimersByTime(60_000);
    expect(f.helpers).toHaveLength(1);
  });

  it('never lets a failing predicate reach the caller', () => {
    const keepAwake = new KeepAwake({
      working: () => {
        throw new Error('not ready');
      },
      spawnHelper: () => new FakeHelper() as unknown as ChildProcess,
      record: () => {}
    });
    expect(() => keepAwake.poke()).not.toThrow();
    expect(keepAwake.holding()).toBe(false);
    keepAwake.stop();
  });

  it('asks Windows for the system only, in a helper that ends with its stdin', () => {
    // ES_CONTINUOUS | ES_SYSTEM_REQUIRED, never ES_DISPLAY_REQUIRED (2): the display may sleep.
    expect(WINDOWS_KEEP_AWAKE_SCRIPT).toContain('SetThreadExecutionState([uint32]2147483649)');
    expect(WINDOWS_KEEP_AWAKE_SCRIPT).toContain('[Console]::In.ReadLine()');
    expect(WINDOWS_KEEP_AWAKE_SCRIPT).not.toMatch(/2147483651|0x80000003/u);
  });
});
