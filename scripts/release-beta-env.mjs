#!/usr/bin/env node
/**
 * The beta settings a hosted beta build is given, and the way they get there.
 *
 * `scripts/package-beta-mac.sh` reads six names out of `.env.beta` and nothing
 * else: the loopback Supabase URL and its publishable (anon) key, the beta
 * entitlement PUBLIC key, the direct-add switch, and the Picker key and project
 * number -- the same six `betaPublicConfigDigest` binds a beta package to. All
 * six are public halves: each ends up in the web bundle or the launcher of the
 * app anyway. The rest of `.env.beta` is never read here, and in particular
 * never a delivery credential (`RESEND_API_KEY`), however it is filled in.
 *
 * They still do not travel through a workflow input, which a public repository
 * shows to anyone: the release machine puts them in a draft prerelease of its
 * own (`release-beta-env-<run>`), which only a token that may push can see, and
 * the hosted job writes its `.env.beta` from that. The same way the fixture
 * builds of a qualification get theirs (scripts/qualify/fixtures-release.mjs).
 *
 *   open       on the release machine, before the macOS build is dispatched
 *   build-env  on a hosted Mac: write `.env.beta` and prove it digests as the
 *              release machine's does; says the names, never the values
 *   record     on a hosted Mac, after packaging: what was built, for the runner
 *   delete     on the release machine, when the run no longer needs the draft
 *
 * Usage:
 *   node scripts/release-beta-env.mjs open      --run=<run id> [--env=.env.beta]
 *   node scripts/release-beta-env.mjs build-env --tag=release-beta-env-<run> --out=.env.beta
 *   node scripts/release-beta-env.mjs record    --arch=<arm64|x64> --source=<sha> --out=<file>
 *   node scripts/release-beta-env.mjs delete    --tag=release-beta-env-<run>
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TAG = /^release-beta-env-[a-z0-9][a-z0-9-]{0,62}$/u;

/**
 * The whitelist: exactly what goes into the draft, each with the shape it must
 * have. A value of any other shape -- a production URL, a service-role key, a
 * private key pasted into the public slot -- is refused rather than carried.
 */
export const BETA_BUILD_SETTINGS = Object.freeze({
  VITE_SUPABASE_URL: /^http:\/\/127\.0\.0\.1:\d{2,5}$/u,
  VITE_SUPABASE_PUBLISHABLE_KEY: /^[A-Za-z0-9._-]{20,400}$/u,
  AGENT_ENTITLEMENT_PUBLIC_KEY: /^[A-Za-z0-9+/]{80,200}={0,2}$/u,
  VITE_TEAM_DIRECT_ADD_MODE: /^[a-z-]{0,32}$/u,
  VITE_GOOGLE_PICKER_API_KEY: /^(?:AIza[0-9A-Za-z_-]{35})?$/u,
  VITE_GOOGLE_PROJECT_NUMBER: /^\d{0,20}$/u
});

/** The draft of one run. */
export function betaEnvTag(runId) {
  const tag = `release-beta-env-${String(runId).toLowerCase()}`;
  if (!TAG.test(tag)) throw new Error('BETA_ENV_RUN_INVALID');
  return tag;
}

/** A publishable key that is a JWT must say it is the anon one. */
function anonOnly(value) {
  const parts = value.split('.');
  if (parts.length !== 3) return true;
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')).role === 'anon';
  } catch {
    return false;
  }
}

/**
 * Exactly the whitelisted names out of an `.env.beta`, whatever else it holds.
 * Values are taken as `betaPublicConfigDigest` takes them: untrimmed, absent as ''.
 *
 * @param {string} envText
 * @returns {Record<string, string>}
 */
export function betaBuildSettings(envText) {
  const lines = envText.split(/\r?\n/u);
  return checkedSettings(
    Object.fromEntries(
      Object.keys(BETA_BUILD_SETTINGS).map(name => [
        name,
        lines.find(line => line.startsWith(`${name}=`))?.slice(name.length + 1) ?? ''
      ])
    )
  );
}

