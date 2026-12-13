import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const DEFAULT_HEAVY_SH = '/Volumes/LaCie/DevData/Soty/perf-team/heavy.sh';

/**
 * APFS clone. Inside a heavy.sh job (HEAVY_SH_HELD=1) the slot is already ours, so cp runs
 * directly: queueing again behind our own slot would deadlock. Otherwise go through the
 * shared heavy-run queue when it exists; else warn and run directly.
 */
export function cloneCopy(
  from,
  to,
  { env = process.env, spawn = spawnSync, exists = existsSync, stderr = process.stderr } = {}
) {
  const heavySh = env.SOTY_HEAVY_SH || DEFAULT_HEAVY_SH;
  const opts = /** @type {const} */ ({ stdio: 'inherit' });
  if (env.HEAVY_SH_HELD === '1') return spawn('cp', ['-cR', from, to], opts);
  if (exists(heavySh)) return spawn(heavySh, ['cp', '-cR', from, to], opts);
  stderr.write(`worktree-new: ${heavySh} not found; cloning outside the heavy-run queue\n`);
  return spawn('cp', ['-cR', from, to], opts);
}
