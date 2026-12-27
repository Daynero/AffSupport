import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertOwnNodeModules,
  findNodeModulesProblems
} from '../scripts/lib/assert-own-node-modules.mjs';
import { describeRequiring, requirePlatform } from './support/requires.js';

const made: string[] = [];
const tree = () => {
  const root = mkdtempSync(path.join(tmpdir(), 'nm-guard-'));
  made.push(root);
  mkdirSync(path.join(root, 'packages/shared'), { recursive: true });
  writeFileSync(path.join(root, 'package.json'), '{}');
  return root;
};
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('assertOwnNodeModules', () => {
  it('accepts workspace links that stay inside the tree', () => {
    const root = tree();
    mkdirSync(path.join(root, 'node_modules/@video-compressor'), { recursive: true });
    symlinkSync('../../packages/shared', path.join(root, 'node_modules/@video-compressor/shared'));
    expect(() => assertOwnNodeModules(root, {})).not.toThrow();
  });

  it('rejects a node_modules symlink to another tree', () => {
    const root = tree();
    const other = tree();
    mkdirSync(path.join(other, 'node_modules'));
    symlinkSync(path.join(other, 'node_modules'), path.join(root, 'node_modules'));
    expect(() => assertOwnNodeModules(root, {})).toThrow(/NODE_MODULES_NOT_OWN/);
  });

  it('rejects a @video-compressor link leading outside the tree', () => {
    const root = tree();
    const other = tree();
    mkdirSync(path.join(root, 'node_modules/@video-compressor'), { recursive: true });
    symlinkSync(
      path.join(other, 'packages/shared'),
      path.join(root, 'node_modules/@video-compressor/shared')
    );
    expect(findNodeModulesProblems(root)).toHaveLength(1);
  });

  const foreign = () => {
    const root = tree();
    const other = tree();
    mkdirSync(path.join(other, 'node_modules'));
    symlinkSync(path.join(other, 'node_modules'), path.join(root, 'node_modules'));
    return root;
  };

  it('refuses a bypass without a reason', () => {
    const log = path.join(tree(), 'bypass.log');
    expect(() => assertOwnNodeModules(foreign(), { SOTY_SKIP_NM_GUARD: '1' }, log)).toThrow(
      /Fix: node scripts\/worktree-new.mjs --repair/
    );
    expect(() =>
      assertOwnNodeModules(
        foreign(),
        { SOTY_SKIP_NM_GUARD: '1', SOTY_SKIP_NM_GUARD_REASON: '  ' },
        log
      )
    ).toThrow();
  });

  it('honours a bypass with a reason and logs it', () => {
    const log = path.join(tree(), 'bypass.log');
    const root = foreign();
    expect(() =>
      assertOwnNodeModules(
        root,
        { SOTY_SKIP_NM_GUARD: '1', SOTY_SKIP_NM_GUARD_REASON: 'false alarm' },
        log
      )
    ).not.toThrow();
    const line = readFileSync(log, 'utf8');
    expect(line).toContain('SOTY_SKIP_NM_GUARD');
    expect(line).toContain('false alarm');
    expect(line).toContain(root);
  });
});

describe('nested node_modules presence', () => {
  const lockWith = (root: string, ...keys: string[]) =>
    writeFileSync(
      path.join(root, 'package-lock.json'),
      JSON.stringify({ packages: Object.fromEntries(keys.map(key => [key, {}])) })
    );

  it('reports NODE_MODULES_MISSING when the lockfile lists apps/web/node_modules and it is absent', () => {
    const root = tree();
    lockWith(root, 'apps/web/node_modules/x');
    expect(findNodeModulesProblems(root).join('\n')).toMatch(
      /NODE_MODULES_MISSING: .*apps[\\/]web[\\/]node_modules/
    );
    expect(() => assertOwnNodeModules(root, {})).toThrow(
      /^Fix: node scripts\/worktree-new\.mjs --repair/
    );
  });

  it('is quiet once the nested directory exists', () => {
    const root = tree();
    lockWith(root, 'apps/web/node_modules/x');
    mkdirSync(path.join(root, 'apps/web/node_modules'), { recursive: true });
    expect(findNodeModulesProblems(root)).toEqual([]);
  });
});

// It prepares the release's checkout, which is made on a Mac; npm's stand-in is a shell script.
const describePosix = describeRequiring.bind(null, requirePlatform('darwin', 'linux'));

describePosix('provisionWorktree clones nested node_modules', () => {
  it('clones every nested node_modules the lockfile lists, not only the fixed set', async () => {
    const { provisionWorktree } = await import('../scripts/lib/release/adapters/git-worktree.mjs');
    const donor = tree();
    const target = tree();
    const lock = JSON.stringify({
      packages: { 'apps/catalog-image-delivery/node_modules/y': {}, 'apps/web/node_modules/x': {} }
    });
    for (const dir of [donor, target]) writeFileSync(path.join(dir, 'package-lock.json'), lock);
    const rels = [
      'node_modules',
      'apps/web/node_modules',
      'apps/catalog-image-delivery/node_modules'
    ];
    for (const rel of rels) {
      mkdirSync(path.join(donor, rel), { recursive: true });
      writeFileSync(path.join(donor, rel, 'marker'), rel);
    }
    // provisionWorktree ends with `npm run build -w shared`; a fake npm keeps the test off the real build.
    const bin = tree();
    writeFileSync(path.join(bin, 'npm'), '#!/bin/sh\nexit 0\n');
    chmodSync(path.join(bin, 'npm'), 0o755);
    vi.stubEnv('PATH', `${bin}:${process.env.PATH ?? ''}`);
    await provisionWorktree({ cwd: donor, directory: target, sources: [] });
    for (const rel of rels)
      expect(readFileSync(path.join(target, rel, 'marker'), 'utf8')).toBe(rel);
  });
});
