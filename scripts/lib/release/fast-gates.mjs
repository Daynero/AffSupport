import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

/**
 * The gates Windows CI runs first, run here first.
 *
 * Windows CI runs `verify-all --form=fast` -- and it ran it an hour and a half
 * into release 1.8.1, after the beta and both Mac packages, to report that one
 * test file was not formatted. The fix was a one-line commit and the price of
 * the one line was the whole release again.
 *
 * So the same gates run before anything is packaged, in three passes ordered
 * by cost: the formatter on the files this release changed (seconds), the
 * linter on the same files (tens of seconds), then the full static group of
 * `verify-all` -- format, lint, typecheck, design tokens, Tailwind fence,
 * styles, i18n, environment registry, CSP, audit, migrations -- exactly as CI
 * spells it, by calling CI's own entry point rather than a copy of its list.
 * The first two are for speed only: a mistake in a changed file is reported in
 * seconds instead of after the typecheck. The third is the guarantee, because a
 * changed type can break a file nobody touched.
 *
 * The one fast gate deliberately not run here is the unit suite (see
 * {@link DEFERRED_FAST_GATES}). A passing result is cached per commit, so a
 * resume or a restart of the same commit pays nothing.
 */

/**
 * Fast gates this preflight does not run, and where they run instead.
 *
 * `tests/release-fast-gates.test.ts` compares `gateIdsFor('fast')` with the
 * static group plus this list: a gate added to CI's fast form fails that test
 * until somebody decides which side it belongs on. That is what keeps the claim
 * "preflight runs what CI runs" from quietly becoming false.
 */
export const DEFERRED_FAST_GATES = Object.freeze({
  suite:
    'the unit suite is the candidate gate (release:check) locally and Windows CI remotely; ' +
    'it needs the machine for tens of minutes, which is not a preflight'
});

/**
 * The `verify-all` invocation that is CI's fast form without the suite.
 *
 * Spelled exactly as `.github/workflows/verify.yml` spells it. It said
 * `--group=static` until 1.8.2: not a flag `verify-all` knew, so it was
 * ignored and the whole fast form ran -- the unit suite too, about 50 minutes
 * on this Mac instead of about 5. `verify-all` now refuses an argument it does
 * not know, and `tests/release-runner-preflight.test.ts` checks that this
 * command selects the preflight's gates and not the suite.
 */
export const STATIC_GATE_COMMAND = Object.freeze(['scripts/verify-all.mjs', '--form=fast', '--gates=static']);

/**
 * How long gate:static may run: a guard against a hang, not a budget.
 *
 * `--gates=static` is seed plus the static phase -- format, lint, typecheck,
 * the design fences, audit, migrations -- about 5 minutes on the release Mac;
 * the suite is not in it (see {@link DEFERRED_FAST_GATES}). Four times that
 * leaves room for a loaded machine and a cold USB disk. It was 30 minutes
 * while the command ran the suite by mistake, which takes about 50 here, so
 * the bound was being raised to fit the wrong work. Do not raise it to fit the
 * suite again: if the static group needs more, something selects the suite.
 */
export const STATIC_TIMEOUT_MS = 20 * 60_000;

/**
 * Contract tests that read source, not behaviour: seconds each, and each has
 * failed CI or a release forty minutes into the suite (list from the flaky-test
 * team, 07.12). Run between the lint and the typecheck.
 */
export const CONTRACT_TESTS = Object.freeze([
  'tests/suite-hygiene.test.ts',
  'tests/team-raw-controls.test.ts',
  'tests/workflow-contract.test.ts',
  'tests/typecheck-ratchet.test.ts',
  'tests/design-token-contract.test.ts',
  'tests/stylesheet-integrity.test.ts',
  'tests/ui-consistency.test.tsx',
  'tests/design-tokens.test.ts',
  'tests/env-registry.test.ts',
  'tests/verify-all.test.ts',
  'tests/analytics-coverage-registry.test.ts',
  'tests/motion-registry.test.ts',
  'tests/auth-session-mutation-contract.test.ts',
  'tests/windows-installer-contract.test.ts',
  'tests/release-notes.test.ts'
]);

