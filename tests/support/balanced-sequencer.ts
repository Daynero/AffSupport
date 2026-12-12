import path from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
import weights from './suite-weights.json';

/**
 * Splits files into `count` shards of roughly equal duration.
 *
 * Vitest's own split gives every shard the same number of files, and a few files
 * cost a hundred times the median, so one shard of a CI matrix finished minutes
 * after the rest. Longest first, each into the lightest shard so far. Every
 * shard process computes the split on its own, so it depends only on the file
 * list and the recorded weights — never on the machine or on a local cache.
 */
export function partitionByWeight(
  files: readonly string[],
  recorded: Readonly<Record<string, number>>,
  fallback: number,
  count: number
): string[][] {
  const weigh = (file: string) => recorded[file] ?? fallback;
  const shards = Array.from({ length: count }, () => ({ total: 0, files: [] as string[] }));
  const order = [...files].sort(
    (left, right) => weigh(right) - weigh(left) || (left < right ? -1 : left > right ? 1 : 0)
  );
  for (const file of order) {
    const lightest = shards.reduce((best, next) => (next.total < best.total ? next : best));
    lightest.files.push(file);
    lightest.total += weigh(file);
  }
  return shards.map(shard => shard.files);
}

export default class BalancedSequencer extends BaseSequencer {
  override async shard(specifications: TestSpecification[]): Promise<TestSpecification[]> {
    const { index, count } = this.ctx.config.shard!;
    const key = (specification: TestSpecification) =>
      path.relative(this.ctx.config.root, specification.moduleId).replaceAll('\\', '/');
    const mine = new Set(
      partitionByWeight(specifications.map(key), weights.files, weights.defaultSeconds, count)[
        index - 1
      ]
    );
    return specifications.filter(specification => mine.has(key(specification)));
  }
}
