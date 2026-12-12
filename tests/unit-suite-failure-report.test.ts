import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { selectShards, suiteConcurrency } from '../scripts/lib/unit-suite-shards.mjs';
import { partitionByWeight } from './support/balanced-sequencer';
import { removeTemporaryDirectory } from './support/temp-dir';

const execute = promisify(execFile);

async function fixture(mode: string, nodeOptions?: string, overrides: NodeJS.ProcessEnv = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'soty-suite-report-'));
  try {
    await mkdir(path.join(directory, 'scripts/lib'), { recursive: true });
    await mkdir(path.join(directory, 'node_modules/vitest'), { recursive: true });
    for (const file of ['scripts/run-unit-suite.mjs', 'scripts/lib/unit-suite-shards.mjs'])
      await copyFile(new URL(`../${file}`, import.meta.url), path.join(directory, file));
    await writeFile(
      path.join(directory, 'node_modules/vitest/vitest.mjs'),
      `import fs from 'node:fs';
const args=process.argv.slice(2);
const merge=args.some(x=>x.startsWith('--mergeReports='));
const value=name=>args.find(x=>x.startsWith(name+'='))?.slice(name.length+1);
fs.writeFileSync('node-options.json',JSON.stringify(process.env.NODE_OPTIONS));
fs.appendFileSync('calls.jsonl',JSON.stringify({merge,coverage:args.includes('--coverage')})+'\\n');
if(merge){
 fs.writeFileSync(value('--outputFile.json'),JSON.stringify({numPassedTests:3,numFailedTests:${mode === 'success' ? 0 : 1}}));
 process.exit(${mode === 'merge-fails' ? 37 : 0});
}
if(${JSON.stringify(mode)}!=='no-blob')fs.writeFileSync(value('--outputFile.blob'),'owned shard artifact');
process.exit(${mode === 'success' ? 0 : 23});`
    );
    await writeFile(path.join(directory, 'verification-suite.json'), '{"stale":true}');
    let code = 0;
    // Serial unless a case asks otherwise, whatever the host running this is.
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      SOTY_SUITE_CONCURRENCY: '1',
      SOTY_SUITE_SHARDS: '',
      ...overrides
    };
    if (nodeOptions === undefined) delete env.NODE_OPTIONS;
    else env.NODE_OPTIONS = nodeOptions;
    try {
      const args = env.SOTY_SUITE_SHARDS ? [] : ['--coverage'];
      await execute(process.execPath, ['scripts/run-unit-suite.mjs', ...args], {
        cwd: directory,
        env,
        timeout: 10_000,
        maxBuffer: 1024 * 1024
      });
    } catch (error) {
      code = (error as { code: number }).code;
    }
    const calls = (await readFile(path.join(directory, 'calls.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    let report;
    try {
      report = JSON.parse(await readFile(path.join(directory, 'verification-suite.json'), 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const heapOptions = JSON.parse(
      await readFile(path.join(directory, 'node-options.json'), 'utf8')
    );
    return { code, calls, report, heapOptions };
  } finally {
    await removeTemporaryDirectory(directory);
  }
}

it.each(['failed-blob', 'merge-fails'])(
  'retains a partial failure report without coverage or replacing the shard failure: %s',
  async mode => {
    const result = await fixture(mode);
    expect(result.code).toBe(23);
    expect(result.calls).toEqual([
      { merge: false, coverage: true },
      { merge: true, coverage: false }
    ]);
    expect(result.report).toMatchObject({
      numPassedTests: 3,
      numFailedTests: 1,
      sotySuite: { plannedShards: 8, completedShards: 1, complete: false }
    });
  },
  15_000
);

it('removes stale success evidence when a shard exits before producing a blob', async () => {
  const result = await fixture('no-blob');
  expect(result.code).toBe(23);
  expect(result.calls).toEqual([{ merge: false, coverage: true }]);
  expect(result.report).toBeUndefined();
}, 15_000);

it('merges all successful shards with coverage and marks the report complete', async () => {
  const result = await fixture('success');
  expect(result.code).toBe(0);
  expect(result.calls).toHaveLength(9);
  expect(result.calls.at(-1)).toEqual({ merge: true, coverage: true });
  expect(result.heapOptions).toBe('--max-old-space-size=2048');
  expect(result.report).toMatchObject({
    numFailedTests: 0,
    sotySuite: { plannedShards: 8, completedShards: 8, complete: true }
  });
}, 15_000);

it('preserves an explicitly configured Node memory budget', async () => {
  const result = await fixture('success', '--max-old-space-size=1024');
  expect(result.code).toBe(0);
  expect(result.heapOptions).toBe('--max-old-space-size=1024');
}, 15_000);

it('finishes every overlapping shard so one pass names every failure', async () => {
  const result = await fixture('failed-blob', undefined, { SOTY_SUITE_CONCURRENCY: '3' });
  expect(result.code).toBe(23);
  expect(result.calls.filter(call => !call.merge)).toHaveLength(8);
  expect(result.report).toMatchObject({
    sotySuite: { plannedShards: 8, executedShards: 8, completedShards: 8, complete: true }
  });
}, 15_000);

it('runs and merges only the shards a matrix job owns', async () => {
  const result = await fixture('success', undefined, { SOTY_SUITE_SHARDS: '3,4' });
  expect(result.code).toBe(0);
  expect(result.calls).toEqual([
    { merge: false, coverage: false },
    { merge: false, coverage: false },
    { merge: true, coverage: false }
  ]);
  expect(result.report).toMatchObject({
    sotySuite: { plannedShards: 2, totalShards: 8, completedShards: 2, complete: true }
  });
}, 15_000);

it('refuses a shard selection that would silently skip tests', () => {
  expect(selectShards(undefined)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(selectShards('7, 8')).toEqual([7, 8]);
  for (const value of ['0', '9', '1,1', '1-2', ',']) expect(() => selectShards(value)).toThrow();
});

it('overlaps shards only on a hosted Linux runner', () => {
  const host = (env: Record<string, string>, platform: string, cores: number) =>
    suiteConcurrency({ env, platform, cores });
  expect(host({ CI: 'true' }, 'linux', 4)).toBe(3);
  expect(host({ CI: 'true' }, 'linux', 2)).toBe(1);
  expect(host({ CI: 'true' }, 'darwin', 8)).toBe(1);
  expect(host({ CI: 'true' }, 'win32', 4)).toBe(1);
  expect(host({}, 'linux', 16)).toBe(1);
  expect(host({ SOTY_SUITE_CONCURRENCY: '2' }, 'darwin', 8)).toBe(2);
});

it('splits files into disjoint shards of near equal duration', () => {
  const files = Array.from({ length: 40 }, (_, index) => `tests/file-${index}.test.ts`);
  const recorded = { [files[0]!]: 40, [files[1]!]: 30, [files[2]!]: 20 };
  const shards = partitionByWeight(files, recorded, 1, 4);
  expect(shards.flat().sort()).toEqual([...files].sort());
  // The same split in every process, whatever order the files were globbed in.
  expect(partitionByWeight([...files].reverse(), recorded, 1, 4)).toEqual(shards);
  const totals = shards.map(shard => shard.reduce((sum, file) => sum + (recorded[file] ?? 1), 0));
  expect(Math.max(...totals)).toBe(40);
  expect(Math.min(...totals)).toBeGreaterThanOrEqual(20);
});
