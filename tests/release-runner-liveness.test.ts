import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { startSupervisedWorker, waitForWorkerReady } from '../scripts/lib/release/supervisor.mjs';
import { workerHealth, writeWorkerExit } from '../scripts/lib/release/worker-health.mjs';
import {
  activeReleaseMode,
  enterReleaseMode,
  leaveReleaseMode,
  releaseModeFile,
  writeCurrentRelease
} from '../scripts/lib/release/release-mode.mjs';
import {
  boundedWait,
  exclusiveFromEnvironment,
  exclusiveVerdict
} from '../scripts/lib/release/worker-admission.mjs';
import {
  checkGitHub,
  checkPower,
  checkSigning,
  checkSupabase,
  keepAwake
} from '../scripts/lib/release/unattended.mjs';
import { checkDmgVolumes } from '../scripts/lib/release/preflight-env.mjs';
import { admission } from '../scripts/lib/release/resources.mjs';
import { bumpFiles } from '../scripts/release-bump-version.mjs';
import { itRequiring, requirePlatform } from './support/requires.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

const posix = requirePlatform('darwin', 'linux');

describe('a worker that dies is seen, with its reason', () => {
  itRequiring(
    posix,
    'keeps the worker output and reports a death before ready with its last line',
    async () => {
      const directory = await mkdtemp(join(tmpdir(), 'liveness-supervisor-'));
      try {
        const script = join(directory, 'worker.mjs');
        await writeFile(
          script,
          "process.stderr.write('RELEASE_WORKTREE_DEPENDENCIES_DIFFER\\n'); process.exit(2);\n"
        );
        const logFile = join(directory, 'worker.log');
        const worker = startSupervisedWorker({
          workerPath: script,
          cwd: directory,
          env: process.env,
          logFile
        });
        await expect(
          waitForWorkerReady(join(directory, 'ready.json'), 'run', 10_000, {
            pid: worker.pid,
            logFile,
            exited: worker.exited
          })
        ).rejects.toThrow(/WORKER_EXITED_BEFORE_READY: RELEASE_WORKTREE_DEPENDENCIES_DIFFER/u);
        expect(await readFile(logFile, 'utf8')).toContain('RELEASE_WORKTREE_DEPENDENCIES_DIFFER');
      } finally {
        await removeTemporaryDirectory(directory);
      }
    },
    20_000
  );

  it('calls a run dead after a minute of silence, and names why', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'liveness-health-'));
    try {
      const now = Date.parse('2026-12-07T12:00:00Z');
      const beat = (secondsAgo: number) =>
        writeFile(
          join(directory, 'worker-heartbeat.json'),
          JSON.stringify({
            runId: 'run',
            identity: { pid: 4242 },
            observedAt: new Date(now - secondsAgo * 1000).toISOString(),
            currentStep: 'macos_package'
          })
        );
      const alive = () => true;
      await beat(10);
      expect(workerHealth(directory, { state: 'running', now, isAlive: alive })).toMatchObject({
        verdict: 'alive',
        alive: true,
        currentStep: 'macos_package'
      });
      await beat(90);
      expect(workerHealth(directory, { state: 'running', now, isAlive: alive })).toMatchObject({
        verdict: 'dead',
        reason: 'no heartbeat for 90 s'
      });
      // The log's last line beats a guess.
      await writeFile(join(directory, 'worker.log'), 'building\nnpm ERR! ENOSPC\n');
      expect(workerHealth(directory, { state: 'running', now, isAlive: alive }).reason).toBe(
        'npm ERR! ENOSPC'
      );
      // A fresh heartbeat whose process is gone is dead too.
      await beat(5);
      expect(
        workerHealth(directory, { state: 'running', now, isAlive: () => false })
      ).toMatchObject({
        verdict: 'dead'
      });
      // The worker's own last word beats both.
      writeWorkerExit(directory, {
        runId: 'run',
        exitCode: 2,
        reason: 'release-worker cannot act on this run: X'
      });
      expect(workerHealth(directory, { state: 'running', isAlive: alive })).toMatchObject({
        verdict: 'dead',
        reason: 'release-worker cannot act on this run: X'
      });
      // A finished run is stopped, not dead.
      expect(workerHealth(directory, { state: 'completed', isAlive: alive }).verdict).toBe(
        'stopped'
      );
    } finally {
      await removeTemporaryDirectory(directory);
    }
  });
});

