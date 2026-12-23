import path from 'node:path';

/**
 * Which tests answer for a set of changed files.
 *
 * It reads sources with a regex instead of asking Vitest, because the plan is made
 * on a bare checkout, before `npm ci`: how many runners a branch needs has to be
 * known before they start. Being wrong towards more tests is harmless. Being wrong
 * towards fewer is possible — a test may find a file in a way nobody can read off
 * its text — which is why this is a quick answer for a branch, and the whole suite
 * in verify.yml is the one that decides.
 */

const CODE = /\.(?:ts|tsx|mts|mjs|js|jsx)$/u;
const TEST = /^tests\/.+\.test\.tsx?$/u;
const E2E = /-e2e\.test\.ts$/u;

/** A change of one of these can move any test: the whole suite answers for it. */
const EVERYTHING = [
  /^package(?:-lock)?\.json$/u,
  /^vitest\.config\.ts$/u,
  /^tsconfig[^/]*\.json$/u,
  /^\.nvmrc$/u,
  /^tests\/support\/(?:setup-dom|isolated-agent-state)\.ts$/u
];

// A type import is gone at run time; the type check is a job of its own.
const TYPE_ONLY = /(?:import|export)\s+type\s[^;'"]*?from\s*['"][^'"]+['"]/gu;
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\(\s*)['"]([^'"\n]+)['"]/gu;
const LISTS_FILES = /\b(?:readdir|readdirSync|glob|globSync|ls-files)\b/u;
// `path.join(import.meta.dirname, '.')`: a test that lists the folder it lives in, unnamed.
const OWN_FOLDER =
  /import\.meta\.dirname\s*(?:,\s*['"]\.\/?['"]\s*)?\)|new URL\(\s*['"]\.\/?['"]\s*,\s*import\.meta\.url/u;

/** @param {string} file */
export const isSuiteTest = file => TEST.test(file) && !E2E.test(file);

/**
 * @param {string} from
 * @param {string} specifier
 * @param {ReadonlySet<string>} files
 * @returns {string | null}
 */
export function resolveImport(from, specifier, files) {
  let base;
  if (specifier.startsWith('.')) base = path.posix.join(path.posix.dirname(from), specifier);
  else if (specifier === '@video-compressor/shared') base = 'packages/shared/src/index.ts';
  else if (specifier.startsWith('@video-compressor/shared/'))
    base = `packages/shared/src/${specifier.slice('@video-compressor/shared/'.length)}`;
  else return null;
  base = base.replace(/\?.*$/u, '');
  const bare = base.replace(/\.m?jsx?$/u, '');
  const candidates = [
    base,
    ...[bare, base].flatMap(stem => [`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${stem}.mjs`]),
    `${base}/index.ts`,
    `${base}/index.tsx`
  ];
  return candidates.find(candidate => files.has(candidate)) ?? null;
}

/**
 * @param {{ files: readonly string[], changed: readonly string[], read: (file: string) => string }} input
 *   `files` — every tracked file; `changed` may also name files that are gone.
 * @returns {{ tests: string[], everything: string | null }}
 */
export function relatedTests({ files, changed, read }) {
  const suite = files.filter(isSuiteTest).sort();
  const everything = changed.find(file => EVERYTHING.some(rule => rule.test(file))) ?? null;
  if (everything) return { tests: suite, everything };

  const known = new Set(files);
  /** @type {Map<string, string[]>} */
  const importers = new Map();
  /** @type {Map<string, string>} */
  const testText = new Map();
  for (const file of files) {
    if (!CODE.test(file)) continue;
    const text = read(file);
    if (isSuiteTest(file)) testText.set(file, text);
    for (const [, specifier] of text.replace(TYPE_ONLY, '').matchAll(SPECIFIER)) {
      const target = resolveImport(file, specifier, known);
      if (!target) continue;
      const list = importers.get(target);
      if (list) list.push(file);
      else importers.set(target, [file]);
    }
  }

  const reached = new Set(changed);
  const queue = [...changed];
  for (let file = queue.pop(); file !== undefined; file = queue.pop())
    for (const importer of importers.get(file) ?? [])
      if (!reached.has(importer)) {
        reached.add(importer);
        queue.push(importer);
      }

  // A test that reads a file as text names it; one that walks a folder names the folder.
  const folders = new Set(
    changed.flatMap(file => {
      const parts = file.split('/').slice(0, -1);
      return parts.map((_, index) => parts.slice(0, index + 1).join('/'));
    })
  );
  const named = [...folders].flatMap(folder => [`'${folder}'`, `'${folder}/'`, `'../${folder}'`]);
  const tests = suite.filter(test => {
    if (reached.has(test)) return true;
    const text = testText.get(test) ?? '';
    return (
      changed.some(file => text.includes(file)) ||
      (LISTS_FILES.test(text) &&
        (named.some(name => text.includes(name)) ||
          (OWN_FOLDER.test(text) && folders.has(path.posix.dirname(test)))))
    );
  });
  return { tests, everything: null };
}

/**
 * Splits tests between runners: as few as keep each near `budgetSeconds`.
 *
 * @param {{ tests: readonly string[], weights: { defaultSeconds: number, files: Record<string, number> },
 *   lanes: number, budgetSeconds: number, most: number }} input
 * @returns {string[][]}
 */
export function planRunners({ tests, weights, lanes, budgetSeconds, most }) {
  if (tests.length === 0) return [];
  /** @param {string} test */
  const weigh = test => weights.files[test] ?? weights.defaultSeconds;
  const total = tests.reduce((sum, test) => sum + weigh(test), 0);
  const count = Math.min(most, tests.length, Math.max(1, Math.ceil(total / lanes / budgetSeconds)));
  const runners = Array.from({ length: count }, () => ({
    total: 0,
    tests: /** @type {string[]} */ ([])
  }));
  for (const test of [...tests].sort((a, b) => weigh(b) - weigh(a) || (a < b ? -1 : 1))) {
    const lightest = runners.reduce((best, next) => (next.total < best.total ? next : best));
    lightest.tests.push(test);
    lightest.total += weigh(test);
  }
  return runners.map(runner => runner.tests);
}
