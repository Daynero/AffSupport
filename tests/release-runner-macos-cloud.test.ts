import { createHash, createPrivateKey, createPublicKey, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { releaseArtifactName } from '../packages/shared/src/release';
import { attentionFor } from '../scripts/lib/release/attention.mjs';
import { executeReleaseFlow } from '../scripts/lib/release/flow.mjs';
import { createJournal, readJournal } from '../scripts/lib/release/journal.mjs';
import {
  MACOS_CLOUD_ENVIRONMENT,
  MACOS_CLOUD_EVIDENCE_ARTIFACT,
  MACOS_CLOUD_SECRET_NAMES,
  MACOS_CLOUD_TARGETS,
  MACOS_CLOUD_WORKFLOW,
  macosBuildMode,
  macosCloudPackageArtifact,
  macosCloudRecordArtifact,
  missingCloudSecrets,
  validateMacosCloudEvidence
} from '../scripts/lib/release/macos-cloud.mjs';
import { createStepAdapter } from '../scripts/lib/release/step-adapter.mjs';
import {
  ATTENDED_UNTIL,
  STEP_IDS,
  earlySteps,
  phaseOf,
  stepDefinition
} from '../scripts/lib/release/steps.mjs';
import { saveSnapshot } from '../scripts/lib/release/store.mjs';
import { macosPaths } from '../scripts/lib/macos-target.mjs';
import { contentDigest, readPin, verifyAgainstPin } from '../scripts/macos-cloud-inputs.mjs';
import { runWorker } from '../scripts/release-worker.mjs';
import { itRequiring, requirePlatform } from './support/requires.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

/**
 * The Mac packages of a release, built on GitHub's Macs.
 *
 * As in the Windows tests, `gh` is a small program with a memory: it lists the
 * runs it was asked to start, answers `run view` from a script the test wrote
 * and hands out the artifacts the test gave it. Nothing reaches the network,
 * nothing is dispatched anywhere but into a JSON file, and nothing is signed.
 */
const posixReleaseHost = requirePlatform('darwin', 'linux');

const binding = { bindingId: 'sandbox-local', kind: 'sandbox' };
const sourceSha = 'a'.repeat(40);
const version = '9.9.9';
const runId = 'run';
const releaseId = `${runId}:${version}`;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const images = {
  arm64: releaseArtifactName('macos-arm64', version),
  x64: releaseArtifactName('macos-x64', version)
} as const;
const archiveOf = (image: string) => image.replace(/\.dmg$/u, '.zip');
type Arch = keyof typeof images;
type Trust = 'developer-id' | 'adhoc';

type View = { status: string; conclusion: string | null; jobs?: unknown[]; url?: string };
type GhState = {
  runs: Record<string, unknown>[];
  /** What `gh run view` answers for each dispatch, in order: the last answer repeats. */
  script: View[][];
  views: Record<string, View[]>;
  /** The proof of a run, by run id. */
  evidence: Record<string, unknown>;
  /** The files of a run's artifacts: run id, then artifact name, then file name. */
  packages: Record<string, Record<string, Record<string, string>>>;
  nextId: number;
};

const green: View[] = [
  { status: 'in_progress', conclusion: null, jobs: [] },
  { status: 'completed', conclusion: 'success', jobs: [] }
];

const signingOf = (trust: Trust) =>
  trust === 'developer-id'
    ? { identity: 'developer-id', teamId: 'ABCDE12345', notarized: true, stapled: true }
    : { identity: 'adhoc', teamId: null, notarized: false, stapled: false };
const sealed = (name: string, content: string) => ({
  name,
  sha256: sha256(content),
  bytes: Buffer.byteLength(content)
});

/** What one target's job uploads: the image, the archive, their digests and the signing summary. */
const packageOf = (arch: Arch, trust: Trust = 'adhoc') => ({
  [images[arch]]: `image ${arch}`,
  [`${images[arch]}.sha256`]: `${sha256(`image ${arch}`)}  ${images[arch]}\n`,
  [archiveOf(images[arch])]: `archive ${arch}`,
  [`${archiveOf(images[arch])}.sha256`]: `${sha256(`archive ${arch}`)}  ${archiveOf(images[arch])}\n`,
  'signing.json': JSON.stringify(signingOf(trust))
});

/** What `seal` publishes for a run in which both targets passed. */
const proof = (
  id: string,
  { trust = 'adhoc' as Trust, nativeUpdates = 'disabled', sha = sourceSha } = {}
) => ({
  schemaVersion: 1,
  sourceSha: sha,
  workflowRunId: id,
  trust,
  nativeUpdates,
  validation: 'passed',
  sealedAt: new Date().toISOString(),
  targets: Object.fromEntries(
    (['arm64', 'x64'] as const).map(arch => [
      `macos-${arch}`,
      {
        image: sealed(images[arch], `image ${arch}`),
        archive: sealed(archiveOf(images[arch]), `archive ${arch}`),
        signing: signingOf(trust)
      }
    ])
  )
});

const GH = (stateFile: string, log: string) => `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, 'gh ' + a.join(' ') + '\\n');
const state = JSON.parse(fs.readFileSync(${JSON.stringify(stateFile)}, 'utf8'));
const save = () => fs.writeFileSync(${JSON.stringify(stateFile)}, JSON.stringify(state));
const refuse = message => { process.stderr.write(message + '\\n'); process.exit(1); };
const after = flag => a[a.indexOf(flag) + 1];
const field = name => (a.find(entry => entry.startsWith(name + '=')) || '').slice(name.length + 1);
if (a[0] === 'run' && a[1] === 'list') {
  process.stdout.write(JSON.stringify(state.runs.filter(run => run.workflow === after('--workflow'))));
} else if (a[0] === 'workflow' && a[1] === 'run') {
  const id = state.nextId++;
  state.runs.push({
    workflow: a[2],
    databaseId: id,
    headSha: 'f'.repeat(40),
    createdAt: new Date().toISOString(),
    status: 'queued',
    conclusion: null,
    displayTitle: (a[2] === 'release-macos.yml' ? 'macOS ' : 'Windows ') + field('release_id') + ' build-only',
    url: 'https://example.test/runs/' + id
  });
  state.views[id] = state.script.shift() || [{ status: 'completed', conclusion: 'success', jobs: [] }];
  save();
} else if (a[0] === 'run' && a[1] === 'view') {
  const views = state.views[a[2]] || [];
  const view = views.length > 1 ? views.shift() : views[0];
  if (!view) refuse('run not found');
  const listed = state.runs.find(candidate => String(candidate.databaseId) === a[2]);
  if (listed) { listed.status = view.status; listed.conclusion = view.conclusion; }
  save();
  process.stdout.write(JSON.stringify({ url: 'https://example.test/runs/' + a[2], ...view }));
} else if (a[0] === 'run' && a[1] === 'download') {
  const directory = after('--dir');
  const name = after('--name');
  if (name === 'macos-release-evidence') {
    if (!state.evidence[a[2]]) refuse('no valid artifacts found to download');
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'release-evidence.json'), JSON.stringify(state.evidence[a[2]]));
  } else {
    const files = (state.packages[a[2]] || {})[name];
    if (!files) refuse('no artifact matches any of the names or patterns provided');
    fs.mkdirSync(directory, { recursive: true });
    for (const [file, content] of Object.entries(files)) fs.writeFileSync(path.join(directory, file), content);
  }
}
`;

async function project(
  initial: Partial<GhState> = {},
  {
    env = { SOTY_MACOS_TRUST_POLICY: 'adhoc-pre-048' } as Record<string, string>,
    allowRemote = true,
    usedBinding = binding as { bindingId: string; kind: string; previewBranch?: string },
    existing = null as string | null
  } = {}
) {
  const root = existing ?? (await mkdtemp(join(tmpdir(), 'release-macos-cloud-')));
  const bin = join(root, 'bin');
  const log = join(root, 'calls.log');
  const stateFile = join(root, 'gh-state.json');
  if (!existing) {
    await mkdir(bin, { recursive: true });
    await mkdir(join(root, 'scripts'), { recursive: true });
    await mkdir(join(root, 'release'), { recursive: true });
    const state: GhState = {
      runs: [],
      script: [],
      views: {},
      evidence: {},
      packages: {},
      nextId: 201,
      ...initial
    };
    await writeFile(stateFile, JSON.stringify(state));
    await writeFile(join(bin, 'gh'), GH(stateFile, log));
    for (const name of ['git', 'npm', 'ditto'])
      await writeFile(
        join(bin, name),
        `#!/bin/sh\necho "${name} $*" >> ${log}\nif [ "$1" = rev-parse ]; then echo ${sourceSha}; fi\nexit 0\n`
      );
    for (const name of ['gh', 'git', 'npm', 'ditto']) await chmod(join(bin, name), 0o755);
    const logged = (script: string) =>
      `import { appendFileSync, existsSync, writeFileSync } from 'node:fs';\n` +
      `appendFileSync(${JSON.stringify(log)}, 'node ${script} ' + process.argv.slice(2).join(' ') + '\\n');\n`;
    await writeFile(join(root, 'scripts/watch-github-run.mjs'), logged('watch-github-run.mjs'));
    // The Gatekeeper gate, which the test can tell to refuse one target.
    await writeFile(
      join(root, 'scripts/verify-macos-release-trust.mjs'),
      logged('verify-macos-release-trust.mjs') +
        `const arch = process.argv.includes('--arch=x64') ? 'x64' : 'arm64';\n` +
        `if (existsSync(${JSON.stringify(join(root, 'untrusted-'))} + arch)) { process.stderr.write('MACOS_TRUST_GATE_FAILED: the fixture was told to refuse\\n'); process.exit(1); }\n`
    );
    // The updater's descriptor, written beside the archive as the real signer does.
    await writeFile(
      join(root, 'scripts/sign-native-update.mjs'),
      logged('sign-native-update.mjs') +
        `writeFileSync(process.argv[2] + '.native-update.json', '{}');\n`
    );
  }
  const journal = await createJournal(join(root, 'journal'), runId);
  const adapter = await createStepAdapter({
    runId,
    version,
    sourceSha,
    cwd: root,
    env: { PATH: `${bin}:${process.env.PATH}`, ...env },
    binding: usedBinding,
    journal,
    allowRemote,
    remotePollMs: 20
  });
  return {
    root,
    bin,
    adapter,
    calls: async () => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean),
    events: async () =>
      existsSync(journal.journalPath) ? await readJournal(journal.journalPath, runId) : [],
    setState: async (change: (state: GhState) => void) => {
      const next = JSON.parse(await readFile(stateFile, 'utf8')) as GhState;
      change(next);
      await writeFile(stateFile, JSON.stringify(next));
    }
  };
}