describe('release mode', () => {
  it('is held by a live owner only and released only by it', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'liveness-mode-'));
    const env = { SOTY_RELEASE_MODE_FILE: join(directory, 'mode.json') };
    try {
      enterReleaseMode({ runId: 'run', phase: 'beta_package' }, env);
      expect(activeReleaseMode(env)).toMatchObject({
        runId: 'run',
        pid: process.pid,
        phase: 'beta_package'
      });
      expect(leaveReleaseMode({ runId: 'someone-else' }, env)).toBe(false);
      expect(activeReleaseMode(env)).not.toBeNull();
      expect(leaveReleaseMode({ runId: 'run' }, env)).toBe(true);
      expect(activeReleaseMode(env)).toBeNull();
      // A crashed owner's record is not a release.
      enterReleaseMode({ runId: 'run', pid: 4_194_304 }, env);
      expect(activeReleaseMode(env)).toBeNull();
    } finally {
      await removeTemporaryDirectory(directory);
    }
  });

  it('never claims the machine-wide files from inside a test run', async () => {
    expect(releaseModeFile({ VITEST: 'true' })).toBeNull();
    expect(releaseModeFile({})).toBe('/tmp/soty-release-mode.json');
    const directory = await mkdtemp(join(tmpdir(), 'liveness-pointer-'));
    try {
      const global = join(directory, 'global.json');
      // A real production release; the test's temporary root stands in for
      // release/automation, so no directory counts as scratch here.
      writeCurrentRelease(
        {
          runId: 'run',
          runDirectory: join(directory, 'run'),
          runnerRoot: directory,
          state: 'queued',
          targetKind: 'production'
        },
        { SOTY_RELEASE_CURRENT_FILE: global },
        { scratchRoots: [] }
      );
      expect(
        JSON.parse(await readFile(join(directory, 'current-release.json'), 'utf8'))
      ).toMatchObject({
        runId: 'run',
        state: 'queued'
      });
      expect(JSON.parse(await readFile(global, 'utf8'))).toMatchObject({
        schemaVersion: 1,
        runId: 'run'
      });
      writeCurrentRelease(
        {
          runId: 'other',
          runDirectory: directory,
          runnerRoot: directory,
          targetKind: 'production'
        },
        { VITEST: 'true' },
        { scratchRoots: [] }
      );
      expect(existsSync(global)).toBe(true);
      expect(JSON.parse(await readFile(global, 'utf8')).runId).toBe('run');
    } finally {
      await removeTemporaryDirectory(directory);
    }
  });
});

describe('the resource gate does not wait forever', () => {
  const profile = {
    maxCpuPercent: 50,
    ramReserveBytes: 1,
    diskReserveBytes: 1,
    maxSwapGrowthBytes: 1e9
  };
  const sample = {
    cpuPercent: 10,
    availableBytes: 8e9,
    pressure: 'normal',
    swapGrowthBytes: 0,
    diskFreeBytes: 20e9,
    thermal: 'nominal',
    observedAt: new Date().toISOString()
  };

  it("starts on 'warn' memory pressure and stops on 'critical'", () => {
    expect(admission({ ...sample, pressure: 'warn' }, profile)).toEqual({ ok: true });
    expect(admission({ ...sample, pressure: 'critical' }, profile)).toMatchObject({
      ok: false,
      reason: 'RESOURCE_BUSY'
    });
  });

  it('waits within the bound, then goes, except for short disk or critical pressure', () => {
    const busy = {
      reason: 'RESOURCE_WAIT',
      code: 'RESOURCE_BUSY',
      detail: 'cpu 80% is over the 50% ceiling'
    };
    expect(boundedWait(busy, 60_000, 20 * 60_000)).toBe('wait');
    expect(boundedWait(busy, 20 * 60_000, 20 * 60_000)).toBe('override');
    expect(
      boundedWait(
        { code: 'RESOURCE_INSUFFICIENT', detail: 'ram 2.00 GiB available, 4.00 GiB needed' },
        21 * 60_000,
        20 * 60_000
      )
    ).toBe('override');
    expect(
      boundedWait(
        { code: 'RESOURCE_INSUFFICIENT', detail: 'disk 2.00 GiB free, 5.00 GiB needed' },
        21 * 60_000,
        20 * 60_000
      )
    ).toBe('fail');
    expect(
      boundedWait(
        { code: 'RESOURCE_BUSY', detail: 'memory pressure is critical' },
        99 * 60_000,
        20 * 60_000
      )
    ).toBe('wait');
  });
});

