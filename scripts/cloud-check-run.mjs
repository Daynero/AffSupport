#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { planRunners, relatedTests } from './lib/related-tests.mjs';

/**
 * The runner's half of `scripts/cloud-check.mjs`; .github/workflows/cloud-check.yml calls it.
 *
 *   plan  <base>           picks the tests and how many runners they need (no node_modules)
 *   types <base>           types, plus format and lint of the changed files
 *   tests <base> <index>   one runner's part of the tests
 *
 * `types` and `tests` leave cloud-check-*.json behind: { name, ok, lines }.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LANES = 3;
const [mode, base, index = '0'] = process.argv.slice(2);
if (!/^[0-9a-f]{40}$/u.test(base ?? '')) throw new Error('cloud-check needs the base commit');

/** @param {string[]} args */
const git = (...args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter(Boolean);
const changed = git('diff', '--name-only', '--no-renames', '-z', base, 'HEAD');

function plan() {
  const { tests, everything } = relatedTests({
    files: git('ls-files', '-z'),
    changed,
    read: file => readFileSync(path.join(root, file), 'utf8')
  });
  const weights = JSON.parse(
    readFileSync(path.join(root, 'tests/support/suite-weights.json'), 'utf8')
  );
  const runners = planRunners({ tests, weights, lanes: LANES, budgetSeconds: 300, most: 4 });
  return { tests, everything, runners };
}

/** @param {string} name @param {boolean} ok @param {string[]} lines */
function finish(name, ok, lines) {
  writeFileSync(path.join(root, `cloud-check-${name}.json`), JSON.stringify({ name, ok, lines }));
  process.stdout.write(`${lines.join('\n')}\n`);
  process.exitCode = ok ? 0 : 1;
}

/** @param {string} text */
// eslint-disable-next-line no-control-regex
const plain = text => text.replace(/\u001b\[[0-9;]*m/gu, '');

if (mode === 'plan') {
  const { tests, everything, runners } = plan();
  const why = everything ? ` (the whole suite: ${everything} changed)` : '';
  process.stdout.write(
    `${changed.length} changed files, ${tests.length} tests, ${runners.length} runners${why}\n`
  );
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `runners=${JSON.stringify(runners.map((_, at) => at))}\n`
    );
} else if (mode === 'types') {
  const present = changed.filter(file => existsSync(path.join(root, file)));
  const formatted = present.filter(file =>
    /^(?:apps|packages|tests|scripts|docs|supabase\/functions)\/|^[A-Z_]+\.md$|^package\.json$/u.test(
      file
    )
  );
  const linted = present.filter(file =>
    /^(?:apps|packages|tests|scripts)\/.+\.(?:ts|tsx|mjs|js)$/u.test(file)
  );
  /** @type {[string, string, string[]][]} */
  const checks = [
    ['types', 'npm', ['run', '--silent', 'typecheck']],
    ...(formatted.length
      ? [
          /** @type {[string, string, string[]]} */ ([
            'format',
            'npx',
            ['prettier', '--check', '--ignore-unknown', ...formatted]
          ])
        ]
      : []),
    ...(linted.length
      ? [
          /** @type {[string, string, string[]]} */ ([
            'lint',
            'npx',
            ['eslint', '--no-warn-ignored', ...linted]
          ])
        ]
      : [])
  ];
  const lines = [];
  let ok = true;
  for (const [name, command, args] of checks) {
    const { status, stdout, stderr } = spawnSync(command, args, {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024
    });
    lines.push(`${name}: ${status === 0 ? 'ok' : 'FAILED'}`);
    if (status === 0) continue;
    ok = false;
    const said = plain(`${stdout}\n${stderr}`)
      .split('\n')
      .filter(line => line.trim());
    lines.push(...said.slice(0, 40).map(line => `  ${line.slice(0, 300)}`));
  }
  finish('types', ok, lines);
} else if (mode === 'tests') {
  const mine = plan().runners[Number(index)] ?? [];
  if (mine.length === 0) throw new Error(`no tests for runner ${index}`);
  const report = path.join(root, 'cloud-check-vitest.json');
  const { status } = spawnSync(
    process.execPath,
    [
      path.join(root, 'node_modules/vitest/vitest.mjs'),
      'run',
      '--project=unit',
      `--maxWorkers=${LANES}`,
      '--reporter=dot',
      '--reporter=json',
      `--outputFile.json=${report}`,
      '--silent=passed-only',
      ...mine
    ],
    { cwd: root, stdio: 'inherit' }
  );
  const lines = [];
  let passed = 0;
  if (existsSync(report)) {
    /** @type {{ testResults: { name: string, status: string, message?: string, assertionResults: { status: string, fullName: string, failureMessages?: string[] }[] }[] }} */
    const { testResults } = JSON.parse(readFileSync(report, 'utf8'));
    for (const file of testResults) {
      const name = path.relative(root, file.name);
      const failed = file.assertionResults.filter(test => test.status === 'failed');
      passed += file.assertionResults.filter(test => test.status === 'passed').length;
      for (const test of failed)
        lines.push(
          `FAILED ${name} > ${test.fullName}`,
          ...plain(test.failureMessages?.[0] ?? '')
            .split('\n')
            .filter(line => line.trim())
            .slice(0, 6)
            .map(line => `  ${line.slice(0, 300)}`)
        );
      // A file that never got to its tests: an import that does not resolve, for one.
      if (file.status === 'failed' && failed.length === 0)
        lines.push(`FAILED ${name}`, `  ${plain(file.message ?? '').slice(0, 600)}`);
    }
  } else lines.push('Vitest left no report; see the run log.');
  finish(`tests-${index}`, status === 0, [
    `tests ${Number(index) + 1}: ${mine.length} files, ${passed} passed`,
    ...lines
  ]);
} else throw new Error(`unknown mode: ${mode}`);
