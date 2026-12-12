import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { releaseArtifactName } from '../packages/shared/src/release';
import { createJournal, readJournal } from '../scripts/lib/release/journal.mjs';
import { createStepAdapter } from '../scripts/lib/release/step-adapter.mjs';
import { BUILD_STAMP_FILE, verifyBuildStamp } from '../scripts/lib/build-stamp.mjs';
import { macosPaths } from '../scripts/lib/macos-target.mjs';
import { itRequiring, requirePlatform } from './support/requires.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

/**
 * The runner's dealings with GitHub, against a `gh` that is a small program
 * with a memory: it lists the runs it was asked to start, answers `run view`
 * from a script the test wrote, hands out the artifacts the test gave it and
 * remembers what was uploaded. Nothing here reaches the network, and nothing is
 * dispatched anywhere but into a JSON file.
 */
const posixReleaseHost = requirePlatform('darwin', 'linux');

const binding = { bindingId: 'sandbox-local', kind: 'sandbox' };
const sourceSha = 'a'.repeat(40);
const version = '9.9.9';
const runId = 'run';
const releaseId = `${runId}:${version}`;
const windowsAsset = releaseArtifactName('windows-x64', version);
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const buildStampModule = pathToFileURL(resolve('scripts/lib/build-stamp.mjs')).href;

type View = { status: string; conclusion: string | null; jobs?: unknown[]; url?: string };
type GhState = {
  /** Runs `gh run list` reports. */
  runs: Record<string, unknown>[];
  /** What `gh run view` answers for each dispatch, in order: the last answer repeats. */
  script: View[][];
  views: Record<string, View[]>;
  evidence: Record<string, unknown>;
  installer: Record<string, string>;
  /** Null: the release does not exist. */
  assets: string[] | null;
  published: Record<string, string>;
  nextId: number;
  listFails?: boolean;
};

const green: View[] = [
  { status: 'in_progress', conclusion: null, jobs: [] },
  { status: 'completed', conclusion: 'success', jobs: [] }
];

