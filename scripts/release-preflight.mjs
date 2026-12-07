#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { preflightGateIds, runFastGates } from './lib/release/fast-gates.mjs';
import { inspectReleaseEnvironment } from './lib/release/preflight-env.mjs';
import { runnerRoot } from './lib/release/store.mjs';

/**
 * "Would a release of this commit get through the first hour?" -- asked before
 * cutting one, in minutes, without starting anything.
 *
 * The same machine checks `release start` makes, then CI's fast gates on this
 * checkout (which must be at the commit: the gates read the working tree). The
 * gate result is cached per commit in the same place the runner's preflight
 * step looks, so a commit checked here is not checked again by the release.
 *
 * Usage: node scripts/release-preflight.mjs [--sha <commit>] [--no-gates] [--no-unattended] [--json]
 */

function argument(argv, name) {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 ? (argv[index + 1] ?? null) : null;
}

async function main(argv) {
  const cwd = process.cwd();
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
  const sourceSha = argument(argv, 'sha') ?? head;
  const json = argv.includes('--json');
  const environment = await inspectReleaseEnvironment({
    cwd,
    sourceSha,
    runId: 'preflight',
    runnerRoot: runnerRoot(),
    unattended: !argv.includes('--no-unattended')
  });
  const checks = [...environment.checks];
  let gates = null;
  if (!argv.includes('--no-gates')) {
    if (sourceSha !== head) {
      checks.push({
        id: 'gate:static',
        ok: false,
        severity: 'error',
        message: `Гейти читають робоче дерево, а воно на ${head.slice(0, 8)}, не на ${sourceSha.slice(0, 8)}.`,
        fix: `git switch --detach ${sourceSha} або запусти без --sha.`,
        durationMs: 0
      });
    } else {
      gates = await runFastGates({
        cwd,
        sourceSha,
        gateIds: await preflightGateIds(),
        cacheDirectory: path.join(runnerRoot(), 'preflight-cache'),
        onCheck: check => {
          if (!json)
            process.stderr.write(
              `${check.ok ? '✓' : '✗'} ${check.id} ${(check.durationMs / 1000).toFixed(0)} s\n`
            );
        }
      });
      checks.push(...gates.checks);
    }
  }
  const ok = checks.every(check => check.ok);
  if (json) {
    process.stdout.write(
      `${JSON.stringify({ ok, sourceSha, cached: gates?.cached ?? false, checks })}\n`
    );
  } else {
    for (const check of checks) {
      const mark = !check.ok ? '✗' : check.severity === 'warning' ? '!' : '✓';
      process.stdout.write(`${mark} ${check.message}\n`);
      if (check.fix && (!check.ok || check.severity === 'warning'))
        process.stdout.write(`    → ${check.fix}\n`);
      for (const line of check.ok ? [] : (check.detail?.output ?? []).slice(-15))
        process.stdout.write(`      ${line}\n`);
    }
    process.stdout.write(
      ok
        ? `Префлайт ${sourceSha.slice(0, 8)}: усе гаразд${gates?.cached ? ' (гейти з кешу)' : ''}.\n`
        : `Префлайт ${sourceSha.slice(0, 8)}: є що виправити до релізу.\n`
    );
  }
  return ok ? 0 : 1;
}

const invokedDirectly =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) process.exitCode = await main(process.argv.slice(2));
