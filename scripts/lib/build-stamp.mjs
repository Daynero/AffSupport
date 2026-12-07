import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * One build for both Mac targets, with proof it is the one that was checked.
 *
 * `package:mac` built the web, the shared package and the agent, ran the three
 * gates that read that build, and then packaged it -- once for ARM and once
 * more, from nothing, for Intel. The build does not depend on the target: the
 * variables that differ between the two name the runtime binaries the packager
 * stages, and nothing `npm run build` runs reads them. So the same bundle was
 * made twice and the same gates were asked four times, six minutes of a release
 * that learned nothing the second time.
 *
 * It is not enough to skip the second build on somebody's word. The stamp
 * written here names the commit and a digest of every byte the build produced,
 * and whoever is asked to reuse the build recomputes both. A build directory
 * that changed since -- another build, a beta bundle left behind -- is refused,
 * never quietly rebuilt: the caller asked for reuse because something else may
 * be reading those files at the same moment.
 */

/** Everything `npm run build` writes that a package is made from. */
export const BUILD_OUTPUTS = Object.freeze([
  'packages/shared/dist',
  'apps/web/dist',
  'apps/agent/dist'
]);

export const BUILD_STAMP_FILE = path.join('release', '.package-build.json');

async function* files(directory) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) yield* files(target);
    else if (entry.isFile()) yield target;
  }
}

/**
 * A digest of the build outputs: each file's path and bytes, in a fixed order.
 * An output that does not exist is part of the answer, so a stamp taken before
 * a build never matches the tree after one.
 *
 * @param {string} root
 * @returns {Promise<string>}
 */
export async function buildOutputDigest(root) {
  const digest = createHash('sha256');
  for (const output of BUILD_OUTPUTS) {
    let count = 0;
    for await (const file of files(path.join(root, output))) {
      count += 1;
      const content = createHash('sha256');
      for await (const chunk of createReadStream(file)) content.update(chunk);
      digest.update(
        `${path.relative(root, file).split(path.sep).join('/')}\0${content.digest('hex')}\n`
      );
    }
    digest.update(`${output}\0${count}\n`);
  }
  return digest.digest('hex');
}

function head(root) {
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
}

/**
 * @param {string} root
 * @param {{gates: readonly string[]}} checked the commands that were run against this build
 */
export async function writeBuildStamp(root, { gates }) {
  const stamp = {
    schemaVersion: 1,
    sourceSha: head(root),
    outputsDigest: await buildOutputDigest(root),
    gates: [...gates],
    stampedAt: new Date().toISOString()
  };
  const file = path.join(root, BUILD_STAMP_FILE);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(stamp, null, 2)}\n`);
  return stamp;
}

export async function removeBuildStamp(root) {
  await rm(path.join(root, BUILD_STAMP_FILE), { force: true });
}

/**
 * Reads a stamp and proves it still describes this tree.
 *
 * @param {string} root
 * @param {string} [file]
 * @returns {Promise<{schemaVersion: 1, sourceSha: string, outputsDigest: string, gates: string[], stampedAt: string}>}
 */
export async function verifyBuildStamp(root, file = path.join(root, BUILD_STAMP_FILE)) {
  let stamp;
  try {
    stamp = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    throw new Error('PACKAGE_BUILD_STAMP_UNREADABLE');
  }
  if (
    stamp?.schemaVersion !== 1 ||
    !/^[a-f0-9]{40}$/u.test(stamp.sourceSha ?? '') ||
    !/^[a-f0-9]{64}$/u.test(stamp.outputsDigest ?? '') ||
    !Array.isArray(stamp.gates) ||
    stamp.gates.some(gate => typeof gate !== 'string')
  )
    throw new Error('PACKAGE_BUILD_STAMP_INVALID');
  if (stamp.sourceSha !== head(root))
    throw new Error('PACKAGE_BUILD_STAMP_MISMATCH: the build was made from another commit');
  if (stamp.outputsDigest !== (await buildOutputDigest(root)))
    throw new Error(
      'PACKAGE_BUILD_STAMP_MISMATCH: the build outputs changed after they were checked'
    );
  return stamp;
}