describe('the version bump', () => {
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  const files = (from: string) => ({
    'package.json': json({ name: 'root', version: from }),
    'apps/agent/package.json': json({
      version: from,
      dependencies: { '@video-compressor/shared': from }
    }),
    'apps/web/package.json': json({
      version: from,
      dependencies: { '@video-compressor/shared': from }
    }),
    'packages/shared/package.json': json({ version: from }),
    'package-lock.json': json({
      name: 'root',
      version: from,
      packages: {
        '': { version: from },
        'apps/agent': { version: from, dependencies: { '@video-compressor/shared': from } },
        'apps/web': { version: from, dependencies: { '@video-compressor/shared': from } },
        'packages/shared': { version: from },
        // The dependency the 1.8.1 text replace moved by accident.
        'node_modules/wasm-feature-detect': { version: from }
      }
    }),
    'packages/shared/src/release.ts': `export const PRODUCT_VERSION = '${from}';\nexport const BUNDLE_VERSION = '${from}';\nexport const BUILD_NUMBER = '109';\n`
  });

  it('moves the named keys and leaves an unrelated package at the same version alone', () => {
    const { files: next, changes } = bumpFiles(files('1.8.0'), { from: '1.8.0', to: '1.8.1' });
    expect(changes).toHaveLength(16);
    const lock = JSON.parse(next['package-lock.json']);
    expect(lock.packages['node_modules/wasm-feature-detect'].version).toBe('1.8.0');
    expect(lock.packages['apps/web'].dependencies['@video-compressor/shared']).toBe('1.8.1');
    expect(next['packages/shared/src/release.ts']).toContain("BUILD_NUMBER = '110'");
    // Running it again changes nothing.
    expect(bumpFiles(next, { from: '1.8.1', to: '1.8.1' }).changes).toEqual([]);
  });

  it('refuses a key holding something unexpected, and a file it would reformat', () => {
    const odd = files('1.8.0');
    odd['apps/web/package.json'] = json({
      version: '1.7.9',
      dependencies: { '@video-compressor/shared': '1.8.0' }
    });
    expect(() => bumpFiles(odd, { from: '1.8.0', to: '1.8.1' })).toThrow(/BUMP_KEY_UNEXPECTED/u);
    const tabbed = files('1.8.0');
    tabbed['package.json'] = JSON.stringify({ name: 'root', version: '1.8.0' }, null, '\t');
    expect(() => bumpFiles(tabbed, { from: '1.8.0', to: '1.8.1' })).toThrow(/BUMP_FORMAT_UNKNOWN/u);
  });
});

