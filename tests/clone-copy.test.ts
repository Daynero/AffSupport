import { describe, expect, it, vi } from 'vitest';
import { cloneCopy } from '../scripts/lib/clone-copy.mjs';

const run = (env: Record<string, string>, exists = true) => {
  const spawn = vi.fn(() => ({ status: 0 }));
  const stderr = { write: vi.fn() };
  cloneCopy('a', 'b', { env, spawn, exists: () => exists, stderr } as never);
  return { spawn, stderr };
};

describe('cloneCopy', () => {
  it('runs cp directly inside a heavy.sh job (no nested queueing)', () => {
    const { spawn } = run({ HEAVY_SH_HELD: '1', SOTY_HEAVY_SH: '/x/heavy.sh' });
    expect(spawn).toHaveBeenCalledWith('cp', ['-cR', 'a', 'b'], { stdio: 'inherit' });
  });
  it('goes through heavy.sh otherwise', () => {
    const { spawn } = run({ SOTY_HEAVY_SH: '/x/heavy.sh' });
    expect(spawn).toHaveBeenCalledWith('/x/heavy.sh', ['cp', '-cR', 'a', 'b'], {
      stdio: 'inherit'
    });
  });
  it('falls back to cp with a warning when heavy.sh is missing', () => {
    const { spawn, stderr } = run({ SOTY_HEAVY_SH: '/x/heavy.sh' }, false);
    expect(spawn).toHaveBeenCalledWith('cp', ['-cR', 'a', 'b'], { stdio: 'inherit' });
    expect(stderr.write).toHaveBeenCalled();
  });
});
