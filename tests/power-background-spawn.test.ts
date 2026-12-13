import os from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawnManaged } from '../apps/agent/src/power/spawn.js';

/** Work nobody waits on starts at the lowest priority, with or without a limit set. */
describe('background children', () => {
  afterEach(() => vi.restoreAllMocks());

  async function priorities(background: boolean): Promise<number[]> {
    const set = vi.spyOn(os, 'setPriority').mockImplementation(() => undefined);
    const child = spawnManaged(null, process.execPath, ['-e', ''], {
      toolId: 'space-derivatives',
      background
    });
    await new Promise(resolve => child.once('close', resolve));
    return set.mock.calls.map(call => call[1] as number);
  }

  it('take the lowest priority', async () => {
    expect(await priorities(true)).toEqual([os.constants.priority.PRIORITY_LOW]);
  });

  it('are the only ones: other work starts as before', async () => {
    expect(await priorities(false)).toEqual([]);
  });
});