describe('a night run asks for nothing', () => {
  it('takes the machine in exclusive mode, except for critical pressure or short disk', () => {
    const profile = { diskReserveBytes: 5 * 1024 ** 3 };
    const classProfile = { diskBytes: 1024 ** 3 };
    expect(exclusiveVerdict(null, profile, classProfile)).toBe('wait');
    expect(exclusiveVerdict({ pressure: 'warn', diskFreeBytes: 50e9 }, profile, classProfile)).toBe(
      'go'
    );
    expect(
      exclusiveVerdict({ pressure: 'critical', diskFreeBytes: 50e9 }, profile, classProfile)
    ).toBe('wait');
    expect(
      exclusiveVerdict({ pressure: 'normal', diskFreeBytes: 2e9 }, profile, classProfile)
    ).toBe('fail');
    expect(exclusiveFromEnvironment({})).toBe(true);
    expect(exclusiveFromEnvironment({ SOTY_RELEASE_EXCLUSIVE: '0' })).toBe(false);
  });

  it('turns a Keychain dialog into a refusal with the click that fixes it', async () => {
    const env = { SOTY_SIGNING_IDENTITY: 'Developer ID Application: X (ABCDEFGHIJ)' };
    const trust = async () => ({ checked: true });
    const hung = async () => {
      throw Object.assign(new Error('timed out'), { killed: true });
    };
    const refused = await checkSigning({ env, run: hung as never, trust });
    expect(refused).toMatchObject({ ok: false, id: 'signing' });
    expect(refused.fix).toContain('Always Allow');
    expect(
      await checkSigning({ env, run: (async () => ({ stdout: '' })) as never, trust })
    ).toMatchObject({
      ok: true
    });
    const expired = async () => {
      throw new Error('MACOS_TRUST_NOTARY_PROFILE_INVALID: soty');
    };
    expect(await checkSigning({ env, run: hung as never, trust: expired })).toMatchObject({
      ok: false,
      fix: expect.stringContaining('notarytool store-credentials')
    });
  });

  it('names gh, Supabase and power problems without blocking on a flaky network', async () => {
    const failing = async () => {
      throw new Error('not logged in');
    };
    expect(await checkGitHub({ env: {}, run: failing as never })).toMatchObject({ ok: false });
    expect(
      await checkPower({
        run: (async () => ({ stdout: "Now drawing from 'Battery Power'" })) as never
      })
    ).toMatchObject({
      ok: true,
      severity: 'warning'
    });
    const directory = await mkdtemp(join(tmpdir(), 'liveness-supabase-'));
    try {
      await mkdir(join(directory, 'config/keys'), { recursive: true });
      await writeFile(
        join(directory, 'config/keys/supabase-release-cli.env'),
        'SUPABASE_ACCESS_TOKEN=sbp_x\n'
      );
      const answer = (status: number) => async () => new Response('[]', { status });
      expect(await checkSupabase({ roots: [directory], fetchImpl: answer(401) })).toMatchObject({
        ok: false
      });
      expect(await checkSupabase({ roots: [directory], fetchImpl: answer(200) })).toMatchObject({
        ok: true
      });
      expect(
        await checkSupabase({
          roots: [directory],
          fetchImpl: async () => {
            throw new Error('offline');
          }
        })
      ).toMatchObject({ ok: true, severity: 'warning' });
    } finally {
      await removeTemporaryDirectory(directory);
    }
    // Tests never keep the machine awake.
    expect(keepAwake(process.pid, { env: { VITEST: 'true' }, platform: 'darwin' })).toBeNull();
  });

  it("detaches only the build's own scratch DMG, and only when nothing is packaging", async () => {
    const scratch = {
      imagePath: '/x/release/macos/production/arm64/Soty-rw.dmg',
      mountPoints: ['/Volumes/Soty'],
      devices: ['/dev/disk9', '/dev/disk9s1']
    };
    const installer = {
      imagePath: '/Users/o/Downloads/Soty-1.8.1.dmg',
      mountPoints: ['/Volumes/Soty-x64'],
      devices: ['/dev/disk8']
    };
    const detached: string[] = [];
    const detach = (device: string) => {
      detached.push(device);
      return true;
    };
    const env = { SOTY_RELEASE_MODE_FILE: join(tmpdir(), `absent-${process.pid}.json`) };
    const cleaned = await checkDmgVolumes({
      runId: 'run',
      env,
      images: () => [scratch],
      packaging: () => false,
      detach
    });
    expect(cleaned).toMatchObject({ ok: true });
    expect(detached).toEqual(['/dev/disk9']);

    detached.length = 0;
    const busy = await checkDmgVolumes({
      runId: 'run',
      env,
      images: () => [scratch],
      packaging: () => true,
      detach,
      recorded: () => false
    });
    expect(busy).toMatchObject({ ok: false });
    expect(detached).toEqual([]);

    const foreign = await checkDmgVolumes({
      runId: 'run',
      env,
      images: () => [installer],
      packaging: () => false,
      detach,
      recorded: () => false
    });
    expect(foreign).toMatchObject({ ok: false, fix: expect.stringContaining('hdiutil detach') });
    expect(detached).toEqual([]);

    // With the window recorded, packaging asks Finder nothing: a taken name is said, not refused.
    const asked: string[] = [];
    const recordedWindow = await checkDmgVolumes({
      runId: 'run',
      env,
      images: () => [installer],
      packaging: () => false,
      detach,
      recorded: volume => {
        asked.push(volume);
        return true;
      }
    });
    expect(recordedWindow).toMatchObject({ ok: true, severity: 'warning' });
    expect(asked).toEqual(['Soty-x64']);
  });
});

