import { createHash, createPrivateKey, createPublicKey, randomBytes } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { releaseArtifactName } from '../packages/shared/src/release';
import { attentionFor } from '../scripts/lib/release/attention.mjs';
import { executeReleaseFlow } from '../scripts/lib/release/flow.mjs';
import { createJournal, readJournal } from '../scripts/lib/release/journal.mjs';
import {
  chainSigningSummaries,
  parseSigningSummary
} from '../scripts/lib/macos-signing-summary.mjs';
import {
  MACOS_CLOUD_BETA_RECORD,
  MACOS_CLOUD_BUILD_TRUST,
  MACOS_CLOUD_ENVIRONMENT,
  MACOS_CLOUD_EVIDENCE_ARTIFACT,
  MACOS_CLOUD_SECRET_NAMES,
  MACOS_CLOUD_TARGETS,
  MACOS_CLOUD_WORKFLOW,
  macosBuildMode,
  macosCloudBetaArtifact,
  macosCloudPackageArtifact,
  macosCloudRecordArtifact,
  validateMacosCloudEvidence
} from '../scripts/lib/release/macos-cloud.mjs';
import { createStepAdapter, neverGivenARunner } from '../scripts/lib/release/step-adapter.mjs';
import {
  ATTENDED_UNTIL,
  STEP_IDS,
  earlySteps,
  phaseOf,
  stepDefinition
} from '../scripts/lib/release/steps.mjs';
import { saveSnapshot } from '../scripts/lib/release/store.mjs';
import { macosPaths } from '../scripts/lib/macos-target.mjs';
import {
  MAC_SCRATCH_SPARE_BYTES,
  MAC_SCRATCH_START_BYTES,
  MAC_SCRATCH_TARGET_BYTES
} from '../scripts/lib/release/mac-scratch.mjs';
import { contentDigest, readPin, verifyAgainstPin } from '../scripts/macos-cloud-inputs.mjs';
import { runWorker } from '../scripts/release-worker.mjs';
import { itRequiring, requirePlatform } from './support/requires.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

/**
 * The Mac apps of a release, built on GitHub's Macs and vouched for here.
 *
 * As in the Windows tests, `gh` is a small program with a memory: it lists the
 * runs it was asked to start, answers `run view` from a script the test wrote
 * and hands out the artifacts the test gave it. `zsh` is another: it stands in
 * for the two scripts that sign an app and make its image, and leaves what they
 * leave. Nothing reaches the network, nothing is dispatched anywhere but into a
 * JSON file, and nothing is signed.
 */
const posixReleaseHost = requirePlatform('darwin', 'linux');
/** For what runs the real `zsh` scripts: a Linux runner has no zsh to run them with. */
const macReleaseHost = requirePlatform('darwin');
/** A certificate is made with openssl, because the preflight reads the team from one. */
const signingFixtureHost = {
  names: [...posixReleaseHost.names, 'openssl'],
  missing:
    posixReleaseHost.missing || spawnSync('openssl', ['version'], { stdio: 'ignore' }).status !== 0
};
const TEAM = 'ABCDE12345';
const IDENTITY = `Developer ID Application: Fixture (${TEAM})`;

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

const summaryOf = (trust: Trust) => JSON.stringify(signingOf(trust));

/**
 * What one target's job uploads: the archive of the app, its digest and the
 * signing summary. Only a build that signed there made an image as well.
 */
const packageOf = (arch: Arch, trust: Trust = 'adhoc'): Record<string, string> => ({
  ...(trust === 'developer-id'
    ? {
        [images[arch]]: `image ${arch}`,
        [`${images[arch]}.sha256`]: `${sha256(`image ${arch}`)}  ${images[arch]}\n`
      }
    : {}),
  [archiveOf(images[arch])]: `archive ${arch}`,
  [`${archiveOf(images[arch])}.sha256`]: `${sha256(`archive ${arch}`)}  ${archiveOf(images[arch])}\n`,
  'signing.json': summaryOf(trust)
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
        ...(trust === 'developer-id' ? { image: sealed(images[arch], `image ${arch}`) } : {}),
        archive: sealed(archiveOf(images[arch]), `archive ${arch}`),
        summary: sealed('signing.json', summaryOf(trust)),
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

/**
 * Stands in for the two scripts that turn a built app into what ships.
 *
 * `finish-mac-package.sh <built archive> <built summary> --arch=<arch>` leaves
 * the archive beside its digest, the signing summary and the app; with an
 * identity it says when it is waiting for Apple, and what it archives is no
 * longer the bytes it was given. `package-dmg.sh --arch=<arch>` leaves the
 * image beside its digest, and needs the app to make it from. Either can be
 * told to refuse one target (`fail-sign-<arch>`, `fail-dmg-<arch>`). Both work
 * on the app where the runner says (`SOTY_MAC_WORK_DIR`), and write what ships
 * to the release folder. Where the runner said the image may be made
 * (`SOTY_MAC_IMAGE_DIR`) is written to `image-made-in.log` beside the calls.
 * While Apple has an image of an app on the internal disk, the imaging script
 * waits as Apple would and writes to `app-during-notary.log` whether the app
 * was still there; it can be told to spoil the archive's digest just before
 * (`break-archive-<arch>`), or to fail there as Apple sometimes does
 * (`fail-notary-<arch>`).
 */
const ZSH = (log: string) => `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const a = process.argv.slice(2);
const identity = process.env.SOTY_SIGNING_IDENTITY || '-';
fs.appendFileSync(${JSON.stringify(log)}, 'zsh ' + a.join(' ') + (identity === '-' ? '' : ' [' + identity + ']') + '\\n');
const arch = a.includes('--arch=x64') ? 'x64' : 'arm64';
const root = path.join(process.cwd(), 'release', arch === 'x64' ? 'x64' : '');
const work = process.env.SOTY_MAC_WORK_DIR || root;
const refuse = message => { process.stderr.write(message + '\\n'); process.exit(1); };
const told = flag => fs.existsSync(path.join(process.cwd(), flag + '-' + arch));
const seal = (file, content) => {
  fs.writeFileSync(file, content);
  fs.writeFileSync(file + '.sha256', crypto.createHash('sha256').update(content).digest('hex') + '  ' + path.basename(file) + '\\n');
};
const part = line => process.stderr.write('SOTY_SUBSTEP ' + line + '\\n');
const wait = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const script = path.basename(a[0] || '');
if (script === 'finish-mac-package.sh') {
  if (told('fail-sign')) refuse('SIGN_FAILED: the fixture was told to refuse');
  const archive = path.join(root, path.basename(a[1]));
  if (fs.existsSync(archive)) refuse(archive + ' already exists');
  fs.mkdirSync(path.join(work, 'Soty.app'), { recursive: true });
  if (identity === '-') {
    fs.copyFileSync(a[2], path.join(root, 'signing.json'));
    seal(archive, fs.readFileSync(a[1], 'utf8'));
  } else {
    part('notarize-app cloud low');
    wait(150);
    part('seal-app mac medium');
    fs.writeFileSync(path.join(root, 'signing.json'), JSON.stringify({ identity: 'developer-id' }));
    seal(archive, 'signed ' + fs.readFileSync(a[1], 'utf8'));
  }
} else if (script === 'package-dmg.sh') {
  if (told('fail-dmg')) refuse('DMG_HDIUTIL_FAILED: the fixture was told to refuse');
  if (!fs.existsSync(path.join(work, 'Soty.app'))) refuse('Build the app first with npm run package:mac');
  const archive = fs.readdirSync(root).find(name => name.endsWith('.zip'));
  const image = path.join(root, archive.replace(/\\.zip$/, '.dmg'));
  if (fs.existsSync(image)) refuse(image + ' already exists');
  const madeIn = process.env.SOTY_MAC_IMAGE_DIR || '';
  if (madeIn && !fs.existsSync(madeIn)) refuse('SOTY_MAC_IMAGE_DIR is not a directory: ' + madeIn);
  fs.appendFileSync(path.join(path.dirname(${JSON.stringify(log)}), 'image-made-in.log'), arch + ' ' + (madeIn || 'release') + '\\n');
  if (identity !== '-') {
    if (told('break-archive')) fs.writeFileSync(path.join(root, archive + '.sha256'), '0'.repeat(64) + '  ' + archive + '\\n');
    part('notarize-dmg cloud low');
    if (process.env.SOTY_MAC_WORK_DIR) {
      // From here on only the image is read; nothing below may need the app.
      const app = path.join(work, 'Soty.app');
      for (let waited = 0; waited < 2000 && fs.existsSync(app); waited += 20) wait(20);
      fs.appendFileSync(path.join(path.dirname(${JSON.stringify(log)}), 'app-during-notary.log'), arch + (fs.existsSync(app) ? ' kept' : ' gone') + '\\n');
    } else wait(30);
    if (told('fail-notary')) refuse('NOTARIZE_FAILED: HTTP status code: 503 (the fixture was told to fail)');
    part('seal-dmg mac low');
  }
  seal(image, 'image ' + arch);
} else refuse('unexpected zsh ' + a.join(' '));
`;

async function project(
  initial: Partial<GhState> = {},
  {
    env = { SOTY_MACOS_TRUST_POLICY: 'adhoc-pre-048' } as Record<string, string>,
    allowRemote = true,
    usedBinding = binding as { bindingId: string; kind: string; previewBranch?: string },
    existing = null as string | null,
    /** A keychain that holds the identity and a notary that answers, for a Developer ID release. */
    signing = false,
    /**
     * How much the internal disk has free, for a release that works on its Mac apps there --
     * or how to count it, from what lies on it. Null is a release told to stay in its own
     * folder, as every release did before.
     */
    internalFreeBytes = null as number | ((internal: string) => number) | null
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
    await writeFile(join(bin, 'zsh'), ZSH(log));
    for (const name of ['git', 'npm'])
      await writeFile(
        join(bin, name),
        `#!/bin/sh\necho "${name} $*" >> ${log}\nif [ "$1" = rev-parse ]; then echo ${sourceSha}; fi\nexit 0\n`
      );
    // Unpacking an archive leaves the app it holds.
    await writeFile(
      join(bin, 'ditto'),
      `#!/bin/sh\necho "ditto $*" >> ${log}\nif [ "$1" = -x ]; then mkdir -p "$4/Soty.app"; fi\nexit 0\n`
    );
    if (signing) {
      execFileSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-keyout',
          join(root, 'fixture-key.pem'),
          '-out',
          join(root, 'fixture-certificate.pem'),
          '-days',
          '30',
          '-subj',
          `/C=UA/O=Fixture/OU=${TEAM}/CN=${IDENTITY}`
        ],
        { stdio: 'pipe', timeout: 30000 }
      );
      await writeFile(
        join(bin, 'security'),
        `#!/bin/sh\necho "security $1" >> ${log}\n` +
          `case "$1" in\n` +
          `  find-identity) printf '  1) 0123456789ABCDEF "%s"\\n     1 valid identities found\\n' '${IDENTITY}' ;;\n` +
          `  find-certificate) cat ${JSON.stringify(join(root, 'fixture-certificate.pem'))} ;;\n` +
          `esac\n`
      );
      await writeFile(join(bin, 'xcrun'), `#!/bin/sh\necho "xcrun $1 $2" >> ${log}\nexit 0\n`);
      for (const name of ['security', 'xcrun']) await chmod(join(bin, name), 0o755);
    }
    for (const name of ['gh', 'git', 'npm', 'ditto', 'zsh']) await chmod(join(bin, name), 0o755);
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
    // The updater's descriptor, written beside the archive as the real signer
    // does -- and, as the real one does, only once it has read the chain's
    // summary: from `--signing=` when that is given, from beside the app if not.
    await writeFile(
      join(root, 'scripts/sign-native-update.mjs'),
      `import { readFileSync } from 'node:fs';\nimport { dirname, join } from 'node:path';\n` +
        logged('sign-native-update.mjs') +
        `const named = process.argv.slice(2).find(value => value.startsWith('--signing='));\n` +
        `const [archive, app] = process.argv.slice(2).filter(value => !value.startsWith('--signing='));\n` +
        `readFileSync(named ? named.slice('--signing='.length) : join(dirname(app), 'signing.json'));\n` +
        `writeFileSync(archive + '.native-update.json', '{}');\n`
    );
  }
  const internal = join(root, 'internal-disk');
  if (internalFreeBytes !== null) await mkdir(internal, { recursive: true });
  const journal = await createJournal(join(root, 'journal'), runId);
  const adapter = await createStepAdapter({
    runId,
    version,
    sourceSha,
    cwd: root,
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      ...(signing
        ? {
            SOTY_SIGNING_IDENTITY: IDENTITY,
            MACOS_EXPECTED_TEAM_ID: TEAM,
            SOTY_NOTARY_KEYCHAIN_PROFILE: 'soty-notary'
          }
        : {}),
      // What the machine running the tests has free is not theirs to depend on.
      SOTY_RELEASE_MAC_SCRATCH: internalFreeBytes === null ? 'off' : internal,
      ...env
    },
    binding: usedBinding,
    journal,
    allowRemote,
    remotePollMs: 20,
    ...(internalFreeBytes === null
      ? {}
      : {
          macScratchProbe: {
            freeBytes: async () =>
              typeof internalFreeBytes === 'function'
                ? internalFreeBytes(internal)
                : internalFreeBytes,
            sameDisk: async () => false,
            alive: () => false
          }
        })
  });
  return {
    root,
    internal,
    bin,
    adapter,
    calls: async () => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean),
    /** Whether each app on the internal disk was still there while Apple had its image. */
    appsDuringNotary: async () =>
      (await readFile(join(log, '..', 'app-during-notary.log'), 'utf8').catch(() => ''))
        .split('\n')
        .filter(Boolean),
    /** Where the imaging script was told each image may be made, in the order it was asked. */
    imagesMadeIn: async () =>
      (await readFile(join(log, '..', 'image-made-in.log'), 'utf8').catch(() => ''))
        .split('\n')
        .filter(Boolean),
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
/** What was done on this machine to a built app: signing it, and making its image. */
const finishing = (calls: string[]) =>
  calls
    .filter(call => call.startsWith('zsh '))
    .map(call => {
      const arch = call.includes('--arch=x64') ? 'x64' : 'arm64';
      return `${call.includes('finish-mac-package.sh') ? 'sign' : 'image'} ${arch}`;
    });