/** The runner resolves `gh` from its own PATH for the calls it makes in-process. */
let previousPath: string | undefined;
const roots: string[] = [];
async function fixture(...args: Parameters<typeof project>) {
  const made = await project(...args);
  if (!roots.includes(made.root)) roots.push(made.root);
  process.env.PATH = `${made.bin}:${previousPath ?? ''}`;
  return made;
}
beforeEach(() => {
  previousPath = process.env.PATH;
});
afterEach(async () => {
  if (previousPath === undefined) delete process.env.PATH;
  else process.env.PATH = previousPath;
  for (const root of roots.splice(0)) await removeTemporaryDirectory(root);
});

const dispatches = (calls: string[]) => calls.filter(call => call.startsWith('gh workflow run'));
const downloads = (calls: string[]) =>
  calls.filter(call => call.startsWith('gh run download') && call.includes('-package'));
const rootOf = (root: string, arch: Arch) => macosPaths(root, 'production', arch).root;

/** A hosted run that built both targets and sealed its proof. */
const built = (id: string, trust: Trust = 'adhoc', nativeUpdates = 'disabled') => ({
  script: [green],
  evidence: { [id]: proof(id, { trust, nativeUpdates }) },
  packages: {
    [id]: {
      [macosCloudPackageArtifact('arm64')]: packageOf('arm64', trust),
      [macosCloudPackageArtifact('x64')]: packageOf('x64', trust)
    }
  }
});

