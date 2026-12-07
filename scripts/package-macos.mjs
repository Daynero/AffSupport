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
    ['node', ['scripts/verify-release.mjs', '--mode=candidate']],
    ['npm', ['run', 'verify:team-production']],
    ['zsh', ['scripts/package-dmg.sh']]
  ],
  production: [
    ['npm', ['run', 'build']],
    ['node', ['scripts/verify-release.mjs', '--mode=candidate']],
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
if (!Object.hasOwn(commands, action)) throw new Error('MACOS_PACKAGE_ACTION_INVALID');
const gate = (command, commandArgs) => [command, ...commandArgs].join(' ');
let checked = [];
if (action === 'production-prepare') await removeBuildStamp(process.cwd());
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
if (action === 'production-prepare')
  await writeBuildStamp(process.cwd(), {
    gates: commands[action].map(([command, commandArgs]) => gate(command, commandArgs))
  });