describe('room for the Mac step on the internal disk', () => {
  it('warns, never refuses, when the internal disk is short', async () => {
    const { checkMacScratch } = await import('../scripts/lib/release/preflight-env.mjs');
    const GiB = 1024 ** 3;
    const roomy = await checkMacScratch({
      env: {},
      platform: 'darwin',
      freeBytes: async () => 8 * GiB
    });
    expect(roomy).toMatchObject({ ok: true, severity: 'info' });
    const short = await checkMacScratch({
      env: {},
      platform: 'darwin',
      freeBytes: async () => 2 * GiB
    });
    expect(short).toMatchObject({ ok: true, severity: 'warning' });
    expect(short.message).toContain('повільним шляхом');
    const off = await checkMacScratch({
      env: { SOTY_RELEASE_MAC_SCRATCH: 'off' },
      platform: 'darwin',
      freeBytes: async () => {
        throw new Error('not asked');
      }
    });
    expect(off).toMatchObject({ ok: true, severity: 'info' });
  });
});

describe('the load timeline', () => {
  it('records a gate reading under the names the monitor reads', async () => {
    const { resourceSample } = await import('../scripts/release-worker.mjs');
    const line = resourceSample(
      {
        observedAt: '2026-12-07T23:10:30.000Z',
        cpuPercent: 71.6,
        pressure: 'warn',
        availableBytes: 3e9,
        swapGrowthBytes: 0,
        diskFreeBytes: 4e11,
        thermal: 'nominal'
      },
      { currentStep: 'macos_package', state: 'running' }
    );
    expect(line).toMatchObject({
      schemaVersion: 1,
      sampledAt: '2026-12-07T23:10:30.000Z',
      stepId: 'macos_package',
      cpuPercent: 72,
      memoryPressure: 'warn',
      availableRamBytes: 3e9
    });
    expect(typeof line.load1).toBe('number');
  });
});

describe('release priority', () => {
  it('settles an exclusive release at a small niceness and never tries to raise priority', async () => {
    const { settleReleasePriority } = await import('../scripts/release-worker.mjs');
    let current = 0;
    const os = {
      getPriority: () => current,
      setPriority: (value: number) => {
        current = value;
      }
    };
    expect(settleReleasePriority({}, os)).toEqual({ from: 0, to: 5, exclusive: true });
    current = 15;
    expect(settleReleasePriority({}, os)).toEqual({ from: 15, to: 15, exclusive: true });
    current = 0;
    expect(settleReleasePriority({ SOTY_RELEASE_EXCLUSIVE: '0' }, os)).toEqual({
      from: 0,
      to: 0,
      exclusive: false
    });
  });
});

describe('the substep now', () => {
  it('is the newest unpaired substep_started in the journal tail', async () => {
    const { currentSubstep } = await import('../scripts/lib/release/worker-health.mjs');
    const directory = await mkdtemp(join(tmpdir(), 'liveness-substep-'));
    try {
      const journal = join(directory, 'journal.ndjson');
      const line = (type: string, payload: object) => `${JSON.stringify({ type, payload })}\n`;
      await writeFile(
        journal,
        line('step_started', { stepId: 'macos_package' }) +
          line('substep_started', { stepId: 'macos_package', substepId: 'arm64' }) +
          line('substep_completed', { stepId: 'macos_package', substepId: 'arm64' }) +
          line('substep_started', { stepId: 'macos_package', substepId: 'x64' })
      );
      expect(currentSubstep(journal)).toEqual({ stepId: 'macos_package', substepId: 'x64' });
      await writeFile(
        journal,
        line('substep_started', { stepId: 'macos_package', substepId: 'x64' }) +
          line('step_completed', { stepId: 'macos_package' })
      );
      expect(currentSubstep(journal)).toBeNull();
      expect(currentSubstep(join(directory, 'absent.ndjson'))).toBeNull();
    } finally {
      await removeTemporaryDirectory(directory);
    }
  });
});

