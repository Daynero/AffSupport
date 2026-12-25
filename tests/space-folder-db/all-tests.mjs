// Every database test of the project, in parts that run side by side: with the folder and without it.
//
//   node tests/space-folder-db/all-tests.mjs <file from `supabase status -o env`> <before|after> <part>/<parts> <result.json>
//
// existing-tests.sh runs the files that know about R2 spaces, all in one go; this one runs all of them, one
// at a time, so that every file has its own answer: did it pass, how many checks did it run, what went wrong
// first. A part has a database of its own. verdict.mjs --all puts the parts together: no file may be
// missing, and no file may answer differently because of the folder.
//
// As in scripts/test-db-isolated.mjs, the files run as `supabase_admin` and no job of pg_cron starts.
import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

const FOLDER = 'supabase/tests/database';
const MINUTES_FOR_A_FILE = 5;

const [environment, mode, share, output] = process.argv.slice(2);
const [part, parts] = (share ?? '').split('/').map(Number);
if (!['before', 'after'].includes(mode) || !(part >= 1 && part <= parts) || !output) {
  console.error('all-tests.mjs <env file> <before|after> <part>/<parts> <result.json>');
  process.exit(2);
}
const given = /^DB_URL="(.*)"$/mu.exec(readFileSync(environment, 'utf8'))?.[1];
const url = new URL(given);
if (!['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error('only a local database');
url.username = 'supabase_admin';
const psql = sql =>
  execFileSync('psql', [url.href, '-X', '-v', 'ON_ERROR_STOP=1', '-Atc', sql], {
    encoding: 'utf8'
  }).trim();

// `before` with the folder in it, or `after` without it, would compare a thing with itself.
const objects = psql(`select
  (select count(*) from pg_catalog.pg_class c where c.relname like 'space\\_folder%' and c.relkind = 'r'),
  (select count(*) from pg_catalog.pg_trigger t where t.tgname like 'space\\_folder%'),
  (select count(*) from pg_catalog.pg_proc p where p.proname ~ '^(service_)?space_folder')`)
  .split('|')
  .map(Number);
console.log(
  `${mode}: tables, triggers, functions of the folder in this database: ${objects.join(', ')}`
);
if (objects.some(count => count > 0 !== (mode === 'after'))) process.exit(1);

psql('alter system set cron.launch_active_jobs = off');
psql('select pg_reload_conf()');

/** Without what is different on every run: identifiers and moments. */
const steady = text =>
  text
    .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/giu, '<id>')
    .replace(/\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d+)?(?:[+-]\d\d(?::?\d\d)?)?/gu, '<time>');

function run(file) {
  const started = Date.now();
  const { stdout, stderr, status, error } = spawnSync(
    'npx',
    [
      'supabase',
      'test',
      'db',
      `${FOLDER}/${file}`,
      '--db-url',
      `${url.href}?sslmode=disable`,
      '--debug'
    ],
    { encoding: 'utf8', timeout: MINUTES_FOR_A_FILE * 60_000, maxBuffer: 256 * 1024 * 1024 }
  );
  const log = `${stdout}\n${stderr}`;
  const late = error?.code === 'ETIMEDOUT';
  const checks = Number(/^Files=\d+, Tests=(\d+)/mu.exec(log)?.[1] ?? -1);
  const failed = [...log.matchAll(/^not ok (\d+)(?: - (.*))?$/gmu)].filter(
    ([line]) => !/# (?:TODO|SKIP)/iu.test(line)
  );
  const reasons = [
    late && `no end in ${MINUTES_FOR_A_FILE} minutes`,
    /^psql:.*?(:\d+: (?:ERROR|FATAL):.*)$/mu.exec(log)?.[1].slice(1),
    failed.length && `check ${failed[0][1]}: ${failed[0][2] ?? ''}`.trim(),
    /^\s*(Failed tests?:.*)$/mu.exec(log)?.[1],
    /^\s*(Parse errors:.*)$/mu.exec(log)?.[1],
    // Nothing that is known: the end of what was said.
    log.trim().split('\n').slice(-3).join(' / ')
  ];
  const passed = !error && status === 0 && checks > 0;
  return {
    file,
    passed,
    checks,
    failed: failed.map(([, number]) => Number(number)),
    error: passed ? null : steady(reasons.find(Boolean)).slice(0, 400),
    seconds: Math.round((Date.now() - started) / 1000)
  };
}

const files = readdirSync(FOLDER)
  .filter(name => name.endsWith('.sql'))
  .sort()
  .filter((_, place) => place % parts === part - 1);
const results = [];
for (const file of files) {
  const result = run(file);
  results.push(result);
  if (!result.passed || result.seconds > 30)
    console.log(`${mode}: ${file}: ${result.error ?? 'passed'} (${result.seconds} s)`);
}
// A file that failed in both databases is for the verdict to list; a file that never ran is not a result.
writeFileSync(output, `${JSON.stringify({ mode, part, parts, results }, null, 1)}\n`);
const passed = results.filter(result => result.passed).length;
console.log(`${mode}, part ${share}: ${passed} of ${files.length} files passed`);
