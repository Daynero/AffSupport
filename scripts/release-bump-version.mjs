#!/usr/bin/env node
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
 *   --build  the build number; default: the current one plus one
 *   --check  report what would change, write nothing
 */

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
  return [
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
  ];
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

function main(argv) {
  const to = argv.find(value => !value.startsWith('--'));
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
  for (const line of result.changes)
    process.stdout.write(`${check ? 'would change' : 'changed'} ${line}\n`);
  if (!check)
    for (const file of names)
      if (result.files[file] !== files[file])
        writeFileSync(path.join(root, file), result.files[file]);
  if (!result.changes.length) process.stdout.write(`already at ${to}\n`);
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
