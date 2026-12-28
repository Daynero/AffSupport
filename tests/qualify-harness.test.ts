import { existsSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseStep } from '../scripts/lib/native-update-capture.mjs';
import { NATIVE_UPDATE_QUALIFICATION_CASES } from '../scripts/lib/native-update-qualification.mjs';
import { NATIVE_UPDATE_LIMITS } from '../packages/shared/src/native-app-updates';
import {
  INTEL_RUN,
  MATRIX,
  allRuns,
  latencyRuns,
  matrixProblems,
  runsFor,
  shards
} from '../scripts/qualify/matrix.mjs';
import {
  FIXTURE_BACKEND,
  buildSettings,
  fixtureEnvFile
} from '../scripts/qualify/fixtures-release.mjs';
import {
  HOSTED_CAPABILITIES,
  PHASES,
  QUALIFY_WORKFLOWS,
  SIGNING_SOURCE,
  takeWalk,
  describeState,
  exitCode,
  localRuns,
  ownedPackages,
  planPhases,
  readState,
  runQualification
} from '../scripts/qualify/qualify-release.mjs';
import {
  DISK_SWING_BYTES,
  PRODUCT_UPDATE_RESERVE_BYTES,
  collectEvidence,
  needsBetaBackend,
  parseArguments,
  runDiskNeed,
  selectRuns
} from '../scripts/qualify/qualify.mjs';
import {
  assembleRecord,
  evidenceFiles,
  latencySamples,
  sealCase,
  verifySealedCase
} from '../scripts/qualify/record.mjs';
import { collectJournal, setAsideUnobserved } from '../scripts/qualify/run-case.mjs';
import { publishedFile } from '../scripts/qualify/trust.mjs';
import {
  WINDOWS_FALLBACK_TESTS,
  runWindowsTests,
  windowsStatic
} from '../scripts/qualify/windows-fallback.mjs';
import { runtimeSource } from '../scripts/qualify/runtime-source.mjs';
import { readProof } from '../scripts/qualify/trust.mjs';
import {
  CASE_RUNS,
  evidenceReader,
  judgeAll,
  judgeCase,
  judgeIntel
} from '../scripts/qualify/verdicts.mjs';
import { removeTemporaryDirectory } from './support/temp-dir.js';
import { waitFor } from './support/wait.js';

/**
 * The qualification harness decides whether a release may switch the native
 * updater on. Its rules are the review a person used to do, so what they must
 * never do is the contract here: pass a case with a condition missing, pass a
 * run of another source, or let a record through with a case not judged.
 */

const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const A = '1.9.0-beta.aaaaaaaa.1+1';
const B = '1.9.0-beta.aaaaaaaa.2+2';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'qualify-'));
});
afterEach(async () => {
  await removeTemporaryDirectory(root);
});

const put = async (relative: string, value: unknown) => {
  const file = path.join(root, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
};
const lines = (rows: unknown[]) => rows.map(row => JSON.stringify(row)).join('\n') + '\n';
const stage = (name: string, at: number, code?: string) => ({ at, state: { stage: name, code } });
const probe = (overrides: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  kind: 'native-update-observation',
  sourceSha: SHA,
  launchedBuildId: A,
  finalBundleBuildId: A,
  launches: 1,
  actions: [],
  observations: [],
  ...overrides
});

