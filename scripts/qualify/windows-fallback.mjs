/**
 * The one case of a qualification that is about Windows: a release that gives the
 * Mac a native updater must leave Windows on the installer path it has.
 *
 * Nothing is launched for it. It rests on two things, and both are made here:
 *   - what the signed manifest says -- a Windows installer is published, and no
 *     native update is offered for Windows (`windows-fallback/static.txt`);
 *   - the focused regressions of the update notice and of the agent's capability,
 *     run on the qualified source (`windows-fallback/tests-windows.log`). They need
 *     no Mac: a hosted Linux machine runs them while the Macs run the scenarios.
 *
 * Usage, from the checkout of the qualified source:
 *   node <harness>/scripts/qualify/windows-fallback.mjs tests --sha=<40 hex> --evidence=<dir>
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The regressions the case names: the notice, the Windows dialog, the platform split, the capability. */
export const WINDOWS_FALLBACK_TESTS = Object.freeze([
  'tests/release-update-notice.test.tsx',
  'tests/local-app-dialog-windows.test.tsx',
  'tests/native-update-platform.test.ts',
  'tests/macos-artifact-selection.test.ts',
  'tests/native-app-update-capability.test.ts'
]);

/** What a signed manifest says about Windows, as lines a rule can read. */
export function windowsStatic(manifest, now = new Date()) {
  const windows = manifest.artifacts?.['windows-x64'];
  const native = Object.keys(manifest.nativeUpdates ?? {}).sort();
  const artifacts = Object.keys(manifest.artifacts ?? {}).sort();
  return [
    `# windows-fallback static evidence ${now.toISOString()}`,
    `release ${manifest.version} ${manifest.buildId}`,
    `artifacts: ${artifacts.join(' ') || 'none'}`,
    windows
      ? `windows artifact: ${path.basename(new URL(windows.url).pathname)} ${windows.sha256}`
      : 'windows artifact: none',
    `nativeUpdates targets: ${native.join(' ') || 'none'}`,
    `windows in nativeUpdates: ${native.some(target => target.startsWith('windows'))}`,
    ''
  ].join('\n');
}

/** Writes the static half beside the evidence and returns where. */
export function writeWindowsStatic(manifest, evidence) {
  const file = path.join(evidence, 'windows-fallback/static.txt');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, windowsStatic(manifest));
  return file;
}

/**
 * Runs the regressions in `cwd` -- a checkout of the qualified source -- and writes what
 * they said and how they ended. A test file the source does not have is a failure said
 * by name: a filter that matches nothing would otherwise pass in silence.
 *
 * @param {{
 *   sha: string,
 *   evidence: string,
 *   cwd?: string,
 *   spawn?: (command: string, args: string[], options: any) =>
 *     {status: number | null, stdout?: unknown, stderr?: unknown}
 * }} where `spawn` is a test's stand-in for the real command
 * @returns {{exit: number, file: string}}
 */
export function runWindowsTests({ sha, evidence, cwd = process.cwd(), spawn = spawnSync }) {
  if (!/^[a-f0-9]{40}$/u.test(sha ?? '')) throw new Error('QUALIFY_SHA_REQUIRED');
  const file = path.join(evidence, 'windows-fallback/tests-windows.log');
  mkdirSync(path.dirname(file), { recursive: true });
  const missing = WINDOWS_FALLBACK_TESTS.filter(test => !existsSync(path.join(cwd, test)));
  let said;
  let exit;
  if (missing.length) {
    said = missing.map(test => `missing ${test}`).join('\n');
    exit = 1;
  } else {
    const result = spawn(
      'npx',
      [
        'vitest',
        'run',
        ...WINDOWS_FALLBACK_TESTS,
        '--pool=forks',
        '--poolOptions.forks.singleFork=true'
      ],
      {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, CI: 'true', NO_COLOR: '1' },
        maxBuffer: 64 * 1024 * 1024
      }
    );
    said = `${result.stdout ?? ''}${result.stderr ?? ''}`.trimEnd();
    exit = typeof result.status === 'number' ? result.status : 1;
  }
  writeFileSync(file, `${said}\n\nexit=${exit} source=${sha}\n`);
  return { exit, file };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, ...rest] = process.argv.slice(2);
  const options = Object.fromEntries(
    rest.map(value => {
      const match = /^--([a-z-]+)=(.*)$/su.exec(value);
      if (!match) throw new Error(`QUALIFY_ARGUMENT ${value}`);
      return [match[1], match[2]];
    })
  );
  if (action !== 'tests' || !options.evidence) throw new Error('QUALIFY_COMMAND (tests)');
  const result = runWindowsTests({ sha: options.sha, evidence: path.resolve(options.evidence) });
  console.log(JSON.stringify(result));
  process.exitCode = result.exit === 0 ? 0 : 1;
}
