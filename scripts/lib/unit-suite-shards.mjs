import path from 'node:path';

export const UNIT_SUITE_SHARDS = 8;

/**
 * The shards this invocation owns. A CI matrix job names its pair in
 * SOTY_SUITE_SHARDS; without it the invocation owns the whole suite.
 *
 * @param {string|undefined} value
 * @param {number} [total]
 * @returns {number[]}
 */
export function selectShards(value, total = UNIT_SUITE_SHARDS) {
  if (!value?.trim()) return Array.from({ length: total }, (_, index) => index + 1);
  const parts = value.split(',').map(part => part.trim());
  const valid = parts.every(part => /^[1-9]\d*$/u.test(part) && Number(part) <= total);
  // A typo here would silently skip tests, so it stops the run instead.
  if (!valid || new Set(parts).size !== parts.length)
    throw new Error(`SOTY_SUITE_SHARDS must list distinct shards of 1..${total}: ${value}`);
  return parts.map(Number);
}

/**
 * How many shard processes run at once. Each stays a single serial worker.
 *
 * Only hosted Linux runners overlap them: they have four cores and nothing else
 * to do. The release Mac stays serial — it is thermally constrained, and a
 * second all-core media test there is slower, not faster.
 *
 * @param {{ env: Record<string, string|undefined>, platform: string, cores: number }} host
 * @returns {number}
 */
export function suiteConcurrency({ env, platform, cores }) {
  const asked = env.SOTY_SUITE_CONCURRENCY;
  if (asked) {
    if (!/^[1-8]$/u.test(asked)) throw new Error(`SOTY_SUITE_CONCURRENCY must be 1..8: ${asked}`);
    return Number(asked);
  }
  if (!env.CI || platform !== 'linux') return 1;
  return Math.max(1, Math.min(3, cores - 1));
}

export function unitSuiteShardArgs({
  vitest,
  root,
  shard,
  total = UNIT_SUITE_SHARDS,
  blob,
  coverageDir,
  coverage
}) {
  return [
    vitest,
    'run',
    '--project=unit',
    '--maxWorkers=1',
    '--no-file-parallelism',
    `--shard=${shard}/${total}`,
    '--reporter=dot',
    `--reporter=${path.join(root, 'scripts/lib/suite-progress-reporter.mjs')}`,
    '--reporter=blob',
    `--outputFile.blob=${blob}`,
    '--silent=passed-only',
    ...(coverage ? ['--coverage', `--coverage.reportsDirectory=${coverageDir}`] : [])
  ];
}

export function unitSuiteMergeArgs({ vitest, blobs, report, coverageDir, coverage }) {
  return [
    vitest,
    `--mergeReports=${blobs}`,
    '--reporter=dot',
    '--reporter=json',
    `--outputFile.json=${report}`,
    ...(coverage ? ['--coverage', `--coverage.reportsDirectory=${coverageDir}`] : [])
  ];
}
