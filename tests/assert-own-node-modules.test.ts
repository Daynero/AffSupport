import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertOwnNodeModules,
  findNodeModulesProblems
} from '../scripts/lib/assert-own-node-modules.mjs';

const made: string[] = [];
const tree = () => {
  const root = mkdtempSync(path.join(tmpdir(), 'nm-guard-'));
  made.push(root);
  mkdirSync(path.join(root, 'packages/shared'), { recursive: true });
  writeFileSync(path.join(root, 'package.json'), '{}');
  return root;
};
afterEach(() => {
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
