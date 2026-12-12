import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { UNIT_SUITE_SHARDS, selectShards } from '../scripts/lib/unit-suite-shards.mjs';
import { itRequiring, requirePlatform } from './support/requires.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

/**
 * The release runner starts `release-windows.yml` from `main`, whatever commit it
 * is releasing. So the workflow that splits the suite into four jobs also meets
 * source commits that cannot be split -- every release line cut before the
 * suite learned `SOTY_SUITE_SHARDS`. The job asks the source which it is, and
 * these tests run that question against both.
 */
const posixHost = requirePlatform('darwin', 'linux');
const workflow = await readFile('.github/workflows/release-windows.yml', 'utf8');
const GATE = "steps.plan.outputs.runs != 'nothing'";

/** The text of one job: from its name to the next job, or to the end. */
const jobText = (name: string) => {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  if (start === -1) throw new Error(`release-windows.yml has no job ${name}`);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z][a-z0-9-]*:\n/u);
  return next === -1 ? rest : rest.slice(0, next + 1);
};
/** Its steps in order, comments dropped. */
const stepsOf = (job: string) =>
  job
    .slice(job.indexOf('\n    steps:\n'))
    .split(/\n {6}- /u)
    .slice(1)
    .map(step =>
      step
        .split('\n')
        .filter(line => !/^\s*#/u.test(line))
        .join('\n')
    );
const field = (step: string, key: string) =>
  step.match(new RegExp(`(?:^|\\n {8})${key}: (.*)`, 'u'))?.[1] ?? null;
const titleOf = (step: string) => field(step, 'name') ?? field(step, 'uses') ?? '';
const scriptOf = (step: string) =>
  (step.split('\n        run: |\n')[1] ?? '')
    .split('\n')
    .map(line => line.replace(/^ {10}/u, ''))
    .join('\n');

const suite = jobText('validate-suite');
const steps = stepsOf(suite);
const plan = steps.find(step => field(step, 'id') === 'plan') ?? '';
const matrix = [
  ...(suite.match(/\n {8}shards: \[(.*)\]\n/u)?.[1] ?? '').matchAll(/'([^']+)'/gu)
].map(found => found[1]);

const made: string[] = [];
/** A source tree with these files, somewhere of its own. */
const tree = async (files: Record<string, string>) => {
  const dir = await mkdtemp(join(tmpdir(), 'release-windows-suite-plan-'));
  made.push(dir);
  for (const [name, content] of Object.entries(files)) {
    await mkdir(join(dir, name, '..'), { recursive: true });
    await writeFile(join(dir, name), content);
  }
  return dir;
};
/** What the job decides for one pair of shards, in one source tree. */
const decide = async (cwd: string, shards: string) => {
  const outputs = join(await tree({}), 'outputs');
  await writeFile(outputs, '');
  const said = execFileSync('bash', ['-c', scriptOf(plan)], {
    cwd,
    env: { PATH: process.env.PATH ?? '', SHARDS: shards, GITHUB_OUTPUT: outputs },
    encoding: 'utf8'
  });
  return { runs: (await readFile(outputs, 'utf8')).trim(), said };
};

afterEach(async () => {
  for (const dir of made.splice(0)) await removeTemporaryDirectory(dir);
});