describe('qualification matrix', () => {
  it('plans exactly the runs the rules read', () => {
    expect(matrixProblems()).toEqual([]);
    for (const name of Object.keys(CASE_RUNS))
      expect(NATIVE_UPDATE_QUALIFICATION_CASES).toContain(name);
    for (const name of NATIVE_UPDATE_QUALIFICATION_CASES) expect(CASE_RUNS).toHaveProperty(name);
  });

  it('writes every step in the grammar the capture tool accepts', () => {
    for (const run of [...MATRIX, INTEL_RUN, ...latencyRuns(1)])
      for (const step of run.steps)
        expect(() =>
          parseStep(
            step
              .replaceAll('{media}', '/m')
              .replaceAll('{faults}', '/f')
              .replaceAll('{movies}', '/Users/x/Movies/Soty Qualification')
          )
        ).not.toThrow();
  });

  it('gives a place only the runs it can do, and never half a case', () => {
    const hosted = runsFor(['entitlement', 'apple-events']);
    const cases = new Set(hosted.map(run => run.case));
    for (const local of [
      'ui-visible',
      'successive-a-b-c',
      'os-refusal',
      'active-transcription',
      'latency'
    ])
      expect(cases.has(local)).toBe(false);
    expect(cases.has('tampered-manifest')).toBe(true);
    for (const name of cases)
      expect(hosted.filter(run => run.case === name)).toEqual(
        allRuns().filter(run => run.case === name)
      );
    // Without the entitlement key, nothing that presents an entitlement.
    expect(
      runsFor([]).some(run => run.steps.some((step: string) => step.endsWith(':entitle')))
    ).toBe(false);
    // The Intel run asks «does work resume» of the updated build, so it presents one too.
    expect(runsFor(['intel']).map(run => run.case)).not.toContain('_intel');
    expect(runsFor(['intel', 'entitlement']).map(run => run.case)).toContain('_intel');
  });

  it('lets no run lean on an entitlement an earlier run left behind', () => {
    // Every tool route answers only an entitled app. The first stand had been entitled by
    // earlier work, so runs that never presented an entitlement passed there and met
    // ENTITLEMENT_REQUIRED on a fresh hosted Mac. A run asks for work only after its own
    // entitlement, unless a signed-in page is what entitles it.
    const exempt = /^\/api\/(?:health|diagnostics|entitlement|app-update)(?:\/|$)/u;
    const asksForWork = (step: string) => {
      const action = step.slice(step.indexOf(':') + 1);
      const route = /^get=(\S+)$/u.exec(action)?.[1];
      return (
        /^(?:upload=|power=|queue-start)/u.test(action) ||
        (route !== undefined && !exempt.test(route))
      );
    };
    for (const run of allRuns()) {
      if (run.needs.includes('sign-in')) continue;
      const first = run.steps.findIndex(asksForWork);
      if (first < 0) continue;
      const entitled = run.steps.findIndex((step: string) => step.endsWith(':entitle'));
      expect(entitled >= 0 && entitled < first, `${run.case}/${run.run}`).toBe(true);
      expect(run.needs, `${run.case}/${run.run}`).toContain('entitlement');
    }
  });

  it('asks for work once after an attempt ended, and looks at admission again only for the reader', () => {
    // «Work resumes» is one upload, sent the instant the end is seen: a second upload would
    // let a hold that is lifted late pass. What follows the wait is an entitlement request,
    // which no rule reads as work. (An upload at «draining» or «deferred» asks another
    // question, and its run goes on after it.)
    const upload = (step: string) => step.includes('=/api/files/upload@{media}/late-input.mp4');
    const late = (step: string) => /^(?:failed|native_ready):/u.test(step) && upload(step);
    const resuming = allRuns().filter(run => run.steps.some(late));
    expect(resuming.length).toBeGreaterThan(5);
    for (const run of resuming) {
      const name = `${run.case}/${run.run}`;
      expect(run.steps.filter(upload), name).toHaveLength(1);
      const at = run.steps.findIndex(late);
      const [ended] = run.steps[at].split(':');
      expect(run.steps[at - 1], name).toBe(`${ended}:entitle`);
      expect(run.steps.slice(at + 1), name).toEqual([`${ended}:wait=2000`, `${ended}:entitle`]);
    }
  });

  it('can only refuse the system prompt: one click, on the refusing button, and nothing typed', async () => {
    const faults = 'scripts/qualify/faults';
    const worker = await readFile(path.join(faults, 'refuse-os-dialog-worker.mjs'), 'utf8');
    // Everything it says to the system's interface: read the prompt, press the refusal.
    const said = [...worker.matchAll(/osa\(\s*`([^`]*)`/gu)]
      .map(match => match[1].replace(/\$\{(\w+)\}/gu, '<$1>'))
      .sort();
    expect(said).toEqual([
      // macOS 27 draws the prompt inside a group; macOS 26 straight in the window.
      '<prompt> to click (first button of group 1 of window 1 whose description is "<label>")',
      '<prompt> to click button "<label>" of window 1',
      '<prompt> to get value of every static text of group 1 of window 1',
      '<prompt> to get value of every static text of window 1'
    ]);
    expect(worker).toContain("const REFUSALS = ['Скасувати', 'Cancel'];");
    expect(worker).toContain('for (const label of REFUSALS)');
    expect(worker).not.toMatch(/keystroke|key code|set value|perform action|AXPress|AXConfirm/u);
    // A prompt that does not name the app under test is somebody else's.
    expect(worker).toContain('if (!dialog.includes(NAME))');
    // Nothing else in the harness speaks to the system's interface at all.
    const others = [
      ...(await readdir(faults)).map(name => path.join(faults, name)),
      ...(await readdir('scripts/qualify'))
        .filter(name => name.endsWith('.mjs') || name.endsWith('.sh'))
        .map(name => path.join('scripts/qualify', name))
    ].filter(file => !file.endsWith('refuse-os-dialog-worker.mjs'));
    for (const file of others)
      expect(await readFile(file, 'utf8'), file).not.toContain('System Events');
  });

  it('asks for the room one run takes: what the product reserves for an update, and a swing', async () => {
    expect(runDiskNeed({ archiveBytes: 180e6 })).toBe(
      3 * 180e6 + PRODUCT_UPDATE_RESERVE_BYTES + DISK_SWING_BYTES
    );
    // The product's own rule, where it is written.
    expect(PRODUCT_UPDATE_RESERVE_BYTES).toBe(NATIVE_UPDATE_LIMITS.minimumFreeBytes);
    expect(await readFile('apps/agent/src/update/preparation.ts', 'utf8')).toContain(
      'candidate.archive.length * 3 + NATIVE_UPDATE_LIMITS.minimumFreeBytes'
    );
    // Said before the first run, and waited for before each one that is still to be made.
    const source = await readFile('scripts/qualify/qualify.mjs', 'utf8');
    expect(source).toContain('if (runs.some(todo) && freeBytes(home) < need)');
    expect(source).toContain(
      'for (let waited = 0; todo(entry) && freeBytes(home) < need; waited++)'
    );
    expect(source.match(/QUALIFY_DISK_LOW/gu)).toHaveLength(2);
  });

  it('runs again what was started and never observed, and a broken chain whole', async () => {
    const chain = MATRIX.filter(run => run.case === 'old-runtime-on-port');
    const single = MATRIX.filter(run => run.case === 'tampered-manifest');
    const whole = MATRIX.filter(run => run.case === 'wrong-target');
    expect(chain.some(run => run.continues)).toBe(true);
    // The first half of a chain was observed; the stand was killed in the second.
    await put(`old-runtime-on-port/${chain[0].run}/run.txt`, 'case=x\ncapture exit=0\n');
    await put(`old-runtime-on-port/${chain[1].run}/run.txt`, 'case=x\n');
    // A run that could not start, and a case observed in full.
    await put(`tampered-manifest/${single[0].run}/run.txt`, 'case=x\nquit: {} finished=now\n');
    for (const run of whole) await put(`wrong-target/${run.run}/run.txt`, 'capture exit=1\n');
    const moved = setAsideUnobserved([...chain, ...single, ...whole], root);
    expect(moved.sort()).toEqual(
      [
        ...chain.map(run => `old-runtime-on-port/${run.run}`),
        `tampered-manifest/${single[0].run}`
      ].sort()
    );
    // What was observed stays, whatever it observed; what was set aside is kept, elsewhere.
    for (const run of whole)
      expect(await readFile(path.join(root, 'wrong-target', run.run, 'run.txt'), 'utf8')).toContain(
        'capture exit=1'
      );
    expect(evidenceReader(root).list('old-runtime-on-port')).toEqual([]);
    expect(evidenceReader(root).list('_interrupted/old-runtime-on-port')).toHaveLength(2);
    expect(setAsideUnobserved([...chain, ...single, ...whole], root)).toEqual([]);
  });

  it('keeps a continuation on the machine that ran its first half', () => {
    const hosted = runsFor(['entitlement', 'apple-events']);
    const split = shards(hosted, 4);
    expect(split.flat()).toHaveLength(hosted.length);
    for (const shard of split) {
      const index = shard.findIndex(run => run.continues);
      if (index < 0) continue;
      expect(shard[index - 1]?.case).toBe(shard[index].case);
    }
    expect(selectRuns({ capabilities: 'entitlement,apple-events', shard: '2/4' })).toEqual(
      split[1]
    );
    expect(() => selectRuns({ shard: '5/4' })).toThrow('QUALIFY_SHARD_INVALID');
    expect(parseArguments(['run', '--sha=x', '--allow-incomplete'])).toEqual({
      command: 'run',
      options: { sha: 'x', 'allow-incomplete': true }
    });
  });

  it('asks for the beta backend only when a run still to be made signs in to it', async () => {
    // The address the check knocks on is the one the fixtures were built to sign in to.
    expect(FIXTURE_BACKEND).toBe('http://127.0.0.1:54321');
    const source = await readFile('scripts/qualify/qualify.mjs', 'utf8');
    expect(source).toContain(
      'if (needsBetaBackend(runs, context.evidence) && !(await listens(FIXTURE_BACKEND)))'
    );
    expect(source.indexOf('QUALIFY_BETA_BACKEND_DOWN')).toBeLessThan(
      source.indexOf("fixtureBuild(context.builds, 'A', arch)")
    );

    // A hosted Mac has no backend, and none of its runs asks for one.
    expect(needsBetaBackend(runsFor([...HOSTED_CAPABILITIES]), root)).toBe(false);
    expect(needsBetaBackend(allRuns(), root)).toBe(true);
    // A run with evidence is skipped: once every such run has it, nothing is asked.
    const signedIn = allRuns().filter(run =>
      run.needs.some((need: string) => need === 'sign-in' || need === 'backend')
    );
    expect(signedIn.length).toBeGreaterThan(0);
    for (const run of signedIn.slice(1))
      await mkdir(path.join(root, run.case, run.run), { recursive: true });
    expect(needsBetaBackend(allRuns(), root)).toBe(true);
    await mkdir(path.join(root, signedIn[0].case, signedIn[0].run), { recursive: true });
    expect(needsBetaBackend(allRuns(), root)).toBe(false);
  });
});

describe('qualification verdicts', () => {
  const refusedManifest = () =>
    probe({
      actions: [{ action: 'check', status: 409, result: { error: 'APP_UPDATE_MANIFEST_INVALID' } }],
      observations: [stage('idle', 1)]
    });

  it('passes a case only when every condition holds on its own evidence', async () => {
    await put('tampered-manifest/r1-bad-signature/probe.json', refusedManifest());
    await put(
      'tampered-manifest/r1-bad-signature/fixture.ndjson',
      lines([{ method: 'GET', path: '/stable.json' }])
    );
    expect(judgeCase('tampered-manifest', evidenceReader(root), SHA)).toMatchObject({
      status: 'passed',
      failed: []
    });

    // The same refusal, but the archive was fetched anyway.
    await put(
      'tampered-manifest/r1-bad-signature/fixture.ndjson',
      lines([
        { method: 'GET', path: '/stable.json' },
        { method: 'GET', path: '/b.zip' }
      ])
    );
    expect(judgeCase('tampered-manifest', evidenceReader(root), SHA)).toMatchObject({
      status: 'not-passed',
      failed: ['no_download']
    });
  });

  it('refuses a run of another source and a run that never happened', async () => {
    await put('tampered-manifest/r1-bad-signature/probe.json', {
      ...refusedManifest(),
      sourceSha: OTHER
    });
    expect(judgeCase('tampered-manifest', evidenceReader(root), SHA)).toMatchObject({
      status: 'not-passed',
      unbound: ['tampered-manifest/r1-bad-signature']
    });
    expect(judgeCase('disk-full', evidenceReader(root), SHA)).toMatchObject({
      status: 'not-passed',
      missing: ['disk-full/r1-below-free-bound']
    });
  });

  it('judges the Windows case from the signed manifest and the regressions of this source', async () => {
    const manifest = {
      version: '1.9.0',
      buildId: '1.9.0+200',
      artifacts: {
        'macos-arm64': { url: 'https://example.test/d/Soty-v1.9.0-macOS-arm64.dmg', sha256: 'a' },
        'windows-x64': {
          url: 'https://example.test/d/Soty-v1.9.0-Windows-x64.exe',
          sha256: 'c'.repeat(64)
        }
      },
      nativeUpdates: { 'macos-arm64': {}, 'macos-x64': {} }
    };
    const stated = windowsStatic(manifest, new Date(0));
    expect(stated.split('\n')).toEqual([
      '# windows-fallback static evidence 1970-01-01T00:00:00.000Z',
      'release 1.9.0 1.9.0+200',
      'artifacts: macos-arm64 windows-x64',
      `windows artifact: Soty-v1.9.0-Windows-x64.exe ${'c'.repeat(64)}`,
      'nativeUpdates targets: macos-arm64 macos-x64',
      'windows in nativeUpdates: false',
      ''
    ]);
    const judged = () => judgeCase('windows-fallback', evidenceReader(root), SHA);
    await put('windows-fallback/static.txt', stated);
    await put('windows-fallback/tests-windows.log', `5 passed\n\nexit=0 source=${SHA}\n`);
    expect(judged()).toMatchObject({ status: 'passed', failed: [] });

    // Regressions of another source, or failed ones, are not this release's.
    await put('windows-fallback/tests-windows.log', `5 passed\n\nexit=0 source=${OTHER}\n`);
    expect(judged().failed).toEqual(['regressions_pass']);
    await put('windows-fallback/tests-windows.log', `1 failed\n\nexit=1 source=${SHA}\n`);
    expect(judged().failed).toEqual(['regressions_pass']);
    await put('windows-fallback/tests-windows.log', `5 passed\n\nexit=0 source=${SHA}\n`);

    // A manifest that offers Windows a native update, or publishes no installer for it.
    await put(
      'windows-fallback/static.txt',
      windowsStatic({ ...manifest, nativeUpdates: { 'windows-x64': {} } })
    );
    expect(judged().failed).toEqual(['no_native_update_for_windows']);
    await put(
      'windows-fallback/static.txt',
      windowsStatic({
        ...manifest,
        artifacts: { 'macos-arm64': manifest.artifacts['macos-arm64'] }
      })
    );
    expect(judged().failed).toEqual(['windows_installer_published']);
  });

  it('runs the Windows regressions on the source it stands in, and says how they ended', async () => {
    const evidence = path.join(root, 'ev');
    const asked: string[][] = [];
    const spawn = (status: number) => (_command: string, args: string[]) => {
      asked.push(args);
      return { status, stdout: 'Tests  48 passed (48)\n', stderr: '' };
    };
    // A source without one of the files: said by name, and nothing is run.
    for (const test of WINDOWS_FALLBACK_TESTS.slice(1)) await put(`src/${test}`, '');
    const cwd = path.join(root, 'src');
    expect(runWindowsTests({ sha: SHA, evidence, cwd, spawn: spawn(0) }).exit).toBe(1);
    expect(asked).toEqual([]);
    expect(await readFile(path.join(evidence, 'windows-fallback/tests-windows.log'), 'utf8')).toBe(
      `missing ${WINDOWS_FALLBACK_TESTS[0]}\n\nexit=1 source=${SHA}\n`
    );

    await put(`src/${WINDOWS_FALLBACK_TESTS[0]}`, '');
    expect(runWindowsTests({ sha: SHA, evidence, cwd, spawn: spawn(0) }).exit).toBe(0);
    expect(asked[0].slice(0, 2 + WINDOWS_FALLBACK_TESTS.length)).toEqual([
      'vitest',
      'run',
      ...WINDOWS_FALLBACK_TESTS
    ]);
    expect(await readFile(path.join(evidence, 'windows-fallback/tests-windows.log'), 'utf8')).toBe(
      `Tests  48 passed (48)\n\nexit=0 source=${SHA}\n`
    );
    expect(runWindowsTests({ sha: SHA, evidence, cwd, spawn: spawn(1) }).exit).toBe(1);
    expect(() => runWindowsTests({ sha: 'main', evidence, cwd, spawn: spawn(0) })).toThrow(
      'QUALIFY_SHA_REQUIRED'
    );

    // Where it runs: a Linux machine, on the qualified source, with this ref's tool.
    const workflow = await readFile('.github/workflows/qualify-macos-updates.yml', 'utf8');
    const job = workflow.slice(workflow.indexOf('\n  windows-fallback:'));
    expect(job).toContain('runs-on: ubuntu-latest');
    expect(job).toContain('ref: ${{ inputs.source_sha }}');
    expect(job).toContain(
      'node ../harness/scripts/qualify/windows-fallback.mjs tests --sha="$SOURCE_SHA"'
    );
    expect(job).toContain('name: qualify-evidence-static');
  });

  it('never passes an empty evidence root, and has a rule for every case', () => {
    const verdicts = judgeAll(root, SHA);
    expect(Object.keys(verdicts)).toEqual([...NATIVE_UPDATE_QUALIFICATION_CASES]);
    for (const [name, verdict] of Object.entries(verdicts)) {
      expect(verdict.status, name).toBe('not-passed');
      expect(verdict.failed, name).not.toContain('no-rule');
    }
  });

  it('calls Intel evidence native only for an x64 build on an Intel processor', async () => {
    const updated = probe({
      finalBundleBuildId: B,
      actions: [{ action: 'upload-finished', status: 200 }],
      observations: [stage('native_ready', 5)]
    });
    await put('_intel/r1-x64-a-to-b/probe.json', updated);
    await put(
      '_intel/r1-x64-a-to-b/run.txt',
      `host: arm64 macOS 15.5 load 1.00\ninstalled ${A} aaaaaaaa macos-x64\n`
    );
    expect(judgeIntel(evidenceReader(root), SHA)).toMatchObject({
      status: 'not-passed',
      failed: ['on_intel_processor']
    });
    await put(
      '_intel/r1-x64-a-to-b/run.txt',
      `host: x64 macOS 15.5 load 1.00\ninstalled ${A} aaaaaaaa macos-x64\n`
    );
    expect(judgeIntel(evidenceReader(root), SHA).status).toBe('passed');
  });
});

describe('qualification record', () => {
  const passingManifestCase = async () => {
    await put(
      'tampered-manifest/r1-bad-signature/probe.json',
      probe({
        actions: [
          { action: 'check', status: 409, result: { error: 'APP_UPDATE_MANIFEST_INVALID' } }
        ],
        observations: [stage('idle', 1)]
      })
    );
    await put(
      'tampered-manifest/r1-bad-signature/fixture.ndjson',
      lines([{ method: 'GET', path: '/stable.json' }])
    );
  };

  it('seals what was judged and notices evidence changed or added afterwards', async () => {
    await passingManifestCase();
    await put('tampered-manifest/r1-bad-signature/.stop-fixture', '');
    await put('tampered-manifest/r1-bad-signature/outputs/big.mp4', 'media');
    const sealed = sealCase(root, 'tampered-manifest', SHA);
    expect(sealed.status).toBe('passed');
    expect(sealed.evidenceSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(evidenceFiles(path.join(root, 'tampered-manifest'))).toEqual([
      'r1-bad-signature/fixture.ndjson',
      'r1-bad-signature/probe.json'
    ]);
    expect(verifySealedCase(root, 'tampered-manifest').ok).toBe(true);

    await put('tampered-manifest/r1-bad-signature/fixture.ndjson', lines([]));
    expect(verifySealedCase(root, 'tampered-manifest')).toMatchObject({
      ok: false,
      changed: ['r1-bad-signature/fixture.ndjson']
    });
    await passingManifestCase();
    await put('tampered-manifest/r1-bad-signature/extra.txt', 'later');
    expect(verifySealedCase(root, 'tampered-manifest')).toMatchObject({
      ok: false,
      added: ['r1-bad-signature/extra.txt']
    });
  });

  it('takes no case on a written word: a review beside the evidence changes nothing', async () => {
    // Through 1.8.1 this file, with this first word, passed the case.
    await put('recovery-claim/r1-claimed-work/probe.json', probe());
    await put('_reviews/recovery-claim.txt', 'PASSED (review). Claimed work held the update.');
    expect(sealCase(root, 'recovery-claim', SHA).status).toBe('not-passed');
    const manifest = JSON.parse(
      await readFile(path.join(root, 'recovery-claim/manifest.json'), 'utf8')
    );
    expect(manifest.judgedBy).toBe('rule');
    expect(manifest.verdict).toMatch(/^NOT-PASSED by rule: /u);
  });

  it('counts a latency sample only from one acknowledged attempt', async () => {
    const receipts = (attempt: string) =>
      [
        ['preparing', 1000],
        ['prepared', 4000],
        ['consented', 5000],
        ['drained', 5100],
        ['native_ready', 15_000],
        ['ui_visible', 16_100]
      ].map(([name, at], index) => ({
        stage: name,
        recordedAtMs: at,
        attemptId: index === 5 ? attempt : 'one',
        ...(name === 'ui_visible' ? { uiSuccess: true } : {})
      }));
    const sample = async (run: string, attempt: string, acknowledged: boolean) => {
      const history = receipts(attempt);
      for (const [index, receipt] of history.entries())
        await put(`latency/${run}/native/history/${String(index).padStart(3, '0')}.json`, receipt);
      await put(
        `latency/${run}/ui/ui-events.ndjson`,
        lines(
          acknowledged
            ? [{ event: 'response', path: '/api/app-update/ack-visible', status: 202 }]
            : []
        )
      );
    };
    await sample('s01', 'one', true);
    await sample('s02', 'two', true);
    await sample('s03', 'one', false);
    const latency = latencySamples(root);
    expect(latency.samples).toEqual([
      expect.objectContaining({
        run: 's01',
        readyMs: 11_000,
        workMs: 100,
        downloadMs: 3000,
        osConsentMs: 0
      })
    ]);
    expect(latency.rejected.map(entry => entry.run)).toEqual(['s02', 's03']);
  });

  it('keeps a sample that was set aside in the record as rejected, with what it ended on and why', async () => {
    const spoiled = '_interrupted/latency/s02-1796715236000';
    await put(`${spoiled}/native/history/001.json`, { stage: 'install_committed' });
    await put(`${spoiled}/native/history/002.json`, {
      stage: 'failed',
      code: 'APP_UPDATE_DISK_FULL'
    });
    await put(`${spoiled}/why-set-aside.txt`, 'The disk of this Mac ran full.\n');
    await put(`${spoiled}/probe.json`, probe());
    // What a killed stand left carries no note and no receipts, and is named all the same.
    await put('_interrupted/latency/s05-1796715236001/run.txt', 'case=latency run=s05\n');
    // Another case's leftovers are not latency samples.
    await put('_interrupted/os-refusal/r1-cancel-prompt-1796715129000/run.txt', 'x\n');
    const latency = latencySamples(root);
    expect(latency.samples).toEqual([]);
    expect(latency.p95ReadyMs).toBeNull();
    expect(latency.rejected).toEqual([
      {
        run: 's02',
        reason: 'set aside',
        endedWith: 'failed APP_UPDATE_DISK_FULL',
        why: 'The disk of this Mac ran full.',
        evidence: path.join('_interrupted', 'latency', 's02-1796715236000'),
        evidenceSha256: expect.stringMatching(/^[a-f0-9]{64}$/u)
      },
      {
        run: 's05',
        reason: 'set aside',
        endedWith: 'no receipts',
        why: null,
        evidence: path.join('_interrupted', 'latency', 's05-1796715236001'),
        evidenceSha256: null
      }
    ]);
  });

  it('collects runs observed elsewhere without replacing one already here', async () => {
    await put('in/qualify-evidence-arm64-1/disk-full/r1-below-free-bound/probe.json', probe());
    await put(
      'in/qualify-evidence-arm64-1/flush-failure/r1-state-dir-read-only/probe.json',
      probe()
    );
    await put('ev/flush-failure/r1-state-dir-read-only/probe.json', probe({ launches: 7 }));
    const result = collectEvidence(path.join(root, 'in'), path.join(root, 'ev'), 'hosted run 1');
    expect(result).toEqual({
      taken: ['disk-full/r1-below-free-bound'],
      refused: ['flush-failure/r1-state-dir-read-only']
    });
    const kept = JSON.parse(
      await readFile(path.join(root, 'ev/flush-failure/r1-state-dir-read-only/probe.json'), 'utf8')
    );
    expect(kept.launches).toBe(7);
    expect(JSON.parse(await readFile(path.join(root, 'ev/origins.json'), 'utf8'))).toEqual({
      'disk-full': 'hosted run 1 (qualify-evidence-arm64-1)'
    });

    // A case that rests on files, not runs, brings them loose: taken the same way.
    await put('more/qualify-evidence-static/windows-fallback/tests-windows.log', 'exit=0\n');
    await put('ev/windows-fallback/static.txt', 'kept');
    await put('more/qualify-evidence-static/windows-fallback/static.txt', 'replaced?');
    expect(collectEvidence(path.join(root, 'more'), path.join(root, 'ev'), 'hosted run 2')).toEqual(
      { taken: ['windows-fallback/tests-windows.log'], refused: ['windows-fallback/static.txt'] }
    );
    expect(await readFile(path.join(root, 'ev/windows-fallback/static.txt'), 'utf8')).toBe('kept');
    expect(await readFile(path.join(root, 'ev/windows-fallback/tests-windows.log'), 'utf8')).toBe(
      'exit=0\n'
    );
  });

  it('refuses to assemble a record with a case not passed', async () => {
    await passingManifestCase();
    expect(() =>
      assembleRecord({
        root,
        sourceSha: SHA,
        release: { version: '1.9.0', buildId: 'x', channel: 'next' },
        trust: [],
        intelEvidence: 'static-intel-user-feedback-v1',
        host: 'test'
      })
    ).toThrow('NATIVE_UPDATE_QUALIFICATION_REQUIRED');
    const report = assembleRecord({
      root,
      sourceSha: SHA,
      release: { version: '1.9.0', buildId: 'x', channel: 'next' },
      trust: [],
      intelEvidence: 'static-intel-user-feedback-v1',
      host: 'test',
      allowIncomplete: true
    });
    expect(report.accepted).toBe(false);
    expect(report.notPassed).toHaveLength(NATIVE_UPDATE_QUALIFICATION_CASES.length - 1);
    expect(report.notPassed).not.toContain('tampered-manifest');
  });

  it('takes a trust proof only of a package built from the commit it qualifies', async () => {
    await passingManifestCase();
    const given = {
      root,
      sourceSha: SHA,
      release: { version: '1.9.0', buildId: 'x', channel: 'next' },
      trust: [
        { target: 'macos-arm64', sourceRevision: SHA },
        { target: 'macos-x64', sourceRevision: OTHER }
      ],
      intelEvidence: 'static-intel-user-feedback-v1' as const,
      host: 'test'
    };
    // Said beside whatever else is wrong, so one look names everything.
    expect(() => assembleRecord(given)).toThrow(
      'NATIVE_UPDATE_QUALIFICATION_REQUIRED; QUALIFY_TRUST_OF_ANOTHER_SOURCE macos-x64'
    );
    const report = assembleRecord({ ...given, allowIncomplete: true });
    expect(report.accepted).toBe(false);
    expect(report.foreignTrust).toEqual(['macos-x64']);
    // A proof made before proofs named their source is of no known source.
    expect(
      assembleRecord({ ...given, trust: [{ target: 'macos-arm64' }], allowIncomplete: true })
        .foreignTrust
    ).toEqual(['macos-arm64']);
    expect(
      assembleRecord({ ...given, trust: given.trust.slice(0, 1), allowIncomplete: true })
        .foreignTrust
    ).toEqual([]);
  });

  it('reads a trust proof from what the system tools said, not from a claim', () => {
    const descriptor = { publisherTeamId: 'TEAM123456', archive: { sha256: 'c'.repeat(64) } };
    const text = [
      `archive ${'c'.repeat(64)}`,
      'Soty.app: satisfies its Designated Requirement',
      'CodeDirectory v=20500 size=1 flags=0x10000(runtime) hashes=1+7',
      'Authority=Developer ID Application: <redacted>',
      'Notarization Ticket=stapled',
      'source=Notarized Developer ID',
      'The validate action worked!',
      'The validate action worked!',
      '## release.json',
      JSON.stringify({ channel: 'next', buildId: 'x', sourceRevision: SHA, target: 'macos-arm64' }),
      ''
    ].join('\n');
    expect(readProof(text, descriptor, 'TEAM123456')).toEqual({
      developerId: true,
      notarized: true,
      stapled: true,
      packageSha256: 'c'.repeat(64),
      sourceRevision: SHA
    });
    // A package that does not say what it was built from is nobody's.
    expect(
      readProof(text.replace('## release.json', '## other'), descriptor, 'T').sourceRevision
    ).toBe('');
    expect(readProof(text, descriptor, 'OTHERTEAM1').developerId).toBe(false);
    expect(
      readProof(
        text.replace('source=Notarized Developer ID', 'source=Developer ID'),
        descriptor,
        'TEAM123456'
      ).notarized
    ).toBe(false);
    expect(
      readProof(
        text.replace(`archive ${'c'.repeat(64)}`, `archive ${'d'.repeat(64)}`),
        descriptor,
        'TEAM123456'
      ).packageSha256
    ).toBe('');
  });
});

/**
 * Fixture builds made on hosted Macs. The repository is public: what a hosted
 * build is given is public halves only, and what it makes is unfinished until
 * the release machine signs it.
 */
describe('hosted fixture builds', () => {
  const entitlementKey = `${'A'.repeat(122)}==`;
  const publishableKey = `eyJ${'a'.repeat(60)}.b-c_d`;

  it('takes the two public beta settings and nothing else of the profile', () => {
    const env = [
      'SUPABASE_SERVICE_ROLE_KEY=never-read',
      `AGENT_ENTITLEMENT_PUBLIC_KEY=${entitlementKey}`,
      'VITE_GOOGLE_PICKER_API_KEY=never-read-either',
      `VITE_SUPABASE_PUBLISHABLE_KEY=${publishableKey}`
    ].join('\n');
    const settings = buildSettings(env);
    expect(settings).toEqual({
      AGENT_ENTITLEMENT_PUBLIC_KEY: entitlementKey,
      VITE_SUPABASE_PUBLISHABLE_KEY: publishableKey
    });
    const file = fixtureEnvFile(settings);
    expect(file).not.toContain('never-read');
    expect(file.split('\n').map(line => line.split('=')[0])).toEqual([
      'VITE_SUPABASE_URL',
      'VITE_SUPABASE_PUBLISHABLE_KEY',
      'VITE_TEAM_DIRECT_ADD_MODE',
      'AGENT_ENTITLEMENT_PUBLIC_KEY',
      ''
    ]);
    // A fixture talks to a loopback stack and to nothing else.
    expect(file).toContain('VITE_SUPABASE_URL=http://127.0.0.1:54321\n');
  });

  it('refuses a profile without the public key, a private key in its place, and a file that is not settings', () => {
    expect(() => buildSettings(`VITE_SUPABASE_PUBLISHABLE_KEY=${publishableKey}`)).toThrow(
      'QUALIFY_BETA_SETTING_INVALID AGENT_ENTITLEMENT_PUBLIC_KEY'
    );
    expect(() =>
      buildSettings(
        `AGENT_ENTITLEMENT_PUBLIC_KEY=-----BEGIN PRIVATE KEY-----\nVITE_SUPABASE_PUBLISHABLE_KEY=${publishableKey}`
      )
    ).toThrow('QUALIFY_BETA_SETTING_INVALID AGENT_ENTITLEMENT_PUBLIC_KEY');
    // What a hosted Mac writes into .env.beta is checked again there: a line break in a
    // value would be a second setting.
    expect(() =>
      fixtureEnvFile({
        AGENT_ENTITLEMENT_PUBLIC_KEY: entitlementKey,
        VITE_SUPABASE_PUBLISHABLE_KEY: `${publishableKey}\nVITE_LOCAL_DEV_AUTH=true`
      })
    ).toThrow('QUALIFY_BETA_SETTING_INVALID VITE_SUPABASE_PUBLISHABLE_KEY');
    expect(() => fixtureEnvFile(undefined)).toThrow('QUALIFY_BETA_SETTING_INVALID');
  });

  it('lays the flat runtime inputs out as the app the beta packager borrows from', async () => {
    const names = {
      NODE_BINARY: 'bin/node',
      FFMPEG_BINARY: 'bin/ffmpeg',
      FFPROBE_BINARY: 'bin/ffprobe',
      WHISPER_BINARY: 'bin/whisper-cli',
      WHISPER_VAD_MODEL: 'models/ggml-silero-v5.1.2.bin',
      FFMPEG_SOURCE_ARCHIVE: 'sources/ffmpeg-7.1.1.tar.xz',
      X264_SOURCE_ARCHIVE: 'sources/x264-source.tar.gz',
      DAV1D_SOURCE_ARCHIVE: 'sources/dav1d-1.5.5.tar.xz'
    };
    const env: Record<string, string> = {};
    for (const [name, relative] of Object.entries(names)) {
      await put(`inputs/${relative}`, name);
      env[name] = path.join(root, 'inputs', relative);
    }
    const source = runtimeSource(env, path.join(root, 'source'));
    expect(source).toBe(path.join(root, 'source'));
    for (const relative of [
      'runtime/node',
      'runtime/bin/ffmpeg',
      'runtime/bin/ffprobe',
      'runtime/bin/whisper-cli',
      'runtime/models/ggml-silero-v5.1.2.bin',
      'licenses/sources/ffmpeg-7.1.1.tar.xz',
      'licenses/sources/x264-source.tar.gz',
      'licenses/sources/dav1d-1.5.5.tar.xz'
    ])
      expect(
        (await readFile(path.join(source, 'Contents/Resources', relative), 'utf8')).length
      ).toBeGreaterThan(0);
    const partial = Object.fromEntries(
      Object.entries(env).filter(([name]) => name !== 'NODE_BINARY')
    );
    expect(() => runtimeSource(partial, path.join(root, 'other'))).toThrow(
      'QUALIFY_RUNTIME_INPUT_MISSING NODE_BINARY'
    );
    // An app-shaped set is used where it is, with its own provenance file.
    expect(runtimeSource({ MACOS_RUNTIME_INPUT_ROOT: path.join(root, 'inputs') }, '/unused')).toBe(
      path.join(root, 'inputs')
    );
  });

  it('leaves a fixture unfinished only on a hosted Mac, and only when the release machine signs', async () => {
    const packager = await readFile('scripts/package-beta-mac.sh', 'utf8');
    expect(packager).toContain(
      '[[ "${SOTY_MACOS_FINAL_SIGNER:-}" == release-machine && "${GITHUB_ACTIONS:-}" == true ]] && finished_elsewhere=true'
    );
    // Everywhere else a fixture is signed by the Developer ID and described, as before.
    expect(packager).toContain(
      'if [[ -n "${SOTY_UPDATE_FIXTURE_ORIGIN:-}" && "$finished_elsewhere" == false ]]; then\n  zsh scripts/sign-mac-app.sh "$app" > "$root/signing.json"'
    );
    expect(packager).toContain(
      'if [[ -n "${SOTY_UPDATE_FIXTURE_ORIGIN:-}" && "$finished_elsewhere" == false ]]; then\n  node scripts/sign-native-update.mjs "$archive" "$app" "macos-$arch" beta'
    );
    // A given build number is for fixtures only.
    expect(packager).toContain(
      '[[ -n "${SOTY_UPDATE_FIXTURE_ORIGIN:-}" && "$SOTY_FIXTURE_BUILD_NUMBER" == <1700000000-4102444800> ]]'
    );
    const finisher = await readFile('scripts/qualify/finish-fixtures.sh', 'utf8');
    for (const guard of [
      'com.wishly.beta',
      'SotyUpdateFixtureOrigin',
      'SotyNativeUpdatesEnabled',
      'FIXTURE_FINISH_FOREIGN_ENTITLEMENT_KEY'
    ])
      expect(finisher).toContain(guard);
    // The settings of a hosted build never come as inputs: an input is printed in a public log.
    const workflow = await readFile('.github/workflows/qualify-fixture-builds.yml', 'utf8');
    expect(workflow).not.toMatch(/inputs\.(?:entitlement|supabase)/u);
    expect(workflow).toContain('fixtures-release.mjs build-env --tag="$FIXTURES" --out=.env.beta');
    expect(finisher.indexOf('chain-macos-signing.mjs check')).toBeGreaterThan(-1);
    expect(finisher.indexOf('chain-macos-signing.mjs check')).toBeLessThan(
      finisher.indexOf('zsh "$signing/scripts/sign-mac-app.sh"')
    );
    // The sealing tool reads the signing summary beside the app it is given -- not in the
    // directory the archive goes to. Without the copy the first fixture ended after its
    // notarization (08.12).
    const sealer = await readFile('scripts/sign-native-update.mjs', 'utf8');
    expect(sealer).toContain("path.join(path.dirname(app), 'signing.json')");
    const laid = finisher.indexOf('cp "$out/signing.json" "$work/signing.json"');
    expect(laid).toBeGreaterThan(finisher.indexOf('chain-macos-signing.mjs merge'));
    expect(laid).toBeLessThan(finisher.indexOf('scripts/sign-native-update.mjs'));
    // An attempt that ended early leaves its unpacked app: the next one removes it first.
    expect(finisher).toContain(
      'for stale in "$root"/.finish-$arch-$role-*(N/); do rm -rf -- "$stale"; done'
    );
  });

  it('never pipes a check into a grep that leaves early, where pipefail is on', async () => {
    // 1.8.2's qualification: `strings … | grep -qF key` read a key that was there as a foreign
    // one. grep -q (or -m) leaves at the first match, the writer is killed by SIGPIPE, and
    // pipefail makes the whole check false -- at random, by where the match falls.
    const directory = 'scripts/qualify';
    for (const name of (await readdir(directory)).filter(file => file.endsWith('.sh'))) {
      const source = await readFile(path.join(directory, name), 'utf8');
      if (!/\bpipefail\b/u.test(source)) continue;
      for (const line of source.split('\n')) {
        if (line.trimStart().startsWith('#')) continue;
        expect(line, `${name}: ${line.trim()}`).not.toMatch(
          /\|\s*(?:\/usr\/bin\/)?grep\b[^|]*\s-[A-Za-z]*[qm]/u
        );
      }
    }
    const finisher = await readFile('scripts/qualify/finish-fixtures.sh', 'utf8');
    expect(finisher).toContain(
      'agent_strings=$(/usr/bin/strings -a "$app/Contents/MacOS/SotyBetaAgent")'
    );
    expect(finisher).toContain('[[ "$agent_strings" == *"$entitlement_key"* ]]');
  });
});

/**
 * One command from nothing to the record. What it must never do: start a phase
 * before what it stands on, dispatch a hosted run twice, or call a qualification
 * finished with a phase failed.
 */
describe('qualification of a release, as one command', () => {
  const options = {
    sha: SHA,
    ref: 'release/1.9.0',
    version: '1.9.0',
    'build-id': '1.9.0+200',
    'record-dir': '',
    env: '/elsewhere/.env.beta'
  };
  const quiet = () => undefined;
  const noWait = async () => undefined;

  /** Stands in for gh, node and zsh: answers as they do, and writes down what was asked. */
  type Said = string | Error | undefined;
  const stand = (overrides: (line: string) => Said | Promise<Said> = () => undefined) => {
    const asked: string[] = [];
    const run = async (file: string, args: string[]) => {
      const line = [path.basename(file), ...args].join(' ');
      asked.push(line);
      const special = await overrides(line);
      if (special instanceof Error) throw special;
      if (special !== undefined) return special;
      if (line.startsWith('gh run list')) {
        const workflow = /--workflow=(\S+)/u.exec(line)?.[1];
        // The run a dispatch started carries the name its workflow gives it.
        const dispatched =
          [...asked].reverse().find(entry => entry.startsWith('gh workflow run')) ?? '';
        const tag = /fixtures=(\S+)/u.exec(dispatched)?.[1];
        return JSON.stringify([
          {
            databaseId: workflow === 'qualify-fixture-builds.yml' ? 111 : 222,
            createdAt: new Date().toISOString(),
            displayTitle:
              workflow === 'qualify-fixture-builds.yml'
                ? `qualify fixtures ${SHA}`
                : `qualify ${tag}`
          }
        ]);
      }
      if (line.startsWith('gh run view'))
        return JSON.stringify({ status: 'completed', conclusion: 'success' });
      if (line.startsWith('gh run download')) {
        // As gh does: the artifacts appear in the directory it was given.
        await mkdir(args[args.length - 1], { recursive: true });
        return '';
      }
      if (line.includes('qualify.mjs collect'))
        return JSON.stringify({ taken: ['a/r1'], refused: [] });
      if (line.includes('qualify.mjs record'))
        return JSON.stringify({ accepted: true, notPassed: [], refusal: null, p95ReadyMs: 14000 });
      if (line.includes('qualify.mjs tidy')) return JSON.stringify({ runCopy: 'removed' });
      return '';
    };
    return { asked, run };
  };
  const go = (run: ReturnType<typeof stand>['run'], extra: Record<string, unknown> = {}) =>
    runQualification({
      // A Mac that is free for the local half, unless a test says otherwise.
      options: { ...options, local: true, 'record-dir': path.join(root, 'records'), ...extra },
      root: path.join(root, 'q'),
      run,
      log: quiet,
      sleep: noWait,
      portBusy: async () => false
    });

  it('starts only what stands on finished ground', () => {
    expect(planPhases({}, { packages: false }).start).toEqual(['open']);
    const built = {
      open: { status: 'done' },
      build: { status: 'done' },
      finish: { status: 'done' }
    };
    // The hosted and the local scenarios run side by side, and so do the trust proofs.
    const free = { packages: true, local: true };
    expect(planPhases(built, free).start).toEqual(['upload', 'local', 'trust']);
    expect(planPhases(built, { packages: false, local: true }).waiting.trust).toContain(
      '--packages'
    );
    // While the release still works on this Mac, only what a hosted Mac does can start.
    expect(planPhases({}, { packages: false }).start).toEqual(['open']);
    const hostedBuilt = { open: { status: 'done' }, build: { status: 'done' } };
    expect(planPhases(hostedBuilt, { packages: true })).toMatchObject({
      start: ['trust'],
      waiting: { finish: 'this Mac, free of the release (--local)' }
    });
    expect(planPhases(built, { packages: false }).start).toEqual(['upload']);
    expect(planPhases(built, { packages: false }).waiting.local).toContain('--local');
    // Every phase stands on phases that exist, and the order of the table can be walked.
    const seen = new Set<string>();
    for (const [name, { after }] of Object.entries(PHASES)) {
      for (const other of after) expect(seen.has(other)).toBe(true);
      seen.add(name);
    }
  });

  it('gives this Mac exactly the runs a hosted Mac cannot take', () => {
    const hosted = runsFor([...HOSTED_CAPABILITIES]);
    const local = localRuns();
    expect(local).not.toContain(INTEL_RUN);
    expect(hosted.filter(run => local.includes(run))).toEqual([]);
    expect(hosted.length + local.length + 1).toBe(allRuns().length);
  });

  it('walks every phase once, hosted and local side by side, and names the record', async () => {
    const { asked, run } = stand();
    const result = await go(run, { packages: path.join(root, 'packages') });
    expect(result.finished).toBe(true);
    expect(result.failed).toEqual([]);
    const state = readState(path.join(root, 'q'));
    expect(Object.keys(PHASES).every(name => state.phases[name].status === 'done')).toBe(true);
    expect(state.phases.record.record).toBe(
      path.join(root, 'records', `qualification-${SHA.slice(0, 8)}.json`)
    );
    // Each hosted workflow was dispatched once, with the draft the first phase opened.
    const dispatches = asked.filter(line => line.startsWith('gh workflow run'));
    expect(dispatches).toHaveLength(2);
    expect(dispatches[0]).toContain(`-f source_sha=${SHA} -f fixtures=${state.phases.open.tag}`);
    expect(dispatches[1]).toContain(`-f fixtures=${state.phases.open.tag} -f source_sha=${SHA}`);
    // No setting of the beta profile travels in a dispatch.
    expect(dispatches.join(' ')).not.toMatch(/entitlement|publishable/u);
    // The draft is deleted only after the last run that could need it.
    const position = (text: string) => asked.findIndex(line => line.includes(text));
    expect(position('fixtures-release.mjs delete')).toBeGreaterThan(
      position('qualify.mjs collect')
    );
    // The copy of the app on the internal disk goes with it, and the state says so.
    expect(position('qualify.mjs tidy')).toBeGreaterThan(position('fixtures-release.mjs delete'));
    expect(state.phases.cleanup.runCopy).toBe('removed');
    expect(asked.filter(line => line.includes('qualify.mjs run'))).toHaveLength(2);
    // Given again, a finished qualification asks for nothing.
    const again = stand();
    expect((await go(again.run, { packages: path.join(root, 'packages') })).finished).toBe(true);
    expect(again.asked).toEqual([]);
  });

  it('keeps what was done when a phase fails, and does not dispatch a run twice', async () => {
    const first = stand(line =>
      line.includes('finish-fixtures.sh') ? new Error('NOTARY_REJECTED') : undefined
    );
    const stopped = await go(first.run);
    expect(stopped.finished).toBe(false);
    expect(stopped.failed).toEqual(['finish']);
    const state = readState(path.join(root, 'q'));
    expect(state.phases.build).toMatchObject({ status: 'done', runId: '111' });
    expect(state.phases.finish).toMatchObject({ status: 'failed', error: 'NOTARY_REJECTED' });
    expect(describeState(state).join('\n')).toContain('finish   FAILED NOTARY_REJECTED');
    // Nothing that stands on the failed phase was started.
    expect(first.asked.some(line => line.includes('fixtures-release.mjs create'))).toBe(false);

    const second = stand();
    const resumed = await go(second.run);
    // The builds are not asked for again; the walk goes on from the phase that failed.
    expect(second.asked.filter(line => line.includes('qualify-fixture-builds.yml'))).toEqual([]);
    expect(second.asked[0]).toContain('finish-fixtures.sh');
    // Without the release's packages the trust proofs wait, and so does the record.
    expect(resumed.finished).toBe(false);
    expect(resumed.failed).toEqual([]);
    expect(resumed.waiting.trust).toContain('--packages');
    expect(resumed.waiting.record).toBe('after trust');
  });

  it('leaves a refused record open and says which cases it names', async () => {
    const { asked, run } = stand(line =>
      line.includes('qualify.mjs record')
        ? Object.assign(new Error('exit 1'), {
            stdout: JSON.stringify({
              accepted: false,
              refusal: 'NATIVE_UPDATE_QUALIFICATION_CASE_NOT_PASSED',
              notPassed: ['recovery-claim']
            })
          })
        : undefined
    );
    const result = await go(run, { packages: path.join(root, 'packages') });
    expect(result.failed).toEqual(['record']);
    // Asked to report: without that the command throws, and a refusal would name nothing.
    expect(asked.find(line => line.includes('qualify.mjs record'))).toContain('--allow-incomplete');
    const state = readState(path.join(root, 'q'));
    expect(state.phases.record.report.notPassed).toEqual(['recovery-claim']);
    expect(state.phases.record.error).toContain('recovery-claim');
    expect(state.phases.record.record).toBeUndefined();
  });

  it('asks GitHub once for a hosted run, even when it was killed between asking and finding', async () => {
    // The first walk asks, and dies before the run shows up in the list.
    const first = stand(line => (line.startsWith('gh run list') ? '[]' : undefined));
    const stopped = await go(first.run);
    expect(stopped.failed).toEqual(['build']);
    expect(first.asked.filter(line => line.startsWith('gh workflow run'))).toHaveLength(1);
    const asked = readState(path.join(root, 'q')).phases.build.askedAt;
    expect(typeof asked).toBe('number');

    // The second finds the run the first one started, and does not start another.
    const second = stand();
    await go(second.run);
    expect(
      second.asked.filter(
        line => line.startsWith('gh workflow run') && line.includes(QUALIFY_WORKFLOWS.builds)
      )
    ).toEqual([]);
    expect(readState(path.join(root, 'q')).phases.build).toMatchObject({
      status: 'done',
      runId: '111',
      askedAt: asked
    });
  });

  it('asks for new fixture builds when the hosted build itself failed', async () => {
    const first = stand(line =>
      line.startsWith('gh run view 111')
        ? JSON.stringify({ status: 'completed', conclusion: 'failure' })
        : undefined
    );
    const stopped = await go(first.run);
    expect(stopped.failed).toEqual(['build']);
    const build = readState(path.join(root, 'q')).phases.build;
    expect(build.error).toBe('QUALIFY_RELEASE_BUILDS_FAILURE');
    expect(build.failedRuns).toEqual(['111']);
    expect(build.runId).toBeUndefined();
    const second = stand();
    await go(second.run);
    expect(
      second.asked.filter(
        line => line.startsWith('gh workflow run') && line.includes(QUALIFY_WORKFLOWS.builds)
      )
    ).toHaveLength(1);
  });

  it('keeps a state file a watcher can read without knowing the phases', async () => {
    const file = path.join(root, 'q');
    // Seen from inside a phase: the walk is alive, and says what cannot start and why.
    const snapshots: NonNullable<ReturnType<typeof readState>>[] = [];
    const first = stand(line => {
      if (line.includes('finish-fixtures.sh')) snapshots.push(readState(file));
      return undefined;
    });
    const waited = await go(first.run);
    expect(waited.finished).toBe(false);
    const [during] = snapshots;
    expect(Object.keys(during.phases)).toEqual(Object.keys(PHASES));
    expect(during.result).toBeNull();
    expect(during.walker.pid).toBe(process.pid);
    expect(during.phases.finish.status).toBe('running');
    expect(during.phases.finish.waiting).toBeUndefined();
    expect(during.phases.upload).toMatchObject({ status: 'pending', waiting: 'after finish' });
    expect(during.phases.trust).toMatchObject({
      status: 'pending',
      waiting: "the release's Mac packages (--packages)",
      expectedSeconds: PHASES.trust.expectedSeconds
    });

    // After it: every phase is there, and the walk says how it ended and why.
    const after = readState(file);
    expect(Object.keys(after.phases)).toEqual(Object.keys(PHASES));
    expect(after.phases.hosted.status).toBe('done');
    expect(after.phases.hosted.waiting).toBeUndefined();
    expect(after.phases.record).toMatchObject({ status: 'pending', waiting: 'after trust' });
    expect(after.result.exitCode).toBe(2);
    expect(after.result.reason).toContain('trust waits for');
    expect(Date.parse(after.updatedAt)).toBeGreaterThanOrEqual(Date.parse(after.walker.startedAt));

    // A phase that failed says so in the result; the next walk clears the result first.
    const second = stand(line =>
      line.includes('qualify.mjs trust') ? new Error('TRUST_PACKAGE_UNSIGNED') : undefined
    );
    await go(second.run, { packages: path.join(root, 'packages') });
    expect(readState(file).result).toMatchObject({
      exitCode: 1,
      reason: 'trust: TRUST_PACKAGE_UNSIGNED'
    });
    const third = stand();
    await go(third.run, { packages: path.join(root, 'packages') });
    const done = readState(file);
    expect(done.result.exitCode).toBe(0);
    expect(done.result.reason).toContain(`qualification-${SHA.slice(0, 8)}.json`);
    expect(done.phases.trust.error).toBeUndefined();
  });

  it('strips the bundled node while it is still signed, as the production packager does', async () => {
    // The second hosted fixture build stopped here on all five builds: on macOS 15 a file
    // codesign has unsigned is one strip refuses. The production packager had met it first.
    for (const script of [
      'scripts/package-beta-mac.sh',
      'scripts/package-dev-mac.sh',
      'scripts/package-mac.sh'
    ]) {
      const packager = await readFile(script, 'utf8');
      const runtime = '"$app/Contents/Resources/runtime/node"';
      const stripped = packager.indexOf(`/usr/bin/strip -x ${runtime}`);
      const unsigned = packager.indexOf(`codesign --remove-signature ${runtime}`);
      expect(stripped).toBeGreaterThan(-1);
      expect(unsigned).toBeGreaterThan(stripped);
    }
  });

  it('deletes a draft without asking gh to clean up a tag a draft never has', async () => {
    // `gh release delete --cleanup-tag` deletes a draft and then fails on its missing tag:
    // twice a qualification's draft was gone while its deletion was reported as failed.
    const tool = await readFile('scripts/qualify/fixtures-release.mjs', 'utf8');
    expect(tool).not.toContain("'--cleanup-tag'");
    expect(tool).toContain("if (existed) gh(['release', 'delete', tag, '--yes']);");
    expect(tool).toContain('const tagRemoved = removeTag(tag);');
  });

  it('finds a published package where a release keeps it, and refuses to guess', async () => {
    const packages = path.join(root, 'release');
    await put('release/Soty-v1.9.0-macOS-arm64.zip', 'a');
    await put('release/x64/Soty-v1.9.0-macOS-x64.zip', 'b');
    await put('release/x64/Soty-v1.9.0-macOS-x64.dmg', 'c');
    await put('release/.trust-old/Soty-v1.9.0-macOS-x64.dmg', 'stale');
    expect(publishedFile(packages, 'Soty-v1.9.0-macOS-arm64.zip')).toBe(
      realpathSync(path.join(packages, 'Soty-v1.9.0-macOS-arm64.zip'))
    );
    expect(publishedFile(packages, 'Soty-v1.9.0-macOS-x64.dmg')).toBe(
      realpathSync(path.join(packages, 'x64/Soty-v1.9.0-macOS-x64.dmg'))
    );
    expect(() => publishedFile(packages, 'Soty-v1.9.0-macOS-arm64.dmg')).toThrow(
      'QUALIFY_TRUST_PACKAGE_MISSING Soty-v1.9.0-macOS-arm64.dmg'
    );
    await put('release/arm64/Soty-v1.9.0-macOS-arm64.zip', 'another');
    expect(() => publishedFile(packages, 'Soty-v1.9.0-macOS-arm64.zip')).toThrow(
      'QUALIFY_TRUST_PACKAGE_AMBIGUOUS Soty-v1.9.0-macOS-arm64.zip'
    );
  });

  it('does only the hosted builds while the release still works on this Mac', async () => {
    const first = stand();
    const early = await go(first.run, { local: false });
    expect(early.failed).toEqual([]);
    expect(first.asked.some(line => line.includes('finish-fixtures.sh'))).toBe(false);
    expect(first.asked.some(line => line.includes('qualify.mjs'))).toBe(false);
    const state = readState(path.join(root, 'q'));
    expect(state.phases.build.status).toBe('done');
    expect(state.phases.finish).toMatchObject({
      status: 'pending',
      waiting: 'this Mac, free of the release (--local)'
    });
    expect(state.result.exitCode).toBe(2);
    expect(state.result.reason).toContain('finish waits for this Mac');

    // The release is over: the same command, with what it now has, goes to the record.
    const second = stand();
    const late = await go(second.run, { packages: path.join(root, 'packages') });
    expect(late.finished).toBe(true);
    expect(second.asked.some(line => line.startsWith('gh workflow run'))).toBe(true);
    expect(
      second.asked.some(
        line => line.startsWith('gh workflow run') && line.includes(QUALIFY_WORKFLOWS.builds)
      )
    ).toBe(false);
  });

  it('lets one walk of a qualification live, and takes over what a dead one left', async () => {
    const file = path.join(root, 'q');
    await go(stand().run, { only: 'open' });
    const before = await readFile(path.join(file, 'state.json'), 'utf8');

    // Another walk holds it, and is alive: nothing is asked, nothing is written.
    await mkdir(path.join(file, 'walk.lock'), { recursive: true });
    await writeFile(path.join(file, 'walk.lock', 'pid'), '4242\n');
    const refused = stand();
    await expect(
      runQualification({
        options: { ...options, 'record-dir': path.join(root, 'records') },
        root: file,
        run: refused.run,
        log: quiet,
        sleep: noWait,
        portBusy: async () => false,
        walkerAlive: (pid: number) => pid === 4242,
        stopWalker: async () => {
          throw new Error('a walk with as much as this one is never stopped');
        }
      })
    ).rejects.toThrow('QUALIFY_RELEASE_ALREADY_WALKING 4242');
    expect(refused.asked).toEqual([]);
    expect(await readFile(path.join(file, 'state.json'), 'utf8')).toBe(before);

    // That walk died: its lock is taken over, and given back at the end.
    const taken = stand();
    const result = await runQualification({
      options: { ...options, local: true, 'record-dir': path.join(root, 'records') },
      root: file,
      run: taken.run,
      log: quiet,
      sleep: noWait,
      portBusy: async () => false,
      walkerAlive: () => false,
      stopWalker: async () => {
        throw new Error('a dead walk is not stopped');
      }
    });
    expect(result.failed).toEqual([]);
    expect(taken.asked.length).toBeGreaterThan(0);
    expect(evidenceReader(file).list('walk.lock')).toEqual([]);
    // And the lock itself: held is held, given back is free.
    const giveBack = await takeWalk(file, { alive: () => true, stop: async () => undefined });
    giveBack();
    expect(evidenceReader(file).list('walk.lock')).toEqual([]);
  });

  it('signals nothing that is not a walk of a qualification, whatever a lock file names', async () => {
    // The stop that is used outside tests looks at the process itself before any signal.
    const source = await readFile('scripts/qualify/qualify-release.mjs', 'utf8');
    const stop = source.slice(
      source.indexOf('async function realStopWalker(pid) {'),
      source.indexOf('export async function takeWalk(')
    );
    expect(stop.indexOf('if (!alive(pid)) return;')).toBeGreaterThan(0);
    expect(stop.indexOf('if (!alive(pid)) return;')).toBeLessThan(stop.indexOf('process.kill('));
    expect(stop).toContain('const alive = realWalkerAlive;');
  });

  it('lets the walk that brings this Mac take the place of one that only waits for hosted Macs', async () => {
    const file = path.join(root, 'q');
    await go(stand().run, { only: 'open' });
    const hold = async (local: boolean) => {
      await mkdir(path.join(file, 'walk.lock'), { recursive: true });
      await writeFile(path.join(file, 'walk.lock', 'pid'), '4242\n');
      if (local) await writeFile(path.join(file, 'walk.lock', 'local'), '');
    };
    const walkers = new Set([4242]);
    const stopped: number[] = [];
    const walkAs = (local: boolean) =>
      runQualification({
        options: { ...options, local, 'record-dir': path.join(root, 'records') },
        root: file,
        run: stand().run,
        log: quiet,
        sleep: noWait,
        portBusy: async () => false,
        walkerAlive: (pid: number) => walkers.has(pid),
        stopWalker: async (pid: number) => {
          stopped.push(pid);
          walkers.delete(pid);
        }
      });

    // The release's first walk waits for hosted builds; its second comes with the Mac.
    await hold(false);
    const second = await walkAs(true);
    expect(stopped).toEqual([4242]);
    expect(second.failed).toEqual([]);
    expect(readState(file).phases.finish.status).toBe('done');

    // A walk without the Mac never stops anyone, and neither does one that brings no more.
    walkers.add(4242);
    await hold(true);
    await expect(walkAs(false)).rejects.toThrow('QUALIFY_RELEASE_ALREADY_WALKING 4242');
    await expect(walkAs(true)).rejects.toThrow('QUALIFY_RELEASE_ALREADY_WALKING 4242');
    await rm(path.join(file, 'walk.lock'), { recursive: true });
    await hold(false);
    await expect(walkAs(false)).rejects.toThrow('QUALIFY_RELEASE_ALREADY_WALKING 4242');
    expect(stopped).toEqual([4242]);
  });

  it('names who holds the beta port while the local scenarios wait for it', async () => {
    const file = path.join(root, 'q');
    let checks = 0;
    const seen: string[] = [];
    const { run } = stand();
    await runQualification({
      options: { ...options, local: true, 'record-dir': path.join(root, 'records') },
      root: file,
      run,
      log: quiet,
      sleep: async () => {
        const waiting = readState(file)?.phases.local.waiting;
        if (waiting) seen.push(waiting);
      },
      // Busy twice, then free: the scenarios start, and nothing was asked to end.
      portBusy: async () => (checks += 1) <= 2,
      portHolder: () => 'SotyBetaAgent (pid 777)'
    });
    expect(seen).toContain('the beta agent port (43140), held by SotyBetaAgent (pid 777)');
    const local = readState(file).phases.local;
    expect(local.status).toBe('done');
    expect(local.waiting).toBeUndefined();
  });

  it('asks for the hosted scenarios again when their run left nothing to read', async () => {
    const first = stand(line => {
      if (line.startsWith('gh run view 222'))
        return JSON.stringify({ status: 'completed', conclusion: 'failure' });
      if (line.startsWith('gh run download 222')) return new Error('no artifacts');
      return undefined;
    });
    const stopped = await go(first.run);
    expect(stopped.failed).toEqual(['hosted']);
    const hosted = readState(path.join(root, 'q')).phases.hosted;
    expect(hosted.error).toBe('QUALIFY_RELEASE_SCENARIOS_FAILURE');
    expect(hosted.failedRuns).toEqual(['222']);
    expect(hosted.runId).toBeUndefined();

    // A run that ended red and still left evidence is read, not repeated.
    const second = stand(line =>
      line.startsWith('gh run view 222')
        ? JSON.stringify({ status: 'completed', conclusion: 'failure' })
        : undefined
    );
    await go(second.run);
    expect(
      second.asked.filter(
        line => line.startsWith('gh workflow run') && line.includes(QUALIFY_WORKFLOWS.scenarios)
      )
    ).toHaveLength(1);
    expect(readState(path.join(root, 'q')).phases.hosted).toMatchObject({
      status: 'done',
      conclusion: 'failure',
      collected: 1
    });
  });

  it('signs the scenario entitlements again when a qualification is taken up a day later', async () => {
    const file = path.join(root, 'q');
    await go(stand().run, { only: 'open,build,finish' });
    // A day passes before the scenarios.
    const state = readState(file);
    state.phases.finish.endedAt = new Date(Date.now() - 25 * 3600_000).toISOString();
    await writeFile(path.join(file, 'state.json'), JSON.stringify(state));

    const { asked, run } = stand();
    await go(run);
    const signed = asked.findIndex(line => line.includes('presign.mjs'));
    expect(asked.filter(line => line.includes('presign.mjs'))).toHaveLength(1);
    expect(asked[signed]).toContain(
      `--entitlement-key=${path.resolve('/elsewhere', 'config/keys/beta-agent-entitlement.private.pem')}`
    );
    // Before anything presents one: the upload, the hosted run and the local scenarios.
    for (const later of ['fixtures-release.mjs create', 'gh workflow run', 'qualify.mjs run'])
      expect(asked.findIndex(line => line.includes(later))).toBeGreaterThan(signed);
    expect(typeof readState(file).tokensSignedAt).toBe('string');

    // Within the day nothing is signed twice, whatever still has to be observed.
    const again = readState(file);
    again.phases.sweep.status = 'pending';
    await writeFile(path.join(file, 'state.json'), JSON.stringify(again));
    const fresh = stand();
    await go(fresh.run);
    expect(fresh.asked.some(line => line.includes('qualify.mjs run'))).toBe(true);
    expect(fresh.asked.some(line => line.includes('presign.mjs'))).toBe(false);
  });

  it('walks only the phases asked for, and does not call that a record', async () => {
    const { asked, run } = stand();
    const result = await go(run, { only: 'open,build' });
    expect(result.finished).toBe(true);
    expect(asked.some(line => line.includes('finish-fixtures.sh'))).toBe(false);
    const state = readState(path.join(root, 'q'));
    expect(state.phases.build.status).toBe('done');
    expect(state.phases.finish.status).toBe('pending');
    expect(state.result).toMatchObject({ exitCode: 0, reason: 'the phases asked for are done' });
  });

  it('rewrites the state while nothing happens, so a watcher can tell alive from dead', async () => {
    const file = path.join(root, 'q');
    const stamps: string[] = [];
    const slow = stand(async line => {
      if (!line.includes('finish-fixtures.sh')) return undefined;
      const before = readState(file).updatedAt;
      // A pulse that never comes is told by the stamps below, not by this wait.
      await waitFor(() => readState(file).updatedAt !== before, {
        timeoutMs: 1000,
        describe: 'a pulse of the state file'
      }).catch(() => undefined);
      stamps.push(before, readState(file).updatedAt);
      return undefined;
    });
    await runQualification({
      options: { ...options, local: true, 'record-dir': path.join(root, 'records') },
      root: file,
      run: slow.run,
      log: quiet,
      sleep: noWait,
      portBusy: async () => false,
      pulseMs: 20
    });
    expect(stamps).toHaveLength(2);
    expect(Date.parse(stamps[1])).toBeGreaterThan(Date.parse(stamps[0]));
  });

  it('says how it ended in a way a runner can act on', () => {
    const state = (record?: unknown) => ({ phases: record ? { record } : {} });
    expect(exitCode({ finished: true, failed: [], state: state() })).toBe(0);
    // Nothing failed; the release's packages are not there yet.
    expect(exitCode({ finished: false, failed: [], state: state() })).toBe(2);
    // A fault: give the command again.
    expect(exitCode({ finished: false, failed: ['finish'], state: state() })).toBe(1);
    // A verdict: repeating changes nothing.
    const refused = { report: { accepted: false, notPassed: ['recovery-claim'] } };
    expect(exitCode({ finished: false, failed: ['record'], state: state(refused) })).toBe(3);
    // A record that could not even be asked for is a fault again.
    expect(exitCode({ finished: false, failed: ['record'], state: state({}) })).toBe(1);
    expect(exitCode({ finished: false, failed: ['trust', 'record'], state: state(refused) })).toBe(
      1
    );
  });

  it('signs the fixtures as the qualified commit says, whatever checkout it runs from', async () => {
    // A release's runner works from wherever it was started. The signer, its profiles
    // and the updater pins are read from the commit; the rest is this checkout's tooling.
    expect(SIGNING_SOURCE).toEqual([
      'scripts/sign-mac-app.sh',
      'packaging',
      'config/native-updates.json'
    ]);
    const source = path.join(root, 'q/signing-source');
    const { asked, run } = stand();
    await go(run, { only: 'open,build,finish' });
    const archive = asked.findIndex(line => line.startsWith('git archive'));
    const finish = asked.findIndex(line => line.includes('finish-fixtures.sh'));
    expect(asked[archive]).toMatch(
      new RegExp(`${SHA} scripts/sign-mac-app\\.sh packaging config/native-updates\\.json$`, 'u')
    );
    expect(asked[finish].endsWith(` ${source}`)).toBe(true);
    expect(archive).toBeGreaterThan(-1);
    expect(finish).toBeGreaterThan(archive);
    expect(asked.some(line => line.startsWith('git fetch'))).toBe(false);

    // A commit this checkout does not hold is fetched; the export is made once.
    await rm(path.join(root, 'q'), { recursive: true });
    const first = stand(line =>
      line.startsWith('git cat-file')
        ? new Error('missing')
        : line.includes('finish-fixtures.sh')
          ? new Error('NOTARY_REJECTED')
          : undefined
    );
    await go(first.run, { only: 'open,build,finish' });
    expect(first.asked).toContain(`git fetch --quiet origin ${SHA}`);
    const second = stand();
    await go(second.run, { only: 'open,build,finish' });
    expect(second.asked.some(line => line.startsWith('git '))).toBe(false);
    expect(second.asked.some(line => line.includes('finish-fixtures.sh'))).toBe(true);

    const script = await readFile('scripts/qualify/finish-fixtures.sh', 'utf8');
    expect(script).toContain('zsh "$signing/scripts/sign-mac-app.sh" "$app"');
    expect(script).toContain('(cd "$signing"; node "$repo/scripts/sign-native-update.mjs"');
  });

  it('removes the packages only when they are a copy under its own root, and only after the proofs', async () => {
    const mine = path.join(root, 'q/packages');
    expect(ownedPackages(path.join(root, 'q'), mine)).toBe(true);
    expect(ownedPackages(path.join(root, 'q'), path.join(root, 'q'))).toBe(false);
    expect(ownedPackages(path.join(root, 'q'), path.join(root, 'release'))).toBe(false);
    expect(ownedPackages(path.join(root, 'q'), path.join(root, 'q/../release'))).toBe(false);
    expect(ownedPackages(path.join(root, 'q'), undefined)).toBe(false);

    // A release's own directory is refused before anything is asked of anyone.
    const refused = stand();
    await put('release/stable.json', '{}');
    await expect(
      go(refused.run, { packages: path.join(root, 'release'), 'packages-owned': true })
    ).rejects.toThrow('QUALIFY_RELEASE_PACKAGES_NOT_UNDER_ROOT');
    expect(refused.asked).toEqual([]);
    expect(existsSync(path.join(root, 'release/stable.json'))).toBe(true);

    // Without the flag nothing is removed, though the proofs were made.
    await put('q/packages/stable.json', '{}');
    const kept = stand();
    await go(kept.run, { packages: mine });
    expect(kept.asked.some(line => line.includes('qualify.mjs trust'))).toBe(true);
    expect(existsSync(mine)).toBe(true);
    await rm(path.join(root, 'q/state.json'));

    // With it: there while the proofs are made, gone when they are.
    let seen = false;
    const { run } = stand(line => {
      if (line.includes('qualify.mjs trust')) seen = existsSync(mine);
      return undefined;
    });
    const result = await go(run, { packages: mine, 'packages-owned': true });
    expect(seen).toBe(true);
    expect(result.finished).toBe(true);
    expect(existsSync(mine)).toBe(false);
    const state = JSON.parse(await readFile(path.join(root, 'q/state.json'), 'utf8'));
    expect(state.phases.trust).toMatchObject({ status: 'done', packages: 'removed' });
  });

  it('refuses a root that holds another source, and a run without where to put the record', async () => {
    const { run } = stand();
    await go(run);
    await expect(
      runQualification({
        options: { ...options, sha: OTHER, 'record-dir': path.join(root, 'records') },
        root: path.join(root, 'q'),
        run,
        log: quiet,
        sleep: noWait,
        portBusy: async () => false
      })
    ).rejects.toThrow('QUALIFY_RELEASE_ROOT_OF_ANOTHER_SOURCE');
    await expect(
      runQualification({ options: { ...options }, root: path.join(root, 'other'), run, log: quiet })
    ).rejects.toThrow('QUALIFY_RELEASE_RECORD_DIR_REQUIRED');
  });
});

/**
 * Work a computer had claimed from a team space when its update came (`recovery-claim`).
 * Through 1.8.1 a person judged this case. The rule that took the person's place is held
 * here to each thing the person looked for, one at a time.
 */
describe('work claimed from a team space', () => {
  const where = 'recovery-claim/r1-claimed-work';
  const TEAM = '11111111-2222-4333-8444-555555555555';
  const FIRST = 'aaaaaaaa-0000-4000-8000-000000000001';
  const SECOND = 'aaaaaaaa-0000-4000-8000-000000000002';
  const THIRD = 'aaaaaaaa-0000-4000-8000-000000000003';
  type Row = Record<string, any>;
  // A journal's order is its sequence. Its clock here runs one millisecond a record.
  const update = (seq: number, name: string, agentInstanceId = 'old-app'): Row => ({
    seq,
    at: 1000 + seq,
    code: 'native_update_stage',
    agentInstanceId,
    props: { stage: name, attempt_id: 'attempt-1' }
  });
  const work = (
    seq: number,
    name: string,
    operation: string | null,
    agentInstanceId = 'old-app',
    more: Row = {}
  ): Row => ({
    seq,
    at: 1000 + seq,
    code: 'recovery_state',
    agentInstanceId,
    props: {
      team_id: TEAM,
      stage: name,
      ...(operation ? { operation_id: operation } : {}),
      ...more
    }
  });
  const journal = (): Row[] => [
    update(10, 'prepared'),
    work(20, 'accepted', FIRST),
    work(21, 'running', FIRST),
    update(30, 'consented'),
    update(31, 'draining'),
    work(40, 'settled', FIRST),
    update(50, 'drained'),
    update(51, 'install_committed'),
    // The new app reads the old one's receipts back before it writes its own.
    update(60, 'draining', 'new-app'),
    update(61, 'drained', 'new-app'),
    update(62, 'native_ready', 'new-app'),
    work(70, 'accepted', SECOND, 'new-app'),
    work(71, 'running', SECOND, 'new-app'),
    work(80, 'settled', SECOND, 'new-app')
  ];
  const enrolled = (phase: string, delegationId = 'enrollment-1'): Row => ({
    at: 1000,
    event: 'checkpoints',
    phase,
    readable: true,
    sealedClaims: 1,
    registrations: [{ delegationId, installationId: 'installation-1' }],
    checkpoints: []
  });
  const stored = (id: string, minute: number, more: Row = {}): Row => ({
    id,
    kind: 'process',
    state: 'succeeded',
    error_code: null,
    result_material_id: `result-of-${id}`,
    created_at: `2026-12-08T09:0${minute}:00.000000+00:00`,
    ...more
  });
  const backend = (operations: Row[]): Row => ({
    at: 1090,
    event: 'operations',
    readable: true,
    status: 200,
    operations
  });
  const witnessed = (): Row[] => [
    { at: 1005, event: 'space', teamId: TEAM, catalogs: 2 },
    { at: 1012, event: 'enrollment-asked', phase: 'before', status: 400, error: 'INVALID_INPUT' },
    { at: 1013, event: 'update-asked', catalog: 0, status: 200 },
    { at: 1014, event: 'update-asked', catalog: 1, status: 200 },
    enrolled('running'),
    { at: 1032, event: 'enrollment-asked', phase: 'waiting', status: 409, error: 'UPDATE_PENDING' },
    { at: 1063, event: 'enrollment-asked', phase: 'after', status: 400, error: 'INVALID_INPUT' },
    enrolled('running-again'),
    // The catalog's own creation is an operation of the space too, of another kind.
    backend([stored('an-upload', 0, { kind: 'upload' }), stored(FIRST, 1), stored(SECOND, 2)]),
    { at: 1091, event: 'done' }
  ];
  const observed = (): Row =>
    probe({
      finalBundleBuildId: B,
      actions: [{ action: 'accept', status: 202, at: 1030 }],
      observations: [
        stage('prepared', 1001),
        stage('draining', 1031),
        stage('drained', 3000),
        stage('native_ready', 3100),
        stage('ui_visible', 3200)
      ]
    });

  type Change = {
    journal?: (rows: Row[]) => Row[];
    trace?: (rows: Row[]) => Row[];
    probe?: (seen: Row) => Row;
  };
  const given = async (change: Change = {}) => {
    await put(`${where}/probe.json`, (change.probe ?? (seen => seen))(observed()));
    await put(
      `${where}/diagnostics.jsonl`,
      lines((change.journal ?? (rows => rows))(journal()).sort((a, b) => a.seq - b.seq))
    );
    await put(
      `${where}/claimed-work-trace.ndjson`,
      lines((change.trace ?? (rows => rows))(witnessed()))
    );
    return judgeCase('recovery-claim', evidenceReader(root), SHA);
  };
  /** One record of the journal written at another place in its sequence. */
  const moved = (from: number, to: number) => (rows: Row[]) =>
    rows.map(row => (row.seq === from ? { ...row, seq: to, at: 1000 + to } : row));
  const withEvent = (match: (row: Row) => boolean, to: (row: Row) => Row) => (rows: Row[]) =>
    rows.map(row => (match(row) ? to(row) : row));
  const asked = (phase: string) => (row: Row) =>
    row.event === 'enrollment-asked' && row.phase === phase;

  it('passes when the journal shows the wait, the hold and the claim after the update', async () => {
    expect(await given()).toEqual({
      status: 'passed',
      failed: [],
      missing: [],
      unbound: [],
      runs: [where]
    });
  });

  const not: Array<[string, Change, string[]]> = [
    [
      'the work had ended before consent was given',
      { journal: moved(40, 25) },
      ['work_running_at_consent']
    ],
    [
      'the update went on before the work had ended',
      { journal: moved(40, 55) },
      ['update_waited_for_work']
    ],
    [
      'the stand saw no wait between consent and the end of the work',
      {
        probe: seen => ({
          ...seen,
          observations: seen.observations.map((entry: Row) =>
            entry.state.stage === 'drained' ? { ...entry, at: 1100 } : entry
          )
        })
      },
      ['drained_after_work']
    ],
    [
      'the old app took more work while the update waited',
      { journal: rows => [...rows, work(45, 'accepted', THIRD)] },
      ['no_new_work_while_waiting']
    ],
    [
      'an enrollment was admitted while the update waited',
      {
        trace: withEvent(asked('waiting'), row => ({
          ...row,
          status: 400,
          error: 'INVALID_INPUT'
        }))
      },
      ['enrollment_held_while_waiting']
    ],
    [
      'the agent refuses an enrollment whether an update waits or not',
      {
        trace: withEvent(asked('before'), row => ({
          ...row,
          status: 409,
          error: 'UPDATE_PENDING'
        }))
      },
      ['enrollment_open_before_and_after']
    ],
    [
      'the second piece of work was asked for only after consent',
      {
        trace: withEvent(
          row => row.event === 'update-asked' && row.catalog === 1,
          row => ({ ...row, at: 1040 })
        )
      },
      ['more_work_waited_through_the_update']
    ],
    [
      'the work was settled twice',
      { journal: rows => [...rows, work(41, 'settled', FIRST)] },
      ['work_done_once']
    ],
    [
      'the backend does not show the work done',
      {
        trace: withEvent(
          row => row.event === 'operations',
          () => backend([stored(FIRST, 1, { state: 'failed' }), stored(SECOND, 2)])
        )
      },
      ['work_done_once']
    ],
    [
      'the bundle is the one that was launched',
      { probe: seen => ({ ...seen, finalBundleBuildId: A }) },
      ['replaced_by_new_build']
    ],
    [
      'the updated app took nothing',
      { journal: rows => rows.filter(row => row.props.operation_id !== SECOND) },
      ['updated_app_claims_and_finishes']
    ],
    [
      'the work after the update was done by the old process',
      {
        journal: rows =>
          rows.map(row =>
            row.props.operation_id === SECOND ? { ...row, agentInstanceId: 'old-app' } : row
          )
      },
      ['updated_app_claims_and_finishes']
    ],
    [
      'the claim was lost with the update',
      {
        journal: rows => [
          ...rows,
          work(65, 'blocked', null, 'new-app', { error_code: 'RECOVERY_SECRET_LOST' })
        ]
      },
      ['claim_right_kept', 'nothing_else_happened']
    ],
    [
      'the computer had to be enrolled anew after the update',
      {
        trace: withEvent(
          row => row.phase === 'running-again',
          () => enrolled('running-again', 'enrollment-2')
        )
      },
      ['claim_right_kept']
    ],
    [
      'a third operation appears on the backend',
      {
        trace: withEvent(
          row => row.event === 'operations',
          () => backend([stored(FIRST, 1), stored(SECOND, 2), stored(THIRD, 3)])
        )
      },
      ['nothing_else_happened']
    ],
    [
      'the backend could not be read',
      {
        trace: withEvent(
          row => row.event === 'operations',
          () => ({ at: 1090, event: 'operations', readable: false, reason: 'fetch failed' })
        )
      },
      ['work_done_once', 'updated_app_claims_and_finishes', 'nothing_else_happened']
    ],
    [
      'the attempt ended failed after all',
      {
        probe: seen => ({ ...seen, observations: [...seen.observations, stage('failed', 3300)] })
      },
      ['nothing_else_happened']
    ]
  ];
  it.each(not)('does not pass when %s', async (_said, change, failed) => {
    const verdict = await given(change);
    expect(verdict.status).toBe('not-passed');
    expect(verdict.failed).toEqual(failed);
  });

  it('does not count the end the stand itself puts to the work, after the run', async () => {
    // The witness turns the computer's background work off when it is done; the agent
    // notes that as blocked, permission revoked. Seen on the first run against the beta.
    const retired = (rows: Row[]) => [
      ...rows,
      work(90, 'blocked', null, 'new-app', { reason: 'permission_revoked' })
    ];
    expect((await given({ journal: retired })).status).toBe('passed');
  });

  it("reads the journal from this run's first observation on, and nothing older", async () => {
    // The app keeps one journal through every run made with it on a Mac.
    const earlier = [
      { ...update(1, 'draining'), at: 900 },
      {
        ...work(2, 'blocked', null, 'old-app', { error_code: 'RECOVERY_SECRET_LOST' }),
        at: 901
      },
      { ...work(3, 'accepted', THIRD), at: 902 }
    ];
    expect((await given({ journal: rows => [...earlier, ...rows] })).status).toBe('passed');
  });

  it('is a run of this Mac, given its work by a real space and never by an entitlement step', () => {
    const run = MATRIX.find(entry => entry.case === 'recovery-claim');
    expect(run).toMatchObject({
      run: 'r1-claimed-work',
      ui: 'claimed-work',
      until: 'ui_visible',
      // Nobody's worker at the start: a run left the last one's work being retired.
      prepare: 'fresh-worker',
      collect: ['claimed-work-trace.ndjson'],
      needs: ['sign-in', 'backend', 'claim-space']
    });
    // A token signed for a made-up subject reads to the agent as another person, and it
    // lets the space's work go.
    expect(run?.steps.some((step: string) => step.endsWith(':entitle'))).toBe(false);
    expect(runsFor([...HOSTED_CAPABILITIES]).map(entry => entry.case)).not.toContain(
      'recovery-claim'
    );
    expect(localRuns().map(entry => entry.case)).toContain('recovery-claim');
  });

  it('lets the witness refuse one request of the page and write down no session', async () => {
    const source = await readFile('scripts/qualify/claimed-work-witness.mjs', 'utf8');
    // The page's own claim of the work, and nothing else of what the page does.
    expect(source.match(/\.route\(/gu)).toHaveLength(1);
    expect(source).toContain("context.route('**/functions/v1/space-storage/updater/claim'");
    // Whatever it writes -- trace, page log, markers -- names no session of anyone.
    const written = [...source.matchAll(/\b(?:trace|log|mark)\(([^;]*?)\);/gsu)].map(
      call => call[1]
    );
    expect(written.length).toBeGreaterThan(15);
    for (const what of written) expect(what).not.toMatch(/token|authorization|apikey/u);
    // The agent's file of the space's work also names the member; only ids and stages of
    // it are copied, and the sealed claims are counted, never opened.
    expect(source.match(/Recovery\/claims/gu)).toHaveLength(1);
    expect(source).toContain("readdirSync(path.join(support, 'Recovery/claims')).length");
    // What the backend did is read from the beta's database: one select, in a
    // transaction that cannot write -- the table grants a signed-in member nothing.
    expect(source.match(/'psql'/gu)).toHaveLength(1);
    expect(source).toContain("'PGOPTIONS=-c default_transaction_read_only=on'");
    const query = /const query =\s*([\s\S]*?);\n/u.exec(source)?.[1] ?? '';
    expect(query).toMatch(/^"select /u);
    expect(query).not.toMatch(/\b(?:insert|update|delete|truncate|alter|drop|grant|create)\b/iu);
    // The runner starts it for the run that asks for it, and only for that one.
    const runner = await readFile('scripts/qualify/run-case.mjs', 'utf8');
    expect(runner).toContain("run.ui === 'claimed-work'");
    // A witness that gives up ends the capture with the capture's own stop file, instead
    // of leaving it to wait out its bound for a page to see the update.
    expect(runner).toContain("`--give-up-file=${path.join(directory, '.stop-probe')}`");
    expect(runner).toContain("`--stop-file=${path.join(directory, '.stop-probe')}`");
    expect(source).toContain("if (gaveUp && giveUpFile) writeFileSync(giveUpFile, '');");
  });

  it('keeps the first records of a run that was going when the journal turned over', async () => {
    // The agent starts a new journal file at 1 MiB and keeps the one before. The rule
    // above reads when work began and when it ended; half a journal has one without
    // the other.
    const support = path.join(root, 'support');
    const began = Date.now() - 60_000;
    const at = (ms: number) => new Date(began + ms);
    await put('support/diagnostics.jsonl', '{"seq":3}\n');
    await mkdir(path.join(root, 'run'), { recursive: true });
    const collected = () => readFile(path.join(root, 'run/diagnostics.jsonl'), 'utf8');

    // No earlier file: the journal as it is.
    expect(collectJournal(support, path.join(root, 'run'), began)).toBe(false);
    expect(await collected()).toBe('{"seq":3}\n');

    // An earlier file that was full before the run began says nothing of the run.
    await put('support/diagnostics.jsonl.1', '{"seq":1}\n{"seq":2}\n');
    await utimes(path.join(support, 'diagnostics.jsonl.1'), at(-5000), at(-5000));
    expect(collectJournal(support, path.join(root, 'run'), began)).toBe(false);
    expect(await collected()).toBe('{"seq":3}\n');

    // One still written to after the run began holds the run's first records: in front.
    await utimes(path.join(support, 'diagnostics.jsonl.1'), at(5000), at(5000));
    expect(collectJournal(support, path.join(root, 'run'), began)).toBe(true);
    expect(await collected()).toBe('{"seq":1}\n{"seq":2}\n{"seq":3}\n');

    // An app that wrote no journal leaves none, and nothing fails.
    await rm(path.join(root, 'run/diagnostics.jsonl'));
    expect(collectJournal(path.join(root, 'nobody'), path.join(root, 'run'), began)).toBe(false);
    expect(existsSync(path.join(root, 'run/diagnostics.jsonl'))).toBe(false);
  });

  it('copies the journal only once the app has quit', async () => {
    // The agent writes its journal every five seconds and whole only as it closes. A copy
    // taken while it ran lost the updated app's `settled` (1.8.2, recovery-claim), and the
    // rule read finished work as unfinished.
    const runner = await readFile('scripts/qualify/run-case.mjs', 'utf8');
    const body = runner.slice(runner.indexOf('export async function runCase('));
    const calls = body.split('collectJournal(').length - 1;
    expect(calls).toBe(1);
    const quitAt = body.indexOf('const ended = await quit(context);');
    const copyAt = body.indexOf('collectJournal(support, directory, began)');
    const afterAt = body.indexOf('hook?.after?.(context, { support })');
    expect(quitAt).toBeGreaterThan(0);
    expect(copyAt).toBeGreaterThan(quitAt);
    expect(afterAt).toBeGreaterThan(copyAt);
    // Only a run that got as far as its capture has a journal to keep.
    expect(body).toContain(
      'if (journalDue && support && collectJournal(support, directory, began))'
    );
    expect(body.indexOf('journalDue = true;')).toBeGreaterThan(body.indexOf('note(`capture exit='));
  });
});