describe('the Mac build on GitHub, asked at start', () => {
  const answer = (stdout: string) => async () => ({ stdout, stderr: '' });

  it('refuses a workflow GitHub does not know or has disabled', async () => {
    const { checkCloudWorkflow } = await import('../scripts/lib/release/cloud-preflight.mjs');
    const list = (state: string) =>
      answer(JSON.stringify([{ path: '.github/workflows/release-macos.yml', state }]));
    expect(
      (await checkCloudWorkflow({ cwd: '/repo', env: {}, run: list('active') as never })).ok
    ).toBe(true);
    expect(
      await checkCloudWorkflow({ cwd: '/repo', env: {}, run: list('disabled_manually') as never })
    ).toMatchObject({ ok: false, fix: 'gh workflow enable release-macos.yml' });
    expect(
      (await checkCloudWorkflow({ cwd: '/repo', env: {}, run: answer('[]') as never })).ok
    ).toBe(false);
  });

  it('refuses an unknown Mac build mode before asking anything', async () => {
    const { inspectUnattended } = await import('../scripts/lib/release/unattended.mjs');
    const checks = await inspectUnattended({
      cwd: '/nowhere',
      roots: [],
      env: { SOTY_RELEASE_MACOS_BUILD: 'locl' }
    });
    expect(checks).toEqual([expect.objectContaining({ id: 'macos-build', ok: false })]);
  });
});

describe('preparing stable.json with the bump', () => {
  const current = `${JSON.stringify(
    {
      schemaVersion: 1,
      channel: 'stable',
      version: '1.8.1',
      buildNumber: '110',
      buildId: '1.8.1+110',
      publishedAt: '2026-12-06T00:00:00.000Z',
      summary: { uk: 'старе', en: 'old' },
      artifacts: {
        'macos-arm64': {
          url: 'https://github.com/o/r/releases/download/v1.8.1/Soty-v1.8.1-macOS-arm64.dmg',
          sha256: 'a'.repeat(64)
        }
      },
      signature: 'sig',
      nativeUpdates: { 'macos-arm64': {} }
    },
    null,
    2
  )}\n`;

  it('moves version, build, date and addresses, and drops what later steps write', async () => {
    const { prepareStable } = await import('../scripts/release-bump-version.mjs');
    const next = JSON.parse(
      prepareStable(current, {
        from: '1.8.1',
        to: '1.8.2',
        build: '111',
        publishedAt: '2026-12-08T00:00:00.000Z',
        summary: { uk: 'нове', en: 'new' }
      })
    );
    expect(next).toMatchObject({
      version: '1.8.2',
      buildNumber: '111',
      buildId: '1.8.2+111',
      publishedAt: '2026-12-08T00:00:00.000Z',
      summary: { uk: 'нове', en: 'new' }
    });
    expect(next.artifacts['macos-arm64']).toEqual({
      url: 'https://github.com/o/r/releases/download/v1.8.2/Soty-v1.8.2-macOS-arm64.dmg',
      sha256: '0'.repeat(64)
    });
    expect(next).not.toHaveProperty('signature');
    expect(next).not.toHaveProperty('nativeUpdates');
  });

  it('refuses to carry the old summary into a new version, or a manifest of another one', async () => {
    const { prepareStable } = await import('../scripts/release-bump-version.mjs');
    const base = {
      from: '1.8.1',
      to: '1.8.2',
      build: '111',
      publishedAt: '2026-12-08T00:00:00.000Z'
    };
    expect(() => prepareStable(current, base)).toThrow('BUMP_SUMMARY_REQUIRED');
    expect(() => prepareStable(current, { ...base, from: '1.7.0' })).toThrow('BUMP_KEY_UNEXPECTED');
  });
});

