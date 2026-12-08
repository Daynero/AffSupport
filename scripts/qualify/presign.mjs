/**
 * Signs, on the release machine, everything a hosted Mac needs signed.
 *
 * The scenarios a hosted Mac runs need a signed update manifest for every
 * build and fault they serve, and a beta entitlement for every scenario that
 * starts paid work. Both keys stay here. What travels is their output: files
 * that are useless for anything but these fixture builds on a loopback port,
 * and that expire or are deleted with the qualification's draft release.
 *
 * Usage: node scripts/qualify/presign.mjs --root=<qualification root> [--entitlement-key=<pem>]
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

/** The fixture profile sealed in a build's archive: the one every build of a qualification shares. */
function archiveProfile(archive) {
  const plist = execFileSync(
    '/usr/bin/unzip',
    ['-p', archive, 'Soty Beta.app/Contents/Info.plist'],
    { maxBuffer: 65536 }
  );
  const profile = JSON.parse(
    execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], {
      input: plist,
      encoding: 'utf8'
    })
  ).SotyUpdateFixtureProfile;
  if (typeof profile !== 'string') throw new Error('QUALIFY_FIXTURE_WITHOUT_PROFILE');
  return profile;
}

export function presign(
  root,
  {
    repo = fileURLToPath(new URL('../..', import.meta.url)),
    entitlementKey = /** @type {string | null} */ (null)
  } = {}
) {
  const builds = path.join(root, 'builds');
  const runs = allRuns();
  const served = new Map();
  const faults = new Set();
  for (const run of runs) {
    for (const role of run.descriptors) {
      const { descriptor } = fixtureBuild(builds, role, run.arch);
      served.set(descriptor, role);
    }
    const fault = /** @type {{fault?: string}} */ (run).fault ?? '';
    if (/^(?:publisher|target)=/u.test(fault)) faults.add(fault);
  }
  const manifests = path.join(builds, 'manifests');
  const profile = archiveProfile(fixtureBuild(builds, 'A', 'arm64').archive);
  // One candidate at a time: the forged archive answers at the genuine one's address, and
  // the fixture refuses to hold two candidates for one address.
  const output = [...served.keys()].map(descriptor =>
    execFileSync(
      process.execPath,
      [
        'scripts/native-update-fixture.mjs',
        `--descriptor=${descriptor}`,
        `--profile=${profile}`,
        `--emit-manifests=${manifests}`,
        ...[...faults].map(fault => `--emit-fault=${fault}`)
      ],
      { cwd: repo, encoding: 'utf8' }
    ).trim()
  );
  const tokens = path.join(builds, 'tokens');
  mkdirSync(tokens, { recursive: true });
  const keyFile =
    entitlementKey ?? path.join(repo, 'config/keys/beta-agent-entitlement.private.pem');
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
  return { manifests: output, tokens: subjects.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const option = name =>
    process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
  const root = option('root');
  if (!root) throw new Error('QUALIFY_ROOT_REQUIRED');
  const entitlementKey = option('entitlement-key');
  console.log(
    JSON.stringify(
      presign(path.resolve(root), {
        entitlementKey: entitlementKey ? path.resolve(entitlementKey) : null
      }),
      null,
      2
    )
  );
}
