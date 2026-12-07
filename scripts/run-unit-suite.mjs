#!/usr/bin/env node
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  UNIT_SUITE_SHARDS,
  selectShards,
  suiteConcurrency,
  unitSuiteMergeArgs,
  unitSuiteShardArgs
} from './lib/unit-suite-shards.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vitest = path.join(root, 'node_modules/vitest/vitest.mjs');
const coverage = process.argv.includes('--coverage');
const report = path.join(root, 'verification-suite.json');
rmSync(report, { force: true });
rmSync(path.join(root, 'verification-progress.log'), { force: true });
const shards = selectShards(process.env.SOTY_SUITE_SHARDS);
const concurrency = Math.min(
  shards.length,
  suiteConcurrency({ env: process.env, platform: process.platform, cores: availableParallelism() })
);
// Coverage of part of the suite would read as a fall in every other module.
if (coverage && shards.length !== UNIT_SUITE_SHARDS)
  throw new Error('Coverage needs the whole suite; unset SOTY_SUITE_SHARDS.');
const temp = mkdtempSync(path.join(tmpdir(), 'soty-unit-suite-'));
const blobs = path.join(temp, 'blobs');
mkdirSync(blobs);

/**
 * `label` buffers the child's output so overlapping shards do not interleave.
 *
 * @param {string[]} args
 * @param {Record<string, string>} [env]
 * @param {string | null} [label]
 * @returns {Promise<number>}
 */
function run(args, env = {}, label = null) {
  return new Promise((resolve, reject) => {
    /** @type {NodeJS.ProcessEnv} */
    const childEnv = {
      ...process.env,
      // One worker is already enforced; also bound each Node process so a
      // coverage run cannot consume the laptop's remaining memory by default.
      NODE_OPTIONS: process.env.NODE_OPTIONS ?? '--max-old-space-size=2048',
      ...env
    };
    // The tests run this script on fixtures of their own; the selection is ours.
    delete childEnv.SOTY_SUITE_SHARDS;
    delete childEnv.SOTY_SUITE_CONCURRENCY;
    const child = spawn(process.execPath, args, {
      cwd: root,
      env: childEnv,
      stdio: label ? ['ignore', 'pipe', 'pipe'] : 'inherit'
    });
    const output = [];
    child.stdout?.on('data', chunk => output.push(chunk));
    child.stderr?.on('data', chunk => output.push(chunk));
    child.once('error', reject);
    child.once('close', code => {
      if (label) {
        process.stdout.write(`${label} finished with code ${code ?? 1}\n`);
        process.stdout.write(Buffer.concat(output));
      }
      resolve(code ?? 1);
    });
  });
}

let executedShards = 0;
try {
  const queue = [...shards];
  const lane = async () => {
    // Serial runs stop at the first failing shard. Overlapping runs finish
    // them all: one pass then names every failure instead of one per release.
    while (queue.length > 0 && !(concurrency === 1 && process.exitCode)) {
      const shard = queue.shift();
      const args = unitSuiteShardArgs({
        vitest,
        root,
        shard,
        blob: path.join(blobs, `${shard}.blob`),
        coverageDir: path.join(temp, `coverage-${shard}`),
        coverage
      });
      const label = `suite shard ${shard}/${UNIT_SUITE_SHARDS}`;
      process.stdout.write(`${label}\n`);
      const code = await run(
        args,
        { SOTY_VERIFY_SHARD: `${shard}/${UNIT_SUITE_SHARDS}` },
        concurrency > 1 ? label : null
      );
      executedShards += 1;
      if (code !== 0) process.exitCode ||= code;
    }
  };
  await Promise.all(Array.from({ length: concurrency }, lane));
  const completedShards = readdirSync(blobs).filter(name => /^[1-8]\.blob$/u.test(name)).length;
  const shardFailure = process.exitCode || (completedShards !== shards.length ? 1 : 0);
  if (completedShards > 0) {
    // Failed shards also produce useful reports. Merge before removing scratch,
    // keeping the original failure and never publishing partial coverage.
    process.stdout.write(shardFailure ? 'suite partial merge\n' : 'suite merge\n');
    const mergeCode = await run(
      unitSuiteMergeArgs({
        vitest,
        blobs,
        report,
        coverageDir: path.join(root, 'coverage'),
        coverage: coverage && !shardFailure
      })
    );
    process.exitCode = shardFailure || mergeCode;
    if (existsSync(report)) {
      const result = JSON.parse(readFileSync(report, 'utf8'));
      result.sotySuite = {
        plannedShards: shards.length,
        totalShards: UNIT_SUITE_SHARDS,
        executedShards,
        completedShards,
        complete: completedShards === shards.length && executedShards === shards.length
      };
      writeFileSync(report, JSON.stringify(result));
    }
  } else {
    process.exitCode = shardFailure;
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
