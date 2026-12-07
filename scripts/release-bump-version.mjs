#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Moves the product version, and nothing else.
 *
 * The 1.8.1 bump was a text replace of "1.8.0" with "1.8.1", and the lockfile
 * happened to hold one more "1.8.0": `wasm-feature-detect`, an unrelated
 * dependency whose recorded version then disagreed with the tarball it names.
 * `npm ci` noticed during beta packaging, an hour into the release.
 *
 * So the bump is a list of named keys. Each is read as JSON or as one declared
 * TypeScript constant, must hold the version being replaced (a key that holds
 * something else is a mistake to report, not a value to overwrite), and is
 * written back byte-for-byte except for that value. A JSON file whose existing
 * text would not survive the round trip is refused rather than reformatted.
 *
 * Usage: node scripts/release-bump-version.mjs <version> [--build <n>] [--check]
 *          [--stable --summary-uk <text> --summary-en <text>]
 *   --build   the build number; default: the current one plus one
 *   --check   report what would change, write nothing
 *   --stable  also prepare stable.json the way every "release: prepare" commit
 *             did by hand, and sign it (scripts/sign-release-manifest.mjs, the
 *             local release-manifest key): the candidate gate wants a manifest
 *             of the new version signed with that key. The summary is the
 *             one-line "what is new" users see; the old one describes the old
 *             release, so it is required, not carried over.
 */

export const STABLE_MANIFEST = 'apps/web/public/.well-known/wishly/stable.json';
const ZERO_SHA256 = '0'.repeat(64);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The workspaces whose version is the product version. */
export const VERSIONED_WORKSPACES = Object.freeze(['apps/agent', 'apps/web', 'packages/shared']);
/** Workspaces that pin the shared package at the product version. */
export const SHARED_DEPENDENTS = Object.freeze(['apps/agent', 'apps/web']);
export const SHARED_PACKAGE = '@video-compressor/shared';
const RELEASE_SOURCE = 'packages/shared/src/release.ts';

const VERSION = /^\d+\.\d+\.\d+$/u;

/**
 * Every key the bump touches, as [file, path] pairs, where path is a list of
 * JSON keys. The lockfile's `""` entry is the root package.
 */
/** @returns {Array<[string, string[]]>} */
export function namedKeys() {
  return /** @type {Array<[string, string[]]>} */ ([
    ['package.json', ['version']],
    ...VERSIONED_WORKSPACES.map(workspace => [`${workspace}/package.json`, ['version']]),
    ...SHARED_DEPENDENTS.map(workspace => [
      `${workspace}/package.json`,
      ['dependencies', SHARED_PACKAGE]
    ]),
    ['package-lock.json', ['version']],
    ['package-lock.json', ['packages', '', 'version']],
    ...VERSIONED_WORKSPACES.map(workspace => [
      'package-lock.json',
      ['packages', workspace, 'version']
    ]),
    ...SHARED_DEPENDENTS.map(workspace => [
      'package-lock.json',
      ['packages', workspace, 'dependencies', SHARED_PACKAGE]
    ])
  ]);
}

