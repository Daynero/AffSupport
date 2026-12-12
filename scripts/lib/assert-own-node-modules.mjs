import { appendFileSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

/**
 * A worktree must resolve @video-compressor/* inside itself.
 *
 * A node_modules that is a symlink to another worktree (or holds workspace
 * links that lead there) makes tsc, vitest and the builds read ANOTHER
 * checkout's packages/shared and apps/*, so green gates prove nothing.
 * Bypass for a false alarm: SOTY_SKIP_NM_GUARD=1 plus a non-empty SOTY_SKIP_NM_GUARD_REASON
 * (heavy.sh: HEAVY_SKIP_NM_GUARD[_REASON]); every use is logged to BYPASS_LOG.
 */

const SCOPE = '@video-compressor';

const real = target => {
  try {
    return realpathSync(target);
  } catch {
    return null;
  }
};

const isLink = target => {
  try {
    return lstatSync(target).isSymbolicLink();
  } catch {
    return false;
  }
};

const isDir = target => {
  try {
    return lstatSync(target).isDirectory();
  } catch {
    return false;
  }
};

const inside = (root, target) => target === root || target.startsWith(root + path.sep);

/**
 * Workspace node_modules the lockfile says must exist (`apps/web/node_modules/x`
 * entries), as tree-relative paths. A clone that lacks one fails at preflight.
 * @returns {string[]}
 */
export function lockedNestedModules(root) {
  try {
    const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
    const found = new Set();
    for (const key of Object.keys(lock.packages ?? {})) {
      const match = /^((?:apps|packages)\/[^/]+)\/node_modules\//.exec(key);
      if (match) found.add(`${match[1]}/node_modules`);
    }
    return [...found].sort();
  } catch {
    return [];
  }
}

/** @returns {string[]} one line per offending path; empty when all is well. */
export function findNodeModulesProblems(root) {
  const base = real(root) ?? root;
  const problems = [];
  for (const rel of lockedNestedModules(root)) {
    const dir = path.join(root, rel);
    if (!isLink(dir) && !isDir(dir)) problems.push(`NODE_MODULES_MISSING: ${dir}`);
  }
  const modulesDirs = [path.join(root, 'node_modules')];
  for (const group of ['apps', 'packages']) {
    let names = [];
    try {
      names = readdirSync(path.join(root, group));
    } catch {
      // no such group
    }
    for (const name of names) modulesDirs.push(path.join(root, group, name, 'node_modules'));
  }
  for (const dir of modulesDirs) {
    const link = isLink(dir);
    if (!link && !isDir(dir)) continue;
    const resolved = real(dir);
    if (link) {
      problems.push(`${dir} is a symlink (-> ${resolved ?? 'missing target'})`);
      continue;
    }
    const scope = path.join(dir, SCOPE);
    if (isLink(scope)) {
      problems.push(`${scope} is a symlink (-> ${real(scope) ?? 'missing target'})`);
      continue;
    }
    let entries = [];
    try {
      entries = readdirSync(scope);
    } catch {
      // no scope here
    }
    for (const entry of entries) {
      const resolvedEntry = real(path.join(scope, entry));
      if (resolvedEntry === null) problems.push(`${path.join(scope, entry)} is a dangling link`);
      else if (!inside(base, resolvedEntry))
        problems.push(`${path.join(scope, entry)} -> ${resolvedEntry} (outside ${base})`);
    }
  }
  return problems;
}

export const BYPASS_LOG = '/Volumes/LaCie/DevData/Soty/perf-team/nm-guard-bypass.log';

/**
 * True when the bypass is requested WITH a reason; then the use is logged.
 * A bypass without a reason is not honoured (the caller reports the refusal).
 */
export function allowBypass(
  env = process.env,
  root = process.cwd(),
  command = process.argv.slice(1).join(' '),
  logFile = BYPASS_LOG
) {
  for (const name of ['SOTY_SKIP_NM_GUARD', 'HEAVY_SKIP_NM_GUARD']) {
    if (env[name] !== '1') continue;
    const reason = (env[`${name}_REASON`] ?? '').trim();
    if (!reason) continue;
    try {
      appendFileSync(
        logFile,
        `${new Date().toISOString()}\t${root}\t${name}\t${reason}\t${command.slice(0, 200)}\n`
      );
    } catch {
      // the log is a record, not a gate
    }
    return true;
  }
  return false;
}

export function nodeModulesGuardMessage(root, problems) {
  return [
    `Fix: node scripts/worktree-new.mjs --repair "${root}"`,
    `NODE_MODULES_NOT_OWN: this worktree reads another worktree's code (${root}):`,
    ...problems.map(line => `  - ${line}`),
    "tsc, vitest and builds would check someone else's packages/shared, so green results prove nothing.",
    `Alternative: rm node_modules && cp -cR <donor>/node_modules node_modules && node scripts/worktree-new.mjs --relink "${root}"; last resort: npm ci in this worktree.`,
    'Bypass for a false alarm only, with a reason (logged): SOTY_SKIP_NM_GUARD=1 SOTY_SKIP_NM_GUARD_REASON="<why>" (heavy.sh: HEAVY_SKIP_NM_GUARD=1 HEAVY_SKIP_NM_GUARD_REASON="<why>"). Without a reason the bypass is refused.'
  ].join('\n');
}

export function assertOwnNodeModules(
  root = process.cwd(),
  env = process.env,
  logFile = BYPASS_LOG
) {
  const problems = findNodeModulesProblems(root);
  if (problems.length === 0) return;
  if (allowBypass(env, root, process.argv.slice(1).join(' '), logFile)) return;
  throw new Error(nodeModulesGuardMessage(root, problems));
}

// CLI: node assert-own-node-modules.mjs [dir]  (used by heavy.sh); exit 1 on a problem.
if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  try {
    const dir =
      process.argv[2] ??
      execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
    assertOwnNodeModules(dir);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