describe('the Mac packages are built on GitHub and collected by the release', () => {
  itRequiring(
    posixReleaseHost,
    'starts the hosted build with the release, and the step only brings its packages home',
    async () => {
      const { root, adapter, calls, events } = await fixture(built('201'));
      const stop = new AbortController();
      const early = adapter.early('macos_package', {}, { signal: stop.signal });
      const step = await adapter.execute('macos_package');
      expect(await early).toMatchObject({ ok: true, workflowRunId: '201' });
      expect(step).toMatchObject({ ok: true });

      const made = await calls();
      expect(dispatches(made)).toHaveLength(1);
      expect(dispatches(made)[0]).toContain(`workflow run ${MACOS_CLOUD_WORKFLOW} --ref main`);
      expect(dispatches(made)[0]).toContain(`source_sha=${sourceSha}`);
      expect(dispatches(made)[0]).toContain(`release_id=${releaseId}`);
      // What this release asked for, in the words the proof is held to.
      expect(dispatches(made)[0]).toContain('trust=adhoc');
      expect(dispatches(made)[0]).toContain('native_updates=disabled');
      // The Mac workflow never publishes, and is not offered the choice.
      expect(dispatches(made)[0]).not.toContain('publish=');
      // Nothing was compiled, signed or packaged on this machine.
      expect(made.some(call => call.startsWith('npm '))).toBe(false);
      // The step did not start a watcher of its own for a run already answered.
      expect(made.some(call => call.startsWith('node watch-github-run.mjs'))).toBe(false);

      // Both targets are where `publish` looks, whole.
      for (const arch of ['arm64', 'x64'] as const) {
        const directory = rootOf(root, arch);
        expect(await readFile(join(directory, images[arch]), 'utf8')).toBe(`image ${arch}`);
        expect(await readFile(join(directory, archiveOf(images[arch])), 'utf8')).toBe(
          `archive ${arch}`
        );
        for (const name of [
          'signing.json',
          `${images[arch]}.sha256`,
          `${archiveOf(images[arch])}.sha256`
        ])
          expect(`${name}:${existsSync(join(directory, name))}`).toBe(`${name}:true`);
        // Nothing half-collected is left beside them.
        expect(existsSync(join(directory, `hosted-201-${arch}`))).toBe(false);
        // The gate `publish` applies was asked here, of the collected image.
        expect(made).toContain(
          `node verify-macos-release-trust.mjs ${join(directory, images[arch])} --arch=${arch}`
        );
      }

      const journal = await events();
      expect(
        journal.find(
          event => event.type === 'remote_progress' && event.payload.stepId === 'macos_package'
        )?.payload
      ).toMatchObject({ early: true, adopted: false, runId: 201 });
      // The cloud lane, for whoever draws where the work is.
      expect(journal.find(event => event.type === 'substep_started')?.payload).toEqual({
        stepId: 'macos_package',
        substepId: 'macos-ci',
        where: 'cloud',
        load: 'low'
      });
      expect(journal.find(event => event.type === 'macos_evidence')?.payload).toMatchObject({
        workflowRunId: '201',
        trust: 'adhoc',
        nativeUpdates: 'disabled',
        images: { 'macos-arm64': sha256('image arm64'), 'macos-x64': sha256('image x64') }
      });
      expect(
        journal.filter(event => event.type === 'macos_collected').map(event => event.payload)
      ).toMatchObject([
        { target: 'macos-arm64', workflowRunId: '201', sha256: sha256('image arm64') },
        { target: 'macos-x64', workflowRunId: '201', sha256: sha256('image x64') }
      ]);
      const parts = journal
        .filter(event => event.type === 'substep_started')
        .map(event => event.payload.substepId);
      expect(parts).toEqual([
        'macos-ci',
        'download-arm64',
        'verify-arm64',
        'download-x64',
        'verify-x64'
      ]);
      // The identity and the notary are GitHub's to hold; that is said, not skipped silently.
      expect(journal.find(event => event.type === 'macos_trust_preflight')?.payload).toMatchObject({
        policy: 'hosted'
      });
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'refuses bytes that are not the ones the run recorded, and puts nothing where publish looks',
    async () => {
      const state = built('201');
      state.packages['201'][macosCloudPackageArtifact('arm64')][images.arm64] = 'somebody else';
      const { root, adapter } = await fixture(state);
      const result = await adapter.execute('macos_package');
      expect(result).toMatchObject({ ok: false, error: { code: 'GATE_FAILED' } });
      expect(result.error.subject).toContain('MACOS_CLOUD_BYTES_MISMATCH');
      expect(result.error.subject).toContain(images.arm64);
      expect(existsSync(join(rootOf(root, 'arm64'), images.arm64))).toBe(false);
      expect(existsSync(join(rootOf(root, 'arm64'), archiveOf(images.arm64)))).toBe(false);
      expect(attentionFor({ stepId: 'macos_package', error: result.error }).code).toBe(
        'MACOS_CI_FAILED'
      );
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'refuses a package that arrived without its signing summary',
    async () => {
      const state = built('201');
      delete (state.packages['201'][macosCloudPackageArtifact('arm64')] as Record<string, string>)[
        'signing.json'
      ];
      const { root, adapter } = await fixture(state);
      const result = await adapter.execute('macos_package');
      expect(result.error.subject).toContain('MACOS_CLOUD_PACKAGE_INCOMPLETE');
      // The image is the last thing moved: a target is in place whole or not at all.
      expect(existsSync(join(rootOf(root, 'arm64'), images.arm64))).toBe(false);
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'does not take an ad-hoc build for a Developer ID one, nor a proof of another commit',
    async () => {
      for (const wrong of [
        proof('201', { trust: 'developer-id' }),
        proof('201', { sha: 'b'.repeat(40) }),
        proof('999'),
        { ...proof('201'), validation: 'failed' }
      ]) {
        const { adapter, calls } = await fixture({ ...built('201'), evidence: { '201': wrong } });
        const result = await adapter.execute('macos_package');
        expect(result).toMatchObject({ ok: false, error: { code: 'GATE_FAILED' } });
        expect(result.error.subject).toContain('MACOS_RELEASE_EVIDENCE_UNPROVEN');
        // No package of an unproven run is even fetched.
        expect(downloads(await calls())).toEqual([]);
      }
    },
    60_000
  );

  itRequiring(
    posixReleaseHost,
    'stops at the image Gatekeeper would refuse, while somebody is still here',
    async () => {
      const { root, adapter } = await fixture(built('201'));
      await writeFile(join(root, 'untrusted-x64'), '');
      const result = await adapter.execute('macos_package');
      expect(result).toMatchObject({ ok: false, error: { code: 'GATE_FAILED' } });
      expect(result.error.subject).toContain('MACOS_TRUST_GATE_FAILED');
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'says which job a red build stopped in, and the step does not start another',
    async () => {
      const red: View[] = [
        {
          status: 'completed',
          conclusion: 'failure',
          jobs: [
            {
              name: 'package (arm64)',
              conclusion: 'failure',
              steps: [{ name: 'Package, sign and notarize the app', conclusion: 'failure' }]
            }
          ]
        }
      ];
      const { adapter, calls } = await fixture({ script: [red] });
      const early = (await adapter.early('macos_package', {}, { signal: null })) as {
        ok: boolean;
        error: { code: string; subject: string };
      };
      expect(early).toMatchObject({ ok: false, error: { code: 'GATE_FAILED' } });
      expect(early.error.subject).toContain('macOS workflow run 201 ended failure');
      expect(early.error.subject).toContain('Package, sign and notarize the app');
      const step = await adapter.execute('macos_package');
      expect(step).toMatchObject({ ok: false, error: { subject: early.error.subject } });
      expect(dispatches(await calls())).toHaveLength(1);
      // Its own words for the owner, and in the attended phase of such a run.
      expect(
        attentionFor({
          stepId: 'macos_package',
          error: step.error,
          attendedUntil: adapter.attendedUntil()
        })
      ).toMatchObject({ code: 'MACOS_CI_FAILED', phase: 1 });
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'a resumed run adopts the build it started and downloads nothing twice',
    async () => {
      const first = await fixture(built('201'));
      expect(await first.adapter.execute('macos_package')).toMatchObject({ ok: true });
      const before = await first.calls();
      expect(downloads(before)).toHaveLength(2);

      // Another worker of the same run: nothing in memory, everything on disk.
      const second = await fixture({}, { existing: first.root });
      expect(await second.adapter.execute('macos_package')).toMatchObject({ ok: true });
      const after = (await second.calls()).slice(before.length);
      expect(dispatches(after)).toEqual([]);
      expect(downloads(after)).toEqual([]);
      expect(
        (await second.events()).filter(event => event.type === 'macos_collected')
      ).toHaveLength(2);
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'signs the update descriptor here, where the seed is, over the archive that was proven',
    async () => {
      const state = built('201', 'developer-id', 'deferred');
      const made = await mkdtemp(join(tmpdir(), 'release-macos-cloud-seed-'));
      roots.push(made);
      const seed = randomBytes(32);
      const key = createPrivateKey({
        key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]),
        format: 'der',
        type: 'pkcs8'
      });
      const publicKey = Buffer.from(
        String(createPublicKey(key).export({ format: 'jwk' }).x),
        'base64url'
      ).toString('base64');
      const seedFile = join(made, 'updater-stable.seed');
      await writeFile(seedFile, seed.toString('base64'), { mode: 0o600 });

      const { root, adapter, calls, events } = await fixture(state, {
        env: {
          SOTY_NATIVE_UPDATES: 'qualification-deferred-until-promote',
          SOTY_UPDATER_KEY_PATH: seedFile
        },
        usedBinding: { ...binding, previewBranch: 'next' }
      });
      await mkdir(join(root, 'config'), { recursive: true });
      await writeFile(
        join(root, 'config/native-updates.json'),
        JSON.stringify({ stable: { publicKey } })
      );
      expect(await adapter.execute('macos_package')).toMatchObject({ ok: true });

      const seen = await calls();
      expect(dispatches(seen)[0]).toContain('trust=developer-id');
      expect(dispatches(seen)[0]).toContain('native_updates=deferred');
      for (const arch of ['arm64', 'x64'] as const) {
        const directory = rootOf(root, arch);
        const archive = join(directory, archiveOf(images[arch]));
        // The app the descriptor describes is the one inside the proven archive.
        expect(seen).toContain(`ditto -x -k ${archive} ${directory}`);
        expect(seen).toContain(
          `node sign-native-update.mjs ${archive} ${macosPaths(root, 'production', arch).app} macos-${arch} stable`
        );
        expect(existsSync(`${archive}.native-update.json`)).toBe(true);
      }
      expect(
        (await events())
          .filter(event => event.type === 'substep_started')
          .map(event => event.payload.substepId)
      ).toContain('native-update-arm64');
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'sends a release whose updater needs its record at packaging time to the local build',
    async () => {
      // Developer ID (the default) with updates enabled (the default).
      const { adapter, calls } = await fixture({}, { env: {} });
      expect(await adapter.early('macos_package', {}, { signal: null })).toMatchObject({
        ok: true,
        skipped: true
      });
      const result = await adapter.execute('macos_package');
      expect(result).toMatchObject({ ok: false, error: { code: 'GATE_FAILED' } });
      expect(result.error.subject).toContain('MACOS_CLOUD_POLICY_UNSUPPORTED');
      expect(result.error.subject).toContain('SOTY_RELEASE_MACOS_BUILD=local');
      expect(dispatches(await calls())).toEqual([]);
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'reaches nowhere in a run that may not, and builds nothing behind its back',
    async () => {
      const { adapter, calls } = await fixture({}, { allowRemote: false });
      expect(await adapter.early('macos_package', {}, { signal: null })).toMatchObject({
        skipped: true
      });
      expect(await adapter.execute('macos_package')).toMatchObject({
        ok: false,
        error: { code: 'ACCESS_UNAVAILABLE' }
      });
      expect(await calls()).toEqual([]);
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'builds here when told to, and refuses a word that is neither',
    async () => {
      const local = await fixture(
        {},
        { env: { SOTY_MACOS_TRUST_POLICY: 'adhoc-pre-048', SOTY_RELEASE_MACOS_BUILD: 'local' } }
      );
      expect(await local.adapter.early('macos_package', {}, { signal: null })).toMatchObject({
        skipped: true
      });
      expect(local.adapter.attendedUntil()).toBe(ATTENDED_UNTIL);
      expect(local.adapter.placement('macos_package')).toBeNull();
      expect(dispatches(await local.calls())).toEqual([]);

      const hosted = await fixture();
      expect(hosted.adapter.attendedUntil()).toBe('macos_package');
      expect(hosted.adapter.placement('macos_package')).toEqual({ where: 'cloud', load: 'low' });
      expect(hosted.adapter.placement('beta_package')).toBeNull();

      const typo = await fixture(
        {},
        { env: { SOTY_MACOS_TRUST_POLICY: 'adhoc-pre-048', SOTY_RELEASE_MACOS_BUILD: 'locl' } }
      );
      const result = await typo.adapter.execute('macos_package');
      expect(result).toMatchObject({ ok: false, error: { code: 'INTENT_INVALID' } });
      expect(result.error.subject).toContain('MACOS_BUILD_MODE_INVALID');
      expect(await typo.calls()).toEqual([]);
    },
    30_000
  );
});

describe('a release that builds its Macs on GitHub waits for them before it may be left', () => {
  it('names both hosted builds as the steps with a remote half to start early', () => {
    expect(earlySteps()).toEqual(['windows_smoke', 'macos_package']);
    expect(stepDefinition('macos_package')).toMatchObject({ early: true });
  });

  it('moves the end of the attended phase without moving a step', () => {
    expect(phaseOf('windows_smoke')).toBe(1);
    expect(phaseOf('macos_package')).toBe(2);
    expect(phaseOf('macos_package', 'macos_package')).toBe(1);
    expect(phaseOf('publish', 'macos_package')).toBe(2);
    // The registry's own answer is the default boundary's.
    for (const id of STEP_IDS)
      expect(`${id}:${phaseOf(id)}`).toBe(`${id}:${stepDefinition(id).phase}`);
    expect(() => phaseOf('nonsense')).toThrow('Unknown release step');
    expect(() => phaseOf('publish', 'nonsense')).toThrow('Unknown release step');
  });

  it('gives the verdict after the Mac packages, and only once', async () => {
    const verdicts: { stepId: string; checks: string[] }[] = [];
    const result = await executeReleaseFlow({
      run: { targetKind: 'sandbox' },
      adapter: { execute: async () => ({ ok: true }) },
      attendedUntil: 'macos_package',
      onStep: (event: { stepId: string; phase: string; checks?: string[] }) => {
        if (event.phase === 'unattended_ready')
          verdicts.push({ stepId: event.stepId, checks: event.checks ?? [] });
      }
    });
    expect(result.ok).toBe(true);
    expect(verdicts).toHaveLength(1);
    expect(verdicts[0].stepId).toBe('macos_package');
    expect(verdicts[0].checks).toEqual(
      expect.arrayContaining(['beta_verify', 'windows_smoke', 'macos_package'])
    );
  });

  itRequiring(
    posixReleaseHost,
    'the worker says where the Mac step works and when the release can be left',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'release-worker-macos-cloud-'));
      const id = 'cloud-run';
      const previous = process.env.SOTY_RELEASE_RUNNER_DIR;
      process.env.SOTY_RELEASE_RUNNER_DIR = root;
      try {
        await saveSnapshot({
          runId: id,
          sourceSha,
          state: 'queued',
          currentStep: null,
          completedSteps: [],
          generation: 1,
          publicationState: 'none',
          targetKind: 'sandbox',
          updatedAt: new Date().toISOString()
        });
        const result = await runWorker({
          runId: id,
          adapter: {
            execute: async (stepId: string) =>
              stepId === 'publish'
                ? { ok: false, error: { code: 'GATE_FAILED', subject: 'the fixture stops here' } }
                : { ok: true },
            attendedUntil: () => 'macos_package',
            placement: (stepId: string) =>
              stepId === 'macos_package' ? { where: 'cloud', load: 'low' } : null
          }
        });
        expect(result).toMatchObject({ ok: false });
        const events = await readJournal(join(root, id, 'journal.ndjson'), id);
        const types = events.map(event => `${event.type}:${event.payload?.stepId ?? ''}`);
        const verdict = events.findIndex(event => event.type === 'unattended_ready');
        expect(events[verdict].payload).toMatchObject({
          afterStepId: 'macos_package',
          checks: expect.arrayContaining(['windows_smoke', 'macos_package'])
        });
        expect(types.indexOf('step_completed:macos_package')).toBeLessThan(verdict);
        expect(verdict).toBeLessThan(types.indexOf('step_started:publish'));
        expect(events.filter(event => event.type === 'unattended_ready')).toHaveLength(1);
        const started = (stepId: string) =>
          events.find(event => event.type === 'step_started' && event.payload.stepId === stepId)
            ?.payload;
        expect(started('macos_package')).toMatchObject({ where: 'cloud', load: 'low' });
        // Every other step is still where the registry says.
        expect(started('beta_package')).toMatchObject({ where: 'mac' });
        // What stopped after the verdict is the unattended phase's.
        expect(events.find(event => event.type === 'attention_needed')?.payload).toMatchObject({
          stepId: 'publish',
          phase: 2
        });
      } finally {
        if (previous === undefined) delete process.env.SOTY_RELEASE_RUNNER_DIR;
        else process.env.SOTY_RELEASE_RUNNER_DIR = previous;
        await removeTemporaryDirectory(root);
      }
    },
    30_000
  );
});

describe('the names the hosted build is made of', () => {
  it('chooses GitHub unless told otherwise, and never guesses at a typo', () => {
    expect(macosBuildMode({})).toBe('github');
    expect(macosBuildMode({ SOTY_RELEASE_MACOS_BUILD: '' })).toBe('github');
    expect(macosBuildMode({ SOTY_RELEASE_MACOS_BUILD: 'github' })).toBe('github');
    expect(macosBuildMode({ SOTY_RELEASE_MACOS_BUILD: 'local' })).toBe('local');
    expect(() => macosBuildMode({ SOTY_RELEASE_MACOS_BUILD: 'Local' })).toThrow(
      'MACOS_BUILD_MODE_INVALID'
    );
  });

  it('names exactly the secrets to add', () => {
    const identity = ['MACOS_CERTIFICATE_P12', 'MACOS_CERTIFICATE_PASSWORD'];
    const apiKey = ['MACOS_NOTARY_KEY_P8', 'MACOS_NOTARY_KEY_ID', 'MACOS_NOTARY_ISSUER_ID'];
    const appleId = ['MACOS_NOTARY_APPLE_ID', 'MACOS_NOTARY_TEAM_ID', 'MACOS_NOTARY_PASSWORD'];
    expect(missingCloudSecrets([...identity, ...apiKey])).toEqual([]);
    expect(missingCloudSecrets([...identity, ...appleId])).toEqual([]);
    // Nothing started: the set Apple recommends for automation is named.
    expect(missingCloudSecrets([])).toEqual([...identity, ...apiKey]);
    // A set that was started is the one to finish.
    expect(missingCloudSecrets([...identity, 'MACOS_NOTARY_APPLE_ID'])).toEqual([
      'MACOS_NOTARY_TEAM_ID',
      'MACOS_NOTARY_PASSWORD'
    ]);
    // Half of each is not a set.
    expect(
      missingCloudSecrets([...identity, 'MACOS_NOTARY_KEY_P8', 'MACOS_NOTARY_APPLE_ID'])
    ).not.toEqual([]);
    expect(missingCloudSecrets(apiKey)).toEqual(identity);
  });

  it('accepts a proof only for the commit, run, trust and policy it is asked about', () => {
    const asked = {
      sourceSha,
      workflowRunId: '7',
      trust: 'developer-id',
      nativeUpdates: 'deferred'
    };
    const good = proof('7', { trust: 'developer-id', nativeUpdates: 'deferred' });
    expect(validateMacosCloudEvidence(good, asked)).toMatchObject({
      workflowRunId: '7',
      targets: { 'macos-arm64': { image: { name: images.arm64 } } }
    });
    const refused = (
      change: (copy: any) => void,
      binding: typeof asked & { names?: Record<string, string> } = asked
    ) => {
      const copy = structuredClone(good);
      change(copy);
      expect(() => validateMacosCloudEvidence(copy, binding)).toThrow(
        'MACOS_RELEASE_EVIDENCE_UNPROVEN'
      );
    };
    refused(() => {}, { ...asked, trust: 'adhoc' });
    refused(() => {}, { ...asked, nativeUpdates: 'disabled' });
    refused(() => {}, { ...asked, nativeUpdates: 'enabled' });
    refused(() => {}, { ...asked, workflowRunId: '8' });
    refused(() => {}, { ...asked, names: { 'macos-arm64': 'Other.dmg', 'macos-x64': images.x64 } });
    refused(copy => delete copy.targets['macos-x64']);
    refused(copy => (copy.targets['macos-ia32'] = copy.targets['macos-x64']));
    refused(copy => (copy.targets['macos-arm64'].signing.notarized = false));
    refused(copy => (copy.targets['macos-arm64'].signing.stapled = false));
    refused(copy => (copy.targets['macos-arm64'].signing.teamId = 'short'));
    refused(copy => (copy.targets['macos-arm64'].image.sha256 = 'not a digest'));
    refused(copy => (copy.targets['macos-arm64'].image.bytes = 0));
    refused(copy => (copy.targets['macos-arm64'].image.name = '../escape.dmg'));
    refused(copy => (copy.targets['macos-arm64'].archive.name = 'Unrelated.zip'));
    refused(copy => (copy.validation = 'failed'));
    refused(copy => (copy.schemaVersion = 2));
    refused(copy => delete copy.sealedAt);
  });
});

describe('the approved inputs reach the hosted build as the bytes that were approved', () => {
  it('pins each target by the content of its files, their names and their exec bits', async () => {
    const root = await mkdtemp(join(tmpdir(), 'release-macos-inputs-'));
    try {
      await mkdir(join(root, 'bin'), { recursive: true });
      await writeFile(join(root, 'bin/node'), 'node', { mode: 0o755 });
      await writeFile(join(root, 'notes.txt'), 'notes', { mode: 0o644 });
      const first = await contentDigest(root);
      expect(first.contentSha256).toMatch(/^[a-f0-9]{64}$/u);
      expect(first).toMatchObject({ files: 2, bytes: 9 });
      expect((await contentDigest(root)).contentSha256).toBe(first.contentSha256);

      await writeFile(join(root, 'notes.txt'), 'NOTES');
      const edited = (await contentDigest(root)).contentSha256;
      expect(edited).not.toBe(first.contentSha256);
      await chmod(join(root, 'bin/node'), 0o644);
      expect((await contentDigest(root)).contentSha256).not.toBe(edited);

      const pin = { ...(await readPin(process.cwd(), 'arm64')) };
      await expect(verifyAgainstPin(root, pin)).rejects.toThrow('MACOS_CLOUD_INPUT');
    } finally {
      await removeTemporaryDirectory(root);
    }
  });

  it('names both targets, with a digest and the variables the packager reads', async () => {
    for (const arch of MACOS_CLOUD_TARGETS) {
      const pin = await readPin(process.cwd(), arch);
      expect(pin.contentSha256).toMatch(/^[a-f0-9]{64}$/u);
      expect(pin.asset).toMatch(/^soty-macos-(?:arm64|x64)-inputs\.tar\.gz$/u);
      expect(Object.keys(pin.env)).toEqual(
        expect.arrayContaining(['NODE_BINARY', 'FFMPEG_BINARY', 'FFPROBE_BINARY', 'WHISPER_BINARY'])
      );
      // A path inside the set, never one that climbs out of it.
      for (const value of Object.values(pin.env) as string[])
        expect(value).toMatch(/^(?!\/)(?!.*\.\.)[A-Za-z0-9._/-]+$/u);
    }
  });
});

describe('the scripts of the hosted build keep to their place', () => {
  const node = (args: string[], env: Record<string, string> = {}) =>
    spawnSync(process.execPath, args, {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env }
    });

  it('the hosted packaging actions refuse to run on a release machine', () => {
    for (const action of ['production-cloud-prepare', 'production-cloud', 'production-cloud-dmg']) {
      const ran = node(['scripts/package-macos.mjs', action, '--arch=arm64']);
      expect(ran.status).not.toBe(0);
      expect(ran.stderr).toContain('MACOS_CLOUD_ACTION_OUTSIDE_CI');
    }
  });

  itRequiring(posixReleaseHost, 'the keychain script refuses to run on a release machine', () => {
    for (const action of ['create', 'destroy']) {
      const ran = spawnSync('zsh', ['scripts/macos-cloud-keychain.sh', action], {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '' }
      });
      expect(ran.status).not.toBe(0);
      expect(ran.stderr).toContain('MACOS_CLOUD_KEYCHAIN_OUTSIDE_CI');
    }
  });

  itRequiring(
    posixReleaseHost,
    'records two targets and seals them only when they are one run, one commit and one trust',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'release-macos-evidence-'));
      const head = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
      try {
        // `signedAs` is what the packager did; `trust` is what the run was asked for.
        const target = async (arch: Arch, trust: Trust, signedAs: Trust = trust, run = '555') => {
          const directory = join(root, `built-${arch}`);
          await mkdir(directory, { recursive: true });
          for (const [name, content] of Object.entries(packageOf(arch, signedAs)))
            await writeFile(join(directory, name), content);
          return node(
            [
              'scripts/record-macos-release-evidence.mjs',
              'target',
              `--arch=${arch}`,
              `--root=${directory}`,
              `--image=${images[arch]}`,
              `--trust=${trust}`,
              '--native-updates=disabled',
              `--package=${join(root, `package-${arch}`)}`,
              `--record=${join(root, 'records', `macos-${arch}.json`)}`
            ],
            { GITHUB_RUN_ID: run }
          );
        };
        const seal = (run = '555') =>
          node(
            [
              'scripts/record-macos-release-evidence.mjs',
              'seal',
              `--records=${join(root, 'records')}`,
              `--out=${join(root, 'release-evidence.json')}`
            ],
            { GITHUB_RUN_ID: run }
          );

        expect((await target('arm64', 'adhoc')).status).toBe(0);
        // One target is not a release: nothing is sealed.
        expect(seal().stderr).toContain('MACOS_RELEASE_EVIDENCE_UNPROVEN');
        expect((await target('x64', 'adhoc')).status).toBe(0);
        // Another run's records are not this run's.
        expect(seal('556').stderr).toContain('MACOS_EVIDENCE_RECORD_UNBOUND');
        expect(seal().status).toBe(0);

        // What was sealed is what the runner accepts, and what the artifact carries.
        const sealedProof = JSON.parse(await readFile(join(root, 'release-evidence.json'), 'utf8'));
        expect(
          validateMacosCloudEvidence(sealedProof, {
            sourceSha: head,
            workflowRunId: '555',
            trust: 'adhoc',
            nativeUpdates: 'disabled',
            names: { 'macos-arm64': images.arm64, 'macos-x64': images.x64 }
          }).targets['macos-x64'].image.sha256
        ).toBe(sha256('image x64'));
        for (const name of Object.keys(packageOf('arm64')))
          expect(existsSync(join(root, 'package-arm64', name))).toBe(true);

        // A package signed otherwise than asked is refused where it is made.
        const mismatch = await target('x64', 'developer-id', 'adhoc');
        expect(mismatch.status).not.toBe(0);
        expect(mismatch.stderr).toContain('MACOS_EVIDENCE_TRUST_MISMATCH');
        // And one whose bytes are not the digest beside them.
        await writeFile(join(root, 'built-arm64', images.arm64), 'edited after sealing');
        const edited = node(
          [
            'scripts/record-macos-release-evidence.mjs',
            'target',
            '--arch=arm64',
            `--root=${join(root, 'built-arm64')}`,
            `--image=${images.arm64}`,
            '--trust=adhoc',
            '--native-updates=disabled',
            `--package=${join(root, 'package-again')}`,
            `--record=${join(root, 'again.json')}`
          ],
          { GITHUB_RUN_ID: '555' }
        );
        expect(edited.stderr).toContain('MACOS_EVIDENCE_DIGEST_MISMATCH');
      } finally {
        await removeTemporaryDirectory(root);
      }
    },
    60_000
  );
});