/**
 * The whitelisted settings, each held to its shape; anything else is dropped.
 *
 * @param {Record<string, unknown> | null | undefined} given
 * @returns {Record<string, string>}
 */
function checkedSettings(given) {
  /** @type {Record<string, string>} */
  const settings = {};
  for (const [name, shape] of Object.entries(BETA_BUILD_SETTINGS)) {
    const value = given?.[name] ?? '';
    if (typeof value !== 'string' || !shape.test(value))
      throw new Error(`BETA_SETTING_INVALID ${name}`);
    settings[name] = value;
  }
  if (!settings.AGENT_ENTITLEMENT_PUBLIC_KEY || !settings.VITE_SUPABASE_PUBLISHABLE_KEY)
    throw new Error('BETA_SETTING_INVALID a required public key is empty');
  if (!anonOnly(settings.VITE_SUPABASE_PUBLISHABLE_KEY))
    throw new Error('BETA_SETTING_INVALID VITE_SUPABASE_PUBLISHABLE_KEY is not an anon key');
  return settings;
}

/**
 * The `.env.beta` of a hosted beta build: the whitelist, nothing more.
 *
 * @param {Record<string, unknown> | null | undefined} settings
 */
export function betaEnvFile(settings) {
  return `${Object.entries(checkedSettings(settings))
    .map(([name, value]) => `${name}=${value}`)
    .join('\n')}\n`;
}

/** As `betaPublicConfigDigest` (platform-evidence.mjs) computes it, from settings. */
export function betaSettingsDigest(settings) {
  const values = Object.fromEntries(
    [
      'VITE_SUPABASE_URL',
      'VITE_SUPABASE_PUBLISHABLE_KEY',
      'AGENT_ENTITLEMENT_PUBLIC_KEY',
      'VITE_TEAM_DIRECT_ADD_MODE',
      'VITE_GOOGLE_PICKER_API_KEY',
      'VITE_GOOGLE_PROJECT_NUMBER'
    ].map(key => [key, settings[key] ?? ''])
  );
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

/**
 * What a hosted beta job says it made, for the runner to hold it to.
 *
 * @param {{arch: string, sourceSha: string, root: string, publicConfigDigest: string}} options
 */
export function betaRecord({ arch, sourceSha, root, publicConfigDigest }) {
  if (!['arm64', 'x64'].includes(arch)) throw new Error('BETA_RECORD_ARCH_INVALID');
  if (!/^[a-f0-9]{40}$/u.test(sourceSha)) throw new Error('BETA_RECORD_SOURCE_INVALID');
  const archives = readdirSync(root).filter(name =>
    new RegExp(`^Soty-Beta-.+-macOS-${arch}\\.zip$`, 'u').test(name)
  );
  if (archives.length !== 1) throw new Error('BETA_RECORD_ARCHIVE_MISSING');
  const archive = archives[0];
  const sha256 = readFileSync(path.join(root, `${archive}.sha256`), 'utf8')
    .trim()
    .split(/\s+/u)[0];
  const release = JSON.parse(
    readFileSync(path.join(root, 'Soty Beta.app/Contents/Resources/release.json'), 'utf8')
  );
  if (release.sourceRevision !== sourceSha || release.channel !== 'beta')
    throw new Error('BETA_RECORD_SOURCE_MISMATCH');
  return {
    schemaVersion: 1,
    target: `macos-${arch}`,
    sourceSha,
    publicConfigDigest,
    archive: { name: archive, sha256 },
    version: release.version ?? null
  };
}

const gh = (args, options = {}) =>
  execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...options });

