import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reportAgentLinked } from '../apps/web/src/api/agent-link';
import { overLink, OVER_LINK_BREAKS, OVER_LINK_WAIT_MS } from '../apps/web/src/api/over-link';

const broken = () => new Error('CONNECTION_FAILED');

describe('work that lives through a break in the link', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('asks again as soon as the link is back', async () => {
    const run = vi.fn().mockRejectedValueOnce(broken()).mockResolvedValue('done');
    const result = overLink(run);
    await vi.advanceTimersByTimeAsync(100);
    expect(run).toHaveBeenCalledTimes(1);
    reportAgentLinked();
    await expect(result).resolves.toBe('done');
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('gives a real refusal back at once', async () => {
    const run = vi.fn().mockRejectedValue(new Error('WRONG_STATE'));
    await expect(overLink(run)).rejects.toThrow('WRONG_STATE');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('gives up after its wait, with the error it kept getting', async () => {
    const result = expect(overLink(vi.fn().mockRejectedValue(broken()))).rejects.toThrow(
      'CONNECTION_FAILED'
    );
    await vi.advanceTimersByTimeAsync(OVER_LINK_WAIT_MS + 5_000);
    await result;
  });

  it('does not hand over for ever work that takes Soty down every time', async () => {
    const run = vi.fn(async () => {
      await new Promise(resolve => setTimeout(resolve, OVER_LINK_WAIT_MS + 1_000));
      throw broken();
    });
    const result = expect(overLink(run)).rejects.toThrow('CONNECTION_FAILED');
    await vi.advanceTimersByTimeAsync(20 * OVER_LINK_WAIT_MS);
    await result;
    expect(run).toHaveBeenCalledTimes(OVER_LINK_BREAKS + 1);
  });

  it('stops waiting when the work is cancelled', async () => {
    const controller = new AbortController();
    const run = vi.fn().mockRejectedValue(broken());
    const result = expect(overLink(run, { signal: controller.signal })).rejects.toThrow('stopped');
    await vi.advanceTimersByTimeAsync(100);
    controller.abort(new Error('stopped'));
    await result;
    expect(run).toHaveBeenCalledTimes(1);
  });
});
