// node tests/space-folder-db/verdict.mjs <folder with the results of the jobs> [--old]
//
// The proofs run in several jobs, and the old database tests in three. This says whether together they are
// the whole: every group once, no claim twice and none red; with --old, all three modes of the old tests,
// with the same number of checks and the same files that did not pass.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const folder = process.argv[2];
const problems = [];
const names = readdirSync(folder, { recursive: true }).map(String);
const read = name => readFileSync(join(folder, name), 'utf8');

const parts = names.filter(name => name.endsWith('.json')).map(name => JSON.parse(read(name)));
const groups = [...new Set(parts.flatMap(part => part.groups))];
const ran = parts.flatMap(part => part.ran);
if (!groups.length) problems.push('no proof has left a result');
for (const group of groups) {
  const times = ran.filter(({ name }) => name === group).length;
  if (times !== 1) problems.push(`the group ${group} ran ${times} times`);
}
const claims = ran.flatMap(group => group.claims);
const twice = claims.filter((id, place) => claims.indexOf(id) !== place);
if (twice.length) problems.push(`judged twice: ${twice.join(', ')}`);
const red = parts.flatMap(part => part.red);
if (red.length) problems.push(`red: ${red.join(', ')}`);
for (const { name, claims: ids } of ran) console.log(`${name}: ${ids.length} — ${ids.join(', ')}`);
console.log(`${claims.length} claims in ${parts.length} jobs`);

if (process.argv.includes('--old')) {
  const modes = ['before', 'after', 'opened'].map(mode => {
    const name = names.find(file => file.endsWith(`old-${mode}.txt`));
    if (!name) problems.push(`the old database tests left no result for "${mode}"`);
    return { mode, result: name && read(name).trim() };
  });
  for (const { mode, result } of modes) {
    console.log(`old database tests, ${mode}: ${result?.replaceAll('\n', ' | ') ?? 'nothing'}`);
    if (result !== undefined && result !== modes[0].result)
      problems.push(`the old database tests differ: ${mode} is not as before`);
  }
}

for (const problem of problems) console.log(`FAIL ${problem}`);
process.exit(problems.length ? 1 : 0);