const rootOf = (root: string, arch: Arch) => macosPaths(root, 'production', arch).root;
const startedParts = (events: { type: string; payload: { substepId?: string } }[]) =>
  events.filter(event => event.type === 'substep_started').map(event => event.payload.substepId);

/**
 * A hosted run that built both targets and sealed its proof. The runner asks
 * for the app alone, signed ad-hoc, whatever the release ships under.
 */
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

describe('the Mac apps are built on GitHub, and signed and imaged by the release machine', () => {
  itRequiring(
    posixReleaseHost,
    'starts the hosted build with the release, and the step makes its packages of what was built',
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
      // The app alone, and no secret: that is all a hosted build is ever asked for.
      expect(dispatches(made)[0]).toContain(`trust=${MACOS_CLOUD_BUILD_TRUST}`);
      expect(dispatches(made)[0]).toContain('native_updates=disabled');
      // The Mac workflow never publishes, and is not offered the choice.
      expect(dispatches(made)[0]).not.toContain('publish=');
      // Nothing was built on this machine.
      expect(made.some(call => call.startsWith('npm '))).toBe(false);
      // The step did not start a watcher of its own for a run already answered.
      expect(made.some(call => call.startsWith('node watch-github-run.mjs'))).toBe(false);

      for (const arch of ['arm64', 'x64'] as const) {
        const directory = rootOf(root, arch);
        const staging = join(directory, `hosted-201-${arch}`);
        // What was built is handed to the finisher with the build's own account of it.
        expect(made).toContain(
          `zsh scripts/finish-mac-package.sh ${join(staging, archiveOf(images[arch]))} ${join(staging, 'signing.json')} --arch=${arch}`
        );
        expect(made).toContain(`zsh scripts/package-dmg.sh --arch=${arch}`);
        // Both files are where `publish` looks, whole. Under the ad-hoc policy the
        // archive is the built one, byte for byte.
        expect(await readFile(join(directory, archiveOf(images[arch])), 'utf8')).toBe(
          `archive ${arch}`
        );
        expect(await readFile(join(directory, images[arch]), 'utf8')).toBe(`image ${arch}`);
        for (const name of [
          'signing.json',
          `${images[arch]}.sha256`,
          `${archiveOf(images[arch])}.sha256`
        ])
          expect(`${name}:${existsSync(join(directory, name))}`).toBe(`${name}:true`);
        // Nothing half-collected is left beside them.
        expect(existsSync(staging)).toBe(false);
        // The gate `publish` applies was asked here, of the image made here.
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
        archives: { 'macos-arm64': sha256('archive arm64'), 'macos-x64': sha256('archive x64') }
      });
      expect(
        journal.filter(event => event.type === 'macos_collected').map(event => event.payload)
      ).toMatchObject([
        { target: 'macos-arm64', workflowRunId: '201', sha256: sha256('archive arm64') },
        { target: 'macos-x64', workflowRunId: '201', sha256: sha256('archive x64') }
      ]);
      // What ships, tied to what was built.
      expect(
        journal.filter(event => event.type === 'macos_packaged').map(event => event.payload)
      ).toMatchObject(
        (['arm64', 'x64'] as const).map(arch => ({
          target: `macos-${arch}`,
          trust: 'adhoc',
          workflowRunId: '201',
          builtSha256: sha256(`archive ${arch}`),
          archiveSha256: sha256(`archive ${arch}`),
          image: images[arch],
          imageSha256: sha256(`image ${arch}`)
        }))
      );
      // With nothing to wait for at Apple, one target follows the other.
      expect(startedParts(journal)).toEqual([
        'macos-ci',
        'download-arm64',
        'sign-arm64',
        'package-dmg-arm64',
        'verify-arm64',
        'download-x64',
        'sign-x64',
        'package-dmg-x64',
        'verify-x64'
      ]);
      // This Mac's own work is said to be this Mac's, and moderate.
      expect(
        journal.find(
          event => event.type === 'substep_started' && event.payload.substepId === 'sign-arm64'
        )?.payload
      ).toMatchObject({ where: 'mac', load: 'medium' });
      // The trust is this machine's to prove in either mode; the owner's ad-hoc policy has none.
      expect(journal.find(event => event.type === 'macos_trust_preflight')?.payload).toEqual({
        policy: 'adhoc-pre-048',
        checked: false
      });
    },
    30_000
  );

  itRequiring(
    signingFixtureHost,
    'signs what was built with the Developer ID that never left this machine',
    async () => {
      const { root, adapter, calls, events } = await fixture(built('201'), {
        env: { SOTY_NATIVE_UPDATES: 'disabled' },
        signing: true
      });
      expect(await adapter.execute('macos_package')).toMatchObject({ ok: true });

      const made = await calls();
      // The hosted build is still asked for the app alone: it holds no identity.
      expect(dispatches(made)[0]).toContain(`trust=${MACOS_CLOUD_BUILD_TRUST}`);
      expect(dispatches(made)[0]).not.toContain('developer-id');
      // The identity and the notary were asked for here, before anything was signed.
      expect(made.indexOf('security find-identity')).toBeGreaterThan(-1);
      expect(made.indexOf('xcrun notarytool history')).toBeGreaterThan(-1);
      expect(made.indexOf('xcrun notarytool history')).toBeLessThan(
        made.findIndex(call => call.startsWith('zsh '))
      );
      for (const arch of ['arm64', 'x64'] as const) {
        const directory = rootOf(root, arch);
        // Both scripts were given the identity, and what ships is what they signed.
        expect(
          made.filter(call => call.startsWith('zsh ') && call.includes(`--arch=${arch}`))
        ).toEqual([
          expect.stringMatching(
            /^zsh scripts\/finish-mac-package\.sh .* \[Developer ID Application: /u
          ),
          `zsh scripts/package-dmg.sh --arch=${arch} [${IDENTITY}]`
        ]);
        expect(await readFile(join(directory, archiveOf(images[arch])), 'utf8')).toBe(
          `signed archive ${arch}`
        );
      }
      const journal = await events();
      expect(journal.find(event => event.type === 'macos_trust_preflight')?.payload).toMatchObject({
        policy: 'developer-id',
        checked: true,
        identity: IDENTITY,
        teamId: TEAM,
        notaryProfile: 'soty-notary'
      });
      expect(
        journal.filter(event => event.type === 'macos_packaged').map(event => event.payload)
      ).toMatchObject(
        (['arm64', 'x64'] as const).map(arch => ({
          target: `macos-${arch}`,
          trust: 'developer-id',
          // The bytes GitHub built, and the bytes that ship: no longer the same, and both named.
          builtSha256: sha256(`archive ${arch}`),
          archiveSha256: sha256(`signed archive ${arch}`)
        }))
      );
      // Intel is begun inside ARM's wait for the notary, not after ARM's image.
      const parts = startedParts(journal);
      expect(parts.indexOf('download-x64')).toBe(parts.indexOf('notarize-app-arm64') + 1);
      // The waits are Apple's, and said to be.
      expect(
        journal.find(
          event =>
            event.type === 'substep_started' && event.payload.substepId === 'notarize-app-arm64'
        )?.payload
      ).toMatchObject({ where: 'cloud', load: 'low' });
      // Whatever overlapped, each part that opened also closed.
      const closed = journal
        .filter(event => event.type === 'substep_completed')
        .map(event => event.payload.substepId);
      expect([...closed].sort()).toEqual([...parts].sort());
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'refuses bytes that are not the ones the run recorded, and signs nothing',
    async () => {
      for (const file of [archiveOf(images.arm64), 'signing.json']) {
        const state = built('201');
        state.packages['201'][macosCloudPackageArtifact('arm64')][file] = 'somebody else';
        const { root, adapter, calls } = await fixture(state);
        const result = await adapter.execute('macos_package');
        expect(result).toMatchObject({ ok: false, error: { code: 'GATE_FAILED' } });
        expect(result.error.subject).toContain('MACOS_CLOUD_BYTES_MISMATCH');
        expect(result.error.subject).toContain(file);
        expect(finishing(await calls())).toEqual([]);
        expect(existsSync(join(rootOf(root, 'arm64'), images.arm64))).toBe(false);
        expect(existsSync(join(rootOf(root, 'arm64'), archiveOf(images.arm64)))).toBe(false);
        expect(attentionFor({ stepId: 'macos_package', error: result.error }).code).toBe(
          'MACOS_CI_FAILED'
        );
      }
    },
    60_000
  );

  itRequiring(
    posixReleaseHost,
    'refuses a package that arrived without its signing summary',
    async () => {
      const state = built('201');
      delete state.packages['201'][macosCloudPackageArtifact('arm64')]['signing.json'];
      const { root, adapter, calls } = await fixture(state);
      const result = await adapter.execute('macos_package');
      expect(result.error.subject).toContain('MACOS_CLOUD_PACKAGE_INCOMPLETE');
      expect(finishing(await calls())).toEqual([]);
      expect(existsSync(join(rootOf(root, 'arm64'), archiveOf(images.arm64)))).toBe(false);
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'does not take a proof of another commit or run, nor one that names what was not asked for',
    async () => {
      const withImage = proof('201');
      withImage.targets['macos-arm64'] = {
        ...withImage.targets['macos-arm64'],
        image: sealed(images.arm64, 'an image nobody asked this build for')
      };
      for (const wrong of [
        // A build that signed there is not the build that was asked for.
        proof('201', { trust: 'developer-id' }),
        proof('201', { sha: 'b'.repeat(40) }),
        proof('999'),
        { ...proof('201'), validation: 'failed' },
        withImage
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
    'starts the build once more when GitHub never found a machine for one of its jobs',
    async () => {
      // Hosted run 47926674248: Intel green in seven minutes, ARM cancelled by
      // GitHub after a quarter of an hour in the queue, the seal never reached.
      const unstarted: View[] = [
        {
          status: 'completed',
          conclusion: 'failure',
          jobs: [
            {
              name: 'package (x64)',
              conclusion: 'success',
              steps: [{ name: 'Package, sign and notarize the app', conclusion: 'success' }]
            },
            { name: 'package (arm64)', conclusion: 'cancelled', steps: [] },
            { name: 'seal', conclusion: 'skipped', steps: [] }
          ]
        }
      ];
      // Nothing of the release ran in that job, so nothing is known against it.
      expect(neverGivenARunner(unstarted[0] as Parameters<typeof neverGivenARunner>[0])).toBe(true);
      // A job swept away because another really failed is not the same thing.
      expect(
        neverGivenARunner({
          jobs: [
            { conclusion: 'failure', steps: [{ name: 'Build and check', conclusion: 'failure' }] },
            { conclusion: 'cancelled', steps: [] }
          ]
        })
      ).toBe(false);
      // Nor is one that was cancelled halfway, nor a run with nothing wrong in it.
      expect(
        neverGivenARunner({ jobs: [{ conclusion: 'cancelled', steps: [{ name: 'Set up job' }] }] })
      ).toBe(false);
      expect(neverGivenARunner({ jobs: [{ conclusion: 'success', steps: [] }] })).toBe(false);

      const second = await fixture({ ...built('202'), script: [unstarted, green] });
      expect(await second.adapter.early('macos_package', {}, { signal: null })).toMatchObject({
        ok: true,
        workflowRunId: '202'
      });
      expect(await second.adapter.execute('macos_package')).toMatchObject({ ok: true });
      expect(dispatches(await second.calls())).toHaveLength(2);
      const retry = (await second.events()).find(event => event.type === 'remote_retry')?.payload;
      expect(retry).toMatchObject({ stepId: 'macos_package', workflowRunId: '201' });
      expect(String(retry?.reason)).toContain('package (arm64)');
      expect(String(retry?.reason)).toContain('before any runner took it');

      // Once. A second run left unstarted is said to the owner, in those words.
      const twice = await fixture({ script: [unstarted, unstarted] });
      const stopped = (await twice.adapter.early('macos_package', {}, { signal: null })) as {
        ok: boolean;
        error: { code: string; subject: string };
      };
      expect(stopped).toMatchObject({ ok: false, error: { code: 'GATE_FAILED' } });
      expect(stopped.error.subject).toContain('macOS workflow run 202 ended failure');
      expect(stopped.error.subject).toContain('before any runner took it');
      expect(dispatches(await twice.calls())).toHaveLength(2);
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'a resumed run adopts the build it started, and downloads and signs nothing twice',
    async () => {
      const first = await fixture(built('201'));
      expect(await first.adapter.execute('macos_package')).toMatchObject({ ok: true });
      const before = await first.calls();
      expect(downloads(before)).toHaveLength(2);
      expect(finishing(before)).toEqual(['sign arm64', 'image arm64', 'sign x64', 'image x64']);

      // Another worker of the same run: nothing in memory, everything on disk.
      const second = await fixture({}, { existing: first.root });
      expect(await second.adapter.execute('macos_package')).toMatchObject({ ok: true });
      const after = (await second.calls()).slice(before.length);
      expect(dispatches(after)).toEqual([]);
      expect(downloads(after)).toEqual([]);
      expect(finishing(after)).toEqual([]);
      const journal = await second.events();
      expect(journal.filter(event => event.type === 'macos_collected')).toHaveLength(2);
      expect(journal.filter(event => event.type === 'macos_packaged')).toHaveLength(2);
      // The gate is still asked: a file can change between two workers.
      expect(
        after.filter(call => call.startsWith('node verify-macos-release-trust.mjs'))
      ).toHaveLength(2);
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'makes only what an interrupted attempt did not finish',
    async () => {
      // The image of the first target fails: its archive is finished work.
      const first = await fixture(built('201'));
      await writeFile(join(first.root, 'fail-dmg-arm64'), '');
      const stopped = await first.adapter.execute('macos_package');
      expect(stopped).toMatchObject({ ok: false, error: { code: 'GATE_FAILED' } });
      expect(stopped.error.subject).toContain('DMG_HDIUTIL_FAILED');
      const before = await first.calls();
      // The second target is not begun behind a first that failed.
      expect(finishing(before)).toEqual(['sign arm64', 'image arm64']);
      const arm = rootOf(first.root, 'arm64');
      // An image an attempt left without its digest, and no app to make another from.
      await writeFile(join(arm, images.arm64), 'half an image');
      await rm(join(arm, 'Soty.app'), { recursive: true });
      await rm(join(first.root, 'fail-dmg-arm64'));

      const second = await fixture({}, { existing: first.root });
      expect(await second.adapter.execute('macos_package')).toMatchObject({ ok: true });
      const after = (await second.calls()).slice(before.length);
      // ARM is neither downloaded nor signed again; Intel is done from the start.
      expect(downloads(after)).toHaveLength(1);
      expect(downloads(after)[0]).toContain(macosCloudPackageArtifact('x64'));
      expect(finishing(after)).toEqual(['image arm64', 'sign x64', 'image x64']);
      // The app the image is made from is the one inside the archive that ships.
      expect(after).toContain(`ditto -x -k ${join(arm, archiveOf(images.arm64))} ${arm}`);
      expect(await readFile(join(arm, images.arm64), 'utf8')).toBe('image arm64');
      expect(
        (await second.events())
          .filter(event => event.type === 'artifact_discarded')
          .map(event => event.payload)
      ).toMatchObject([
        { stepId: 'macos_package', reason: 'unfinished disk image from an interrupted attempt' }
      ]);
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'signs again from what was built when the signing itself stopped, without another download',
    async () => {
      const first = await fixture(built('201'));
      await writeFile(join(first.root, 'fail-sign-arm64'), '');
      const stopped = await first.adapter.execute('macos_package');
      expect(stopped.error.subject).toContain('SIGN_FAILED');
      const before = await first.calls();
      expect(downloads(before)).toHaveLength(1);
      const arm = rootOf(first.root, 'arm64');
      // What was built is kept beside its place until the target is whole.
      expect(existsSync(join(arm, 'hosted-201-arm64', archiveOf(images.arm64)))).toBe(true);
      // An archive the attempt left without its digest.
      await writeFile(join(arm, archiveOf(images.arm64)), 'half an archive');
      await rm(join(first.root, 'fail-sign-arm64'));

      const second = await fixture({}, { existing: first.root });
      expect(await second.adapter.execute('macos_package')).toMatchObject({ ok: true });
      const after = (await second.calls()).slice(before.length);
      expect(downloads(after)).toHaveLength(1);
      expect(downloads(after)[0]).toContain(macosCloudPackageArtifact('x64'));
      expect(finishing(after)).toEqual(['sign arm64', 'image arm64', 'sign x64', 'image x64']);
      expect(await readFile(join(arm, archiveOf(images.arm64)), 'utf8')).toBe('archive arm64');
      expect(
        (await second.events())
          .filter(event => event.type === 'artifact_discarded')
          .map(event => event.payload.reason)
      ).toEqual(['unfinished archive from an interrupted attempt']);
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'works on the apps on the internal disk while it has room, and leaves nothing there',
    async () => {
      const { adapter, root, internal, events, imagesMadeIn } = await fixture(built('201'), {
        internalFreeBytes: 8 * 1024 ** 3
      });
      expect(await adapter.execute('macos_package')).toMatchObject({ ok: true });

      const said = (await events())
        .filter(event => event.type === 'macos_scratch')
        .map(event => event.payload);
      const places = said.filter(place => place.part !== 'image');
      expect(places).toMatchObject([
        { stepId: 'macos_package', target: 'macos-arm64', where: 'internal' },
        { stepId: 'macos_package', target: 'macos-x64', where: 'internal' }
      ]);
      // Each target was given a directory of its own, under one place for the run.
      const [arm, intel] = places.map(place => String(place.dir));
      expect(arm.startsWith(join(internal, 'soty-mac-'))).toBe(true);
      expect(arm.endsWith('/arm64')).toBe(true);
      expect(intel).toBe(join(arm, '..', 'x64'));
      // Each image was made beside its app, and the imaging script was told so.
      expect(said.filter(place => place.part === 'image')).toMatchObject([
        { target: 'macos-arm64', where: 'internal', dir: arm },
        { target: 'macos-x64', where: 'internal', dir: intel }
      ]);
      expect(await imagesMadeIn()).toEqual([`arm64 ${arm}`, `x64 ${intel}`]);
      for (const arch of ['arm64', 'x64'] as const) {
        const directory = rootOf(root, arch);
        // What ships lies in the release folder, whole and beside its digest ...
        for (const name of [archiveOf(images[arch]), images[arch]])
          for (const file of [name, `${name}.sha256`])
            expect(`${file}:${existsSync(join(directory, file))}`).toBe(`${file}:true`);
        // ... and the app it was made from never lay there.
        expect(existsSync(join(directory, 'Soty.app'))).toBe(false);
      }
      // The step has ended, and the internal disk has its room back.
      expect(await readdir(internal)).toEqual([]);
    },
    30_000
  );

  itRequiring(
    signingFixtureHost,
    "gives the app's room back while Apple has its image, to the target that waits for it",
    async () => {
      /** The apps that lie on the internal disk now, each taking what an app takes. */
      const appsOn = (internal: string) =>
        readdirSync(internal)
          .filter(name => name.startsWith('soty-mac-'))
          .flatMap(place =>
            ['arm64', 'x64'].filter(arch => existsSync(join(internal, place, arch, 'Soty.app')))
          ).length;
      // Room for one target and its image, and for the second only once the first app is gone.
      const room = MAC_SCRATCH_START_BYTES + MAC_SCRATCH_SPARE_BYTES + MAC_SCRATCH_TARGET_BYTES - 1;
      const { adapter, root, internal, events, calls, appsDuringNotary } = await fixture(
        built('201'),
        {
          env: { SOTY_NATIVE_UPDATES: 'disabled' },
          signing: true,
          internalFreeBytes: disk => room - appsOn(disk) * MAC_SCRATCH_TARGET_BYTES
        }
      );
      expect(await adapter.execute('macos_package')).toMatchObject({ ok: true });

      const journal = await events();
      const told = journal
        .filter(event => event.type.startsWith('macos_scratch'))
        .map(event => [
          event.type,
          event.payload.target,
          event.payload.part ?? event.payload.where ?? event.payload.released
        ]);
      const of = (target: string) => told.filter(entry => entry[1] === target);
      expect(of('macos-arm64')).toEqual([
        ['macos_scratch', 'macos-arm64', 'internal'],
        ['macos_scratch', 'macos-arm64', 'image'],
        ['macos_scratch_app', 'macos-arm64', true]
      ]);
      // Intel waited, and was then worked on here as well.
      expect(of('macos-x64')).toEqual([
        ['macos_scratch_waiting', 'macos-x64', undefined],
        ['macos_scratch', 'macos-x64', 'internal'],
        ['macos_scratch', 'macos-x64', 'image'],
        ['macos_scratch_app', 'macos-x64', true]
      ]);
      // It waited for ARM's app, not for ARM to be done.
      const at = (entry: unknown[]) =>
        told.findIndex(seen => JSON.stringify(seen) === JSON.stringify(entry));
      expect(at(['macos_scratch', 'macos-x64', 'internal'])).toBeGreaterThan(
        at(['macos_scratch_app', 'macos-arm64', true])
      );
      expect(at(['macos_scratch_app', 'macos-arm64', true])).toBeGreaterThan(
        at(['macos_scratch_waiting', 'macos-x64', undefined])
      );
      const parts = startedParts(journal);
      expect(parts.indexOf('sign-x64')).toBeGreaterThan(parts.indexOf('notarize-dmg-arm64'));
      // The app was gone while Apple had each image -- and the image was sealed, brought,
      // and passed the gate all the same: nothing after that point reads the app.
      expect((await appsDuringNotary()).sort()).toEqual(['arm64 gone', 'x64 gone']);
      const made = await calls();
      for (const arch of ['arm64', 'x64'] as const) {
        const directory = rootOf(root, arch);
        expect(made).toContain(
          `node verify-macos-release-trust.mjs ${join(directory, images[arch])} --arch=${arch}`
        );
        for (const file of [images[arch], archiveOf(images[arch]), 'signing.json'])
          expect(`${file}:${existsSync(join(directory, file))}`).toBe(`${file}:true`);
      }
      expect(
        journal.filter(event => event.type === 'macos_packaged').map(event => event.payload.target)
      ).toEqual(['macos-arm64', 'macos-x64']);
      expect(await readdir(internal)).toEqual([]);
    },
    30_000
  );

  itRequiring(
    signingFixtureHost,
    'makes the image again from the archive it sealed when Apple failed with it, the app being gone',
    async () => {
      const room = {
        env: { SOTY_NATIVE_UPDATES: 'disabled' },
        signing: true,
        internalFreeBytes: 8 * 1024 ** 3
      };
      const first = await fixture(built('201'), room);
      await writeFile(join(first.root, 'fail-notary-arm64'), '');
      const stopped = await first.adapter.execute('macos_package');
      expect(stopped.error.subject).toContain('NOTARIZE_FAILED');
      // Apple had the image when it failed, and the app had been given back by then.
      expect(await first.appsDuringNotary()).toContain('arm64 gone');
      expect(await readdir(first.internal)).toEqual([]);
      const before = await first.calls();
      await rm(join(first.root, 'fail-notary-arm64'));

      // The step again, as the runner runs it after a failure it reads as transient.
      const second = await fixture({}, { existing: first.root, ...room });
      expect(await second.adapter.execute('macos_package')).toMatchObject({ ok: true });
      const after = (await second.calls()).slice(before.length);
      // ARM is not signed again: the app its image is made from comes out of the
      // archive sealed in the release folder, not from the place that was given back.
      expect(finishing(after).filter(work => work.endsWith('arm64'))).toEqual(['image arm64']);
      const arm = rootOf(first.root, 'arm64');
      const unpacked = after.filter(call => call.startsWith('ditto -x -k '));
      expect(unpacked).toHaveLength(1);
      expect(
        unpacked[0].startsWith(
          `ditto -x -k ${join(arm, archiveOf(images.arm64))} ${join(second.internal, 'soty-mac-')}`
        )
      ).toBe(true);
      expect(existsSync(join(arm, images.arm64))).toBe(true);
      expect(await readdir(second.internal)).toEqual([]);
    },
    30_000
  );

  itRequiring(
    signingFixtureHost,
    'keeps the app on the internal disk when the archive that ships is not whole',
    async () => {
      const { adapter, root, internal, events, appsDuringNotary } = await fixture(built('201'), {
        env: { SOTY_NATIVE_UPDATES: 'disabled' },
        signing: true,
        internalFreeBytes: 8 * 1024 ** 3
      });
      await writeFile(join(root, 'break-archive-arm64'), '');
      await adapter.execute('macos_package');
      // The one copy of the app left would have been a spoiled one: the app stays.
      expect((await appsDuringNotary()).sort()).toEqual(['arm64 kept', 'x64 gone']);
      expect(
        (await events())
          .filter(event => event.type === 'macos_scratch_app')
          .map(event => event.payload)
          .sort((one, other) => String(one.target).localeCompare(String(other.target)))
      ).toMatchObject([
        {
          target: 'macos-arm64',
          released: false,
          reason: expect.stringContaining('is not whole beside its digest')
        },
        { target: 'macos-x64', released: true }
      ]);
      // It is given back with the rest when the step ends.
      expect(await readdir(internal)).toEqual([]);
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'finishes the apps in the release folder when the internal disk is short, and says why',
    async () => {
      const { adapter, root, internal, events, imagesMadeIn } = await fixture(built('201'), {
        internalFreeBytes: 2 * 1024 ** 3
      });
      expect(await adapter.execute('macos_package')).toMatchObject({ ok: true });
      expect(
        (await events()).filter(event => event.type === 'macos_scratch').map(event => event.payload)
      ).toMatchObject([
        {
          target: 'macos-arm64',
          where: 'release',
          freeBytes: 2 * 1024 ** 3,
          reason: expect.stringContaining('2.0 GB free')
        },
        { target: 'macos-x64', where: 'release' }
      ]);
      // An app in the release folder has its image made there too.
      expect(await imagesMadeIn()).toEqual(['arm64 release', 'x64 release']);
      for (const arch of ['arm64', 'x64'] as const)
        expect(existsSync(join(rootOf(root, arch), 'Soty.app'))).toBe(true);
      expect(await readdir(internal)).toEqual([]);
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'unpacks the archive it sealed when the place the app was signed in is gone',
    async () => {
      const room = { internalFreeBytes: 8 * 1024 ** 3 };
      const first = await fixture(built('201'), room);
      await writeFile(join(first.root, 'fail-dmg-arm64'), '');
      const stopped = await first.adapter.execute('macos_package');
      expect(stopped.error.subject).toContain('DMG_HDIUTIL_FAILED');
      // The step failed, and still left nothing on the internal disk.
      expect(await readdir(first.internal)).toEqual([]);
      const before = await first.calls();
      await rm(join(first.root, 'fail-dmg-arm64'));

      const second = await fixture({}, { existing: first.root, ...room });
      expect(await second.adapter.execute('macos_package')).toMatchObject({ ok: true });
      const after = (await second.calls()).slice(before.length);
      // ARM is not signed again: its archive is sealed, and the app comes out of it.
      expect(finishing(after)).toEqual(['image arm64', 'sign x64', 'image x64']);
      const arm = rootOf(first.root, 'arm64');
      const unpacked = after.filter(call => call.startsWith('ditto -x -k '));
      expect(unpacked).toHaveLength(1);
      expect(
        unpacked[0].startsWith(
          `ditto -x -k ${join(arm, archiveOf(images.arm64))} ${join(second.internal, 'soty-mac-')}`
        )
      ).toBe(true);
      expect(unpacked[0].endsWith('/arm64')).toBe(true);
      expect(existsSync(join(arm, 'Soty.app'))).toBe(false);
      expect(await readdir(second.internal)).toEqual([]);
    },
    30_000
  );

  // The app is signed and imaged where there is room for it: on the internal
  // disk when it has some, in the release folder when not. The chain's summary
  // is written to the release folder either way, and the descriptor is signed
  // from it. Release 1.8.2 signed its apps on the internal disk and looked for
  // the summary beside them, so both targets stopped at ENOENT.
  for (const internalFreeBytes of [null, 8 * 1024 ** 3]) {
    itRequiring(
      signingFixtureHost,
      `signs the update descriptor here, where the seed is, over the archive that ships (the app ${internalFreeBytes === null ? 'in the release folder' : 'on the internal disk'})`,
      async () => {
        const state = built('201', 'adhoc', 'deferred');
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

        const { root, internal, adapter, calls, events } = await fixture(state, {
          env: {
            SOTY_NATIVE_UPDATES: 'qualification-deferred-until-promote',
            SOTY_UPDATER_KEY_PATH: seedFile
          },
          usedBinding: { ...binding, previewBranch: 'next' },
          signing: true,
          internalFreeBytes
        });
        await mkdir(join(root, 'config'), { recursive: true });
        await writeFile(
          join(root, 'config/native-updates.json'),
          JSON.stringify({ stable: { publicKey } })
        );
        expect(await adapter.execute('macos_package')).toMatchObject({ ok: true });

        const seen = await calls();
        // The hosted build compiles the updater in as this release asked, and signs nothing.
        expect(dispatches(seen)[0]).toContain(`trust=${MACOS_CLOUD_BUILD_TRUST}`);
        expect(dispatches(seen)[0]).toContain('native_updates=deferred');
        for (const arch of ['arm64', 'x64'] as const) {
          const directory = rootOf(root, arch);
          const archive = join(directory, archiveOf(images[arch]));
          const summary = `--signing=${join(directory, 'signing.json')}`;
          const described = seen.find(call =>
            call.startsWith(`node sign-native-update.mjs ${archive} `)
          );
          // The app it was signed in, and the summary named where it was written.
          if (internalFreeBytes === null)
            expect(described).toBe(
              `node sign-native-update.mjs ${archive} ${macosPaths(root, 'production', arch).app} macos-${arch} stable ${summary}`
            );
          else {
            expect(
              described?.startsWith(
                `node sign-native-update.mjs ${archive} ${join(internal, 'soty-mac-')}`
              )
            ).toBe(true);
            expect(described?.endsWith(`/${arch}/Soty.app macos-${arch} stable ${summary}`)).toBe(
              true
            );
          }
          if (described === undefined) throw new Error(`no descriptor was signed for ${arch}`);
          // Over the archive that was signed here, and so after it was.
          expect(seen.indexOf(described)).toBeGreaterThan(
            seen.findIndex(
              call => call.includes('finish-mac-package.sh') && call.includes(`--arch=${arch}`)
            )
          );
          expect(existsSync(`${archive}.native-update.json`)).toBe(true);
        }
        expect(startedParts(await events())).toContain('native-update-arm64');
        if (internalFreeBytes !== null) expect(await readdir(internal)).toEqual([]);
      },
      30_000
    );
  }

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
    'stops before the build is even collected when this machine cannot sign',
    async () => {
      // A Developer ID release with no identity configured here.
      const { adapter, calls } = await fixture(built('201'), {
        env: { SOTY_NATIVE_UPDATES: 'disabled' }
      });
      const result = await adapter.execute('macos_package');
      expect(result).toMatchObject({ ok: false, error: { code: 'GATE_FAILED' } });
      expect(result.error.subject).toContain('MACOS_TRUST_INPUTS_MISSING');
      expect(result.error.subject).toContain('SOTY_SIGNING_IDENTITY');
      const made = await calls();
      expect(downloads(made)).toEqual([]);
      expect(finishing(made)).toEqual([]);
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
      // The compiling is GitHub's; signing and imaging two apps is moderate work here.
      expect(hosted.adapter.placement('macos_package')).toEqual({ where: 'mac', load: 'medium' });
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

describe('Soty Beta.app comes from the hosted build, and is still checked and sealed here', () => {
  const betaEnv = [
    'VITE_SUPABASE_URL=http://127.0.0.1:54321',
    `VITE_SUPABASE_PUBLISHABLE_KEY=${[
      Buffer.from('{"alg":"HS256"}').toString('base64url'),
      Buffer.from('{"role":"anon"}').toString('base64url'),
      'c2lnbmF0dXJl'
    ].join('.')}`,
    `AGENT_ENTITLEMENT_PUBLIC_KEY=MCowBQYDK2VwAyEA${'A'.repeat(108)}`,
    'VITE_TEAM_DIRECT_ADD_MODE=enabled',
    `VITE_GOOGLE_PICKER_API_KEY=AIza${'b'.repeat(35)}`,
    'VITE_GOOGLE_PROJECT_NUMBER=123456789012',
    'RESEND_API_KEY=',
    ''
  ].join('\n');
  const betaArchive = (arch: Arch) => `Soty-Beta-9.9.9-beta.aaaaaaaa.20261209-macOS-${arch}.zip`;
  /** What the hosted `beta` job of run `id` uploads, bound to `config`. */
  const hostedBeta = (config: string, sha = sourceSha) =>
    Object.fromEntries(
      (['arm64', 'x64'] as const).map(arch => {
        const content = `beta archive ${arch}`;
        return [
          macosCloudBetaArtifact(arch),
          {
            [betaArchive(arch)]: content,
            [`${betaArchive(arch)}.sha256`]: `${sha256(content)}  ${betaArchive(arch)}\n`,
            'signing.json': summaryOf('adhoc'),
            [MACOS_CLOUD_BETA_RECORD]: JSON.stringify({
              schemaVersion: 1,
              target: `macos-${arch}`,
              sourceSha: sha,
              publicConfigDigest: config,
              archive: { name: betaArchive(arch), sha256: sha256(content) },
              version: '9.9.9-beta.aaaaaaaa.20261209'
            })
          }
        ];
      })
    );
  /** The release machine's own scripts this path calls, logged; and a ditto that unpacks a beta. */
  async function betaMachine(root: string, bin: string, { openFails = false } = {}) {
    await writeFile(join(root, '.env.beta'), betaEnv);
    const log = join(root, 'calls.log');
    const logged = (script: string, tail = '') =>
      `import { appendFileSync } from 'node:fs';\n` +
      `appendFileSync(${JSON.stringify(log)}, 'node ${script} ' + process.argv.slice(2).join(' ') + '\\n');\n` +
      tail;
    await writeFile(
      join(root, 'scripts/release-beta-env.mjs'),
      logged(
        'release-beta-env.mjs',
        openFails
          ? `process.stderr.write('BETA_SETTING_INVALID VITE_SUPABASE_URL\\n'); process.exit(1);\n`
          : ''
      )
    );
    await writeFile(
      join(root, 'scripts/verify-macos-payload.mjs'),
      logged('verify-macos-payload.mjs')
    );
    await writeFile(
      join(root, 'scripts/beta-package-provenance.mjs'),
      logged('beta-package-provenance.mjs')
    );
    await writeFile(
      join(bin, 'ditto'),
      `#!/bin/sh\necho "ditto $*" >> ${log}\n` +
        `case "$3" in *-macOS-x64.zip) arch=x64 ;; *) arch=arm64 ;; esac\n` +
        `if [ "$1" = -x ]; then mkdir -p "$4/Soty Beta.app/Contents/Resources" && ` +
        `printf '{"sourceRevision":"${sourceSha}","channel":"beta","architecture":"%s"}' "$arch" > "$4/Soty Beta.app/Contents/Resources/release.json"; fi\nexit 0\n`
    );
    await chmod(join(bin, 'ditto'), 0o755);
    const { betaPublicConfigDigest } = await import('../scripts/lib/release/platform-evidence.mjs');
    return betaPublicConfigDigest(root);
  }
  const betaEnvironment = {
    SOTY_MACOS_TRUST_POLICY: 'adhoc-pre-048',
    SOTY_RELEASE_BETA_BUILD: 'github'
  };

  itRequiring(
    posixReleaseHost,
    'asks the release’s hosted run for the beta, and collects, checks and seals it here',
    async () => {
      const made = await fixture({}, { env: betaEnvironment });
      const config = await betaMachine(made.root, made.bin);
      await made.setState(state => {
        Object.assign(state, built('201'));
        state.packages['201'] = { ...state.packages['201'], ...hostedBeta(config) };
      });
      const early = made.adapter.early('macos_package', {}, {});
      const step = await made.adapter.execute('beta_package');
      expect(step).toEqual({ ok: true });
      expect(await early).toMatchObject({ ok: true, workflowRunId: '201' });

      const calls = await made.calls();
      // The settings are in their draft before the run that reads them is asked for.
      const opened = calls.indexOf('node release-beta-env.mjs open --run=run');
      expect(opened).toBeGreaterThan(-1);
      expect(opened).toBeLessThan(calls.findIndex(call => call.startsWith('gh workflow run')));
      expect(dispatches(calls)).toHaveLength(1);
      expect(dispatches(calls)[0]).toContain('beta=true');
      expect(dispatches(calls)[0]).toContain('beta_env=release-beta-env-run');
      // Nothing was built on this machine.
      expect(calls.some(call => call.includes('beta:package'))).toBe(false);
      for (const arch of ['arm64', 'x64'] as const) {
        const { root, app } = macosPaths(made.root, 'beta', arch);
        expect(calls).toContain(
          `gh run download 201 --name ${macosCloudBetaArtifact(arch)} --dir ${join(root, `hosted-beta-201-${arch}`)}`
        );
        // Laid out where a local build leaves it, and nothing half-collected beside it.
        for (const file of [betaArchive(arch), `${betaArchive(arch)}.sha256`, 'signing.json'])
          expect(`${file}:${existsSync(join(root, file))}`).toBe(`${file}:true`);
        expect(existsSync(join(app, 'Contents/Resources/release.json'))).toBe(true);
        expect(existsSync(join(root, `hosted-beta-201-${arch}`))).toBe(false);
        // Checked and sealed here, as a local build is.
        expect(calls).toContain(`node verify-macos-payload.mjs ${app} --arch=${arch}`);
        expect(calls).toContain(`node beta-package-provenance.mjs --record --arch=${arch}`);
      }
      // The draft is gone once nothing needs it.
      expect(calls).toContain('node release-beta-env.mjs delete --tag=release-beta-env-run');
      const journal = await made.events();
      expect(journal.find(event => event.type === 'beta_build')?.payload).toEqual({
        mode: 'github',
        draft: 'release-beta-env-run'
      });
      expect(
        journal.filter(event => event.type === 'beta_collected').map(event => event.payload)
      ).toEqual(
        (['arm64', 'x64'] as const).map(arch => ({
          target: `macos-${arch}`,
          workflowRunId: '201',
          sha256: sha256(`beta archive ${arch}`)
        }))
      );
      expect(journal.some(event => event.type === 'beta_build_fallback')).toBe(false);
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'builds the beta here, and says why, when the hosted one is not this Mac’s',
    async () => {
      const made = await fixture({}, { env: betaEnvironment });
      await betaMachine(made.root, made.bin);
      await made.setState(state => {
        Object.assign(state, built('201'));
        // Built with other beta settings than this Mac's .env.beta.
        state.packages['201'] = { ...state.packages['201'], ...hostedBeta('f'.repeat(64)) };
      });
      const early = made.adapter.early('macos_package', {}, {});
      expect(await made.adapter.execute('beta_package')).toEqual({ ok: true });
      await early;
      const calls = await made.calls();
      for (const arch of ['arm64', 'x64'] as const)
        expect(calls).toContain(`npm run beta:package -- --arch=${arch}`);
      // Nothing of the refused archive was laid out.
      const { root } = macosPaths(made.root, 'beta', 'arm64');
      expect(existsSync(join(root, betaArchive('arm64')))).toBe(false);
      const journal = await made.events();
      expect(journal.find(event => event.type === 'beta_build_fallback')?.payload).toMatchObject({
        stepId: 'beta_package',
        reason: expect.stringContaining('BETA_HOSTED_CONFIG_MISMATCH')
      });
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'does not ask for the beta when its settings could not be put in a draft, or by default',
    async () => {
      for (const [env, openFails] of [
        [betaEnvironment, true],
        [{ SOTY_MACOS_TRUST_POLICY: 'adhoc-pre-048' }, false]
      ] as const) {
        const made = await fixture({}, { env });
        await betaMachine(made.root, made.bin, { openFails });
        await made.setState(state => Object.assign(state, built('201')));
        const early = made.adapter.early('macos_package', {}, {});
        expect(await made.adapter.execute('beta_package')).toEqual({ ok: true });
        await early;
        const calls = await made.calls();
        expect(dispatches(calls)).toHaveLength(1);
        expect(dispatches(calls)[0]).not.toContain('beta');
        for (const arch of ['arm64', 'x64'] as const)
          expect(calls).toContain(`npm run beta:package -- --arch=${arch}`);
        expect(
          calls.some(call => call.startsWith('gh run download 201 --name macos-arm64-beta'))
        ).toBe(false);
        // Asked only by a release told to build the beta on GitHub.
        expect(calls.some(call => call.startsWith('node release-beta-env.mjs open'))).toBe(
          openFails
        );
      }
    },
    60_000
  );
});

describe('a release that builds its Macs on GitHub waits for that build before it may be left', () => {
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

  /** One walk of a run that builds its Macs on GitHub, with what it said and in which order. */
  const walk = async (
    adapter: {
      early?: (stepId: string) => Promise<unknown>;
      execute?: (stepId: string) => Promise<{ ok: boolean; error?: unknown }>;
    },
    options: { completed?: string[]; onVerdict?: () => void } = {}
  ) => {
    const order: string[] = [];
    const verdicts: { stepId: string; checks: string[]; early: string[] }[] = [];
    const result = await executeReleaseFlow({
      run: { targetKind: 'sandbox' },
      adapter: { execute: async () => ({ ok: true }), ...adapter } as never,
      attendedUntil: 'macos_package',
      ...(options.completed ? { completed: options.completed } : {}),
      onStep: (event: { stepId: string; phase: string; checks?: string[]; early?: string[] }) => {
        order.push(`${event.stepId}:${event.phase}`);
        if (event.phase !== 'unattended_ready') return;
        verdicts.push({
          stepId: event.stepId,
          checks: event.checks ?? [],
          early: event.early ?? []
        });
        options.onVerdict?.();
      }
    });
    return { result, order, verdicts };
  };

  it('may be left once Windows is collected and the hosted Mac build is proven', async () => {
    // Both hosted builds answer while the local steps run, as they usually do.
    const { result, order, verdicts } = await walk({ early: async () => ({ ok: true }) });
    expect(result.ok).toBe(true);
    expect(verdicts).toHaveLength(1);
    // Taken on the word of its early half: the Mac step itself is still to run.
    expect(verdicts[0]).toMatchObject({ stepId: 'windows_smoke', early: ['macos_package'] });
    expect(verdicts[0].checks).toEqual(expect.arrayContaining(['beta_verify', 'windows_smoke']));
    expect(verdicts[0].checks).not.toContain('macos_package');
    expect(order.indexOf('windows_smoke:unattended_ready')).toBe(
      order.indexOf('windows_smoke:completed') + 1
    );
    expect(order.indexOf('windows_smoke:unattended_ready')).toBeLessThan(
      order.indexOf('macos_package:started')
    );
  });

  it('says so the moment the hosted Mac build is proven, when that comes after Windows', async () => {
    let proven = (_answer: { ok: boolean }) => {};
    const hosted = new Promise<{ ok: boolean }>(resolve => {
      proven = resolve;
    });
    let signed = () => {};
    const signing = new Promise<void>(resolve => {
      signed = resolve;
    });
    const { result, order, verdicts } = await walk(
      {
        early: stepId => (stepId === 'macos_package' ? hosted : Promise.resolve({ ok: true })),
        execute: async stepId => {
          if (stepId === 'macos_package') {
            // The step is already waiting for the build when the build answers...
            proven({ ok: true });
            // ...and is still signing when the owner is told.
            await signing;
          }
          return { ok: true };
        }
      },
      { onVerdict: signed }
    );
    expect(result.ok).toBe(true);
    expect(verdicts).toHaveLength(1);
    expect(verdicts[0]).toMatchObject({ stepId: 'windows_smoke', early: ['macos_package'] });
    const verdict = order.indexOf('windows_smoke:unattended_ready');
    expect(order.indexOf('macos_package:started')).toBeLessThan(verdict);
    expect(verdict).toBeLessThan(order.indexOf('macos_package:completed'));
  });

  it('with no word from the hosted build, gives the verdict after the Mac step, and only once', async () => {
    // A watcher that broke, one that could not tell, one that was kept in, one
    // that said nothing, and a run that has no watcher at all: none is a yes.
    for (const early of [
      async () => {
        throw new Error('the watcher itself crashed');
      },
      async () => ({ ok: true, inconclusive: true }),
      async () => ({ ok: true, skipped: true }),
      async () => null,
      undefined
    ]) {
      const { result, order, verdicts } = await walk(early ? { early } : {});
      expect(result.ok).toBe(true);
      expect(verdicts).toHaveLength(1);
      expect(verdicts[0]).toMatchObject({ stepId: 'macos_package', early: [] });
      expect(verdicts[0].checks).toEqual(
        expect.arrayContaining(['beta_verify', 'windows_smoke', 'macos_package'])
      );
      expect(order.indexOf('macos_package:unattended_ready')).toBe(
        order.indexOf('macos_package:completed') + 1
      );
    }
  });

  it('gives no verdict on a hosted Mac build that went red', async () => {
    const { result, order, verdicts } = await walk({
      early: async stepId =>
        stepId === 'macos_package'
          ? {
              ok: false,
              error: { code: 'GATE_FAILED', subject: 'macOS workflow run 9 ended failure' }
            }
          : { ok: true }
    });
    expect(result).toMatchObject({ ok: false, failedStep: 'macos_package', early: true });
    expect(verdicts).toEqual([]);
    expect(order).toContain('macos_package:early_failed');
  });

  it('says it again to a walk resumed between Windows and the Mac step, and never after both', async () => {
    const through = (stepId: (typeof STEP_IDS)[number]) =>
      STEP_IDS.slice(0, STEP_IDS.indexOf(stepId) + 1);
    // Stopped while signing, repaired, resumed: the hosted build is adopted and
    // is as proven as it was, and the owner may go as before.
    const between = await walk(
      { early: async () => ({ ok: true }) },
      { completed: through('windows_smoke') }
    );
    expect(between.result.ok).toBe(true);
    expect(between.verdicts).toHaveLength(1);
    expect(between.verdicts[0]).toMatchObject({
      stepId: 'windows_smoke',
      early: ['macos_package']
    });
    expect(between.order.indexOf('windows_smoke:unattended_ready')).toBeLessThan(
      between.order.indexOf('macos_package:completed')
    );
    // Beyond the Mac step there is nothing left for this walk to see.
    const beyond = await walk(
      { early: async () => ({ ok: true }) },
      { completed: through('macos_package') }
    );
    expect(beyond.result.ok).toBe(true);
    expect(beyond.verdicts).toEqual([]);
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
              stepId === 'macos_package' ? { where: 'mac', load: 'medium' } : null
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
        expect(started('macos_package')).toMatchObject({ where: 'mac', load: 'medium' });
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
      targets: {
        'macos-arm64': { image: { name: images.arm64 }, summary: { name: 'signing.json' } }
      }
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
    // A build that signed there made the image, and must say which.
    refused(copy => delete copy.targets['macos-arm64'].image);
    refused(copy => delete copy.targets['macos-arm64'].summary);
    refused(copy => (copy.validation = 'failed'));
    refused(copy => (copy.schemaVersion = 2));
    refused(copy => delete copy.sealedAt);
  });

  it('holds a build that made the app alone to the app alone', () => {
    const asked = {
      sourceSha,
      workflowRunId: '7',
      trust: 'adhoc',
      nativeUpdates: 'disabled',
      names: { 'macos-arm64': images.arm64, 'macos-x64': images.x64 }
    };
    const good = proof('7');
    const accepted = validateMacosCloudEvidence(good, asked);
    expect(accepted.targets['macos-x64']).toEqual({
      archive: sealed(archiveOf(images.x64), 'archive x64'),
      summary: sealed('signing.json', summaryOf('adhoc')),
      signing: signingOf('adhoc')
    });
    const refused = (change: (copy: any) => void, binding: Record<string, unknown> = asked) => {
      const copy = structuredClone(good);
      change(copy);
      expect(() => validateMacosCloudEvidence(copy, binding as typeof asked)).toThrow(
        'MACOS_RELEASE_EVIDENCE_UNPROVEN'
      );
    };
    // An image in such a proof is one nobody asked this build for.
    refused(copy => (copy.targets['macos-arm64'].image = sealed(images.arm64, 'an image')));
    // The archive is the release's own name for this target, and nothing else's.
    refused(copy => (copy.targets['macos-arm64'].archive.name = archiveOf(images.x64)));
    refused(() => {}, { ...asked, names: { 'macos-arm64': 'Other.dmg', 'macos-x64': images.x64 } });
    // The build's account of its signing travels with the app, by digest.
    refused(copy => delete copy.targets['macos-arm64'].summary);
    refused(copy => (copy.targets['macos-arm64'].summary.name = 'other.json'));
    refused(copy => (copy.targets['macos-arm64'].summary.sha256 = 'not a digest'));
    // An ad-hoc build that claims Apple looked at it is not one.
    refused(copy => (copy.targets['macos-arm64'].signing.notarized = true));
    refused(copy => (copy.targets['macos-arm64'].signing.identity = 'developer-id'));
    refused(() => {}, { ...asked, trust: 'developer-id' });
    refused(() => {}, { ...asked, trust: 'none' });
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

  itRequiring(macReleaseHost, 'the keychain script refuses to run on a release machine', () => {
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
    macReleaseHost,
    "hands the owner's dialogs their text as arguments, and reads an answer without its line ending",
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'release-cloud-dialogs-'));
      try {
        const script = await readFile(resolve('scripts/release-cloud-secrets.sh'), 'utf8');
        // An environment variable read with `system attribute` reaches AppleScript in
        // the system's legacy encoding: the owner was asked "1 or 2" in characters
        // nobody could read, and the script then refused his answer.
        expect(script).not.toContain('set q to system attribute');
        const functions = script.slice(
          script.indexOf("DIALOG_TITLE='"),
          script.indexOf('\ndo_environment=0')
        );
        expect(functions).toContain('ask() {');
        expect(functions).toContain('confirm() {');
        const log = join(root, 'given.log');
        await mkdir(join(root, 'bin'));
        // Stands in for osascript: records what follows `--`, shows nothing.
        await writeFile(
          join(root, 'bin/osascript'),
          `#!/bin/zsh\nargs=("$@"); i=\${args[(i)--]}\n` +
            `print -r -- "\${(j:|:)args[i+1,-1]}" >> ${JSON.stringify(log)}\n` +
            `printf '%s' "$STUB_ANSWER"\n`
        );
        await chmod(join(root, 'bin/osascript'), 0o755);
        await writeFile(
          join(root, 'functions.zsh'),
          `fail() { print -u2 -- "$1"; exit 1; }\n${functions}\n`
        );
        const call = (answer: string, ...args: string[]) =>
          spawnSync(
            'zsh',
            [
              '-c',
              'set -euo pipefail; source "$1"; shift; "$@"',
              '_',
              join(root, 'functions.zsh'),
              ...args
            ],
            {
              encoding: 'utf8',
              // Not a terminal, so the dialog is what gets asked.
              input: '',
              env: { PATH: `${join(root, 'bin')}:${process.env.PATH ?? ''}`, STUB_ANSWER: answer }
            }
          );
        expect(call(' 2 \r\n', 'ask', 'Який варіант (1 або 2)').stdout).toBe('2\n');
        expect(call('Так', 'confirm', 'Продовжити?').status).toBe(0);
        expect(call('Ні', 'confirm', 'Продовжити?').status).not.toBe(0);
        expect((await readFile(log, 'utf8')).split('\n').filter(Boolean)).toEqual([
          'Який варіант (1 або 2)|Soty: хмарна збірка',
          'Продовжити?|Soty: хмарна збірка|Ні|Так',
          'Продовжити?|Soty: хмарна збірка|Ні|Так'
        ]);
      } finally {
        await removeTemporaryDirectory(root);
      }
    }
  );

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
        const accepted = validateMacosCloudEvidence(sealedProof, {
          sourceSha: head,
          workflowRunId: '555',
          trust: 'adhoc',
          nativeUpdates: 'disabled',
          names: { 'macos-arm64': images.arm64, 'macos-x64': images.x64 }
        }).targets['macos-x64'];
        expect(accepted.archive.sha256).toBe(sha256('archive x64'));
        // The signing summary is named by its digest, so it is this run's too.
        expect(accepted.summary.sha256).toBe(sha256(summaryOf('adhoc')));
        // The app alone: no image was made, and none is claimed.
        expect(accepted.image).toBeUndefined();
        expect((await readdir(join(root, 'package-arm64'))).sort()).toEqual(
          Object.keys(packageOf('arm64')).sort()
        );

        // A package signed otherwise than asked is refused where it is made.
        const mismatch = await target('x64', 'developer-id', 'adhoc');
        expect(mismatch.status).not.toBe(0);
        expect(mismatch.stderr).toContain('MACOS_EVIDENCE_TRUST_MISMATCH');
        // And one whose bytes are not the digest beside them.
        await writeFile(join(root, 'built-arm64', archiveOf(images.arm64)), 'edited after sealing');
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

        // A build that signed there records its image as well.
        const signedThere = join(root, 'signed-there');
        await mkdir(signedThere);
        for (const [name, content] of Object.entries(packageOf('arm64', 'developer-id')))
          await writeFile(join(signedThere, name), content);
        const imaged = node(
          [
            'scripts/record-macos-release-evidence.mjs',
            'target',
            '--arch=arm64',
            `--root=${signedThere}`,
            `--image=${images.arm64}`,
            '--trust=developer-id',
            '--native-updates=disabled',
            `--package=${join(root, 'package-signed')}`,
            `--record=${join(root, 'signed.json')}`
          ],
          { GITHUB_RUN_ID: '555' }
        );
        expect(imaged.status).toBe(0);
        expect(JSON.parse(await readFile(join(root, 'signed.json'), 'utf8')).image).toMatchObject({
          name: images.arm64,
          sha256: sha256('image arm64')
        });
        expect((await readdir(join(root, 'package-signed'))).sort()).toEqual(
          Object.keys(packageOf('arm64', 'developer-id')).sort()
        );
      } finally {
        await removeTemporaryDirectory(root);
      }
    },
    60_000
  );
});

describe('the update descriptor is signed from the summary it is told of', () => {
  // The real signer, stopped at the first thing it reads from the summary: an
  // ad-hoc chain is not one an update may be signed over. Reaching that refusal
  // is the proof it read the file it was given, and not one beside the app.
  itRequiring(
    macReleaseHost,
    'reads the summary named by --signing=, beside the app only when none is named',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'release-native-update-summary-'));
      try {
        const app = join(root, 'internal/arm64/Soty.app');
        await mkdir(join(app, 'Contents/Resources'), { recursive: true });
        await writeFile(
          join(app, 'Contents/Info.plist'),
          '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>' +
            '<key>CFBundleIdentifier</key><string>app.soty.agent</string></dict></plist>\n'
        );
        await writeFile(
          join(app, 'Contents/Resources/release.json'),
          JSON.stringify({
            channel: 'stable',
            productVersion: '1.0.0',
            buildNumber: '1',
            buildId: '1.0.0+1'
          })
        );
        const target = join(root, 'release');
        await mkdir(target);
        await writeFile(join(target, 'signing.json'), JSON.stringify({ identity: 'adhoc' }));
        const archive = join(target, 'Soty-v1.0.0-macOS-arm64.zip');
        await writeFile(archive, 'archive');
        const sign = (...extra: string[]) =>
          spawnSync(
            process.execPath,
            ['scripts/sign-native-update.mjs', archive, app, 'macos-arm64', 'stable', ...extra],
            { cwd: process.cwd(), encoding: 'utf8', timeout: 30_000 }
          );

        const named = sign(`--signing=${join(target, 'signing.json')}`);
        expect(named.status).not.toBe(0);
        expect(named.stderr).toContain('NATIVE_UPDATE_APPLE_TRUST_REQUIRED');
        // Unnamed, it is looked for beside the app -- where a scratch app has none.
        const beside = sign();
        expect(beside.status).not.toBe(0);
        expect(beside.stderr).toContain('ENOENT');
        expect(beside.stderr).toContain(join(root, 'internal/arm64/signing.json'));
        // A flag given twice, or given empty, is a mistake, not a choice.
        for (const extra of [
          ['--signing='],
          [`--signing=${join(target, 'signing.json')}`, `--signing=${join(target, 'signing.json')}`]
        ])
          expect(sign(...extra).stderr).toContain('NATIVE_UPDATE_SIGN_ARGUMENTS');
        expect(existsSync(`${archive}.native-update.json`)).toBe(false);
      } finally {
        await removeTemporaryDirectory(root);
      }
    },
    60_000
  );
});

describe('the release machine vouches for exactly what the hosted build made', () => {
  const digest = (text: string) => sha256(text);
  /** A signing summary as the chain writes one: three files it signed on its own. */
  const summary = (
    identity: 'adhoc' | 'developer-id',
    step: (path: string) => { before: string; after: string }
  ) => ({
    app: '/somewhere/Soty.app',
    identity,
    teamId: identity === 'adhoc' ? null : TEAM,
    machO: 3,
    nestedBundles: 1,
    profiles: { node: 1, chromium: 0, hardened: 1 },
    files: [
      { path: 'Contents/MacOS/SotyAgent', profile: 'launcher' },
      { path: 'Contents/Resources/runtime/bin/ffmpeg', profile: 'hardened' },
      { path: 'Contents/Resources/runtime/node', profile: 'node' }
    ].map(file => ({ ...file, ...step(file.path) })),
    notarized: identity === 'developer-id',
    stapled: identity === 'developer-id',
    submissionId: identity === 'developer-id' ? '01234567-89ab-cdef-0123-456789abcdef' : null
  });
  // Upstream bytes -> ad-hoc, on GitHub; ad-hoc -> Developer ID, here.
  const builtSummary = () =>
    summary('adhoc', path => ({
      before: digest(`upstream ${path}`),
      after: digest(`adhoc ${path}`)
    }));
  const finishedSummary = () =>
    summary('developer-id', path => ({
      before: digest(`adhoc ${path}`),
      after: digest(`shipped ${path}`)
    }));
  const parsed = (value: unknown) => {
    const read = parseSigningSummary(value);
    if (!('value' in read)) throw new Error(read.error);
    return read.value;
  };

  it('joins the two signings into one account, from the pinned bytes to the shipped ones', () => {
    const joined = chainSigningSummaries(parsed(builtSummary()), parsed(finishedSummary()));
    // What the release keeps is the second signing's summary...
    expect(joined).toMatchObject({ identity: 'developer-id', teamId: TEAM, notarized: true });
    // ...whose every file starts where the build started and ends where this machine ended.
    expect(joined.files).toEqual(
      builtSummary().files.map(file => ({
        path: file.path,
        profile: file.profile,
        before: digest(`upstream ${file.path}`),
        after: digest(`shipped ${file.path}`)
      }))
    );
    // And it is a summary the trust gate reads as one.
    expect(parseSigningSummary(joined)).toMatchObject({ ok: true });
  });

  it('refuses two signings that do not meet', () => {
    const refused = (code: string, change: (built: any, finished: any) => void = () => {}) => {
      const built = builtSummary();
      const finished = finishedSummary();
      change(built, finished);
      expect(() => chainSigningSummaries(parsed(built), parsed(finished))).toThrow(code);
    };
    // One file was not, when it was signed here, the file the build left.
    refused('SIGNING_CHAIN_BROKEN: Contents/Resources/runtime/node', (_built, finished) => {
      finished.files[2].before = digest('something else');
    });
    // A file the build never signed, under a name it did not use.
    refused('SIGNING_CHAIN_FILES_MISMATCH', (_built, finished) => {
      finished.files[1].path = 'Contents/Resources/runtime/bin/ffprobe';
    });
    // The same file under another entitlement profile.
    refused('SIGNING_CHAIN_FILES_MISMATCH', built => {
      built.files[1].profile = 'node';
      built.profiles = { node: 2, chromium: 0, hardened: 0 };
    });
    // The roles cannot be swapped: only an ad-hoc build is signed over, only by a Developer ID.
    expect(() =>
      chainSigningSummaries(parsed(finishedSummary()), parsed(finishedSummary()))
    ).toThrow('SIGNING_CHAIN_BUILT_NOT_ADHOC');
    expect(() => chainSigningSummaries(parsed(builtSummary()), parsed(builtSummary()))).toThrow(
      'SIGNING_CHAIN_FINISHED_NOT_DEVELOPER_ID'
    );
    // A summary that attests no files proves nothing about the app.
    refused('SIGNING_CHAIN_FILES_MISMATCH', (built, finished) => {
      delete built.files;
      delete finished.files;
    });
  });

  it('holds the unpacked app to the build before anything is signed, and prints the joined summary after', async () => {
    const root = await mkdtemp(join(tmpdir(), 'release-macos-chain-'));
    const chain = (...args: string[]) =>
      spawnSync(process.execPath, ['scripts/chain-macos-signing.mjs', ...args], {
        cwd: process.cwd(),
        encoding: 'utf8'
      });
    try {
      const app = join(root, 'Soty.app');
      const built = builtSummary();
      // The app as the archive gave it back: each signed file, in the bytes the build left.
      for (const file of built.files) {
        await mkdir(join(app, file.path, '..'), { recursive: true });
        await writeFile(join(app, file.path), `left by the build: ${file.path}`);
        file.after = digest(`left by the build: ${file.path}`);
      }
      await writeFile(join(root, 'built.json'), JSON.stringify(built));
      expect(chain('check', join(root, 'built.json'), app)).toMatchObject({ status: 0 });

      // One byte that is not the build's, and nothing is signed.
      await writeFile(join(app, built.files[2].path), 'not what was built');
      const changed = chain('check', join(root, 'built.json'), app);
      expect(changed.status).not.toBe(0);
      expect(changed.stderr).toContain(`SIGNING_CHAIN_BROKEN: ${built.files[2].path}`);
      // Nor is an app a Developer ID already signed taken for a built one.
      await writeFile(join(root, 'signed.json'), JSON.stringify(finishedSummary()));
      expect(chain('check', join(root, 'signed.json'), app).stderr).toContain(
        'SIGNING_CHAIN_BUILT_NOT_ADHOC'
      );

      const finished = finishedSummary();
      finished.files.forEach((file, index) => (file.before = built.files[index].after));
      await writeFile(join(root, 'finished.json'), JSON.stringify(finished));
      const merged = chain('merge', join(root, 'built.json'), join(root, 'finished.json'));
      expect(merged.status).toBe(0);
      expect(JSON.parse(merged.stdout)).toMatchObject({
        identity: 'developer-id',
        files: built.files.map(file => ({
          path: file.path,
          before: digest(`upstream ${file.path}`),
          after: digest(`shipped ${file.path}`)
        }))
      });
      // A summary that is not one is refused by name, not passed through.
      await writeFile(join(root, 'broken.json'), '{"identity":"developer-id"}');
      expect(chain('merge', join(root, 'built.json'), join(root, 'broken.json')).stderr).toContain(
        'SIGNING_CHAIN_SUMMARY_INVALID: finished'
      );
    } finally {
      await removeTemporaryDirectory(root);
    }
  });

  itRequiring(
    macReleaseHost,
    "the finisher refuses an archive that is not this release's, and a release with nobody to sign it",
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'release-macos-finish-'));
      const finish = (archive: string, env: Record<string, string> = {}) =>
        spawnSync(
          'zsh',
          ['scripts/finish-mac-package.sh', archive, join(root, 'signing.json'), '--arch=arm64'],
          {
            cwd: process.cwd(),
            encoding: 'utf8',
            env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env }
          }
        );
      try {
        await writeFile(join(root, 'signing.json'), JSON.stringify(builtSummary()));
        const name = spawnSync(process.execPath, ['scripts/release-meta.mjs', 'artifact-name'], {
          cwd: process.cwd(),
          encoding: 'utf8'
        }).stdout.trim();
        expect(name).toMatch(/\.dmg$/u);
        const stranger = join(root, 'Something-else.zip');
        await writeFile(stranger, 'not an archive of this release');
        const wrongName = finish(stranger, { SOTY_MACOS_TRUST_POLICY: 'adhoc-pre-048' });
        expect(wrongName.status).not.toBe(0);
        expect(wrongName.stderr).toContain('FINISH_INPUT_INVALID');
        expect(wrongName.stderr).toContain(archiveOf(name));

        // No identity, and no word from the owner that ad-hoc is what ships.
        const named = join(root, archiveOf(name));
        await writeFile(named, 'not an archive either');
        const nobody = finish(named);
        expect(nobody.status).not.toBe(0);
        expect(nobody.stderr).toContain('SIGN_IDENTITY_REQUIRED');
        expect(finish(join(root, 'absent.zip')).stderr).toContain('FINISH_INPUT_INVALID');
      } finally {
        await removeTemporaryDirectory(root);
      }
    },
    60_000
  );

  it('asks no secret of the build, and configures its app as the signed one it becomes', async () => {
    const read = (file: string) => readFile(resolve(file), 'utf8');
    const workflow = await read(`.github/workflows/${MACOS_CLOUD_WORKFLOW}`);
    const declared =
      workflow
        .split(/\n {6}- /u)
        .find(step => step.startsWith('name: Declare an ad-hoc package\n')) ?? '';
    // Said out loud, and the signer named: the release machine.
    expect(declared).toContain(`if: \${{ inputs.trust != 'developer-id' }}`);
    expect(declared).toContain('SOTY_MACOS_TRUST_POLICY=adhoc-pre-048');
    expect(declared).toContain('SOTY_MACOS_FINAL_SIGNER=release-machine');
    // The updater switch follows the signer that is coming -- on a hosted runner only.
    const configure = await read('scripts/configure-native-updates.mjs');
    expect(configure).toMatch(
      /SOTY_MACOS_FINAL_SIGNER === 'release-machine' &&\s+process\.env\.GITHUB_ACTIONS === 'true'/u
    );
    // And what it compiled in is read back before this machine signs it.
    const finisher = await read('scripts/finish-mac-package.sh');
    expect(finisher).toContain('FINISH_UPDATER_MISMATCH');
    expect(finisher.indexOf('chain-macos-signing.mjs check')).toBeGreaterThan(-1);
    expect(finisher.indexOf('chain-macos-signing.mjs check')).toBeLessThan(
      finisher.indexOf('zsh scripts/sign-mac-app.sh')
    );
    expect(finisher.indexOf('zsh scripts/sign-mac-app.sh')).toBeLessThan(
      finisher.indexOf('chain-macos-signing.mjs merge')
    );
    // The digest is the last thing written: a target is whole or it is not there.
    expect(finisher.trimEnd().split('\n').at(-1)).toContain('shasum -a 256');
    // The runner asks for the app alone.
    expect(MACOS_CLOUD_BUILD_TRUST).toBe('adhoc');
  });

  it('never leaves the scratch disk image mounted, however the imaging ends', async () => {
    // A rehearsal on this machine: Finder timed out laying the window out
    // (-1712), the script stopped with its image mounted, and the next thing to
    // need a Soty volume -- a retry would have been the same -- was refused.
    const imaging = await readFile(resolve('scripts/package-dmg.sh'), 'utf8');
    const at = (text: string) => {
      const index = imaging.indexOf(text);
      expect(`${text}:${index >= 0}`).toBe(`${text}:true`);
      return index;
    };
    // Whatever ends the script releases the image, and a signal ends it that way too.
    const release = at('trap release_scratch EXIT');
    expect(release).toBeLessThan(at("trap 'exit 130' INT TERM HUP"));
    // Set up before anything is attached...
    expect(release).toBeLessThan(at('hdiutil attach'));
    // ...and an image a killed attempt left is released before the volume is
    // called somebody else's. It is known by the scratch file that backs it.
    const stale = at('if [[ -n "$(attached_scratch)" ]]; then');
    expect(release).toBeLessThan(stale);
    expect(stale).toBeLessThan(at('The target DMG volume is already mounted.'));
    expect(imaging).toMatch(/awk -v image="\$\{rw:A\}"/u);
    // Detached in the ordinary way before the image is compressed, with nothing
    // then left for the exit to do; force is for an image nobody will read again.
    const detached = at('hdiutil_patiently detach -quiet "$device"; device=""');
    expect(detached).toBeLessThan(at('hdiutil convert'));
    expect(imaging.match(/detach -force/gu)).toHaveLength(1);
    expect(at('detach -force')).toBeLessThan(release);
    // Finder is asked again before the step is given up, and the step says so
    // in a word the run recognises as "busy" (release-runner-flow-early.test.ts).
    expect(imaging).toMatch(/for attempt in 1 2 3; do\n {4}if lay_out; then/u);
    expect(imaging).toContain('DMG_LAYOUT_FAILED');
  });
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
    // It writes nothing to the repository: no tag, no release, no asset. The
    // one write any job holds is the beta job's, because the draft that holds
    // its public settings is visible to no lesser token (see the next case).
    expect(code).toMatch(/^permissions:\n {2}contents: read\n/mu);
    expect(code.match(/^\s+[a-z-]+: write$/gmu)).toEqual(['      contents: write']);
    const beta = code.slice(code.indexOf('\n  beta:\n'), code.indexOf('\n  seal:\n'));
    expect(beta).toContain('    permissions:\n      contents: write\n');
    // The name the runner finds its run by.
    expect(code).toContain('run-name: macOS ${{ inputs.release_id }} build-only');
  });

  it('builds the beta beside the release, never red for it, from a draft and no secret', async () => {
    const workflow = await read(`.github/workflows/${MACOS_CLOUD_WORKFLOW}`);
    const start = workflow.indexOf('\n  beta:\n');
    expect(start).toBeGreaterThan(-1);
    const beta = workflow.slice(start, workflow.indexOf('\n  seal:\n'));
    // Asked for, or not there at all; and a red beta leaves the run green.
    expect(beta).toContain('    if: ${{ inputs.beta }}\n');
    expect(beta).toContain('    continue-on-error: true\n');
    expect(workflow).toMatch(/\n {6}beta:\n(?: {8}.*\n)*? {8}type: boolean\n {8}default: false\n/u);
    // `seal` vouches for the release's packages alone.
    expect(workflow).toMatch(/\n {2}seal:\n {4}needs: package\n/u);
    // No secret, and the token only where a draft or an input is downloaded.
    expect(beta).not.toMatch(/secrets\./u);
    expect(beta).toContain('persist-credentials: false');
    const steps = beta.split(/\n {6}- /u);
    const holders = steps
      .filter(step => step.includes('GH_TOKEN'))
      .map(step => /^name: (.+)/u.exec(step)?.[1]);
    expect(holders).toEqual([
      'Fetch and verify the approved runtime inputs',
      'Write the public beta settings'
    ]);
    // The settings come from the draft, through the whitelist, never from an input.
    expect(beta).toContain(
      'node scripts/release-beta-env.mjs build-env --tag="$BETA_ENV" --out=.env.beta'
    );
    expect(workflow).not.toMatch(/inputs\.(?:beta_)?(?:supabase|entitlement|picker)/iu);
    // The script the release machine runs, from the approved runtime inputs.
    expect(beta).toContain('zsh scripts/package-beta-mac.sh --arch="$ARCH"');
    expect(beta).toContain('node scripts/qualify/runtime-source.mjs');
    // Named as the runner collects it.
    for (const arch of MACOS_CLOUD_TARGETS)
      expect(macosCloudBetaArtifact(arch)).toBe(`macos-${arch}-beta`);
    expect(beta).toContain('name: macos-${{ matrix.arch }}-beta');
    expect(beta).toContain(`/${MACOS_CLOUD_BETA_RECORD}"`);
  });

  it('gives the secrets to one step, by the names the runner and the owner use', async () => {
    const workflow = await read(`.github/workflows/${MACOS_CLOUD_WORKFLOW}`);
    const named = [...workflow.matchAll(/\$\{\{\s*secrets\.([A-Z0-9_]+)\s*\}\}/gu)].map(
      match => match[1]
    );
    expect([...named].sort()).toEqual([...MACOS_CLOUD_SECRET_NAMES].sort());
    // All of them inside the keychain step, and that step runs after the build.
    const steps = workflow.split(/\n {6}- /u);
    const holders = steps.filter(step => /\$\{\{\s*secrets\./u.test(step));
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
    // Every step that touches the identity belongs to a build that signs here,
    // and that is not the build anybody gets without asking.
    for (const name of [
      'Create the signing keychain',
      'Build, sign and notarize the disk image',
      'Delete the signing keychain'
    ]) {
      const step = steps.find(text => text.startsWith(`name: ${name}\n`)) ?? '';
      expect(
        `${name}:${/\n {8}if: \$\{\{ [^\n]*inputs\.trust == 'developer-id' \}\}\n/u.test(step)}`
      ).toBe(`${name}:true`);
    }
    expect(workflow).toMatch(
      /\n {8}options:\n {10}- adhoc\n {10}- developer-id\n {8}default: adhoc\n/u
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
