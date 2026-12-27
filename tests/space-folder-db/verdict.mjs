// node tests/space-folder-db/verdict.mjs <folder with the results of the jobs> [--old] [--all]
//
// The proofs run in several jobs, and the old database tests in three. This says whether together they are
// the whole: every group once, no claim twice and none red; with --old, all three modes of the old tests,
// with the same number of checks and the same files that did not pass; with --all, every file of
// supabase/tests/database exactly once without the folder and once with it, and the same answer from both.
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const folder = process.argv[2];
const problems = [];
const names = readdirSync(folder, { recursive: true }).map(String);
const read = name => readFileSync(join(folder, name), 'utf8');

const json = kind =>
  names
    .filter(name => basename(name).startsWith(`${kind}-`) && name.endsWith('.json'))
    .map(name => JSON.parse(read(name)));

const parts = json('proofs');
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

if (process.argv.includes('--all')) {
  const files = readdirSync('supabase/tests/database').filter(name => name.endsWith('.sql'));
  const answers = { before: new Map(), after: new Map() };
  for (const { mode, results } of json('all'))
    for (const { file, passed, checks, failed, error } of results) {
      if (answers[mode].has(file)) problems.push(`${file} ran twice, ${mode}`);
      answers[mode].set(file, { passed, checks, failed, error });
    }
  const both = [];
  for (const [mode, ran] of Object.entries(answers)) {
    const missing = files.filter(file => !ran.has(file));
    if (missing.length)
      problems.push(
        `${missing.length} of ${files.length} files did not run, ${mode}: ${missing.join(', ')}`
      );
    const strange = [...ran.keys()].filter(file => !files.includes(file));
    if (strange.length) problems.push(`files that are not here, ${mode}: ${strange.join(', ')}`);
    const all = [...ran.values()];
    const checks = all.reduce((sum, answer) => sum + Math.max(answer.checks, 0), 0);
    console.log(
      `all database tests, ${mode}: ${all.length} files, ${all.filter(answer => answer.passed).length} passed, ${checks} checks`
    );
  }
  for (const file of files) {
    const [before, after] = [answers.before.get(file), answers.after.get(file)];
    if (!before || !after) continue;
    if (!isDeepStrictEqual(before, after))
      problems.push(`${file}: ${JSON.stringify(before)} before, ${JSON.stringify(after)} after`);
    else if (!before.passed) both.push(`${file}: ${before.error}`);
  }
  console.log(`all database tests: ${both.length} files fail with the folder and without it`);
  for (const line of both) console.log(`all database tests, both: ${line}`);
}

for (const problem of problems) console.log(`FAIL ${problem}`);
process.exit(problems.length ? 1 : 0);
