import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, readdir, rm, lstat, readlink, writeFile, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { lockedNestedModules } from '../../assert-own-node-modules.mjs';
const exec = promisify(execFile);

const ALLOWED_ENV = Object.freeze(['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'CI', 'SOTY_RELEASE_GH']);

export async function assertFastForward({ cwd, baseRef, candidateSha }) {
  try { await exec('git', ['merge-base', '--is-ancestor', baseRef, candidateSha], { cwd }); return { ok: true }; }
  catch { return { ok: false, code: 'REMOTE_NOT_FAST_FORWARD' }; }
}

export async function freezeSource({ cwd, sourceSha }) {
  const { stdout } = await exec('git', ['rev-parse', '--verify', `${sourceSha}^{commit}`], { cwd });
  return Object.freeze({ sourceSha: stdout.trim() });
}

/** Create an isolated detached checkout without ever changing the caller's branch. */
export async function createOwnedWorktree({ cwd, sourceSha, root = tmpdir(), env = process.env }) {
  const frozen = await freezeSource({ cwd, sourceSha });
  const directory = await mkdtemp(path.join(root, 'soty-release-worktree-'));
  const worktreeEnv = Object.fromEntries(ALLOWED_ENV.flatMap(key => (env[key] ? [[key, env[key]]] : [])));
  try {
    await exec('git', ['worktree', 'add', '--detach', directory, frozen.sourceSha], { cwd, env: worktreeEnv });
    await mkdir(path.join(directory, '.release-runner', 'dependencies'), { recursive: true, mode: 0o700 });
    await mkdir(path.join(directory, '.release-runner', 'dist'), { recursive: true, mode: 0o700 });
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  return Object.freeze({
    directory,
    sourceSha: frozen.sourceSha,
    env: Object.freeze(worktreeEnv),
    async remove() {
      await exec('git', ['worktree', 'remove', '--force', directory], { cwd, env: worktreeEnv });
    }
  });
}

/**
 * Takes back the checkout a failed run left behind.
 *
 * The worker already keeps its worktree when a run does not finish, and says
 * why: "a resumed release wants the same checkout, and a worktree is cheap next
 * to a rebuild." Nothing read it back, so a resume built a second checkout and
 * the first one's artifacts -- a signed application and a half-gigabyte disk
 * image -- were simply abandoned, along with any remote work already dispatched
 * for them. The steps would be skipped as complete and the files they produced
 * would not be there.
 *
 * Adoption is refused unless the directory is still a registered worktree of
 * this repository and still holds the release: `sourceSha` must be an ancestor
 * of its HEAD, not merely equal to it, because a release commits its own signed
 * manifest partway through and legitimately moves past the commit it started
 * from. Anything else -- a removed directory, a stale record, somebody else's
 * checkout -- means building fresh, which is the safe answer and the slow one.
 */
export async function adoptWorktree({ cwd, sourceSha, directory, env = process.env }) {
  if (typeof directory !== 'string' || !directory || !existsSync(directory)) return null;
  const worktreeEnv = Object.fromEntries(ALLOWED_ENV.flatMap(key => (env[key] ? [[key, env[key]]] : [])));
  try {
    const frozen = await freezeSource({ cwd, sourceSha });
    const { stdout } = await exec('git', ['worktree', 'list', '--porcelain'], { cwd, env: worktreeEnv });
    const registered = stdout
      .split('\n')
      .filter(line => line.startsWith('worktree '))
      .map(line => line.slice('worktree '.length));
    // Compared as real paths, not resolved ones. `mkdtemp` in the system
    // temporary directory answers `/var/folders/...` and git answers
    // `/private/var/folders/...` for the same directory, because `/var` is a
    // symlink on macOS -- so a string comparison says "not a worktree of this
    // repository" about the worktree this repository just made, and the release
    // builds a second one beside the first, complete with a second copy of the
    // dependency closure and none of the artifacts.
    const sameDirectory = candidate => {
      try {
        return realpathSync(candidate) === realpathSync(directory);
      } catch {
        return false;
      }
    };
    if (!registered.some(sameDirectory)) return null;
    await exec('git', ['merge-base', '--is-ancestor', frozen.sourceSha, 'HEAD'], {
      cwd: directory,
      env: worktreeEnv
    });
    return Object.freeze({
      directory,
      sourceSha: frozen.sourceSha,
      adopted: true,
      env: Object.freeze(worktreeEnv),
      async remove() {
        await exec('git', ['worktree', 'remove', '--force', directory], { cwd, env: worktreeEnv });
      }
    });
  } catch {
    return null;
  }
}

/**
 * What a release needs that git will not put in a worktree.
 *
 * A detached checkout is the tracked source and nothing else, which is the
 * point — but a release also needs the things this repository deliberately does
 * not track: the dependency closure, the signing keys, the production build
 * environment, the downloaded runtime. Each is named here rather than inferred,
 * because a worktree that silently lacks one produces a build that is wrong in a
 * way only the artifact shows.
 */
/**
 * Dependency trees are copied, never linked.
 *
 * npm resolves a symlinked `node_modules` back to where it points, decides it is
 * looking at a tree installed for a different package.json, and reports every
 * package in it as `extraneous` or `missing` — a megabyte of output naming
 * `cac`'s dev dependencies, which is true and has nothing to do with anything.
 * A worktree has to own its closure, as the design always said.
 *
 * Copy-on-write makes owning it nearly free: same bytes, same disk, its own
 * directory entry. npm workspaces also keep a few packages beside the workspace
 * that needs them — `vite` and its React plugin — so the root is not the whole
 * closure.
 */
const CLONED_PATHS = Object.freeze([
  'node_modules',
  'apps/web/node_modules',
  'apps/soty-review/node_modules'
]);

const PROVISIONED_PATHS = Object.freeze([
  'config/keys',
  // beta_verify reads the developer environment too; 1.8.1 linked it by hand.
  '.env',
  '.env.production',
  '.env.production.local',
  // The beta packaging step refuses without it, and refuses for a good reason:
  // it compares the beta entitlement key against the production one so a beta
  // build cannot be signed as production.
  '.env.beta',
  // Which Supabase project this checkout is linked to. `migration list --linked`
  // and every backend step read it, and it is ignored, so an isolated checkout
  // is linked to nothing and the migration comparison fails with a bare
  // "command failed".
  'supabase/.temp',
  'apps/agent/runtime',
  // 049: approved Intel engines are ignored local inputs (scripts/build-intel-inputs.sh).
  // Without them the x64 package falls back to ARM source archives or fails.
  'release/inputs/x64'
]);

/**
 * Lends the checkout's untracked state to the worktree.
 *
 * Dependencies are shared rather than installed, and only when the lockfiles are
 * byte-identical: same lockfile means the same closure, so an install would
 * reproduce what is already on the disk at the cost of several minutes on a
 * machine the release is trying not to monopolise. A lockfile that differs is
 * refused outright — sharing a closure that does not match the source being
 * built is how a release ships against dependencies nobody reviewed.
 */
/**
 * The part of a lockfile that describes what is on the disk.
 *
 * Byte equality was the first rule here, and it refuses every real release: a
 * release bumps the product version, the bump rewrites the workspace's own
 * entries in the lockfile, and a borrowed `node_modules` is then declared
 * unsafe because a version string somewhere says 1.1.1 instead of 1.1.0. The
 * closure did not move. Nothing was downloaded, nothing was resolved
 * differently, and the tree on disk is correct for both files.
 *
 * So the comparison is the closure itself -- the `node_modules/` entries, which
 * are exactly the packages an install would place. A workspace that gained or
 * changed a real dependency still changes those, so the guarantee the byte
 * check was reaching for is kept: the borrowed tree matches the source being
 * built, or the release refuses to borrow it.
 */
export function dependencyClosure(text) {
  const { packages = {} } = JSON.parse(text);
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(packages)
        .filter(([name]) => name.startsWith('node_modules/'))
        .sort(([a], [b]) => (a < b ? -1 : 1))
    )
  );
}

/** Own a private regular file; safely upgrade links made by older runner versions. */
export async function provisionPrivateFile(source, target) {
  if (!(await lstat(source)).isFile()) throw new Error('RELEASE_WORKTREE_CONFIGURATION_UNSAFE');
  const existing = await lstat(target).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (existing?.isFile()) return false;
  if (existing && (!existing.isSymbolicLink() || await readlink(target) !== source))
    throw new Error('RELEASE_WORKTREE_CONFIGURATION_UNSAFE');
  const temporary = `${target}.release-${randomUUID()}`;
  try {
    await writeFile(temporary, await readFile(source), { mode: 0o600, flag: 'wx' });
    // Rename replaces the link itself, never writes through it into the source.
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
  return true;
}

/**
 * The repository's main checkout: where untracked keys and inputs live.
 *
 * A linked worktree's common git directory is `<main>/.git`; the main checkout
 * is its parent. Null when the common directory is not a `.git` (a bare
 * repository has no checkout to borrow from).
 */
export async function mainCheckout(cwd) {
  const { stdout } = await exec('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd });
  const common = stdout.trim();
  return path.basename(common) === '.git' ? path.dirname(common) : null;
}

/** Registered worktrees of the repository `cwd` belongs to, main checkout first. */
async function registeredWorktrees(cwd) {
  const { stdout } = await exec('git', ['worktree', 'list', '--porcelain'], { cwd });
  return stdout
    .split('\n')
    .filter(line => line.startsWith('worktree '))
    .map(line => line.slice('worktree '.length));
}

/**
 * A checkout whose installed dependency closure is the one the release needs.
 *
 * The runner used to require being started from such a checkout and died --
 * silently, before this module's caller kept its output -- when it was not:
 * `RELEASE_WORKTREE_DEPENDENCIES_DIFFER` from the main checkout, on another
 * branch, a night lost. The fix was a hand-written wrapper that `cd`-ed into
 * the right worktree first. This is that wrapper's knowledge, asked of git:
 * the starting directory if it matches, otherwise any registered worktree with
 * the same closure and an installed `node_modules`.
 *
 * @param {{cwd: string, closure: string, exclude?: string[]}} options
 * @returns {Promise<string | null>}
 */
export async function findDependencyDonor({ cwd, closure, exclude = [] }) {
  const candidates = [cwd, ...(await registeredWorktrees(cwd).catch(() => []))];
  const seen = new Set();
  const excluded = new Set(exclude.map(entry => realPath(entry)));
  for (const candidate of candidates) {
    const real = realPath(candidate);
    if (seen.has(real) || excluded.has(real)) continue;
    seen.add(real);
    const lock = path.join(candidate, 'package-lock.json');
    if (!existsSync(lock) || !existsSync(path.join(candidate, 'node_modules'))) continue;
    try {
      if (dependencyClosure(await readFile(lock, 'utf8')) === closure) return candidate;
    } catch {
      // An unreadable lockfile is not a match.
    }
  }
  return null;
}

function realPath(candidate) {
  try {
    return realpathSync(candidate);
  } catch {
    return candidate;
  }
}

/**
 * Whether git ignores `relative` in `directory`. A secret copied into a path
 * git tracks is one commit away from the remote, so provisioning refuses it.
 */
async function ignoredByGit(directory, relative) {
  try {
    await exec('git', ['check-ignore', '--quiet', '--no-index', '--', relative], { cwd: directory });
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {{cwd: string, directory: string, sources?: string[] | null, onProvision?: (entry: {path: string, from: string, how: string}) => void | Promise<void>}} options
 *   `sources`: where untracked private files may come from, first match wins;
 *   defaults to `cwd` and then the main checkout. `onProvision` hears every
 *   copy -- what and from where -- so the journal can say it.
 */
export async function provisionWorktree({ cwd, directory, sources = null, onProvision = () => {} }) {
  const lockPath = 'package-lock.json';
  let dependencyRoot = cwd;
  if (existsSync(path.join(directory, lockPath))) {
    const wanted = dependencyClosure(await readFile(path.join(directory, lockPath), 'utf8'));
    const here = existsSync(path.join(cwd, lockPath))
      ? dependencyClosure(await readFile(path.join(cwd, lockPath), 'utf8'))
      : null;
    if (here !== wanted) {
      const donor = await findDependencyDonor({ cwd, closure: wanted, exclude: [directory] });
      if (!donor) throw new Error('RELEASE_WORKTREE_DEPENDENCIES_DIFFER');
      dependencyRoot = donor;
    }
  }
  const privateRoots = /** @type {string[]} */ (
    (sources ?? [cwd, await mainCheckout(cwd).catch(() => null)]).filter(
      (root, index, all) => root && all.indexOf(root) === index
    )
  );
  const provisioned = [];
  // Nested node_modules the lockfile lists beyond the fixed set (the incident:
  // a clone without apps/*/node_modules failed its first preflight).
  const clonedPaths = [...new Set([...CLONED_PATHS, ...lockedNestedModules(directory)])];
  for (const relative of clonedPaths) {
    // The donor's tree as it really is: a symlinked node_modules would be
    // copied as the link, which npm then resolves back to another package.json.
    const source = realPath(path.join(dependencyRoot, relative));
    const target = path.join(directory, relative);
    if (!existsSync(source) || existsSync(target)) continue;
    await mkdir(path.dirname(target), { recursive: true });
    // -c asks APFS for a clone; the copy costs a directory entry rather than
    // the closure's size, and falls back to a real copy on a volume without it.
    await exec('cp', [process.platform === 'darwin' ? '-Rc' : '-R', source, target]);
    provisioned.push(`${relative} (copied from ${dependencyRoot})`);
    await onProvision({ path: relative, from: dependencyRoot, how: 'clone' });
  }
  /**
   * The worktree owns directories and private configuration files.
   *
   * `.gitignore` names these paths with a trailing slash -- `config/keys/`,
   * `supabase/.temp/` -- and a trailing slash matches a directory and nothing
   * else. A symlink is not a directory, so git called both untracked, the
   * packaged beta recorded `dirty: true`, and the promotion gate refused a build
   * made from a commit the runner had checked out itself. The worktree has to be
   * clean by git's reckoning, not by ours, because that is the reckoning every
   * gate downstream consults.
   *
   * Directories are cloned for the reason the dependency closures are: on APFS
   * the copy costs a directory entry. Environment files must be private regular
   * files: the acceptance-isolation gate deliberately refuses links outside the
   * source it is inspecting. A resume upgrades only links this runner created.
   */
  for (const relative of PROVISIONED_PATHS) {
    const root = privateRoots.find(candidate => existsSync(path.join(candidate, relative)));
    if (!root) continue;
    const source = path.join(root, relative);
    const target = path.join(directory, relative);
    // A directory is asked about as one: `config/keys/` in .gitignore matches
    // `config/keys/` and not `config/keys`, which git cannot know is a directory
    // before it exists.
    const asked = statSync(source).isDirectory() ? `${relative}/` : relative;
    if (!(await ignoredByGit(directory, asked)))
      throw new Error(`RELEASE_WORKTREE_SECRET_TRACKED: ${relative}`);
    await mkdir(path.dirname(target), { recursive: true });
    if (statSync(source).isDirectory()) {
      if (existsSync(target)) {
        // A directory the checkout already has may still lack files the main
        // checkout holds -- the keys 1.8.1 linked one by one. Fill the gaps only.
        for (const name of await readdir(source)) {
          const inner = path.join(target, name);
          if (existsSync(inner) || !(await lstat(path.join(source, name))).isFile()) continue;
          await provisionPrivateFile(path.join(source, name), inner);
          provisioned.push(`${relative}/${name} (private copy from ${root})`);
          await onProvision({ path: `${relative}/${name}`, from: root, how: 'copy' });
        }
        continue;
      }
      // Links inside (keys a person linked by hand) are followed: the worktree
      // owns real files, and a link out of it is refused downstream.
      await exec('cp', [process.platform === 'darwin' ? '-RcL' : '-RL', source, target]);
      provisioned.push(`${relative} (copied from ${root})`);
      await onProvision({ path: relative, from: root, how: 'clone' });
    } else {
      if (await provisionPrivateFile(source, target)) {
        provisioned.push(`${relative} (private copy from ${root})`);
        await onProvision({ path: relative, from: root, how: 'copy' });
      }
    }
  }
  /**
   * The shared package's build output is the one thing the worktree must own
   * rather than borrow.
   *
   * Half the release's gates import `packages/shared/dist` — the binding, the
   * release contract, the manifest key — and `dist` is ignored, so a fresh
   * checkout has none and the very first gate dies on a missing module. Lending
   * the checkout's copy would be worse than that failure: it would verify the
   * commit being released against constants compiled from a different one.
   *
   * So it is built here, from the worktree's own source, before any step runs.
   */
  await exec('npm', ['run', 'build', '-w', '@video-compressor/shared'], {
    cwd: directory,
    env: { ...process.env, ...(process.env.PATH ? { PATH: process.env.PATH } : {}) }
  });
  return Object.freeze({ provisioned, built: ['packages/shared/dist'] });
}

export async function refreshReleaseRefs({ cwd, sourceSha, env = process.env }) {
  const worktreeEnv = Object.fromEntries(ALLOWED_ENV.flatMap(key => (env[key] ? [[key, env[key]]] : [])));
  await exec('git', ['fetch', '--no-tags', 'origin', 'main:refs/remotes/origin/main', 'beta:refs/remotes/origin/beta'], { cwd, env: worktreeEnv });
  const frozen = await freezeSource({ cwd, sourceSha });
  const [main, beta] = await Promise.all([
    assertFastForward({ cwd, baseRef: 'refs/remotes/origin/main', candidateSha: frozen.sourceSha }),
    assertFastForward({ cwd, baseRef: 'refs/remotes/origin/beta', candidateSha: frozen.sourceSha })
  ]);
  if (!main.ok || !beta.ok) throw new Error('RELEASE_SOURCE_NOT_ON_MAIN_AND_BETA');
  return Object.freeze({ sourceSha: frozen.sourceSha, main, beta });
}

export async function commitKnownFiles({ cwd, files, message, env = process.env }) {
  if (!Array.isArray(files) || files.length === 0 || files.some(file => !/^(?:packages\/shared\/src\/release\.ts|apps\/web\/public\/\.well-known\/wishly\/stable\.json|release\/[^/]+)$/u.test(file))) {
    throw new Error('RELEASE_COMMIT_PATH_INVALID');
  }
  const worktreeEnv = Object.fromEntries(ALLOWED_ENV.flatMap(key => (env[key] ? [[key, env[key]]] : [])));
  await exec('git', ['add', '--', ...files], { cwd, env: worktreeEnv });
  try { await exec('git', ['diff', '--cached', '--quiet'], { cwd, env: worktreeEnv }); return { committed: false }; }
  catch { /* staged known files are expected */ }
  await exec('git', ['commit', '--no-verify', '--only', '-m', message, '--', ...files], { cwd, env: worktreeEnv });
  return Object.freeze({ committed: true, sourceSha: (await freezeSource({ cwd, sourceSha: 'HEAD' })).sourceSha });
}

/**
 * Moves `origin/beta` forward to the frozen commit, and only forward.
 *
 * Two independent guards, because the one thing worse than a refused promotion
 * is a beta branch that quietly lost commits somebody else had pushed. The
 * ancestry check refuses anything that is not a fast-forward, and the lease
 * names the exact commit beta is expected to be at, so a push that raced with
 * another one fails instead of overwriting it.
 */
export async function promoteBeta({ cwd, sourceSha, expectedBetaSha, env = process.env }) {
  const worktreeEnv = Object.fromEntries(ALLOWED_ENV.flatMap(key => (env[key] ? [[key, env[key]]] : [])));
  const frozen = await freezeSource({ cwd, sourceSha });
  const ancestry = await assertFastForward({ cwd, baseRef: expectedBetaSha, candidateSha: frozen.sourceSha });
  if (!ancestry.ok) return Object.freeze({ ok: false, code: 'REMOTE_NOT_FAST_FORWARD' });
  if (frozen.sourceSha === expectedBetaSha) return Object.freeze({ ok: true, promoted: false, sourceSha: frozen.sourceSha });
  try {
    await exec(
      'git',
      [
        // Appended after whatever the checkout already configures, so the
        // keychain is still asked first and this only answers when it does not.
        //
        // The worker is a detached process: it has no controlling terminal and
        // no window session, so `osxkeychain` finds nothing and git falls back
        // to prompting for a username on a terminal that does not exist --
        // "could not read Username: Device not configured", at the end of a
        // release that had already published both installers. `gh` reads its
        // own token and demonstrably works here; every other remote call this
        // release makes goes through it.
        '-c',
        // Absolute, because the helper runs through a shell whose PATH in a
        // detached process is not the owner's -- `gh: command not found`, at the
        // end of a release that had already published both installers. The
        // installer records where it is, after running it.
        `credential.helper=!${worktreeEnv.SOTY_RELEASE_GH ?? 'gh'} auth git-credential`,
        'push',
        '--no-verify',
        `--force-with-lease=refs/heads/beta:${expectedBetaSha}`,
        'origin',
        `${frozen.sourceSha}:refs/heads/beta`
      ],
      { cwd, env: worktreeEnv }
    );
  } catch (error) {
    return Object.freeze({ ok: false, code: 'REMOTE_PROMOTION_REJECTED', subject: error instanceof Error ? error.message : String(error) });
  }
  return Object.freeze({ ok: true, promoted: true, sourceSha: frozen.sourceSha });
}

/** The commit `origin/beta` currently points at, as the runner last fetched it. */
export async function remoteBetaSha({ cwd, env = process.env }) {
  const worktreeEnv = Object.fromEntries(ALLOWED_ENV.flatMap(key => (env[key] ? [[key, env[key]]] : [])));
  const { stdout } = await exec('git', ['rev-parse', '--verify', 'refs/remotes/origin/beta'], { cwd, env: worktreeEnv });
  return stdout.trim();
}
