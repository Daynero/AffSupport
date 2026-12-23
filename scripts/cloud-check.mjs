#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

/**
 * Checks this branch on GitHub's Linux runners, so that the computer in front of the person
 * does not have to: the tests related to what the branch changed, the types, and the format
 * and lint of the changed files. It waits and prints a short summary; the exit code is the
 * verdict.
 *
 *   npm run check:cloud [-- --base <ref>] [-- --no-wait]
 *
 * It pushes HEAD to a branch of its own, `cloud-check/<base>/<branch>-<sha>`, which starts
 * .github/workflows/cloud-check.yml, and deletes that branch once the run is over. Your own
 * branch is not pushed, and nothing here can move another one.
 */

const POLL_MS = 10_000;
const GIVE_UP_MS = 45 * 60_000;

/** @param {string} command @param {string[]} args */
const call = (command, args) =>
  execFileSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024
  }).trim();
/** @param {string} command @param {string[]} args */
const attempt = (command, args) => {
  try {
    return call(command, args);
  } catch {
    return null;
  }
};

/** @param {{ base: string, branch: string, head: string }} input */
export function checkBranchName({ base, branch, head }) {
  const slug = branch.replace(/[^A-Za-z0-9-]+/gu, '-').replace(/^-+|-+$/gu, '');
  return `cloud-check/${base}/${slug || 'head'}-${head.slice(0, 10)}`;
}

/**
 * The line a branch came from: what was asked for, else its upstream, unless that is the
 * branch's own copy on the server, which would compare it with itself.
 *
 * @param {{ asked: string | null, upstream: string | null, branch: string }} input
 */
export function baseRef({ asked, upstream, branch }) {
  if (asked) return asked;
  return upstream && upstream !== `origin/${branch}` ? upstream : null;
}

/** @param {string} message @returns {never} */
function fail(message) {
  process.stderr.write(`check:cloud: ${message}\n`);
  process.exit(2);
}

async function main() {
  const argv = process.argv.slice(2);
  const at = argv.indexOf('--base');
  const asked = at >= 0 ? (argv[at + 1] ?? fail('--base needs a ref')) : null;
  const branch = call('git', ['rev-parse', '--abbrev-ref', 'HEAD']);
  const upstream = attempt('git', ['rev-parse', '--abbrev-ref', '@{upstream}']);
  const line = baseRef({ asked, upstream, branch });
  if (!line) fail('which line did this branch come from? Pass --base origin/<line>.');
  if (call('git', ['status', '--porcelain', '--untracked-files=no']))
    fail('commit first: what is not committed would not be checked.');

  const head = call('git', ['rev-parse', 'HEAD']);
  const base = attempt('git', ['merge-base', 'HEAD', line]);
  if (!base) fail(`no common commit with ${line}; run git fetch origin.`);
  if (base === head) fail(`nothing to check: ${line} already holds this commit.`);
  const ref = checkBranchName({ base, branch, head });

  process.stdout.write(`${head.slice(0, 10)} against ${line} (${base.slice(0, 10)})\n`);
  call('git', ['push', '--quiet', '--no-verify', 'origin', `${head}:refs/heads/${ref}`]);
  const started = Date.now();
  /** @type {{ databaseId: number, url: string, status: string, conclusion: string } | null} */
  let run = null;
  let shown = false;
  let over = false;
  try {
    while (Date.now() - started < GIVE_UP_MS) {
      const listed = attempt('gh', [
        ...['run', 'list', '--workflow', 'cloud-check.yml', '--branch', ref, '--limit', '1'],
        ...['--json', 'databaseId,url,status,conclusion']
      ]);
      run = listed ? (JSON.parse(listed)[0] ?? null) : run;
      if (run && !shown) {
        process.stdout.write(`${run.url}\n`);
        shown = true;
        if (argv.includes('--no-wait')) return;
      }
      if (run?.status === 'completed') {
        over = true;
        break;
      }
      if (!run && Date.now() - started > 3 * 60_000) break;
      await sleep(POLL_MS);
    }
  } finally {
    // Only the branch made above, and only when no run needs it any more.
    if (over || !run) attempt('git', ['push', '--quiet', '--no-verify', 'origin', '--delete', ref]);
  }
  if (!run) fail('no run started. Does this branch hold .github/workflows/cloud-check.yml?');
  if (!over) fail(`still running after ${GIVE_UP_MS / 60_000} minutes; look at the run.`);

  const temp = mkdtempSync(path.join(tmpdir(), 'cloud-check-'));
  try {
    attempt('gh', ['run', 'download', String(run.databaseId), '--dir', temp]);
    const results = readdirSync(temp, { recursive: true, encoding: 'utf8' })
      .filter(file => /cloud-check-(?:types|tests-\d+)\.json$/u.test(file))
      .sort()
      .map(file => JSON.parse(readFileSync(path.join(temp, file), 'utf8')));
    for (const { lines } of results) process.stdout.write(`${lines.join('\n')}\n`);
    const minutes = ((Date.now() - started) / 60_000).toFixed(1);
    const good = run.conclusion === 'success';
    process.stdout.write(`${good ? 'GREEN' : `RED (${run.conclusion})`} in ${minutes} min\n`);
    process.exitCode = good ? 0 : 1;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
