import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseStep } from '../scripts/lib/native-update-capture.mjs';
import { NATIVE_UPDATE_QUALIFICATION_CASES } from '../scripts/lib/native-update-qualification.mjs';
import {
  INTEL_RUN,
  MATRIX,
  allRuns,
  latencyRuns,
  matrixProblems,
  runsFor,
  shards
} from '../scripts/qualify/matrix.mjs';
import { hostedBuildFlags } from '../scripts/qualify/hosted-build-flags.mjs';
import { collectEvidence, parseArguments, selectRuns } from '../scripts/qualify/qualify.mjs';
import {
  assembleRecord,
  evidenceFiles,
  latencySamples,
  sealCase,
  verifySealedCase
} from '../scripts/qualify/record.mjs';
import { runtimeSource } from '../scripts/qualify/runtime-source.mjs';
import { readProof } from '../scripts/qualify/trust.mjs';
import {
  CASE_RUNS,
  REVIEWED_CASES,
  evidenceReader,
  judgeAll,
  judgeCase,
  judgeIntel
} from '../scripts/qualify/verdicts.mjs';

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
  await rm(root, { recursive: true, force: true });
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
    expect(runsFor([]).some(run => run.steps.includes('prepared:entitle'))).toBe(false);
    expect(runsFor(['intel']).map(run => run.case)).toContain('_intel');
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

  it('never passes an empty evidence root, and leaves the reviewed case to a person', () => {
    const verdicts = judgeAll(root, SHA);
    expect(Object.keys(verdicts)).toEqual([...NATIVE_UPDATE_QUALIFICATION_CASES]);
    for (const [name, verdict] of Object.entries(verdicts))
      expect(verdict.status).toBe(REVIEWED_CASES.includes(name) ? 'review-required' : 'not-passed');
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

  it('takes the reviewed case only from a written review', async () => {
    expect(sealCase(root, 'recovery-claim', SHA).status).toBe('not-passed');
    await put('recovery-claim/r1-claimed-work/probe.json', probe());
    await put('_reviews/recovery-claim.txt', 'looks fine to me');
    expect(sealCase(root, 'recovery-claim', SHA).status).toBe('not-passed');
    await put('_reviews/recovery-claim.txt', 'PASSED (review). Claimed work held the update.');
    const sealed = sealCase(root, 'recovery-claim', SHA);
    expect(sealed.status).toBe('passed');
    const manifest = JSON.parse(
      await readFile(path.join(root, 'recovery-claim/manifest.json'), 'utf8')
    );
    expect(manifest.judgedBy).toBe('review');
    // A review of nothing is not a pass either.
    await rm(path.join(root, 'recovery-claim/r1-claimed-work'), { recursive: true });
    await rm(path.join(root, 'recovery-claim/manifest.json'));
    expect(sealCase(root, 'recovery-claim', SHA).status).toBe('not-passed');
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
      'The validate action worked!'
    ].join('\n');
    expect(readProof(text, descriptor, 'TEAM123456')).toEqual({
      developerId: true,
      notarized: true,
      stapled: true,
      packageSha256: 'c'.repeat(64)
    });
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

  it('dispatches with the two public beta settings and nothing else of the profile', () => {
    const env = [
      'SUPABASE_SERVICE_ROLE_KEY=never-printed',
      `AGENT_ENTITLEMENT_PUBLIC_KEY=${entitlementKey}`,
      'VITE_GOOGLE_PICKER_API_KEY=never-printed-either',
      `VITE_SUPABASE_PUBLISHABLE_KEY=${publishableKey}`
    ].join('\n');
    const flags = hostedBuildFlags(env, SHA);
    expect(flags).toEqual([
      '-f',
      `source_sha=${SHA}`,
      '-f',
      `entitlement_public_key=${entitlementKey}`,
      '-f',
      `supabase_publishable_key=${publishableKey}`
    ]);
    expect(flags.join(' ')).not.toContain('never-printed');
  });

  it('refuses a profile without the public key, a private key in its place, and a short sha', () => {
    expect(() => hostedBuildFlags(`VITE_SUPABASE_PUBLISHABLE_KEY=${publishableKey}`, SHA)).toThrow(
      'QUALIFY_BETA_SETTING_INVALID AGENT_ENTITLEMENT_PUBLIC_KEY'
    );
    expect(() =>
      hostedBuildFlags(
        `AGENT_ENTITLEMENT_PUBLIC_KEY=-----BEGIN PRIVATE KEY-----\nVITE_SUPABASE_PUBLISHABLE_KEY=${publishableKey}`,
        SHA
      )
    ).toThrow('QUALIFY_BETA_SETTING_INVALID AGENT_ENTITLEMENT_PUBLIC_KEY');
    expect(() => hostedBuildFlags('', 'abc')).toThrow('QUALIFY_SHA_REQUIRED');
  });

  it('lays the flat runtime inputs out as the app the beta packager borrows from', async () => {
    const names = {
      NODE_BINARY: 'bin/node',
      FFMPEG_BINARY: 'bin/ffmpeg',
      FFPROBE_BINARY: 'bin/ffprobe',
      WHISPER_BINARY: 'bin/whisper-cli',
      WHISPER_VAD_MODEL: 'models/ggml-silero-v5.1.2.bin',
      FFMPEG_SOURCE_ARCHIVE: 'sources/ffmpeg-7.1.1.tar.xz',
      X264_SOURCE_ARCHIVE: 'sources/x264-source.tar.gz'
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
      'licenses/sources/x264-source.tar.gz'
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
    for (const guard of ['com.wishly.beta', 'SotyUpdateFixtureOrigin', 'SotyNativeUpdatesEnabled'])
      expect(finisher).toContain(guard);
    expect(finisher.indexOf('chain-macos-signing.mjs check')).toBeLessThan(
      finisher.indexOf('zsh scripts/sign-mac-app.sh')
    );
  });
});
