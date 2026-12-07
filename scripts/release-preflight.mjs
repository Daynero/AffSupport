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
 *        node scripts/release-preflight.mjs --only=channel --json
 *
 * `--only=channel` is the release monitor's hourly question, "does production
 * still serve what the channel recorded?": read-only, at most 30 s, exactly one
 * JSON object {id, ok, severity, attention, message, fix} on stdout. Exit 0 for
 * any answer, attention included; 2 when production could not be asked.
 */

const CHANNEL_TIMEOUT_MS = 30_000;

async function channelOnly(cwd) {
  const { checkChannelProduction } = await import('./lib/release/channel-preflight.mjs');
  let timer;
  const timeout = new Promise(resolve => {
    timer = setTimeout(
      () =>
        resolve({
          id: 'channel-production',
          ok: true,
          severity: 'warning',
          attention: true,
          unverified: true,
          message: `Прод не відповів за ${CHANNEL_TIMEOUT_MS / 1000} с; збіг із каналом не перевірено.`,
          fix: 'Перевір мережу; перед promote: npm run release:channel -- status.'
        }),
      CHANNEL_TIMEOUT_MS
    );
    timer.unref();
  });
  const check = await Promise.race([checkChannelProduction({ root: cwd }), timeout]);
  clearTimeout(timer);
  const { id, ok, severity, message, fix } = check;
  process.stdout.write(
    `${JSON.stringify({ id, ok, severity, attention: check.attention === true, message, fix: fix ?? null })}\n`
  );
  return check.unverified ? 2 : 0;
}

function argument(argv, name) {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 ? (argv[index + 1] ?? null) : null;
}

async function main(argv) {
  const cwd = process.cwd();
  const only = argv.find(arg => arg.startsWith('--only='))?.slice('--only='.length);
  if (only !== undefined) {
    if (only !== 'channel') {
      process.stderr.write(`--only знає лише channel, не ${only}\n`);
      return 2;
    }
    return channelOnly(cwd);
  }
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
      for (const line of check.ok
        ? []
        : /** @type {any} */ ((check.detail)?.output ?? []).slice(-15))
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
