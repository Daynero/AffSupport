#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync
} from 'node:fs';
import path from 'node:path';
import {
  assertOwnNodeModules,
  findNodeModulesProblems,
  lockedNestedModules
} from './lib/assert-own-node-modules.mjs';

/**
 * New git worktree with its OWN node_modules, without npm ci.
 *
 *   node scripts/worktree-new.mjs <path> <branch> [--from <ref>] [--dry-run]
 *   node scripts/worktree-new.mjs --relink <worktree> [--dry-run]   (rewrite workspace links only)
 *   node scripts/worktree-new.mjs --repair <worktree> [--dry-run]   (replace a symlinked node_modules, root or apps/*, with a clone, relink)
 *
 * Donor = a worktree with a byte-identical package-lock.json and a real
 * (non-symlink) node_modules whose .package-lock.json matches. Clone = APFS
 * `cp -cR`; where that is impossible we stop and advise npm ci rather than
 * quietly copying gigabytes.
 */

const SCOPE = '@video-compressor';
const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const HEAVY_SH = process.env.SOTY_HEAVY_SH || '/Volumes/LaCie/DevData/Soty/perf-team/heavy.sh';
/** APFS clone through the shared heavy-run queue when it exists (heavy IO on a USB disk); otherwise warn and run directly. */
const cloneCopy = (from, to) => {
  if (existsSync(HEAVY_SH))
    return spawnSync(HEAVY_SH, ['cp', '-cR', from, to], { stdio: 'inherit' });
  process.stderr.write(
    `worktree-new: ${HEAVY_SH} not found; cloning outside the heavy-run queue\n`
  );
  return spawnSync('cp', ['-cR', from, to], { stdio: 'inherit' });
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const fail = message => {
  process.stderr.write(`worktree-new: ${message}\n`);
  process.exit(1);
};
const isRealDir = p => {
  try {
    return lstatSync(p).isDirectory();
  } catch {
    return false;
  }
};

export function workspacePackages(root) {
  const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const found = [];
  for (const pattern of manifest.workspaces ?? []) {
    if (pattern.endsWith('/*')) {
      const group = pattern.slice(0, -2);
      let names = [];
      try {
        names = readdirSync(path.join(root, group));
      } catch {
        // missing group
      }
      for (const name of names) found.push(`${group}/${name}`);
    } else found.push(pattern);
  }
  return found
    .filter(rel => existsSync(path.join(root, rel, 'package.json')))
    .map(rel => ({
      rel,
      name: JSON.parse(readFileSync(path.join(root, rel, 'package.json'), 'utf8')).name
    }));
}

/**
 * Point every workspace link in node_modules at the package inside THIS tree.
 * @param {string} root
 * @param {{ dryRun?: boolean, log?: (line: string) => unknown }} [options]
 */
export function relinkWorkspaces(root, { dryRun = false, log = () => {} } = {}) {
  for (const { rel, name } of workspacePackages(root)) {
    if (!name) continue;
    const link = path.join(root, 'node_modules', ...name.split('/'));
    const target = path.relative(path.dirname(link), path.join(root, rel));
    log(`link ${path.relative(root, link)} -> ${target}`);
    if (dryRun) continue;
    mkdirSync(path.dirname(link), { recursive: true });
    try {
      lstatSync(link);
      unlinkSync(link);
    } catch {
      // not there yet
    }
    symlinkSync(target, link, 'dir');
  }
}

function findDonor(root, exclude) {
  const lock = sha(path.join(root, 'package-lock.json'));
  const worktrees = git(root, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter(line => line.startsWith('worktree '))
    .map(line => line.slice(9));
  const own = existsSync(path.join(root, 'node_modules', '.package-lock.json'))
    ? sha(path.join(root, 'node_modules', '.package-lock.json'))
    : null;
  for (const candidate of worktrees) {
    if (realpathSync(candidate) === realpathSync(root) || exclude.includes(realpathSync(candidate)))
      continue;
    const modules = path.join(candidate, 'node_modules');
    const hidden = path.join(modules, '.package-lock.json');
    const candidateLock = path.join(candidate, 'package-lock.json');
    if (!existsSync(candidateLock) || !isRealDir(modules) || !existsSync(hidden)) continue;
    if (sha(candidateLock) !== lock) continue;
    // The installed tree must record the same dependency set as the lock it sits beside.
    if (own !== null && sha(hidden) !== own) continue;
    return candidate;
  }
  return null;
}

function cloneModules(donor, root, dryRun) {
  const from = path.join(donor, 'node_modules');
  const to = path.join(root, 'node_modules');
  if (statSync(from).dev !== statSync(root).dev) {
    fail(
      `donor ${donor} is on another volume than ${root}; an APFS clone is impossible. Run npm ci in the new worktree (once the machine is free).`
    );
  }
  if (dryRun) {
    process.stdout.write(`[dry-run] cp -cR ${from} ${to}\n`);
    return;
  }
  const result = cloneCopy(from, to);
  if (result.status !== 0) {
    rmSync(to, { recursive: true, force: true });
    fail(
      'APFS clone failed (not APFS, or no clone support). Not copying gigabytes silently: run npm ci in the new worktree.'
    );
  }
}

/** apps/* and packages/* node_modules that are symlinks: replace each with a clone (donor's copy, else what the link leads to). */
function replaceNestedSymlinks(root, donor, dryRun) {
  for (const group of ['apps', 'packages']) {
    let names;
    try {
      names = readdirSync(path.join(root, group));
    } catch {
      continue;
    }
    for (const name of names) {
      const dir = path.join(root, group, name, 'node_modules');
      if (!lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) continue;
      const donorDir = path.join(donor, group, name, 'node_modules');
      const source = isRealDir(donorDir) ? donorDir : realpathSync(dir);
      process.stdout.write(
        `${dryRun ? '[dry-run] ' : ''}replace symlink ${dir} with a clone of ${source}\n`
      );
      if (dryRun) continue;
      const staged = `${dir}.cloning`;
      rmSync(staged, { recursive: true, force: true });
      const result = cloneCopy(source, staged);
      if (result.status !== 0) {
        rmSync(staged, { recursive: true, force: true });
        fail(`APFS clone of ${source} failed; the symlink at ${dir} is untouched.`);
      }
      unlinkSync(dir);
      renameSync(staged, dir);
    }
  }
}

/** Clone every nested node_modules the lockfile needs (and the donor has) that the new tree lacks. */
function cloneNestedModules(donor, root, dryRun) {
  for (const rel of lockedNestedModules(root)) {
    const from = path.join(donor, rel);
    const to = path.join(root, rel);
    if (lstatSync(to, { throwIfNoEntry: false }) || !isRealDir(from)) continue;
    process.stdout.write(`${dryRun ? '[dry-run] ' : ''}cp -cR ${from} ${to}\n`);
    if (dryRun) continue;
    const result = cloneCopy(from, to);
    if (result.status !== 0) {
      rmSync(to, { recursive: true, force: true });
      fail(`APFS clone of ${from} failed; run npm ci in the new worktree.`);
    }
  }
}

function verify(root, donor) {
  const problems = findNodeModulesProblems(root);
  for (const { name } of workspacePackages(root)) {
    if (!name?.startsWith(`${SCOPE}/`)) continue;
    const resolved = realpathSync(path.join(root, 'node_modules', ...name.split('/')));
    if (!resolved.startsWith(realpathSync(root) + path.sep))
      problems.push(`${name} -> ${resolved}`);
  }
  const wanted = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).engines?.node;
  const nvmrc = existsSync(path.join(root, '.nvmrc'))
    ? readFileSync(path.join(root, '.nvmrc'), 'utf8').trim()
    : null;
  process.stdout.write(
    `node ${process.version}; engines.node ${wanted ?? '-'}; .nvmrc ${nvmrc ?? '-'}\n`
  );
  if (nvmrc && !process.version.replace(/^v/, '').startsWith(nvmrc.replace(/^v/, '').split('.')[0]))
    problems.push(`running node ${process.version} differs from .nvmrc ${nvmrc}`);
  if (
    donor &&
    existsSync(path.join(donor, '.nvmrc')) &&
    nvmrc &&
    readFileSync(path.join(donor, '.nvmrc'), 'utf8').trim() !== nvmrc
  )
    problems.push('donor .nvmrc differs');
  if (problems.length) fail(`verification failed:\n  - ${problems.join('\n  - ')}`);
  assertOwnNodeModules(root, {});
  process.stdout.write('ok: every @video-compressor/* resolves inside the new worktree\n');
}

function main(argv) {
  const dryRun = argv.includes('--dry-run');
  const flagValue = name => {
    const at = argv.indexOf(name);
    return at === -1 ? null : argv[at + 1];
  };
  const mode = argv.includes('--relink')
    ? '--relink'
    : argv.includes('--repair')
      ? '--repair'
      : null;
  if (mode) {
    const root = path.resolve(flagValue(mode) ?? fail(`${mode} needs a worktree path`));
    if (mode === '--repair') {
      const modules = path.join(root, 'node_modules');
      const donor =
        findDonor(root, []) ??
        fail(
          'no donor worktree with an identical package-lock.json and a real node_modules; run npm ci in this worktree.'
        );
      process.stdout.write(`donor: ${donor}\n`);
      if (lstatSync(modules, { throwIfNoEntry: false })?.isSymbolicLink()) {
        process.stdout.write(
          `${dryRun ? '[dry-run] would remove' : 'removing'} symlink ${modules}\n`
        );
        if (!dryRun) unlinkSync(modules);
        cloneModules(donor, root, dryRun);
      } else if (!existsSync(modules)) cloneModules(donor, root, dryRun);
      replaceNestedSymlinks(root, donor, dryRun);
      cloneNestedModules(donor, root, dryRun);
    }
    relinkWorkspaces(root, {
      dryRun,
      log: line => process.stdout.write(`${dryRun ? '[dry-run] ' : ''}${line}\n`)
    });
    if (!dryRun) verify(root, null);
    return;
  }
  const positional = argv.filter((arg, i) => !arg.startsWith('--') && argv[i - 1] !== '--from');
  const [target, branch] = positional;
  if (!target || !branch)
    fail('usage: node scripts/worktree-new.mjs <path> <branch> [--from <ref>] [--dry-run]');
  const here = git(process.cwd(), 'rev-parse', '--show-toplevel');
  const root = path.resolve(target);
  const from = flagValue('--from');
  const add = ['worktree', 'add', root, '-b', branch, ...(from ? [from] : [])];
  if (dryRun) process.stdout.write(`[dry-run] git ${add.join(' ')}\n`);
  else {
    execFileSync('git', add, { cwd: here, stdio: 'inherit' });
  }
  const probe = dryRun ? here : root;
  const donor =
    findDonor(probe, dryRun ? [] : [realpathSync(root)]) ??
    fail(
      'no donor worktree with an identical package-lock.json and a real node_modules. Run npm ci in the new worktree (once the machine is free).'
    );
  process.stdout.write(`donor: ${donor}\n`);
  if (dryRun) {
    process.stdout.write(
      `[dry-run] cp -cR ${path.join(donor, 'node_modules')} ${path.join(root, 'node_modules')}\n[dry-run] then clone nested apps/*, packages/* node_modules the lockfile lists, relink workspaces\n`
    );
    return;
  }
  cloneModules(donor, root, false);
  cloneNestedModules(donor, root, false);
  relinkWorkspaces(root, { log: line => process.stdout.write(`${line}\n`) });
  verify(root, donor);
}

main(process.argv.slice(2));
