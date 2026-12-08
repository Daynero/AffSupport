/**
 * The fixture builds' way to a hosted Mac and back off the internet.
 *
 * A hosted Mac needs the signed fixture builds, and a public repository has
 * nowhere private to put a gigabyte except a draft release: visible only to
 * people who can push, never published, with no tag while it is a draft.
 *
 *   open       on the release machine, before the fixtures are built: the draft
 *              prerelease `qualify-fixtures-<run>`, holding only `build-env.json` --
 *              the two beta settings a hosted fixture build needs. They are public
 *              halves, and still they travel here and not through a workflow's
 *              inputs: nothing of `.env.beta` is written into a public log.
 *   build-env  on a hosted Mac: read that file and write the `.env.beta` of a
 *              fixture build. Says the names it wrote, never the values.
 *   create     on the release machine: put the finished builds, the pre-signed
 *              manifests and entitlements, and an index of where each file belongs
 *              into the draft (making it, when `open` did not). Nothing of a real
 *              release.
 *   fetch      on a hosted Mac: download that draft and lay the files out again.
 *   delete     on the release machine, after the run: remove the draft (and its
 *              tag, had it ever been published). Refuses anything that is not such
 *              a draft.
 *
 * Usage:
 *   node scripts/qualify/fixtures-release.mjs open      --run=<id> [--env=<.env.beta>]
 *   node scripts/qualify/fixtures-release.mjs build-env --tag=qualify-fixtures-<id> --out=<.env.beta>
 *   node scripts/qualify/fixtures-release.mjs create    --root=<dir> --run=<id>
 *   node scripts/qualify/fixtures-release.mjs fetch     --root=<dir> --tag=qualify-fixtures-<id>
 *   node scripts/qualify/fixtures-release.mjs delete    --tag=qualify-fixtures-<id>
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
  statSync,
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
const TITLE = tag => `${tag} (test fixtures, not a release)`;
const NOTES =
  'Fixture builds of a native-update qualification run. Loopback-only beta builds; never published; deleted when the run ends.';

/** The draft of this name, or null. Anything of this name that is not such a draft is refused. */
function draft(tag) {
  let said;
  try {
    said = gh(['release', 'view', tag, '--json', 'isDraft,isPrerelease,tagName'], {
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } catch (error) {
    // «There is none» is an answer. Anything else GitHub says is not: a lookup that could
    // not be made must never read as a draft that is gone, or as one that may be made.
    const stderr = String(/** @type {{stderr?: unknown}} */ (error).stderr ?? '').trim();
    if (/^release not found$/imu.test(stderr)) return null;
    throw new Error(`QUALIFY_FIXTURES_LOOKUP_FAILED ${stderr.slice(0, 200)}`, { cause: error });
  }
  const release = JSON.parse(said);
  if (!release.isDraft || !release.isPrerelease || release.tagName !== tag)
    throw new Error('QUALIFY_FIXTURES_NOT_A_FIXTURE_DRAFT');
  return release;
}

/** The two settings of the beta profile a hosted fixture build is given: public halves only. */
const BUILD_SETTINGS = Object.freeze({
  AGENT_ENTITLEMENT_PUBLIC_KEY: /^[A-Za-z0-9+/]{80,200}={0,2}$/u,
  VITE_SUPABASE_PUBLISHABLE_KEY: /^[A-Za-z0-9._-]{20,400}$/u
});

/** Reads exactly those two names out of a `.env.beta`, whatever else it holds. */
export function buildSettings(envText) {
  const settings = {};
  for (const [name, shape] of Object.entries(BUILD_SETTINGS)) {
    const line = envText.split('\n').find(entry => entry.startsWith(`${name}=`));
    const value = line?.slice(name.length + 1).trim() ?? '';
    if (!shape.test(value)) throw new Error(`QUALIFY_BETA_SETTING_INVALID ${name}`);
    settings[name] = value;
  }
  return settings;
}

/** The backend every fixture's page signs in to: the beta one, on the machine that runs it. */
export const FIXTURE_BACKEND = 'http://127.0.0.1:54321';

/** The `.env.beta` of a hosted fixture build. The picker key is left out: no scenario opens one. */
export function fixtureEnvFile(settings) {
  for (const [name, shape] of Object.entries(BUILD_SETTINGS))
    if (!shape.test(settings?.[name] ?? ''))
      throw new Error(`QUALIFY_BETA_SETTING_INVALID ${name}`);
  return [
    `VITE_SUPABASE_URL=${FIXTURE_BACKEND}`,
    `VITE_SUPABASE_PUBLISHABLE_KEY=${settings.VITE_SUPABASE_PUBLISHABLE_KEY}`,
    'VITE_TEAM_DIRECT_ADD_MODE=disabled',
    `AGENT_ENTITLEMENT_PUBLIC_KEY=${settings.AGENT_ENTITLEMENT_PUBLIC_KEY}`,
    ''
  ].join('\n');
}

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

function open(run, envFile) {
  const tag = `qualify-fixtures-${run}`;
  if (!TAG.test(tag)) throw new Error('QUALIFY_FIXTURES_RUN_INVALID');
  const settings = buildSettings(readFileSync(envFile, 'utf8'));
  const work = mkdtempSync(path.join(os.tmpdir(), 'qualify-fixtures-'));
  try {
    const file = path.join(work, 'build-env.json');
    writeFileSync(file, `${JSON.stringify({ schemaVersion: 1, tag, settings }, null, 2)}\n`);
    if (draft(tag)) gh(['release', 'upload', tag, file, '--clobber']);
    else
      gh([
        'release',
        'create',
        tag,
        '--draft',
        '--prerelease',
        '--title',
        TITLE(tag),
        '--notes',
        NOTES,
        file
      ]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return { tag, settings: Object.keys(settings) };
}

function buildEnv(tag, out) {
  if (!TAG.test(tag)) throw new Error('QUALIFY_FIXTURES_TAG_INVALID');
  const work = mkdtempSync(path.join(os.tmpdir(), 'qualify-fixtures-'));
  try {
    gh(['release', 'download', tag, '--pattern', 'build-env.json', '--dir', work]);
    const given = JSON.parse(readFileSync(path.join(work, 'build-env.json'), 'utf8'));
    if (given.schemaVersion !== 1 || given.tag !== tag)
      throw new Error('QUALIFY_FIXTURES_BUILD_ENV_INVALID');
    writeFileSync(out, fixtureEnvFile(given.settings), { mode: 0o600 });
    return { tag, wrote: Object.keys(BUILD_SETTINGS) };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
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
    const assets = [index, ...files.map(([, file]) => file)];
    // `open` may have made the draft already, for the builds; the fixtures join it. An
    // archive that is there with its size is not sent again -- a gigabyte upload that
    // broke off goes on from where it stopped. Everything small is always sent: a
    // token signed again has the size of the one it replaces.
    if (draft(tag)) {
      const there = new Map(
        JSON.parse(gh(['release', 'view', tag, '--json', 'assets'])).assets.map(asset => [
          asset.name,
          asset.size
        ])
      );
      const missing = assets.filter(
        file => !file.endsWith('.zip') || there.get(path.basename(file)) !== statSync(file).size
      );
      gh(['release', 'upload', tag, ...missing, '--clobber']);
    } else
      gh([
        'release',
        'create',
        tag,
        '--draft',
        '--prerelease',
        '--title',
        TITLE(tag),
        '--notes',
        NOTES,
        ...assets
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

/**
 * Removes a git tag of a fixture draft's name, if somebody made one: publishing the
 * draft would. None is the expected answer; any answer but «none» or «removed» is an error.
 */
function removeTag(tag) {
  try {
    gh(['api', '--silent', `repos/{owner}/{repo}/git/ref/tags/${tag}`], {
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } catch (error) {
    const stderr = String(/** @type {{stderr?: unknown}} */ (error).stderr ?? '').trim();
    if (/\(HTTP 404\)/u.test(stderr)) return false;
    throw new Error(`QUALIFY_FIXTURES_TAG_LOOKUP_FAILED ${stderr.slice(0, 200)}`, { cause: error });
  }
  gh(['api', '--silent', '-X', 'DELETE', `repos/{owner}/{repo}/git/refs/tags/${tag}`]);
  return true;
}

function remove(tag) {
  if (!TAG.test(tag)) throw new Error('QUALIFY_FIXTURES_TAG_INVALID');
  // Only ever the thing `open` or `create` made: a draft prerelease of this name. A draft
  // that is already gone is what was asked for, so deleting twice is not a failure.
  const existed = Boolean(draft(tag));
  // Without --cleanup-tag: a draft has no tag until it is published, gh deletes the draft,
  // then fails on the tag that never was -- and the caller is told a deletion that
  // happened did not. The tag is looked for on its own, below.
  if (existed) gh(['release', 'delete', tag, '--yes']);
  const tagRemoved = removeTag(tag);
  return existed ? { deleted: tag, tagRemoved } : { deleted: tag, already: true, tagRemoved };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...rest] = process.argv.slice(2);
  const option = name => rest.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
  const given = name => option(name) ?? '';
  const root = option('root') ? path.resolve(given('root')) : null;
  let result;
  if (command === 'open' && option('run'))
    result = open(option('run'), path.resolve(option('env') ?? '.env.beta'));
  else if (command === 'build-env' && option('tag') && option('out'))
    result = buildEnv(option('tag'), path.resolve(given('out')));
  else if (command === 'create' && root && option('run')) result = create(root, option('run'));
  else if (command === 'fetch' && root && option('tag'))
    result = fetchFixtures(root, option('tag'));
  else if (command === 'delete' && option('tag')) result = remove(option('tag'));
  else throw new Error('QUALIFY_FIXTURES_USAGE (open | build-env | create | fetch | delete)');
  console.log(JSON.stringify(result, null, 2));
}