/** Paths `npm run format:check` covers, from package.json. */
const PRETTIER_ROOTS = ['apps/', 'packages/', 'tests/', 'scripts/', 'docs/', 'supabase/functions/'];
const PRETTIER_FILES = new Set([
  'AGENTS.md',
  'CLAUDE.md',
  'README.md',
  'TESTER_GUIDE.md',
  'RELEASE_NOTES.md',
  'THIRD_PARTY_NOTICES.md',
  'package.json'
]);
/** Paths `npm run lint` covers, and the extensions ESLint is configured for. */
const ESLINT_ROOTS = ['apps/', 'packages/', 'tests/', 'scripts/'];
const ESLINT_EXTENSIONS = /\.(?:[cm]?js|jsx|tsx?)$/u;

/**
 * The environment the gates run in: the caller's, with the temporary directory
 * on the internal disk.
 *
 * The release worker's TMPDIR points at the external release volume (a USB
 * disk), where the build and the packages want their space. Tests that write
 * and fsync temporary files there ran into their own timeouts and failed
 * gate:static twice in 1.8.2 (release-runner-flow-early, web-publish-contract);
 * every other gate step the adapter runs already sets `/tmp` for the same
 * reason. Set here rather than at each caller, so the release step and
 * `scripts/release-preflight.mjs` cannot disagree. Windows keeps its own.
 *
 * @param {NodeJS.ProcessEnv} env
 * @param {NodeJS.Platform} [platform]
 * @returns {NodeJS.ProcessEnv}
 */
export function fastGatesEnv(env, platform = process.platform) {
  return platform === 'win32' ? env : { ...env, TMPDIR: '/tmp' };
}

/** Bump when what a cached pass means changes. */
const CACHE_VERSION = 1;

export function prettierTargets(files) {
  return files.filter(file => PRETTIER_FILES.has(file) || PRETTIER_ROOTS.some(root => file.startsWith(root)));
}

export function eslintTargets(files) {
  return files.filter(file => ESLINT_EXTENSIONS.test(file) && ESLINT_ROOTS.some(root => file.startsWith(root)));
}

/**
 * The commit this release is measured against: the newest release tag behind
 * it. A release tag is what was last shipped; `origin/main` on this machine
 * may be days old and say a hundred files changed when ten did.
 */
