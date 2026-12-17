#!/usr/bin/env node
/**
 * Rewrites tests/support/suite-weights.json from the progress logs of one run.
 *
 *   gh run download <run-id> -p 'verification-result-macos-*' -D <dir>
 *   node scripts/update-suite-weights.mjs \
 *     <dir>/verification-result-macos-0/verification-progress.log \
 *     <dir>/verification-result-macos-1/verification-progress.log
 *
 * Each Mac job runs half of the suite, so it takes both logs: a file in none of
 * them is listed no more.
 *
 * Only the files slow enough to unbalance a shard are listed; the rest share one
 * average, so adding a test file never requires touching this.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LISTED_FROM_SECONDS = 3;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const logs = process.argv.slice(2);
if (logs.length === 0)
  throw new Error('usage: update-suite-weights.mjs <verification-progress.log>...');

const started = new Map();
const seconds = new Map();
for (const line of logs.flatMap(log => readFileSync(log, 'utf8').split('\n'))) {
  const match = /^(\S+) (COLLECT|END) .*?[/\\](tests[/\\].+?)\r?$/u.exec(line);
  if (!match) continue;
  const [, at, stage, module] = match;
  const file = module.replaceAll('\\', '/');
  if (stage === 'COLLECT') started.set(file, Date.parse(at));
  else if (started.has(file)) seconds.set(file, (Date.parse(at) - started.get(file)) / 1000);
}
if (seconds.size === 0) throw new Error('No finished test files in those logs');

const present = [...seconds].filter(([file]) => existsSync(path.join(root, file)));
const light = present.filter(([, value]) => value < LISTED_FROM_SECONDS);
const mean = light.reduce((sum, [, value]) => sum + value, 0) / Math.max(1, light.length);
const files = Object.fromEntries(
  present
    .filter(([, value]) => value >= LISTED_FROM_SECONDS)
    .map(([file, value]) => [file, Math.round(value)])
    .sort(([left], [right]) => (left < right ? -1 : 1))
);
writeFileSync(
  path.join(root, 'tests/support/suite-weights.json'),
  `${JSON.stringify({ defaultSeconds: Math.round(mean * 10) / 10, files }, null, 2)}\n`
);
process.stdout.write(`${Object.keys(files).length} slow files of ${present.length}\n`);
