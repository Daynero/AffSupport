import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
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
import { boundedWait } from '../scripts/lib/release/worker-admission.mjs';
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
      writeCurrentRelease(
        {
          runId: 'run',
          runDirectory: join(directory, 'run'),
          runnerRoot: directory,
          state: 'queued'
        },
        { SOTY_RELEASE_CURRENT_FILE: global }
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
        { runId: 'other', runDirectory: directory, runnerRoot: directory },
        { VITEST: 'true' }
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