function serialize(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/**
 * Applies the bump to file contents in memory.
 *
 * @param {Record<string, string>} files relative path -> text
 * @param {{from: string, to: string, build?: string | null}} change
 * @returns {{files: Record<string, string>, changes: string[]}}
 */
export function bumpFiles(files, { from, to, build = null }) {
  if (!VERSION.test(from) || !VERSION.test(to))
    throw new Error(`BUMP_VERSION_INVALID: ${from} -> ${to}`);
  /** @type {Record<string, any>} */
  const parsed = {};
  const changes = [];
  for (const [file, keyPath] of namedKeys()) {
    if (!(file in parsed)) {
      const text = files[file];
      if (text === undefined) throw new Error(`BUMP_FILE_MISSING: ${file}`);
      const value = JSON.parse(text);
      if (serialize(value) !== text)
        throw new Error(`BUMP_FORMAT_UNKNOWN: ${file} is not in npm's JSON layout`);
      parsed[file] = value;
    }
    let holder = parsed[file];
    for (const key of keyPath.slice(0, -1)) {
      holder = holder?.[key];
      if (!holder || typeof holder !== 'object')
        throw new Error(`BUMP_KEY_MISSING: ${file} ${keyPath.join('.')}`);
    }
    const last = /** @type {string} */ (keyPath.at(-1));
    if (holder[last] === to) continue;
    if (holder[last] !== from)
      throw new Error(
        `BUMP_KEY_UNEXPECTED: ${file} ${JSON.stringify(keyPath)} is ${JSON.stringify(holder[last])}, not ${from}`
      );
    holder[last] = to;
    changes.push(
      `${file} ${keyPath.map(key => (key === '' ? '""' : key)).join('.')}: ${from} -> ${to}`
    );
  }
  const next = { ...files };
  for (const [file, value] of Object.entries(parsed)) next[file] = serialize(value);

  let source = files[RELEASE_SOURCE];
  if (source === undefined) throw new Error(`BUMP_FILE_MISSING: ${RELEASE_SOURCE}`);
  const constant = name => new RegExp(`^(export const ${name} = ')([^']*)(';)$`, 'mu');
  const currentBuild = source.match(constant('BUILD_NUMBER'))?.[2];
  if (!currentBuild || !/^\d+$/u.test(currentBuild))
    throw new Error('BUMP_KEY_MISSING: BUILD_NUMBER');
  const nextBuild =
    build ??
    String(Number(currentBuild) + (source.match(constant('PRODUCT_VERSION'))?.[2] === to ? 0 : 1));
  for (const [name, wanted, expected] of [
    ['PRODUCT_VERSION', to, from],
    ['BUNDLE_VERSION', to, from],
    ['BUILD_NUMBER', nextBuild, currentBuild]
  ]) {
    const pattern = constant(name);
    const matches = source.match(new RegExp(pattern.source, 'gmu')) ?? [];
    if (matches.length !== 1)
      throw new Error(
        `BUMP_KEY_MISSING: ${RELEASE_SOURCE} ${name} declared ${matches.length} times`
      );
    const current = source.match(pattern)?.[2];
    if (current === wanted) continue;
    if (current !== expected)
      throw new Error(
        `BUMP_KEY_UNEXPECTED: ${RELEASE_SOURCE} ${name} is ${current}, not ${expected}`
      );
    source = source.replace(pattern, `$1${wanted}$3`);
    changes.push(`${RELEASE_SOURCE} ${name}: ${current} -> ${wanted}`);
  }
  next[RELEASE_SOURCE] = source;
  return { files: next, changes };
}

/**
 * stable.json for a prepared release: the new version and build, today's date,
 * the new summary, each artifact at its new address with a zero digest (the
 * `manifest` step records the real one), no update descriptors (that step adds
 * them when the updater ships) and no signature (the signer writes it).
 *
 * @param {string} text the current stable.json
 * @param {{from: string, to: string, build: string, publishedAt: string, summary?: {uk: string, en: string} | null}} options
 * @returns {string}
 */
export function prepareStable(text, { from, to, build, publishedAt, summary = null }) {
  const manifest = JSON.parse(text);
  if (manifest.version !== from && manifest.version !== to)
    throw new Error(
      `BUMP_KEY_UNEXPECTED: ${STABLE_MANIFEST} version is ${manifest.version}, not ${from}`
    );
  if (manifest.version !== to && !summary)
    throw new Error(
      'BUMP_SUMMARY_REQUIRED: --summary-uk and --summary-en describe the new release'
    );
  manifest.version = to;
  manifest.buildNumber = build;
  manifest.buildId = `${to}+${build}`;
  manifest.publishedAt = publishedAt;
  if (summary) manifest.summary = { uk: summary.uk, en: summary.en };
  for (const artifact of Object.values(manifest.artifacts ?? {})) {
    artifact.url = String(artifact.url).replaceAll(`v${from}`, `v${to}`);
    artifact.sha256 = ZERO_SHA256;
  }
  delete manifest.nativeUpdates;
  delete manifest.signature;
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function option(argv, name) {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 ? (argv[index + 1] ?? null) : null;
}

function main(argv) {
  const valued = new Set(['--build', '--summary-uk', '--summary-en']);
  const to = argv.find((value, index) => !value.startsWith('--') && !valued.has(argv[index - 1]));
  const buildIndex = argv.indexOf('--build');
  const build = buildIndex >= 0 ? argv[buildIndex + 1] : null;
  const check = argv.includes('--check');
  if (!to || !VERSION.test(to) || (build !== null && !/^\d+$/u.test(build ?? ''))) {
    process.stderr.write(
      'usage: node scripts/release-bump-version.mjs <x.y.z> [--build <n>] [--check]\n'
    );
    return 2;
  }
  const from = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const names = [...new Set([...namedKeys().map(([file]) => file), RELEASE_SOURCE])];
  const files = Object.fromEntries(
    names.map(file => [file, readFileSync(path.join(root, file), 'utf8')])
  );
  const result = bumpFiles(files, { from, to, build });
  // stable.json is prepared before anything is written, so a missing summary
  // refuses the whole bump instead of leaving half of it behind.
  const stable = argv.includes('--stable');
  let prepared = null;
  let builtNumber = null;
  if (stable) {
    const uk = option(argv, 'summary-uk');
    const en = option(argv, 'summary-en');
    builtNumber =
      result.files[RELEASE_SOURCE].match(/^export const BUILD_NUMBER = '(\d+)';$/mu)?.[1] ?? null;
    prepared = prepareStable(readFileSync(path.join(root, STABLE_MANIFEST), 'utf8'), {
      from,
      to,
      build: /** @type {string} */ (builtNumber),
      publishedAt: `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`,
      summary: uk && en ? { uk, en } : null
    });
  }
  for (const line of result.changes)
    process.stdout.write(`${check ? 'would change' : 'changed'} ${line}\n`);
  if (!check)
    for (const file of names)
      if (result.files[file] !== files[file])
        writeFileSync(path.join(root, file), result.files[file]);
  if (!result.changes.length) process.stdout.write(`already at ${to}\n`);
  if (prepared) {
    process.stdout.write(
      `${check ? 'would prepare' : 'prepared'} ${STABLE_MANIFEST} for ${to}+${builtNumber}\n`
    );
    if (!check) {
      writeFileSync(path.join(root, STABLE_MANIFEST), prepared);
      // The signer completes the artifact set and signs with the local key.
      execFileSync(process.execPath, ['scripts/sign-release-manifest.mjs'], {
        cwd: root,
        stdio: 'inherit'
      });
    }
    if (!readFileSync(path.join(root, 'RELEASE_NOTES.md'), 'utf8').includes(`# v${to}\n`))
      process.stderr.write(
        `RELEASE_NOTES.md has no "# v${to}" section yet; the intent's notes digest reads it.\n`
      );
  }
  return 0;
}

const invokedDirectly =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