export async function releaseBase({ cwd, sourceSha }) {
  try {
    const { stdout } = await exec(
      'git',
      ['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*', `${sourceSha}^`],
      { cwd }
    );
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

export async function changedFiles({ cwd, base, sourceSha }) {
  const { stdout } = await exec(
    'git',
    ['diff', '--name-only', '--diff-filter=ACMR', base, sourceSha],
    { cwd, maxBuffer: 16 * 1024 * 1024 }
  );
  return stdout.split('\n').filter(Boolean);
}

/** @param {readonly string[]} gateIds */
export function cacheKey(sourceSha, gateIds) {
  return createHash('sha256')
    .update(JSON.stringify({ version: CACHE_VERSION, sourceSha, gateIds: [...gateIds].sort() }))
    .digest('hex')
    .slice(0, 32);
}

/**
 * Runs a command and keeps the tail of what it said.
 *
 * @returns {Promise<{ok: boolean, output: string, durationMs: number}>}
 */
async function runCommand(command, args, { cwd, env, timeoutMs }) {
  const started = Date.now();
  try {
    const { stdout, stderr } = await exec(command, args, {
      cwd,
      env,
      timeout: timeoutMs,
      maxBuffer: 64 * 1024 * 1024
    });
    return { ok: true, output: `${stdout}${stderr}`, durationMs: Date.now() - started };
  } catch (error) {
    const failure = /** @type {{stdout?: string, stderr?: string, message?: string, killed?: boolean}} */ (error);
    const output = `${failure.stdout ?? ''}${failure.stderr ?? ''}` || failure.message || '';
    return {
      ok: false,
      output: failure.killed ? `${output}\n(timed out after ${Math.round(timeoutMs / 1000)} s)` : output,
      durationMs: Date.now() - started
    };
  }
}

function tail(text, lines = 12) {
  return text
    .split('\n')
    .map(line => line.trimEnd())
    .filter(Boolean)
    .slice(-lines);
}

/** The gate `verify-all` names in its failure header. */
export function failedGateOf(output) {
  return output.match(/FAILED at gate:\s*(\S+)/u)?.[1] ?? null;
}

/**
 * The fast gates this preflight guarantees: CI's fast form minus the deferred.
 *
 * @returns {Promise<string[]>}
 */
export async function preflightGateIds() {
  const { gateIdsFor } = await import('../../verify-all.mjs');
  return gateIdsFor('fast').filter(id => !Object.hasOwn(DEFERRED_FAST_GATES, id));
}

/** Files prettier named as unformatted, from `--check` output. */
export function unformattedFiles(output) {
  return output
    .split('\n')
    .map(line => line.match(/^\[warn\]\s+(.+?)\s*$/u)?.[1])
    .filter(file => file && !/^Code style issues/u.test(file));
}

/**
 * @param {{
 *   cwd: string,
 *   sourceSha: string,
 *   gateIds: readonly string[],
 *   cacheDirectory?: string | null,
 *   env?: NodeJS.ProcessEnv,
 *   base?: string | null,
 *   staticTimeoutMs?: number,
 *   runner?: typeof runCommand,
 *   onCheck?: (check: object) => void | Promise<void>
 * }} options
 * @returns {Promise<{ok: boolean, cached: boolean, base: string | null, checks: object[], summary: string | null}>}
 */
export async function runFastGates({
  cwd,
  sourceSha,
  gateIds,
  cacheDirectory = null,
  env: callerEnv = process.env,
  base: givenBase = undefined,
  staticTimeoutMs = STATIC_TIMEOUT_MS,
  runner = runCommand,
  onCheck = () => {}
}) {
  const env = fastGatesEnv(callerEnv);
  const key = cacheKey(sourceSha, gateIds);
  const cacheFile = cacheDirectory ? path.join(cacheDirectory, `${key}.json`) : null;
  if (cacheFile && existsSync(cacheFile)) {
    try {
      const cached = JSON.parse(await readFile(cacheFile, 'utf8'));
      if (cached.ok && cached.sourceSha === sourceSha)
        return { ok: true, cached: true, base: cached.base ?? null, checks: cached.checks, summary: null };
    } catch {
      // An unreadable cache is no cache.
    }
  }

  const checks = [];
  const record = async check => {
    checks.push(check);
    await onCheck(check);
    return check;
  };
  const finish = async ok => {
    const failed = checks.find(check => !check.ok) ?? null;
    const result = { ok, cached: false, base, checks, summary: failed ? `${failed.message} ${failed.fix ?? ''}`.trim() : null };
    if (ok && cacheFile) {
      await mkdir(path.dirname(cacheFile), { recursive: true });
      const temporary = `${cacheFile}.${process.pid}.tmp`;
      await writeFile(temporary, JSON.stringify({ sourceSha, base, gateIds, checks, ok, at: new Date().toISOString() }));
      await rename(temporary, cacheFile);
    }
    return result;
  };

  const base = givenBase === undefined ? await releaseBase({ cwd, sourceSha }) : givenBase;
  const changed = base ? await changedFiles({ cwd, base, sourceSha }).catch(() => null) : null;
  const bin = name => path.join(cwd, 'node_modules/.bin', name);

  if (changed) {
    const formatTargets = prettierTargets(changed);
    if (formatTargets.length) {
      const result = await runner(bin('prettier'), ['--check', '--ignore-unknown', ...formatTargets], {
        cwd,
        env,
        timeoutMs: 5 * 60_000
      });
      const files = unformattedFiles(result.output);
      await record({
        id: 'gate:format-changed',
        ok: result.ok,
        severity: result.ok ? 'info' : 'error',
        message: result.ok
          ? `Форматування змінених файлів (${formatTargets.length}) в порядку.`
          : `Не відформатовано: ${files.slice(0, 5).join(', ') || 'див. деталі'}${files.length > 5 ? ` і ще ${files.length - 5}` : ''}.`,
        fix: result.ok ? null : `npx prettier --write ${files.join(' ') || formatTargets.join(' ')}, закоміть і запусти реліз на новому SHA.`,
        durationMs: result.durationMs,
        detail: { base, files: formatTargets.length, output: result.ok ? [] : tail(result.output) }
      });
      if (!result.ok) return finish(false);
    }
    const lintTargets = eslintTargets(changed);
    if (lintTargets.length) {
      const result = await runner(bin('eslint'), ['--no-warn-ignored', ...lintTargets], {
        cwd,
        env,
        timeoutMs: 10 * 60_000
      });
      await record({
        id: 'gate:lint-changed',
        ok: result.ok,
        severity: result.ok ? 'info' : 'error',
        message: result.ok
          ? `Лінт змінених файлів (${lintTargets.length}) в порядку.`
          : 'Лінт знайшов помилки в змінених файлах.',
        fix: result.ok ? null : 'Виправ помилки ESLint (деталі нижче), закоміть і запусти реліз на новому SHA.',
        durationMs: result.durationMs,
        detail: { base, files: lintTargets.length, output: result.ok ? [] : tail(result.output, 30) }
      });
      if (!result.ok) return finish(false);
    }
  }

  const contracts = CONTRACT_TESTS.filter(file => existsSync(path.join(cwd, file)));
  if (contracts.length) {
    const result = await runner(
      bin('vitest'),
      [
        'run',
        '--project=unit',
        ...contracts,
        '--pool=forks',
        '--poolOptions.forks.singleFork=true',
        // A guard against a hang, not a budget: the tree scanners read the
        // whole checkout inside a test and take 8-10 s on a cold USB disk.
        '--testTimeout=60000'
      ],
      { cwd, env, timeoutMs: 10 * 60_000 }
    );
    await record({
      id: 'gate:contracts',
      ok: result.ok,
      severity: result.ok ? 'info' : 'error',
      message: result.ok
        ? `Контрактні тести (${contracts.length}) пройшли.`
        : 'Контрактний тест не пройшов (гігієна тестів, дизайн-токени, воркфлоу чи реєстри).',
      fix: result.ok
        ? null
        : `Запусти node_modules/.bin/vitest run --project=unit ${contracts.join(' ')}, виправ, закоміть і запусти реліз на новому SHA.`,
      durationMs: result.durationMs,
      detail: { files: contracts.length, output: result.ok ? [] : tail(result.output, 30) }
    });
    if (!result.ok) return finish(false);
  }

  const full = await runner(process.execPath, [...STATIC_GATE_COMMAND], { cwd, env, timeoutMs: staticTimeoutMs });
  const failedGate = full.ok ? null : failedGateOf(full.output);
  await record({
    id: 'gate:static',
    ok: full.ok,
    severity: full.ok ? 'info' : 'error',
    message: full.ok
      ? 'Швидкі гейти CI (format, lint, typecheck, design та інші) пройшли.'
      : `Швидкий гейт CI не пройшов${failedGate ? `: ${failedGate}` : ''}.`,
    fix: full.ok
      ? null
      : `Запусти node ${STATIC_GATE_COMMAND.join(' ')}, виправ, закоміть і запусти реліз на новому SHA.`,
    durationMs: full.durationMs,
    detail: { output: full.ok ? [] : tail(full.output, 30) }
  });
  return finish(full.ok);
}