describe('the Windows workflow asks the source whether it splits its suite', () => {
  it('has four jobs that between them own every shard, each once', () => {
    expect(matrix).toHaveLength(4);
    // The first is the one that runs the whole suite of a source that does not split it.
    expect(matrix[0]).toBe('1,2');
    expect(matrix.flatMap(pair => selectShards(pair))).toEqual(
      Array.from({ length: UNIT_SUITE_SHARDS }, (_, index) => index + 1)
    );
    expect(suite).toContain('\n      fail-fast: false\n');
  });

  it('is released from a source that does split it', async () => {
    // What the question looks for is in the files it looks in.
    expect(scriptOf(plan)).toContain(
      "grep -qs 'SOTY_SUITE_SHARDS' scripts/run-unit-suite.mjs scripts/lib/unit-suite-shards.mjs"
    );
    expect(await readFile('scripts/run-unit-suite.mjs', 'utf8')).toContain(
      'selectShards(process.env.SOTY_SUITE_SHARDS)'
    );
  });

  itRequiring(
    posixHost,
    'gives a source that splits its suite two shards in each job',
    async () => {
      for (const shards of matrix)
        expect(await decide(process.cwd(), shards)).toEqual({ runs: 'runs=shards', said: '' });
    },
    30_000
  );

  itRequiring(
    posixHost,
    'runs the whole suite of a source that does not, once, in the first job',
    async () => {
      const sources = {
        // The release lines cut before the suite could be split: the script is there and
        // does not read the variable.
        'an earlier suite runner': await tree({
          'scripts/run-unit-suite.mjs': 'const shards = [1, 2, 3, 4, 5, 6, 7, 8];\n'
        }),
        // And the ones from before the script.
        'no suite runner': await tree({ 'package.json': '{}\n' })
      };
      for (const [name, source] of Object.entries(sources)) {
        const [first, ...others] = matrix;
        const whole = await decide(source, first);
        expect(`${name}: ${whole.runs}`).toBe(`${name}: runs=whole`);
        expect(whole.said).toContain('::notice title=The whole suite runs in this job::');
        for (const shards of others) {
          const nothing = await decide(source, shards);
          expect(`${name} ${shards}: ${nothing.runs}`).toBe(`${name} ${shards}: runs=nothing`);
          // A green job that ran no test says so on the run's page.
          expect(nothing.said).toContain('::notice title=Nothing to run in this job::');
          expect(nothing.said).toContain('The whole suite runs in the job for shards 1,2');
        }
      }
    },
    30_000
  );

  it('does no work in a job that has nothing to run, and all of it in the others', () => {
    const titles = steps.map(titleOf);
    expect(titles).toEqual([
      'actions/checkout@v5',
      'Assert the checked out immutable source',
      'Ask the source whether it splits its suite',
      'actions/setup-node@v5',
      'Install dependencies',
      'Restore the media test packages',
      'Install media test dependencies',
      'Keep the media test packages for the next run',
      'Verify',
      'Name the tests that passed only on retry'
    ]);
    const asked = titles.indexOf('Ask the source whether it splits its suite');
    for (const step of steps.slice(asked + 1)) {
      const condition = field(step, 'if') ?? '';
      const title = titleOf(step);
      if (title === 'Keep the media test packages for the next run')
        // Only the first job saves, and the first job always has something to run.
        expect(condition.startsWith("matrix.shards == '1,2' && ")).toBe(true);
      else if (title === 'Name the tests that passed only on retry')
        expect(condition).toBe('always()');
      else expect(`${title}: ${condition}`).toBe(`${title}: ${GATE}`);
    }
  });

  it('leaves the variable empty unless the source said it splits its suite', () => {
    const verify = steps.find(step => titleOf(step) === 'Verify') ?? '';
    expect(verify).toContain(
      "\n          SOTY_SUITE_SHARDS: ${{ steps.plan.outputs.runs == 'shards' && matrix.shards || '' }}\n"
    );
    expect(verify).toContain(
      '\n        run: node scripts/verify-all.mjs --form=fast --gates=suite'
    );
    // Empty is the whole suite to a source that reads the variable, and a source that does
    // not read it runs the whole suite anyway: a wrong answer costs time, never a test.
    expect(selectShards('')).toHaveLength(UNIT_SUITE_SHARDS);
    expect(selectShards(undefined)).toHaveLength(UNIT_SUITE_SHARDS);
  });

  it('still waits for all four jobs before anything is attached to the release', () => {
    expect(jobText('seal')).toContain('\n    needs: [validate-static, validate-suite, build]\n');
  });
});