/** The draft of this name, or null. Anything of this name that is not such a draft is refused. */
function draft(tag) {
  let said;
  try {
    said = gh(['release', 'view', tag, '--json', 'isDraft,isPrerelease,tagName'], {
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } catch (error) {
    const stderr = String(/** @type {{stderr?: unknown}} */ (error).stderr ?? '').trim();
    if (/^release not found$/imu.test(stderr)) return null;
    throw new Error(`BETA_ENV_LOOKUP_FAILED ${stderr.slice(0, 200)}`, { cause: error });
  }
  const release = JSON.parse(said);
  if (!release.isDraft || !release.isPrerelease || release.tagName !== tag)
    throw new Error('BETA_ENV_NOT_A_DRAFT');
  return release;
}

function open(run, envFile) {
  const tag = betaEnvTag(run);
  const settings = betaBuildSettings(readFileSync(envFile, 'utf8'));
  const work = mkdtempSync(path.join(os.tmpdir(), 'release-beta-env-'));
  try {
    const file = path.join(work, 'build-env.json');
    writeFileSync(
      file,
      `${JSON.stringify({ schemaVersion: 1, tag, settings, publicConfigDigest: betaSettingsDigest(settings) }, null, 2)}\n`
    );
    if (draft(tag)) gh(['release', 'upload', tag, file, '--clobber']);
    else
      gh([
        'release',
        'create',
        tag,
        '--draft',
        '--prerelease',
        '--title',
        `${tag} (beta build settings, not a release)`,
        '--notes',
        'Public beta settings for one release run’s hosted beta build. Never published; deleted when the run ends.',
        file
      ]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return { tag, settings: Object.keys(settings) };
}

function buildEnv(tag, out) {
  if (!TAG.test(tag)) throw new Error('BETA_ENV_TAG_INVALID');
  const work = mkdtempSync(path.join(os.tmpdir(), 'release-beta-env-'));
  try {
    gh(['release', 'download', tag, '--pattern', 'build-env.json', '--dir', work]);
    const given = JSON.parse(readFileSync(path.join(work, 'build-env.json'), 'utf8'));
    if (given.schemaVersion !== 1 || given.tag !== tag) throw new Error('BETA_ENV_FILE_INVALID');
    const text = betaEnvFile(given.settings);
    if (betaSettingsDigest(betaBuildSettings(text)) !== given.publicConfigDigest)
      throw new Error('BETA_ENV_DIGEST_MISMATCH');
    writeFileSync(out, text, { mode: 0o600 });
    return {
      tag,
      wrote: Object.keys(BETA_BUILD_SETTINGS),
      publicConfigDigest: given.publicConfigDigest
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function remove(tag) {
  if (!TAG.test(tag)) throw new Error('BETA_ENV_TAG_INVALID');
  const existed = Boolean(draft(tag));
  if (existed) gh(['release', 'delete', tag, '--yes']);
  return existed ? { deleted: tag } : { deleted: tag, already: true };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...rest] = process.argv.slice(2);
  const option = name => rest.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
  let result;
  if (command === 'open' && option('run'))
    result = open(option('run'), path.resolve(option('env') ?? '.env.beta'));
  else if (command === 'build-env' && option('tag') && option('out'))
    result = buildEnv(option('tag'), path.resolve(option('out') ?? ''));
  else if (command === 'record' && option('arch') && option('source') && option('out')) {
    const arch = option('arch') ?? '';
    const { macosPaths } = await import('./lib/macos-target.mjs');
    const { root } = macosPaths(process.cwd(), 'beta', arch);
    const record = betaRecord({
      arch,
      sourceSha: option('source') ?? '',
      root,
      publicConfigDigest: betaSettingsDigest(
        betaBuildSettings(readFileSync(path.resolve('.env.beta'), 'utf8'))
      )
    });
    writeFileSync(path.resolve(option('out') ?? ''), `${JSON.stringify(record, null, 2)}\n`);
    result = { target: record.target, archive: record.archive.name };
  } else if (command === 'delete' && option('tag')) result = remove(option('tag') ?? '');
  else throw new Error('BETA_ENV_USAGE (open | build-env | record | delete)');
  console.log(JSON.stringify(result, null, 2));
}
