/**
 * Signs, on the release machine, everything a hosted Mac needs signed.
 *
 * The scenarios a hosted Mac runs need a signed update manifest for every
 * build and fault they serve, and a beta entitlement for every scenario that
 * starts paid work. Both keys stay here. What travels is their output: files
 * that are useless for anything but these fixture builds on a loopback port,
 * and that expire or are deleted with the qualification's draft release.
 *
 * Usage: node scripts/qualify/presign.mjs --root=<qualification root>
 *   reads  <root>/builds/{arm64,x64}/<A|B|C>/, <root>/builds/forged/
 *   writes <root>/builds/manifests/*.stable.json, <root>/builds/tokens/*.token
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { betaEntitlementToken, entitlementSubject } from '../lib/native-update-capture.mjs';
import { allRuns } from './matrix.mjs';
import { fixtureBuild } from './run-case.mjs';

/** A day: longer than any qualification, short enough to be worthless afterwards. */
const TOKEN_LIFETIME_SECONDS = 24 * 3600;

export function presign(root, repo = fileURLToPath(new URL('../..', import.meta.url))) {
  const builds = path.join(root, 'builds');
  const runs = allRuns();
  const served = new Map();
  const faults = new Set();
  for (const run of runs) {
    for (const role of run.descriptors) {
      const { descriptor } = fixtureBuild(builds, role, run.arch);
      served.set(descriptor, role);
    }
    if (/^(?:publisher|target)=/u.test(run.fault ?? '')) faults.add(run.fault);
  }
  const manifests = path.join(builds, 'manifests');
  const output = execFileSync(
    process.execPath,
    [
      'scripts/native-update-fixture.mjs',
      ...[...served.keys()].map(descriptor => `--descriptor=${descriptor}`),
      `--emit-manifests=${manifests}`,
      ...[...faults].map(fault => `--emit-fault=${fault}`)
    ],
    { cwd: repo, encoding: 'utf8' }
  );
  const tokens = path.join(builds, 'tokens');
  mkdirSync(tokens, { recursive: true });
  const keyFile = path.join(repo, 'config/keys/beta-agent-entitlement.private.pem');
  const subjects = [
    ...new Set(
      runs
        .filter(run => run.steps.some(step => step.endsWith(':entitle')))
        .map(run => entitlementSubject(run.scenario ?? run.case))
    )
  ];
  for (const subject of subjects)
    writeFileSync(
      path.join(tokens, `${subject}.token`),
      `${betaEntitlementToken(subject, keyFile, TOKEN_LIFETIME_SECONDS)}\n`,
      { mode: 0o600 }
    );
  return { manifests: output.trim(), tokens: subjects.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.argv.find(value => value.startsWith('--root='))?.slice(7);
  if (!root) throw new Error('QUALIFY_ROOT_REQUIRED');
  console.log(JSON.stringify(presign(path.resolve(root)), null, 2));
}