describe("the owner's FocusBar pointer", () => {
  async function pointer() {
    const dir = await mkdtemp(join(tmpdir(), 'soty-pointer-'));
    const file = join(dir, 'release-current.json');
    return { dir, file, env: { SOTY_RELEASE_CURRENT_FILE: file } as NodeJS.ProcessEnv };
  }
  const realRoot = '/Users/someone/AffSupport/release/automation';

  it('is written only for a real production release, never a sandbox, dry run or rehearsal', async () => {
    const { globalPointerApplies } = await import('../scripts/lib/release/release-mode.mjs');
    expect(globalPointerApplies({ targetKind: 'production', runnerRoot: realRoot })).toBe(true);
    expect(globalPointerApplies({ targetKind: 'sandbox', runnerRoot: realRoot })).toBe(false);
    expect(
      globalPointerApplies({ targetKind: 'production', dryRun: true, runnerRoot: realRoot })
    ).toBe(false);
    expect(
      globalPointerApplies({ targetKind: 'production', runnerRoot: join(tmpdir(), 'rehearsal') })
    ).toBe(false);
    expect(
      globalPointerApplies({ targetKind: 'production', runnerRoot: '/private/tmp/claude/x' })
    ).toBe(false);
  });

  it('a rehearsal writes the runner pointer but not the global one', async () => {
    const { writeCurrentRelease } = await import('../scripts/lib/release/release-mode.mjs');
    const { dir, file, env } = await pointer();
    writeCurrentRelease(
      { runId: 'r1', runDirectory: join(dir, 'r1'), runnerRoot: dir, targetKind: 'production' },
      env
    );
    expect(existsSync(join(dir, 'current-release.json'))).toBe(true);
    expect(existsSync(file)).toBe(false);
  });

  it('goes with a worker that did not complete, and lingers 30 minutes after one that did', async () => {
    const { settleCurrentRelease, readCurrentRelease, CURRENT_RELEASE_LINGER_MS } =
      await import('../scripts/lib/release/release-mode.mjs');
    const { file, env } = await pointer();
    const write = (runId: string) =>
      writeFile(file, JSON.stringify({ schemaVersion: 1, runId, runDirectory: `/runs/${runId}` }));

    await write('other');
    expect(settleCurrentRelease({ runId: 'mine', state: 'failed' }, env)).toBe('untouched');
    expect(existsSync(file)).toBe(true);

    await write('mine');
    expect(settleCurrentRelease({ runId: 'mine', state: 'paused' }, env)).toBe('removed');
    expect(existsSync(file)).toBe(false);

    await write('mine');
    const now = Date.parse('2026-12-07T20:00:00Z');
    expect(settleCurrentRelease({ runId: 'mine', state: 'completed' }, env, now)).toBe('expiring');
    expect(readCurrentRelease(env, now + CURRENT_RELEASE_LINGER_MS - 1)).toMatchObject({
      runId: 'mine',
      state: 'completed'
    });
    expect(readCurrentRelease(env, now + CURRENT_RELEASE_LINGER_MS)).toBeNull();
    expect(existsSync(file)).toBe(false);
  });
});

describe('the verdict, remembered across a resume', () => {
  it('reads from the journal whether the verdict was already said', async () => {
    const { verdictInJournal } = await import('../scripts/release-worker.mjs');
    const directory = await mkdtemp(join(tmpdir(), 'verdict-'));
    const file = join(directory, 'journal.ndjson');
    expect(await verdictInJournal(file)).toBe(false);
    expect(await verdictInJournal(undefined)).toBe(false);
    await writeFile(file, `${JSON.stringify({ type: 'step_completed', payload: {} })}\n`);
    expect(await verdictInJournal(file)).toBe(false);
    await writeFile(
      file,
      `${JSON.stringify({ schemaVersion: 1, type: 'unattended_ready', payload: { checks: [] } })}\n`
    );
    expect(await verdictInJournal(file)).toBe(true);
  });
});

describe('a planned qualification, its workflows asked at start', () => {
  const workflows = {
    builds: 'qualify-fixture-builds.yml',
    scenarios: 'qualify-macos-updates.yml'
  };
  const list = (entries: Array<{ path: string; state: string }>) => async () => ({
    stdout: JSON.stringify(entries),
    stderr: ''
  });

  it('says which workflow is missing from the default branch, as attention', async () => {
    const { checkQualifyWorkflows } = await import('../scripts/lib/release/cloud-preflight.mjs');
    const one = await checkQualifyWorkflows({
      cwd: '/repo',
      env: {},
      workflows,
      run: list([
        { path: '.github/workflows/qualify-fixture-builds.yml', state: 'active' }
      ]) as never
    });
    expect(one).toMatchObject({
      ok: true,
      attention: true,
      detail: { missing: ['qualify-macos-updates.yml'] }
    });
    const both = await checkQualifyWorkflows({
      cwd: '/repo',
      env: {},
      workflows,
      run: list(
        Object.values(workflows).map(file => ({
          path: `.github/workflows/${file}`,
          state: 'active'
        }))
      ) as never
    });
    expect(both).toMatchObject({ ok: true, severity: 'info' });
    expect(both).not.toHaveProperty('attention');
  });

  it('checks nothing before the names exist in the checkout', async () => {
    const { checkQualifyWorkflows } = await import('../scripts/lib/release/cloud-preflight.mjs');
    expect(await checkQualifyWorkflows({ cwd: '/repo', env: {}, workflows: null })).toBeNull();
  });
});