describe('the hosted Mac workflow cannot be started or read by a stranger', () => {
  const read = (file: string) => readFile(resolve(file), 'utf8');

  it('is started by a dispatch and by nothing a fork can send', async () => {
    const workflow = await read(`.github/workflows/${MACOS_CLOUD_WORKFLOW}`);
    const triggers = /^on:\n((?: {2}.*\n|\n)+)/mu.exec(workflow)?.[1] ?? '';
    expect(triggers.match(/^ {2}[a-z_]+:/gmu)).toEqual(['  workflow_dispatch:']);
    // Outside the comments, no other trigger is so much as named.
    const code = workflow
      .split('\n')
      .filter(line => !line.trim().startsWith('#'))
      .join('\n');
    for (const trigger of [
      'pull_request',
      'pull_request_target',
      'push:',
      'schedule:',
      'workflow_run'
    ])
      expect(`${trigger}:${code.includes(trigger)}`).toBe(`${trigger}:false`);
    // It can write nothing to the repository: no tag, no release, no asset.
    expect(code).toMatch(/^permissions:\n {2}contents: read\n/mu);
    expect(code.match(/^\s+[a-z-]+: write$/gmu)).toBeNull();
    // The name the runner finds its run by.
    expect(code).toContain('run-name: macOS ${{ inputs.release_id }} build-only');
  });

  it('gives the secrets to one step, by the names the runner and the owner use', async () => {
    const workflow = await read(`.github/workflows/${MACOS_CLOUD_WORKFLOW}`);
    const named = [...workflow.matchAll(/\$\{\{\s*secrets\.([A-Z0-9_]+)\s*\}\}/gu)].map(
      match => match[1]
    );
    expect([...named].sort()).toEqual([...MACOS_CLOUD_SECRET_NAMES].sort());
    // All of them inside the keychain step, and that step runs after the build.
    const steps = workflow.split(/\n {6}- /u);
    const holders = steps.filter(step => step.includes('secrets.'));
    expect(holders).toHaveLength(1);
    expect(holders[0]).toMatch(/^name: Create the signing keychain\n/u);
    const order = steps.map(step => /^name: (.+)/u.exec(step)?.[1] ?? '');
    expect(order.indexOf('Build and check')).toBeGreaterThan(0);
    expect(order.indexOf('Build and check')).toBeLessThan(
      order.indexOf('Create the signing keychain')
    );
    expect(order.indexOf('Delete the signing keychain')).toBeGreaterThan(
      order.indexOf('Build, sign and notarize the disk image')
    );
    // The environment is asked for only by a Developer ID build.
    expect(workflow).toContain(
      `environment: \${{ inputs.trust == 'developer-id' && '${MACOS_CLOUD_ENVIRONMENT}' || '' }}`
    );
    // The same names in the hands of the two scripts that touch them.
    const keychain = await read('scripts/macos-cloud-keychain.sh');
    const owner = await read('scripts/release-cloud-secrets.sh');
    for (const name of MACOS_CLOUD_SECRET_NAMES) {
      expect(`${name}:${keychain.includes(name)}`).toBe(`${name}:true`);
      expect(`${name}:${owner.includes(name)}`).toBe(`${name}:true`);
    }
    expect(owner).toContain(`ENVIRONMENT=${MACOS_CLOUD_ENVIRONMENT}`);
    // The keys installed copies trust are not this build's to hold.
    for (const text of [workflow, keychain])
      expect(text).not.toMatch(/UPDATER_KEY|updater-stable\.seed|MANIFEST_KEY|manifest.*\.pem/iu);
  });

  it('never pastes an input into a shell, and names its artifacts as the runner does', async () => {
    const workflow = await read(`.github/workflows/${MACOS_CLOUD_WORKFLOW}`);
    // An input reaches a script only as an environment variable.
    for (const line of workflow.split('\n').filter(text => text.includes('${{ inputs.')))
      expect(line).toMatch(/^\s*(?:run-name|group|ref|environment|if|[A-Z_]+):\s/u);
    for (const arch of MACOS_CLOUD_TARGETS) {
      expect(macosCloudPackageArtifact(arch)).toBe(`macos-${arch}-package`);
      expect(macosCloudRecordArtifact(arch)).toBe(`macos-${arch}-record`);
    }
    expect(workflow).toContain('name: macos-${{ matrix.arch }}-package');
    expect(workflow).toContain('name: macos-${{ matrix.arch }}-record');
    expect(workflow).toContain(`name: ${MACOS_CLOUD_EVIDENCE_ARTIFACT}`);
    // Only the hosted actions: the others ask gates this runner cannot answer.
    const actions = [...workflow.matchAll(/package-macos\.mjs (\S+)/gu)].map(match => match[1]);
    expect(actions).toEqual([
      'production-cloud-prepare',
      'production-cloud',
      'production-cloud-dmg'
    ]);
    const wrapper = await read('scripts/package-macos.mjs');
    for (const gate of ['scripts/verify-beta-promotion.mjs', 'verify:team-production'])
      expect(wrapper).toMatch(
        new RegExp(`RELEASE_MACHINE_GATES = \\[[^\\]]*'${gate.replaceAll('.', '\\.')}'`, 'u')
      );
    // The seed never comes to the cloud: the descriptor is left to the release machine.
    expect(workflow).toContain('SOTY_NATIVE_UPDATE_DESCRIPTOR=release-machine');
    expect(await read('scripts/package-mac.sh')).toContain(
      '"${SOTY_NATIVE_UPDATE_DESCRIPTOR:-}" != release-machine'
    );
  });

  it('strips the bundled node while it is still signed', async () => {
    // The first hosted run stopped here. On macOS 15 a file `codesign` has
    // unsigned is one `strip` refuses ("link edit information does not fill the
    // __LINKEDIT segment"); the other order works on every machine.
    const packager = await read('scripts/package-mac.sh');
    const runtime = '"$app/Contents/Resources/runtime/node"';
    const stripped = packager.indexOf(`/usr/bin/strip -x ${runtime}`);
    const unsigned = packager.indexOf(`codesign --remove-signature ${runtime}`);
    expect(stripped).toBeGreaterThan(-1);
    expect(unsigned).toBeGreaterThan(stripped);
  });
});
