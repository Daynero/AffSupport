/**
 * The fixture builds' way to a hosted Mac and back off the internet.
 *
 * A hosted Mac needs the signed fixture builds, and a public repository has
 * nowhere private to put a gigabyte except a draft release: visible only to
 * people who can push, never published, with no tag while it is a draft.
 *
 *   create  on the release machine: one draft prerelease `qualify-fixtures-<run>`
 *           holding the builds, the pre-signed manifests and entitlements, and an
 *           index of where each file belongs. Nothing of a real release.
 *   fetch   on a hosted Mac: download that draft and lay the files out again.
 *   delete  on the release machine, after the run: remove the draft (and its tag,
 *           had it ever been published). Refuses anything that is not such a draft.
 *
 * Usage:
 *   node scripts/qualify/fixtures-release.mjs create --root=<dir> --run=<id>
 *   node scripts/qualify/fixtures-release.mjs fetch  --root=<dir> --tag=qualify-fixtures-<id>
 *   node scripts/qualify/fixtures-release.mjs delete --tag=qualify-fixtures-<id>
 */
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TAG = /^qualify-fixtures-[a-z0-9][a-z0-9-]{0,62}$/u;
const BUILDS = [
  ['arm64', 'A'],
  ['arm64', 'B'],
  ['arm64', 'C'],
  ['x64', 'A'],
  ['x64', 'B']
];
const gh = (args, options = {}) =>
  execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...options });

/** Every file a hosted Mac needs, as `[path under builds/, absolute file]`. */
export function fixtureFiles(root) {
  const builds = path.join(root, 'builds');
  const files = [];
  const take = (relative, wanted) => {
    const directory = path.join(builds, relative);
    const names = readdirSync(directory).filter(wanted).sort();
    if (!names.length) throw new Error(`QUALIFY_FIXTURES_INCOMPLETE ${relative}`);
    for (const name of names) files.push([path.join(relative, name), path.join(directory, name)]);
  };
  const packageFile = name => name.endsWith('.zip') || name.endsWith('.zip.native-update.json');
  for (const [arch, role] of BUILDS) take(path.join(arch, role), packageFile);
  take('forged', packageFile);
  take('manifests', name => name.endsWith('.stable.json'));
  take('tokens', name => name.endsWith('.token'));
  const assets = new Set(files.map(([relative]) => path.basename(relative)));
  // A release holds a flat list of names: two files of one name would silently be one.
  if (assets.size !== files.length) throw new Error('QUALIFY_FIXTURES_NAME_COLLISION');
  return files;
}

function create(root, run) {
  const tag = `qualify-fixtures-${run}`;
  if (!TAG.test(tag)) throw new Error('QUALIFY_FIXTURES_RUN_INVALID');
  const files = fixtureFiles(root);
  const work = mkdtempSync(path.join(os.tmpdir(), 'qualify-fixtures-'));
  try {
    const index = path.join(work, 'index.json');
    writeFileSync(
      index,
      `${JSON.stringify({ schemaVersion: 1, tag, files: files.map(([relative]) => relative) }, null, 2)}\n`
    );
    gh([
      'release',
      'create',
      tag,
      '--draft',
      '--prerelease',
      '--title',
      `${tag} (test fixtures, not a release)`,
      '--notes',
      'Fixture builds of a native-update qualification run. Loopback-only beta builds; never published; deleted when the run ends.',
      index,
      ...files.map(([, file]) => file)
    ]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return { tag, files: files.length };
}

function fetchFixtures(root, tag) {
  if (!TAG.test(tag)) throw new Error('QUALIFY_FIXTURES_TAG_INVALID');
  const builds = path.join(root, 'builds');
  const incoming = path.join(root, 'incoming');
  rmSync(incoming, { recursive: true, force: true });
  mkdirSync(incoming, { recursive: true });
  gh(['release', 'download', tag, '--dir', incoming]);
  const index = JSON.parse(readFileSync(path.join(incoming, 'index.json'), 'utf8'));
  if (index.schemaVersion !== 1 || index.tag !== tag)
    throw new Error('QUALIFY_FIXTURES_INDEX_INVALID');
  for (const relative of index.files) {
    // The index names where a file goes: it must stay inside builds/.
    const target = path.resolve(builds, relative);
    if (!target.startsWith(`${builds}${path.sep}`))
      throw new Error('QUALIFY_FIXTURES_INDEX_INVALID');
    mkdirSync(path.dirname(target), { recursive: true });
    renameSync(path.join(incoming, path.basename(relative)), target);
    if (relative.endsWith('.token')) chmodSync(target, 0o600);
  }
  rmSync(incoming, { recursive: true, force: true });
  return { tag, files: index.files.length };
}

function remove(tag) {
  if (!TAG.test(tag)) throw new Error('QUALIFY_FIXTURES_TAG_INVALID');
  const release = JSON.parse(
    gh(['release', 'view', tag, '--json', 'isDraft,isPrerelease,tagName'])
  );
  // Only ever the thing `create` made: a draft prerelease of this name.
  if (!release.isDraft || !release.isPrerelease || release.tagName !== tag)
    throw new Error('QUALIFY_FIXTURES_NOT_A_FIXTURE_DRAFT');
  gh(['release', 'delete', tag, '--yes', '--cleanup-tag']);
  return { deleted: tag };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...rest] = process.argv.slice(2);
  const option = name => rest.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
  const root = option('root') ? path.resolve(option('root')) : null;
  let result;
  if (command === 'create' && root && option('run')) result = create(root, option('run'));
  else if (command === 'fetch' && root && option('tag'))
    result = fetchFixtures(root, option('tag'));
  else if (command === 'delete' && option('tag')) result = remove(option('tag'));
  else throw new Error('QUALIFY_FIXTURES_USAGE (create | fetch | delete)');
  console.log(JSON.stringify(result, null, 2));
}
