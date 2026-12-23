import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { AgentUpdateCoordinator } from '../apps/agent/src/update/coordinator';
import { createUpdateHandoff, nextWrite } from '../apps/agent/src/update/handoff';
function fixture() {
  let busy = false;
  const resume = vi.fn();
  const flush = vi.fn(async () => {});
  const barrier = new AgentUpdateCoordinator(
    { busy: () => busy, flush, pauseAdmission: () => resume },
    n => n
  );
  return {
    barrier,
    resume,
    flush,
    setBusy: (value: boolean) => {
      busy = value;
    }
  };
}
describe('one update workload barrier', () => {
  it('waits for a preflight admitted before the first await', async () => {
    const f = fixture();
    const release = f.barrier.admission()!;
    const epoch = f.barrier.acquire('attempt');
    expect(f.barrier.admission()).toBe(null);
    const draining = f.barrier.drain('attempt', epoch, new AbortController().signal);
    await Promise.resolve();
    expect(f.flush).not.toHaveBeenCalled();
    f.setBusy(true);
    release();
    f.setBusy(false);
    await draining;
    expect(f.flush).toHaveBeenCalledOnce();
    f.barrier.release('attempt', epoch);
    expect(f.resume).toHaveBeenCalledOnce();
  });
  it('rechecks after asynchronous flush and rejects stale/committed defer', async () => {
    const f = fixture();
    const epoch = f.barrier.acquire('a');
    expect(() => f.barrier.release('a', 'stale')).toThrow('APP_UPDATE_WRONG_STATE');
    await f.barrier.drain('a', epoch, new AbortController().signal);
    f.barrier.commit('a', epoch);
    expect(() => f.barrier.release('a', epoch)).toThrow('APP_UPDATE_WRONG_STATE');
    f.barrier.releaseRejectedCommit('a', epoch);
    expect(f.barrier.accepting()).toBe(true);
  });
  it('hands over after work longer than its own limit, refusing new work all the while', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const f = fixture();
      f.setBusy(true);
      const epoch = f.barrier.acquire('a');
      let handedOver = false;
      const done = f.barrier.drainHoweverLong('a', epoch).then(() => (handedOver = true));
      await vi.advanceTimersByTimeAsync(95 * 60_000);
      expect(handedOver).toBe(false);
      expect(f.barrier.accepting()).toBe(false);
      f.setBusy(false);
      await vi.advanceTimersByTimeAsync(2_000);
      await done;
      expect(f.flush).toHaveBeenCalledOnce();
      expect(() => f.barrier.release('a', epoch)).toThrow('APP_UPDATE_WRONG_STATE');
    } finally {
      vi.useRealTimers();
    }
  });
  it('lets work go on when the last write before a handoff fails', async () => {
    const f = fixture();
    f.flush.mockRejectedValueOnce(new Error('ENOSPC'));
    const epoch = f.barrier.acquire('a');
    await expect(f.barrier.drainHoweverLong('a', epoch)).rejects.toThrow('APP_UPDATE_FLUSH_FAILED');
    f.barrier.release('a', epoch);
    expect(f.barrier.accepting()).toBe(true);
  });
  it('takes both refusals back when a handoff fails, and tries again by itself', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const f = fixture();
      f.flush.mockRejectedValueOnce(new Error('ENOSPC'));
      const queue = { requestUpdateDrain: vi.fn(), cancelUpdateDrain: vi.fn() };
      const handOver = vi.fn(async () => {});
      const failed = vi.fn();
      const request = createUpdateHandoff({
        barrier: f.barrier,
        queue,
        closing: () => false,
        handOver,
        failed
      });
      request('next');
      await vi.advanceTimersByTimeAsync(1_000);
      expect(failed).toHaveBeenCalledOnce();
      expect(queue.cancelUpdateDrain).toHaveBeenCalledOnce();
      expect(f.barrier.accepting()).toBe(true);
      // The newer build is seen every three seconds; Soty works for a while first.
      request('next');
      expect(f.barrier.accepting()).toBe(true);
      expect(handOver).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(queue.requestUpdateDrain).toHaveBeenLastCalledWith('next');
      expect(handOver).toHaveBeenCalledOnce();
      expect(f.barrier.accepting()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
  it('gives up on a write that says "busy" with no work left, but not while work goes on', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const f = fixture();
      f.flush.mockRejectedValue(new Error('APP_UPDATE_BUSY'));
      const epoch = f.barrier.acquire('a');
      const ended = vi.fn();
      void f.barrier.drainHoweverLong('a', epoch).catch(ended);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(ended).toHaveBeenCalledOnce();
      expect(f.flush).toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
    }
  });
  it('makes the write after a failed one', async () => {
    const write = vi.fn(async () => {}).mockRejectedValueOnce(new Error('ENOSPC'));
    const first = nextWrite(Promise.resolve(), write);
    await expect(first.done).rejects.toThrow('ENOSPC');
    await nextWrite(first.chain, write).done;
    expect(write).toHaveBeenCalledTimes(2);
  });
  it('never hands off a failed durable write', async () => {
    const f = fixture();
    f.flush.mockRejectedValueOnce(new Error('ENOSPC'));
    const epoch = f.barrier.acquire('a');
    await expect(f.barrier.drain('a', epoch, new AbortController().signal)).rejects.toThrow(
      'APP_UPDATE_FLUSH_FAILED'
    );
    expect(f.barrier.accepting()).toBe(false);
    f.barrier.release('a', epoch);
  });
  it('permits cancellation while refusing new HTTP work, and releases admitted requests', async () => {
    const f = fixture();
    const app = Fastify();
    f.barrier.registerAdmission(app);
    app.post('/api/run', async () => ({ ok: true }));
    app.post('/api/run/cancel', async () => ({ ok: true }));
    app.post('/api/jobs/:id/pause', async () => ({ ok: true }));
    app.delete('/api/team/preview/:operationId', async () => ({ ok: true }));
    app.delete('/api/jobs/:id', async () => ({ ok: true }));
    expect((await app.inject({ method: 'POST', url: '/api/run' })).statusCode).toBe(200);
    const epoch = f.barrier.acquire('a');
    expect((await app.inject({ method: 'POST', url: '/api/run' })).statusCode).toBe(409);
    expect((await app.inject({ method: 'POST', url: '/api/run/cancel' })).statusCode).toBe(200);
    // The update waits for a paused file: only the person can let it go on.
    expect((await app.inject({ method: 'POST', url: '/api/jobs/1/pause' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'DELETE', url: '/api/team/preview/1' })).statusCode).toBe(
      200
    );
    expect((await app.inject({ method: 'DELETE', url: '/api/jobs/1' })).statusCode).toBe(409);
    await f.barrier.drain('a', epoch, new AbortController().signal);
    await app.close();
  });
});