const proof = (id: string, installer: string) => ({
  schemaVersion: 1,
  sourceSha,
  installerSha256: sha256(installer),
  smokeInstallerSha256: sha256(`smoke ${installer}`),
  workflowRunId: id,
  validation: 'passed',
  installUseUninstall: 'passed',
  productionPackage: 'passed',
  verifiedAt: new Date().toISOString()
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
  if (state.listFails) refuse('HTTP 401: Bad credentials');
  process.stdout.write(JSON.stringify(state.runs));
} else if (a[0] === 'workflow' && a[1] === 'run') {
  const id = state.nextId++;
  state.runs.push({
    databaseId: id,
    headSha: 'f'.repeat(40),
    createdAt: new Date().toISOString(),
    status: 'queued',
    conclusion: null,
    displayTitle: 'Windows ' + field('release_id') + (field('publish') === 'true' ? ' publish' : ' build-only'),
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
  if (after('--name') === 'windows-release-evidence') {
    if (!state.evidence[a[2]]) refuse('no valid artifacts found to download');
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'release-evidence.json'), JSON.stringify(state.evidence[a[2]]));
  } else {
    if (state.installer[a[2]] === undefined) refuse('no artifact matches any of the names or patterns provided');
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, ${JSON.stringify(windowsAsset)}), state.installer[a[2]]);
  }
} else if (a[0] === 'release' && a[1] === 'view') {
  if (!state.assets) refuse('release not found');
  process.stdout.write(JSON.stringify({ assets: state.assets.map(name => ({ name })) }));
} else if (a[0] === 'release' && a[1] === 'upload') {
  state.assets.push(path.basename(a[3]));
  save();
} else if (a[0] === 'release' && a[1] === 'download') {
  const name = after('--pattern');
  fs.mkdirSync(after('--dir'), { recursive: true });
  fs.writeFileSync(path.join(after('--dir'), name), state.published[name] || '');
}
`;

async function project(initial: Partial<GhState> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'release-windows-early-'));
  const bin = join(root, 'bin');
  const log = join(root, 'calls.log');
  const stateFile = join(root, 'gh-state.json');
  await mkdir(bin, { recursive: true });
  await mkdir(join(root, 'scripts'), { recursive: true });
  await mkdir(join(root, 'release'), { recursive: true });
  const state: GhState = {
    runs: [],
    script: [],
    views: {},
    evidence: {},
    installer: {},
    assets: [],
    published: {},
    nextId: 101,
    ...initial
  };
  await writeFile(stateFile, JSON.stringify(state));
  await writeFile(join(bin, 'gh'), GH(stateFile, log));
  await writeFile(
    join(bin, 'git'),
    `#!/bin/sh\necho "git $*" >> ${log}\nif [ "$1" = rev-parse ]; then echo ${sourceSha}; fi\nexit 0\n`
  );
  // `package:mac` announces its wait for Apple the way the signing chain does,
  // and `package:mac:prepare` leaves the real stamp when the test asks for one.
  await writeFile(
    join(bin, 'npm'),
    `#!/usr/bin/env node
const fs = require('node:fs');
const a = process.argv.slice(2);
const stamped = process.env.SOTY_PACKAGE_BUILD_STAMP ? ' [stamp]' : '';
fs.appendFileSync(${JSON.stringify(log)}, 'npm ' + a.join(' ') + stamped + '\\n');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  if (a[1] === 'package:mac:prepare' && fs.existsSync(${JSON.stringify(join(root, 'stamp-enabled'))})) {
    const { writeBuildStamp } = await import(${JSON.stringify(buildStampModule)});
    await writeBuildStamp(process.cwd(), { gates: ['npm run build'] });
  }
  if (a[1] === 'package:mac') {
    if (fs.existsSync(${JSON.stringify(join(root, 'fail-'))} + a[3])) {
      process.stderr.write('SIGN_FAILED: the fixture was told to fail\\n');
      process.exit(1);
    }
    process.stderr.write('SOTY_SUBSTEP notarize-app cloud low\\n');
    await sleep(500);
    process.stderr.write('SOTY_SUBSTEP seal-app mac medium\\n');
  }
})();
`
  );
  for (const name of ['gh', 'git', 'npm']) await chmod(join(bin, name), 0o755);
  for (const script of [
    'watch-github-run.mjs',
    'sign-native-update.mjs',
    'sign-release-manifest.mjs',
    'verify-published-release.mjs'
  ])
    await writeFile(
      join(root, 'scripts', script),
      `import { appendFileSync } from 'node:fs';\n` +
        `appendFileSync(${JSON.stringify(log)}, 'node ${script} ' + process.argv.slice(2).join(' ') + '\\n');\n`
    );
  await writeFile(
    join(root, 'scripts/verify-macos-release-trust.mjs'),
    `const arch = process.argv.includes('--arch=x64') ? 'x64' : 'arm64';\n` +
      `process.stdout.write(JSON.stringify({ target: 'macos-' + arch, trustPolicy: 'adhoc-pre-048', appleTrust: 'unverified', developerId: false, notarized: false, stapled: false }) + '\\n');\n`
  );
  const journal = await createJournal(join(root, 'journal'), runId);
  const adapter = await createStepAdapter({
    runId,
    version,
    sourceSha,
    cwd: root,
    // These tests are about Windows and about the Mac packages built here; the
    // hosted Mac build has its own (release-runner-macos-cloud.test.ts).
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      SOTY_MACOS_TRUST_POLICY: 'adhoc-pre-048',
      SOTY_RELEASE_MACOS_BUILD: 'local'
    },
    binding,
    journal,
    allowRemote: true,
    remotePollMs: 20
  });
  return {
    root,
    bin,
    adapter,
    calls: async () => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean),
    events: async () =>
      existsSync(journal.journalPath) ? await readJournal(journal.journalPath, runId) : [],
    state: async () => JSON.parse(await readFile(stateFile, 'utf8')) as GhState,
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
async function fixture(initial: Partial<GhState> = {}) {
  const made = await project(initial);
  roots.push(made.root);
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

describe('the Windows build is started with the release', () => {
  itRequiring(
    posixReleaseHost,
    'dispatches once, watches beside the local steps, and the step only collects the answer',
    async () => {
      const { adapter, calls, events, setState } = await fixture({ script: [green] });
      await setState(state => {
        state.evidence['101'] = proof('101', 'installer bytes');
      });
      const stop = new AbortController();
      const early = adapter.early('windows_smoke', {}, { signal: stop.signal });
      // The step's turn comes while, or after, the watch runs: either way it waits on it.
      const step = await adapter.execute('windows_smoke');
      expect(await early).toMatchObject({ ok: true, workflowRunId: '101' });
      expect(step).toMatchObject({ ok: true, workflowRunId: '101' });

      const made = await calls();
      expect(dispatches(made)).toHaveLength(1);
      expect(dispatches(made)[0]).toContain('--ref main');
      expect(dispatches(made)[0]).toContain('publish=false');
      expect(dispatches(made)[0]).toContain(`release_id=${releaseId}`);
      // The step did not start a watcher of its own for a run already answered.
      expect(made.some(call => call.startsWith('node watch-github-run.mjs'))).toBe(false);

      const journal = await events();
      const types = journal.map(event => event.type);
      expect(journal.find(event => event.type === 'remote_progress')?.payload).toMatchObject({
        stepId: 'windows_smoke',
        early: true,
        adopted: false,
        runId: 101
      });
      // The cloud lane, opened and closed, for whoever draws where the work is.
      expect(journal.find(event => event.type === 'substep_started')?.payload).toEqual({
        stepId: 'windows_smoke',
        substepId: 'windows-ci',
        where: 'cloud',
        load: 'low'
      });
      expect(journal.find(event => event.type === 'substep_completed')?.payload).toMatchObject({
        substepId: 'windows-ci',
        where: 'cloud',
        load: 'low',
        ok: true
      });
      expect(types).toContain('remote_completed');
      // What publish will attach: remembered beside the run that proved it.
      expect(journal.find(event => event.type === 'windows_evidence')?.payload).toMatchObject({
        workflowRunId: '101',
        installerSha256: sha256('installer bytes')
      });
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'says which job and step a red run stopped in, and the step does not start another',
    async () => {
      const red: View[] = [
        {
          status: 'completed',
          conclusion: 'failure',
          jobs: [
            { name: 'validate-static', conclusion: 'success', steps: [] },
            {
              name: 'validate-suite (3,4)',
              conclusion: 'failure',
              steps: [
                { name: 'Install dependencies', conclusion: 'success' },
                { name: 'Verify', conclusion: 'failure' }
              ]
            }
          ]
        }
      ];
      const { adapter, calls } = await fixture({ script: [red] });
      const early = (await adapter.early('windows_smoke', {}, {})) as {
        ok: boolean;
        error: { code: string; subject: string };
      };
      expect(early).toMatchObject({
        ok: false,
        error: {
          code: 'GATE_FAILED',
          workflowRunId: '101',
          url: 'https://example.test/runs/101'
        }
      });
      expect(early.error.subject).toContain('ended failure at validate-suite (3,4) › Verify');
      // A red suite is an answer. Asking again does not change it.
      expect(await adapter.execute('windows_smoke')).toMatchObject({
        ok: false,
        error: { code: 'GATE_FAILED' }
      });
      expect(dispatches(await calls())).toHaveLength(1);
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'starts the run once more when the hosted runner failed, not the source',
    async () => {
      const broken: View[] = [
        {
          status: 'completed',
          conclusion: 'failure',
          jobs: [
            {
              name: 'validate-suite (1,2)',
              conclusion: 'failure',
              steps: [{ name: 'Install dependencies', conclusion: 'failure' }]
            }
          ]
        }
      ];
      const { adapter, calls, events, setState } = await fixture({ script: [broken, green] });
      await setState(state => {
        state.evidence['102'] = proof('102', 'installer bytes');
      });
      expect(await adapter.early('windows_smoke', {}, {})).toMatchObject({
        ok: true,
        workflowRunId: '102'
      });
      expect(dispatches(await calls())).toHaveLength(2);
      expect((await events()).find(event => event.type === 'remote_retry')?.payload).toMatchObject({
        stepId: 'windows_smoke',
        workflowRunId: '101'
      });

      // Once. A second failure of the same kind is reported, not tried a third time.
      const again = await fixture({ script: [broken, broken, green] });
      expect(await again.adapter.early('windows_smoke', {}, {})).toMatchObject({ ok: false });
      expect(dispatches(await again.calls())).toHaveLength(2);
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'learns nothing, and starts nothing, when the runs cannot be listed',
    async () => {
      const { adapter, calls } = await fixture({ listFails: true });
      expect(await adapter.early('windows_smoke', {}, {})).toMatchObject({
        ok: true,
        inconclusive: true
      });
      expect(dispatches(await calls())).toHaveLength(0);
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'adopts the run a previous worker started instead of queueing a second',
    async () => {
      const { adapter, calls, events } = await fixture({
        runs: [
          {
            databaseId: 77,
            headSha: 'f'.repeat(40),
            createdAt: new Date().toISOString(),
            status: 'in_progress',
            conclusion: null,
            displayTitle: `Windows ${releaseId} build-only`,
            url: 'https://example.test/runs/77'
          }
        ],
        views: { '77': [...green] },
        evidence: { '77': proof('77', 'installer bytes') }
      });
      expect(await adapter.early('windows_smoke', {}, {})).toMatchObject({
        ok: true,
        workflowRunId: '77'
      });
      expect(dispatches(await calls())).toHaveLength(0);
      expect(
        (await events()).find(event => event.type === 'remote_progress')?.payload
      ).toMatchObject({ adopted: true, early: true });
    },
    30_000
  );
});

describe('publishing attaches the installer that was tested', () => {
  const armName = releaseArtifactName('macos-arm64', version);
  const intelName = releaseArtifactName('macos-x64', version);
  const smoked = (id: number) => ({
    databaseId: id,
    headSha: 'f'.repeat(40),
    createdAt: new Date().toISOString(),
    status: 'completed',
    conclusion: 'success',
    displayTitle: `Windows ${releaseId} build-only`,
    url: `https://example.test/runs/${id}`
  });
  async function withMacArtifacts(root: string) {
    const arm = join(macosPaths(root, 'production', 'arm64').root, armName);
    const intel = join(macosPaths(root, 'production', 'x64').root, intelName);
    for (const file of [arm, intel]) {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, `fixture ${file}`);
    }
  }

  itRequiring(
    posixReleaseHost,
    'uploads the smoke-tested installer and dispatches nothing',
    async () => {
      const made = await fixture({
        runs: [smoked(555)],
        evidence: { '555': proof('555', 'installer bytes') },
        installer: { '555': 'installer bytes' }
      });
      await withMacArtifacts(made.root);
      expect(await made.adapter.execute('publish')).toMatchObject({
        ok: true,
        workflowRunId: '555',
        windowsEvidence: { installerSha256: sha256('installer bytes') }
      });
      const calls = await made.calls();
      expect(dispatches(calls)).toHaveLength(0);
      expect(calls).toContain(
        `gh run download 555 --name windows-installer --dir release/windows/installer/555`
      );
      expect(calls).toContain(
        `gh release upload v${version} release/windows/installer/555/${windowsAsset}`
      );
      expect((await made.state()).assets).toContain(windowsAsset);
      const published = (await made.events()).find(event => event.type === 'windows_published');
      expect(published?.payload).toEqual({
        mode: 'attached',
        workflowRunId: '555',
        installerSha256: sha256('installer bytes'),
        asset: windowsAsset,
        adopted: false
      });
      // Manifest reads the proof publish wrote down, not a publishing run that never was.
      const cloud = (await made.events()).filter(
        event =>
          event.type.startsWith('substep_') && event.payload.substepId === 'windows-installer'
      );
      expect(cloud.map(event => event.type)).toEqual(['substep_started', 'substep_completed']);
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'refuses an installer that is not the one the proof names',
    async () => {
      const made = await fixture({
        runs: [smoked(555)],
        evidence: { '555': proof('555', 'installer bytes') },
        installer: { '555': 'some other bytes' }
      });
      await withMacArtifacts(made.root);
      const result = await made.adapter.execute('publish');
      expect(result).toMatchObject({ ok: false, error: { code: 'GATE_FAILED' } });
      expect(result.error.subject).toContain('WINDOWS_INSTALLER_ARTIFACT_MISMATCH');
      expect((await made.state()).assets).not.toContain(windowsAsset);
      expect(dispatches(await made.calls())).toHaveLength(0);
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'adopts an installer already on the release when it is the tested one, and never replaces another',
    async () => {
      const same = await fixture({
        runs: [smoked(555)],
        evidence: { '555': proof('555', 'installer bytes') },
        installer: { '555': 'installer bytes' },
        assets: [windowsAsset],
        published: { [windowsAsset]: 'installer bytes' }
      });
      await withMacArtifacts(same.root);
      expect(await same.adapter.execute('publish')).toMatchObject({ ok: true });
      expect((await same.calls()).some(call => call.includes(`release/windows/installer`))).toBe(
        false
      );
      expect(
        (await same.events()).find(event => event.type === 'windows_published')?.payload
      ).toMatchObject({ mode: 'attached', adopted: true });

      const other = await fixture({
        runs: [smoked(555)],
        evidence: { '555': proof('555', 'installer bytes') },
        installer: { '555': 'installer bytes' },
        assets: [windowsAsset],
        published: { [windowsAsset]: 'bytes from nowhere' }
      });
      await withMacArtifacts(other.root);
      expect(await other.adapter.execute('publish')).toMatchObject({
        ok: false,
        error: { code: 'EFFECT_AMBIGUOUS' }
      });
      const calls = await other.calls();
      expect(calls.some(call => call.includes('--clobber'))).toBe(false);
      expect(dispatches(calls)).toHaveLength(0);
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'falls back to the publishing workflow, and says so, when no tested build exists',
    async () => {
      const made = await fixture({ script: [green] });
      await made.setState(state => {
        state.evidence['101'] = proof('101', 'workflow installer');
      });
      await withMacArtifacts(made.root);
      expect(await made.adapter.execute('publish')).toMatchObject({
        ok: true,
        workflowRunId: '101'
      });
      const calls = await made.calls();
      expect(dispatches(calls)).toHaveLength(1);
      expect(dispatches(calls)[0]).toContain('publish=true');
      const types = (await made.events()).map(event => event.type);
      expect(types).toContain('windows_publish_fallback');
      expect(
        (await made.events()).find(event => event.type === 'windows_published')?.payload
      ).toMatchObject({ mode: 'workflow', workflowRunId: '101' });
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'falls back when the tested run no longer carries its installer',
    async () => {
      const made = await fixture({
        runs: [smoked(555)],
        script: [green],
        evidence: { '555': proof('555', 'installer bytes') }
      });
      await made.setState(state => {
        state.evidence['101'] = proof('101', 'workflow installer');
      });
      await withMacArtifacts(made.root);
      expect(await made.adapter.execute('publish')).toMatchObject({
        ok: true,
        workflowRunId: '101'
      });
      expect(
        (await made.events()).find(event => event.type === 'windows_publish_fallback')?.payload
      ).toMatchObject({ reason: expect.stringContaining('no longer carries') });
    },
    30_000
  );
});

describe('an update is offered to installed apps only when the policy allows it', () => {
  const armName = releaseArtifactName('macos-arm64', version);
  const intelName = releaseArtifactName('macos-x64', version);
  async function published(env: Record<string, string>) {
    const made = await fixture({
      runs: [
        {
          databaseId: 555,
          headSha: 'f'.repeat(40),
          createdAt: new Date().toISOString(),
          status: 'completed',
          conclusion: 'success',
          displayTitle: `Windows ${releaseId} build-only`,
          url: 'https://example.test/runs/555'
        }
      ],
      evidence: { '555': proof('555', 'installer bytes') },
      installer: { '555': 'installer bytes' },
      published: { [windowsAsset]: 'installer bytes' }
    });
    // Both Mac targets, each with an update descriptor beside its archive.
    for (const file of [
      join(macosPaths(made.root, 'production', 'arm64').root, armName),
      join(macosPaths(made.root, 'production', 'x64').root, intelName)
    ]) {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, `fixture ${file}`);
      await writeFile(`${file.replace(/\.dmg$/u, '.zip')}.native-update.json`, '{}');
    }
    const journal = await createJournal(join(made.root, 'journal'), runId);
    const adapter = await createStepAdapter({
      runId,
      version,
      sourceSha,
      cwd: made.root,
      env: {
        PATH: `${made.bin}:${previousPath ?? ''}`,
        SOTY_MACOS_TRUST_POLICY: 'adhoc-pre-048',
        ...env
      },
      binding,
      journal,
      allowRemote: true
    });
    expect(await adapter.execute('publish')).toMatchObject({ ok: true });
    // The manifest is signed; what follows the signing is not this test's business.
    await Promise.resolve(adapter.execute('manifest')).catch(() => null);
    return (await made.calls()).filter(call => call.startsWith('node sign-release-manifest.mjs'));
  }

  itRequiring(
    posixReleaseHost,
    'signs the descriptors into the manifest, and leaves them out when updates are disabled',
    async () => {
      const offered = await published({});
      expect(offered).toHaveLength(3);
      expect(offered.filter(call => call.includes('--native-update'))).toHaveLength(2);
      expect(offered.find(call => call.includes('windows-x64'))).not.toContain('--native-update');

      // The owner's word, with the descriptors of an earlier attempt still lying there.
      const withheld = await published({ SOTY_NATIVE_UPDATES: 'disabled' });
      expect(withheld).toHaveLength(3);
      expect(withheld.some(call => call.includes('--native-update'))).toBe(false);
    },
    60_000
  );
});

describe('a Mac package that stopped halfway is finished, not started again', () => {
  async function seal(file: string, content: string) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
    await writeFile(`${file}.sha256`, `${sha256(content)}  ${file.split('/').at(-1)}\n`);
  }

  itRequiring(
    posixReleaseHost,
    'keeps a sealed archive, sets an unfinished image aside and makes only what is missing',
    async () => {
      const made = await fixture();
      const arm = macosPaths(made.root, 'production', 'arm64');
      const intel = macosPaths(made.root, 'production', 'x64');
      const armImage = join(arm.root, releaseArtifactName('macos-arm64', version));
      const intelImage = join(intel.root, releaseArtifactName('macos-x64', version));
      // ARM: the archive is finished, the image was interrupted before its digest.
      await seal(armImage.replace(/\.dmg$/u, '.zip'), 'arm archive');
      await mkdir(arm.app, { recursive: true });
      await writeFile(armImage, 'half an image');
      // Intel: both finished by an earlier attempt.
      await seal(intelImage.replace(/\.dmg$/u, '.zip'), 'intel archive');
      await seal(intelImage, 'intel image');

      expect(await made.adapter.execute('macos_package')).toMatchObject({ ok: true });
      const npm = (await made.calls()).filter(call => call.startsWith('npm '));
      // `package:mac` refuses an archive that exists; it is not asked.
      expect(npm).toEqual(['npm run package:dmg -- --arch=arm64']);
      expect(existsSync(armImage)).toBe(false);
      expect(
        (await made.events()).find(event => event.type === 'artifact_discarded')?.payload
      ).toMatchObject({ stepId: 'macos_package', artifact: expect.stringContaining('.dmg') });
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'stops with the reason when the archive is sealed but its app is gone',
    async () => {
      const made = await fixture();
      const arm = macosPaths(made.root, 'production', 'arm64');
      await seal(
        join(arm.root, releaseArtifactName('macos-arm64', version)).replace(/\.dmg$/u, '.zip'),
        'arm archive'
      );
      // Intel is finished, so nothing here has a reason to build.
      const intelImage = join(
        macosPaths(made.root, 'production', 'x64').root,
        releaseArtifactName('macos-x64', version)
      );
      await seal(intelImage.replace(/\.dmg$/u, '.zip'), 'intel archive');
      await seal(intelImage, 'intel image');
      const result = await made.adapter.execute('macos_package');
      expect(result).toMatchObject({ ok: false, error: { code: 'GATE_FAILED' } });
      expect(result.error.subject).toContain('MACOS_PACKAGE_INCOMPLETE');
      expect((await made.calls()).filter(call => call.startsWith('npm '))).toEqual([]);
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'records each part of the packaging, and the wait for Apple as cloud time',
    async () => {
      const made = await fixture();
      expect(await made.adapter.execute('macos_package')).toMatchObject({ ok: true });
      const parts = (await made.events())
        .filter(event => event.type === 'substep_started')
        .map(event => `${event.payload.substepId} ${event.payload.where} ${event.payload.load}`);
      // No stamp came back from the shared build, so the targets go one after the other.
      expect(parts).toEqual([
        'mac-build mac high',
        'package-mac-arm64 mac high',
        'notarize-app-arm64 cloud low',
        'seal-app-arm64 mac medium',
        'package-dmg-arm64 mac high',
        'package-mac-x64 mac high',
        'notarize-app-x64 cloud low',
        'seal-app-x64 mac medium',
        'package-dmg-x64 mac high'
      ]);
      // Every part that was opened was closed, in the same order, with its place.
      const closed = (await made.events()).filter(event => event.type === 'substep_completed');
      expect(closed.map(event => event.payload.substepId)).toEqual(
        parts.map(part => part.split(' ')[0])
      );
      for (const event of closed) {
        expect(event.payload).toMatchObject({ stepId: 'macos_package', ok: true });
        expect(typeof event.payload.durationMs).toBe('number');
        expect(['mac', 'cloud']).toContain(event.payload.where);
      }
      // Without a stamp nobody is told to skip a build.
      expect((await made.calls()).some(call => call.endsWith('[stamp]'))).toBe(false);
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'builds once for both targets and starts the second while Apple has the first',
    async () => {
      const made = await fixture();
      await writeFile(join(made.root, 'stamp-enabled'), '');
      expect(await made.adapter.execute('macos_package')).toMatchObject({ ok: true });
      const npm = (await made.calls()).filter(call => call.startsWith('npm '));
      // One build, and every packager told it may rely on it.
      expect(npm[0]).toBe('npm run package:mac:prepare');
      expect(npm.filter(call => call.includes('package:mac:prepare'))).toHaveLength(1);
      expect(npm.slice(1).every(call => call.endsWith('[stamp]'))).toBe(true);
      // Intel starts inside ARM's wait for the notary, not after ARM's image.
      expect(npm.indexOf('npm run package:mac -- --arch=x64 [stamp]')).toBeGreaterThan(
        npm.indexOf('npm run package:mac -- --arch=arm64 [stamp]')
      );
      expect(npm.indexOf('npm run package:mac -- --arch=x64 [stamp]')).toBeLessThan(
        npm.indexOf('npm run package:dmg -- --arch=arm64 [stamp]')
      );
      expect(npm).toContain('npm run package:dmg -- --arch=x64 [stamp]');
      const started = (await made.events())
        .filter(event => event.type === 'substep_started')
        .map(event => event.payload.substepId);
      expect(started.indexOf('package-mac-x64')).toBe(started.indexOf('notarize-app-arm64') + 1);
      // Whatever overlapped, each part that opened also closed.
      const closed = (await made.events())
        .filter(event => event.type === 'substep_completed')
        .map(event => event.payload.substepId);
      expect([...closed].sort()).toEqual([...started].sort());
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'does not start the second target when the first fails before reaching Apple',
    async () => {
      const made = await fixture();
      await writeFile(join(made.root, 'stamp-enabled'), '');
      await writeFile(join(made.root, 'fail---arch=arm64'), '');
      const result = await made.adapter.execute('macos_package');
      expect(result).toMatchObject({ ok: false, error: { code: 'GATE_FAILED' } });
      expect(result.error.subject).toContain('SIGN_FAILED');
      expect((await made.calls()).some(call => call.includes('--arch=x64'))).toBe(false);
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'goes back to one target after the other, each building for itself, when told to',
    async () => {
      const made = await fixture();
      await writeFile(join(made.root, 'stamp-enabled'), '');
      const adapter = await createStepAdapter({
        runId,
        version,
        sourceSha,
        cwd: made.root,
        env: {
          PATH: `${made.bin}:${previousPath ?? ''}`,
          SOTY_MACOS_TRUST_POLICY: 'adhoc-pre-048',
          SOTY_RELEASE_MACOS_BUILD: 'local',
          SOTY_RELEASE_MACOS_SERIAL: '1'
        },
        binding,
        allowRemote: false
      });
      expect(await adapter.execute('macos_package')).toMatchObject({ ok: true });
      expect((await made.calls()).filter(call => call.startsWith('npm '))).toEqual([
        'npm run package:mac -- --arch=arm64',
        'npm run package:dmg -- --arch=arm64',
        'npm run package:mac -- --arch=x64',
        'npm run package:dmg -- --arch=x64'
      ]);
    },
    30_000
  );
});

describe('one build serves both targets only with proof it is the build that was checked', () => {
  const wrapper = resolve('scripts/package-macos.mjs');
  const node = (root: string, args: string[], env: Record<string, string> = {}) =>
    spawnSync(process.execPath, [wrapper, ...args], {
      cwd: root,
      env: { ...process.env, ...env },
      encoding: 'utf8'
    });
  async function packaging() {
    const made = await fixture();
    for (const name of ['zsh'])
      await writeFile(
        join(made.bin, name),
        `#!/bin/sh\necho "${name} $*" >> ${join(made.root, 'calls.log')}\nexit 0\n`
      ).then(() => chmod(join(made.bin, name), 0o755));
    for (const script of ['verify-release.mjs', 'verify-beta-promotion.mjs'])
      await writeFile(
        join(made.root, 'scripts', script),
        `import { appendFileSync } from 'node:fs';\n` +
          `appendFileSync(${JSON.stringify(join(made.root, 'calls.log'))}, 'node ${script} ' + process.argv.slice(2).join(' ') + '\\n');\n`
      );
    await mkdir(join(made.root, 'apps/web/dist'), { recursive: true });
    await writeFile(join(made.root, 'apps/web/dist/index.html'), '<html>built</html>');
    // The stamp asks git which commit this is; that is not packaging work.
    const calls = async () => (await made.calls()).filter(call => !call.startsWith('git '));
    return { ...made, calls };
  }
  const prelude = [
    'npm run build',
    'node verify-release.mjs --mode=candidate',
    'npm run verify:team-production',
    'node verify-beta-promotion.mjs '
  ];

  itRequiring(
    posixReleaseHost,
    'stamps what it built and checked, and a packager holding the stamp only packages',
    async () => {
      const made = await packaging();
      const stamp = join(made.root, BUILD_STAMP_FILE);
      expect(node(made.root, ['production-prepare']).status).toBe(0);
      expect(await made.calls()).toEqual(prelude);
      const written = await verifyBuildStamp(made.root, stamp);
      expect(written).toMatchObject({ schemaVersion: 1, sourceSha });
      expect(written.gates).toEqual([
        'npm run build',
        'node scripts/verify-release.mjs --mode=candidate',
        'npm run verify:team-production',
        'node scripts/verify-beta-promotion.mjs'
      ]);

      const packaged = node(made.root, ['production', '--arch=x64'], {
        SOTY_PACKAGE_BUILD_STAMP: stamp
      });
      expect(packaged.status).toBe(0);
      // Nothing was built or asked again; only the packager ran.
      expect((await made.calls()).slice(prelude.length)).toEqual([
        'zsh scripts/package-mac.sh --arch=x64'
      ]);
      const imaged = node(made.root, ['production-dmg'], { SOTY_PACKAGE_BUILD_STAMP: stamp });
      expect(imaged.status).toBe(0);
      expect((await made.calls()).at(-1)).toBe('zsh scripts/package-dmg.sh --arch=arm64');
    },
    60_000
  );

  itRequiring(
    posixReleaseHost,
    'refuses a build that changed after it was checked, and never rebuilds over it',
    async () => {
      const made = await packaging();
      const stamp = join(made.root, BUILD_STAMP_FILE);
      expect(node(made.root, ['production-prepare']).status).toBe(0);
      // Somebody else built into the same directory -- a beta bundle, say.
      await writeFile(join(made.root, 'apps/web/dist/index.html'), '<html>beta</html>');
      const before = (await made.calls()).length;
      const refused = node(made.root, ['production', '--arch=arm64'], {
        SOTY_PACKAGE_BUILD_STAMP: stamp
      });
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain('PACKAGE_BUILD_STAMP_MISMATCH');
      expect((await made.calls()).length).toBe(before);
      await expect(verifyBuildStamp(made.root, stamp)).rejects.toThrow(
        'PACKAGE_BUILD_STAMP_MISMATCH'
      );
      // A new file is a change too, and a stamp that is not there is not a stamp.
      await writeFile(join(made.root, 'apps/web/dist/index.html'), '<html>built</html>');
      await expect(verifyBuildStamp(made.root, stamp)).resolves.toBeTruthy();
      await writeFile(join(made.root, 'apps/web/dist/extra.js'), '');
      await expect(verifyBuildStamp(made.root, stamp)).rejects.toThrow('MISMATCH');
      await expect(verifyBuildStamp(made.root, join(made.root, 'absent.json'))).rejects.toThrow(
        'PACKAGE_BUILD_STAMP_UNREADABLE'
      );
    },
    60_000
  );

  itRequiring(
    posixReleaseHost,
    'builds and checks for itself, as it always did, when handed no stamp',
    async () => {
      const made = await packaging();
      expect(node(made.root, ['production', '--arch=arm64']).status).toBe(0);
      expect(await made.calls()).toEqual([...prelude, 'zsh scripts/package-mac.sh --arch=arm64']);
    },
    60_000
  );
});

describe('the hosted workflow builds beside the validation and seals after it', () => {
  it('lets nothing leave the run before the validation and the build have both passed', async () => {
    const workflow = await readFile('.github/workflows/release-windows.yml', 'utf8');
    const build = workflow.slice(workflow.indexOf('\n  build:\n'), workflow.indexOf('\n  seal:\n'));
    const seal = workflow.slice(workflow.indexOf('\n  seal:\n'));
    expect(build.length).toBeGreaterThan(0);
    expect(seal.length).toBeGreaterThan(0);
    // The build no longer waits for the suite...
    expect(build).not.toMatch(/^ {4}needs:/mu);
    // ...and what the release reads exists only once both are green.
    expect(seal).toContain('needs: [validate-static, validate-suite, build]');
    expect(build).not.toContain('name: windows-release-evidence');
    expect(seal).toContain('name: windows-release-evidence');
    expect(build).not.toContain('gh release upload');
    expect(seal).toContain('gh release upload');
    // The published bytes are checked against the record before they are attached.
    expect(seal.indexOf('sha256sum')).toBeGreaterThan(-1);
    expect(seal.indexOf('sha256sum')).toBeLessThan(seal.indexOf('gh release upload'));
    // The artifact the runner attaches from is still the build's own.
    expect(build).toContain('name: windows-installer');
  });

  it('runs the suite as four jobs of two shards and never cancels one for another', async () => {
    const workflow = await readFile('.github/workflows/release-windows.yml', 'utf8');
    expect(workflow).toContain("shards: ['1,2', '3,4', '5,6', '7,8']");
    expect(workflow).toContain('fail-fast: false');
    // Given to a source that reads it, and to no other
    // (tests/release-windows-suite-plan.test.ts).
    expect(workflow).toContain(
      "SOTY_SUITE_SHARDS: ${{ steps.plan.outputs.runs == 'shards' && matrix.shards || '' }}"
    );
    // A build-only run of one release does not queue behind another's.
    expect(workflow).toMatch(
      /group: \$\{\{ inputs\.publish && 'release-windows-publish' \|\| format\(/u
    );
  });

  it('keeps the media packages between runs without letting the cache cost a run', async () => {
    const workflow = await readFile('.github/workflows/release-windows.yml', 'utf8');
    const suite = workflow.slice(
      workflow.indexOf('\n  validate-suite:\n'),
      workflow.indexOf('\n  build:\n')
    );
    const step = (name: string) => {
      const from = suite.indexOf(`      - name: ${name}\n`);
      expect(from, name).toBeGreaterThan(-1);
      const next = suite.indexOf('\n      - ', from + 1);
      return suite.slice(from, next === -1 ? undefined : next);
    };
    // One slow mirror made one job of four the length of the whole run.
    for (const name of [
      'Restore the media test packages',
      'Keep the media test packages for the next run'
    ]) {
      expect(step(name)).toContain('continue-on-error: true');
      expect(step(name)).toContain('path: ~/apt-archives');
    }
    // Four jobs saving one key at once is three warnings; the first job saves.
    expect(step('Keep the media test packages for the next run')).toContain(
      "if: matrix.shards == '1,2' && steps.media.outputs.key != ''"
    );
    expect(suite).toMatch(/\n {8}shards: \['1,2', /u);
    const install = step('Install media test dependencies');
    expect(install).toContain('-o Dir::Cache::Archives="$archives"');
    // The install that always worked is still there when the kept files are no use.
    expect(install).toMatch(
      /\|\|\n\s+sudo apt-get install --yes --no-install-recommends ffmpeg libarchive-tools\n/u
    );
    // A test that needed its retry is named on the run's page, green or red.
    const flaky = step('Name the tests that passed only on retry');
    expect(flaky).toContain('if: always()');
    expect(flaky).toContain("grep ' FLAKY ' verification-progress.log");
    expect(suite.indexOf('      - name: Verify\n')).toBeLessThan(
      suite.indexOf('      - name: Name the tests that passed only on retry\n')
    );
  });
});

describe('what a signed release needs at its end is asked at its beginning', () => {
  itRequiring(
    posixReleaseHost,
    'refuses in `prepare`, before anything is built, when the signing inputs are missing',
    async () => {
      const made = await fixture();
      // The default policy is developer-id, and nothing here names an identity.
      const adapter = await createStepAdapter({
        runId,
        version,
        sourceSha,
        cwd: made.root,
        // The identity is looked for here only when the Mac packages are built here.
        env: { PATH: `${made.bin}:${previousPath ?? ''}`, SOTY_RELEASE_MACOS_BUILD: 'local' },
        binding,
        allowRemote: false
      });
      const result = await adapter.execute('prepare');
      expect(result).toMatchObject({ ok: false, error: { code: 'GATE_FAILED' } });
      expect(result.error.subject).toContain('MACOS_TRUST_INPUTS_MISSING');
      expect((await made.calls()).filter(call => call.startsWith('npm '))).toEqual([]);
      // With the owner's explicit pre-048 policy the step builds as it always did.
      expect(await made.adapter.execute('prepare')).toMatchObject({ ok: true });
      expect((await made.calls()).filter(call => call.startsWith('npm '))).toEqual([
        'npm run build -w @video-compressor/shared'
      ]);
    },
    30_000
  );
});
