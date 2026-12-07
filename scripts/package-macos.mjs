import { spawnSync } from 'node:child_process';
import { removeBuildStamp, verifyBuildStamp, writeBuildStamp } from './lib/build-stamp.mjs';
import { parseMacosTarget } from './lib/macos-target.mjs';

// npm appends arguments to only the last command in an && chain. Validate once,
// then forward the same closed target through every package and verification step.
const [action, ...args] = process.argv.slice(2);
const target = parseMacosTarget(args);
const commands = {
  'dev-dmg': [
    ['zsh', ['scripts/package-dev-mac.sh']],
    ['zsh', ['scripts/package-dev-dmg.sh']],
    ['zsh', ['scripts/verify-dev-package.sh']]
  ],
  'production-dmg': [
    // TEST-ONLY (relspeed/test-mac, do not merge): `contract` instead of `candidate`.
    // v1.8.1 is published, so `candidate` would refuse to build it again, and a new
    // version needs a manifest signed with the release key, which no test touches.
    ['node', ['scripts/verify-release.mjs', '--mode=contract']],
    ['npm', ['run', 'verify:team-production']],
    ['zsh', ['scripts/package-dmg.sh']]
  ],
  production: [
    ['npm', ['run', 'build']],
    // TEST-ONLY (relspeed/test-mac, do not merge): `contract` instead of `candidate`.
    // v1.8.1 is published, so `candidate` would refuse to build it again, and a new
    // version needs a manifest signed with the release key, which no test touches.
    ['node', ['scripts/verify-release.mjs', '--mode=contract']],
    ['npm', ['run', 'verify:team-production']],
    ['node', ['scripts/verify-beta-promotion.mjs']],
    ['zsh', ['scripts/package-mac.sh']]
  ]
};
/**
 * Everything `production` does before it packages, as an action of its own.
 *
 * The build and the gates that read it do not depend on the target, so a
 * caller packaging both targets runs them once, here, and is given a stamp:
 * the commit, a digest of the build outputs and the commands that passed. A
 * later action handed that stamp (`SOTY_PACKAGE_BUILD_STAMP`) skips exactly
 * those commands -- after proving the stamp still describes this tree. See
 * lib/build-stamp.mjs.
 */
commands['production-prepare'] = commands.production.filter(([command]) => command !== 'zsh');
/**
 * The same three actions for the hosted build (.github/workflows/release-macos.yml).
 *
 * They leave out two gates a hosted runner cannot answer, because the answer
 * is on the release machine and is meant to stay there:
 *
 *   - `verify-beta-promotion`: was the packaged beta of this commit verified?
 *     That record is a file the release machine wrote.
 *   - `verify:team-production`: does the deployed backend hold its secrets and
 *     report ready? That is asked with the owner's Supabase login.
 *
 * Neither is dropped. The release runner asks the first in `readiness` and the
 * second in `candidate_gate` -- both before the step that accepts what the
 * hosted build made -- and `deploy` asks both again; nothing is published
 * without them.
 *
 * So that this cannot become a way to package around the gates by hand, the
 * hosted actions refuse to run anywhere but in GitHub Actions.
 */
const RELEASE_MACHINE_GATES = ['scripts/verify-beta-promotion.mjs', 'verify:team-production'];
const hosted = list =>
  list.filter(([, commandArgs]) => !commandArgs.some(arg => RELEASE_MACHINE_GATES.includes(arg)));
commands['production-cloud'] = hosted(commands.production);
commands['production-cloud-prepare'] = hosted(commands['production-prepare']);
commands['production-cloud-dmg'] = hosted(commands['production-dmg']);
if (!Object.hasOwn(commands, action)) throw new Error('MACOS_PACKAGE_ACTION_INVALID');
if (action.startsWith('production-cloud') && process.env.GITHUB_ACTIONS !== 'true') {
  process.stderr.write(
    'MACOS_CLOUD_ACTION_OUTSIDE_CI: the hosted actions leave two gates to the release machine and run only in GitHub Actions; use package:mac here\n'
  );
  process.exit(1);
}
const prepares = action.endsWith('-prepare');
const gate = (command, commandArgs) => [command, ...commandArgs].join(' ');
let checked = [];
if (prepares) await removeBuildStamp(process.cwd());
else if (process.env.SOTY_PACKAGE_BUILD_STAMP) {
  // A stamp that no longer matches is refused, not rebuilt over: whoever asked
  // for reuse may have another target reading these files right now.
  try {
    checked = (await verifyBuildStamp(process.cwd(), process.env.SOTY_PACKAGE_BUILD_STAMP)).gates;
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : 'PACKAGE_BUILD_STAMP_INVALID'}\n`
    );
    process.exit(1);
  }
}
for (const [command, commandArgs] of commands[action]) {
  if (checked.includes(gate(command, commandArgs))) {
    process.stdout.write(`package: ${gate(command, commandArgs)} already passed for this build\n`);
    continue;
  }
  const forwarded = command === 'zsh' ? [...commandArgs, `--arch=${target.arch}`] : commandArgs;
  const result = spawnSync(command, forwarded, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
if (prepares)
  await writeBuildStamp(process.cwd(), {
    gates: commands[action].map(([command, commandArgs]) => gate(command, commandArgs))
  });
