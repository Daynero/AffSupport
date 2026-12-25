import { describe, expect, it } from 'vitest';
import { baseRef, checkBranchName, pollDelay } from '../scripts/cloud-check.mjs';
import { planRunners, relatedTests } from '../scripts/lib/related-tests.mjs';

/*
 * `npm run check:cloud` runs a part of the suite, so the one way it can lie is to leave out a
 * test that answers for the change. These are the ways a test can depend on a file.
 */

const SOURCES: Record<string, string> = {
  'packages/shared/src/index.ts': "export * from './price.js';",
  'packages/shared/src/price.ts': 'export const price = 1;',
  'apps/web/src/a.tsx': "import { price } from '@video-compressor/shared';",
  'apps/web/src/lazy.ts': "export const page = () => import('./a');",
  'apps/web/src/other.ts': 'export {};',
  'tests/shared.test.ts': "import { price } from '../packages/shared/src/price.js';",
  'tests/page.test.tsx': "import { page } from '../apps/web/src/lazy';",
  'tests/typed.test.ts': "import type { A } from '../apps/web/src/a';",
  'tests/reads.test.ts': "readFileSync('apps/web/src/other.ts')",
  'tests/walks.test.ts': "readdirSync(path.join(root, 'apps/web/src'))",
  'tests/alone.test.ts': 'export {};',
  'tests/hygiene.test.ts': "readdirSync(path.join(import.meta.dirname, '.'))",
  'tests/whole-e2e.test.ts': "import '../apps/web/src/a';"
};
const pick = (...changed: string[]) =>
  relatedTests({ files: Object.keys(SOURCES), changed, read: file => SOURCES[file] });

describe('the tests that answer for a change', () => {
  it('follows imports through the shared package and lazy pages', () => {
    expect(pick('packages/shared/src/price.ts').tests).toEqual([
      'tests/page.test.tsx',
      'tests/shared.test.ts'
    ]);
  });

  it('takes a test that reads the file as text, and one that walks its folder', () => {
    expect(pick('apps/web/src/other.ts').tests).toEqual([
      'tests/reads.test.ts',
      'tests/walks.test.ts'
    ]);
  });

  it('takes the test that lists the folder it lives in, when a test there changes', () => {
    // suite-hygiene reads every test and names no folder: a broken rule was green here, red in CI.
    expect(pick('tests/alone.test.ts').tests).toEqual([
      'tests/alone.test.ts',
      'tests/hygiene.test.ts'
    ]);
    expect(pick('apps/web/src/other.ts').tests).not.toContain('tests/hygiene.test.ts');
  });

  it('takes a changed test itself, and still finds the importers of a deleted file', () => {
    expect(pick('tests/alone.test.ts').tests).toContain('tests/alone.test.ts');
    expect(
      relatedTests({
        files: Object.keys(SOURCES),
        changed: ['apps/web/src/gone.ts'],
        read: file => (file === 'tests/alone.test.ts' ? "'apps/web/src/gone.ts'" : SOURCES[file])
      }).tests
    ).toContain('tests/alone.test.ts');
  });

  it('runs the whole suite, without the end-to-end files, when the setup changes', () => {
    const { tests, everything } = pick('package-lock.json');
    expect(everything).toBe('package-lock.json');
    expect(tests).toHaveLength(7);
  });
});

describe('how often GitHub is asked', () => {
  const now = Date.UTC(2026, 11, 23, 20, 0, 0);
  const quota = (remaining: number, resetInSeconds = 1_200) => ({
    limit: 5_000,
    remaining,
    reset: now / 1000 + resetInSeconds
  });

  it('asks every minute and a half, and less often when little of the limit is left', () => {
    expect(pollDelay(quota(4_000), now)).toEqual({ ms: 90_000, exhausted: false });
    expect(pollDelay(quota(999), now)).toEqual({ ms: 300_000, exhausted: false });
    // Not told how much is left: no reason to stop.
    expect(pollDelay(null, now)).toEqual({ ms: 90_000, exhausted: false });
  });

  it('waits for the reset when nothing is left, and never a negative time', () => {
    expect(pollDelay(quota(0), now)).toEqual({ ms: 1_205_000, exhausted: true });
    expect(pollDelay(quota(0, -30), now)).toEqual({ ms: 5_000, exhausted: true });
  });
});

describe('the runners', () => {
  const weights = { defaultSeconds: 1, files: { a: 600, b: 500, c: 400 } };
  const plan = (tests: string[]) =>
    planRunners({ tests, weights, lanes: 1, budgetSeconds: 600, most: 4 });

  it('takes as few as the work needs, and gives every test to exactly one', () => {
    expect(plan([])).toEqual([]);
    expect(plan(['x', 'y'])).toEqual([['x', 'y']]);
    const shared = plan(['a', 'b', 'c', 'x']);
    expect(shared).toHaveLength(3);
    expect(shared.flat().sort()).toEqual(['a', 'b', 'c', 'x']);
  });
});

describe('the branch it pushes', () => {
  it('is its own, under cloud-check/, and carries the base the runner compares with', () => {
    const base = 'a'.repeat(40);
    expect(checkBranchName({ base, branch: 'feat/x y', head: 'b'.repeat(40) })).toBe(
      `cloud-check/${base}/feat-x-y-bbbbbbbbbb`
    );
  });

  it('never compares a branch with its own copy on the server', () => {
    expect(baseRef({ asked: null, upstream: 'origin/line', branch: 'feat/x' })).toBe('origin/line');
    expect(baseRef({ asked: null, upstream: 'origin/feat/x', branch: 'feat/x' })).toBeNull();
    expect(baseRef({ asked: 'origin/line', upstream: null, branch: 'feat/x' })).toBe('origin/line');
  });
});
