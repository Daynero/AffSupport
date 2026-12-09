import { itRequiring, requirePlatform } from './support/requires.js';
const itPosix = itRequiring.bind(null, requirePlatform('darwin', 'linux'));
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { removeTemporaryDirectory } from './support/temp-dir.js';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { sandboxIntent } from './support/release-runner/fixtures';

describe('release runner CLI', () => {
  itPosix('accepts a start durably and makes it visible to status', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'release-cli-'));
    const intentPath = path.join(directory, 'intent.json');
    await writeFile(intentPath, JSON.stringify(sandboxIntent));
    try {
      // Acceptance alone: the sandbox worker cannot build this fixture's commit
      // and refuses a moment later, which the next case covers.
      const env = {
        ...process.env,
        SOTY_RELEASE_RUNNER_DIR: directory,
        SOTY_RELEASE_START_WATCH_MS: '0'
      };
      const start = spawnSync(
        process.execPath,
        ['scripts/release-runner.mjs', 'start', '--intent', intentPath],
        { cwd: process.cwd(), env, encoding: 'utf8' }
      );
      expect(JSON.parse(start.stdout)).toMatchObject({
        ok: true,
        state: 'queued',
        data: { accepted: true, worker: { pid: expect.any(Number) } }
      });
      const status = spawnSync(
        process.execPath,
        ['scripts/release-runner.mjs', 'status', sandboxIntent.runId],
        { cwd: process.cwd(), env, encoding: 'utf8' }
      );
      const read = JSON.parse(status.stdout);
      expect(read).toMatchObject({ ok: true });
      // Queued until the worker refuses; blocked with its reason after.
      expect(['queued', 'blocked']).toContain(read.state);
      expect(read.data.worker).toMatchObject({ logFile: expect.stringContaining('worker.log') });
    } finally {
      await removeTemporaryDirectory(directory);
    }
  });

  itPosix(
    'separates accepted, waiting, blocked and cancelled in its exit codes',
    async () => {
      const directory = await mkdtemp(path.join(os.tmpdir(), 'release-cli-exit-'));
      const intentPath = path.join(directory, 'intent.json');
      await writeFile(intentPath, JSON.stringify(sandboxIntent));
      const env = { ...process.env, SOTY_RELEASE_RUNNER_DIR: directory };
      const run = (...args: string[]) =>
        spawnSync(process.execPath, ['scripts/release-runner.mjs', ...args], {
          cwd: process.cwd(),
          env,
          encoding: 'utf8'
        });
      try {
        // A queued run is active, not finished and not broken.
        const queuedId = '22222222-2222-4222-8222-222222222222';
        await mkdir(path.join(directory, queuedId), { recursive: true });
        await writeFile(
          path.join(directory, queuedId, 'snapshot.json'),
          JSON.stringify({
            runId: queuedId,
            sourceSha: sandboxIntent.sourceSha,
            version: sandboxIntent.version,
            targetId: sandboxIntent.targetId,
            targetKind: 'sandbox',
            state: 'queued',
            currentStep: null,
            completedSteps: [],
            generation: 1,
            publicationState: 'none',
            updatedAt: new Date().toISOString()
          })
        );
        const report = run('report', queuedId, '--json');
        expect(report.status).toBe(3);
        expect(JSON.parse(report.stdout)).toMatchObject({
          ok: true,
          data: {
            phase: 'preflight',
            remainingSteps: expect.arrayContaining(['publish']),
            publicationState: 'none',
            metrics: { handoffs: 0, modelTokens: null }
          }
        });
        // status only claims the snapshot is readable.
        expect(run('status', queuedId).status).toBe(0);

        // A worker that cannot act blocks the run with its reason, at once:
        // the fixture's commit does not exist, so the worker refuses.
        const refused = run('start', '--intent', intentPath);
        expect(refused.status).toBe(1);
        expect(JSON.parse(refused.stdout)).toMatchObject({
          ok: false,
          state: 'blocked',
          error: { code: 'WORKER_EXITED', subject: expect.stringContaining('cannot act') }
        });
        const blocked = run('report', sandboxIntent.runId);
        expect(blocked.status).toBe(1);
        expect(JSON.parse(blocked.stdout).data.lastError).toMatchObject({
          code: 'WORKER_REFUSED'
        });

        // The same run id starts again: no heartbeat is no worker, not an
        // invalid intent, so the retry resumes instead of needing a new run.
        const again = run('start', '--intent', intentPath);
        expect(JSON.parse(again.stdout).error?.code).not.toBe('INTENT_INVALID');
        expect(JSON.parse(again.stdout)).toMatchObject({ error: { code: 'WORKER_EXITED' } });

        expect(run('cancel', sandboxIntent.runId).status).toBe(4);
        expect(run('report', sandboxIntent.runId).status).toBe(4);

        // `resume` alone starts no worker, so it says so and changes nothing:
        // in 1.8.2 its "accepted" was read as a release that was moving again.
        const bare = run('resume', sandboxIntent.runId);
        expect(bare.status).toBe(2);
        expect(JSON.parse(bare.stdout)).toMatchObject({
          ok: false,
          state: 'cancelled',
          error: { code: 'INTENT_REQUIRED', fix: expect.stringContaining('start --intent') }
        });
        expect(run('report', sandboxIntent.runId).status).toBe(4);

        // With the intent it is `start`: a worker is started (and refuses here,
        // with its own sentence), not a snapshot quietly marked reconciling.
        const resumed = run('resume', sandboxIntent.runId, '--intent', intentPath);
        expect(resumed.status).toBe(1);
        expect(JSON.parse(resumed.stdout)).toMatchObject({
          ok: false,
          command: 'resume',
          error: { code: 'WORKER_EXITED' }
        });
        expect(JSON.parse(run('report', sandboxIntent.runId).stdout).data.lastError).toMatchObject({
          code: 'WORKER_REFUSED'
        });
        // An intent for another run is refused before anything is touched.
        const mismatch = run('resume', queuedId, '--intent', intentPath);
        expect(mismatch.status).toBe(2);
        expect(JSON.parse(mismatch.stdout).error.subject).toContain('RUN_ID_MISMATCH');

        // Invalid input is a category of its own, never a blocked release.
        expect(run('start', '--intent', path.join(directory, 'absent.json')).status).toBe(2);
        expect(run('nonsense').status).toBe(2);
      } finally {
        await removeTemporaryDirectory(directory);
      }
    },
    60_000
  );

  it('reports installed prerequisites in preflight without doing heavy work', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'release-cli-preflight-'));
    const intentPath = path.join(directory, 'intent.json');
    const bindingsPath = path.join(directory, 'bindings.json');
    await writeFile(intentPath, JSON.stringify(sandboxIntent));
    await writeFile(
      bindingsPath,
      JSON.stringify({
        [sandboxIntent.targetId]: {
          kind: 'sandbox',
          bindingId: sandboxIntent.targetId,
          repository: 'example/sandbox',
          releaseRepository: 'example/sandbox-releases',
          siteOrigin: 'https://sandbox.example.test',
          cloudflareProject: 'sandbox-pages',
          supabaseProject: 'sandbox-db',
          signingKeyFingerprint: 'sandbox-public',
          artifactUrlBase: 'https://example.test/sandbox'
        }
      })
    );
    try {
      const result = spawnSync(
        process.execPath,
        [
          'scripts/release-runner.mjs',
          'preflight',
          '--intent',
          intentPath,
          '--bindings',
          bindingsPath
        ],
        {
          cwd: process.cwd(),
          // Exercise an unconfigured installation even on the release host.
          env: {
            ...process.env,
            SOTY_RELEASE_RUNNER_DIR: directory,
            SOTY_RELEASE_PROBE: '',
            SOTY_RELEASE_PROBE_DIGEST: '',
            SOTY_RELEASE_BRIDGE_CONFIG: ''
          },
          encoding: 'utf8'
        }
      );
      expect(result.status).toBe(2);
      const envelope = JSON.parse(result.stdout);
      expect(envelope).toMatchObject({
        ok: false,
        state: 'blocked',
        error: { code: 'PROBE_UNAVAILABLE' }
      });
      // Heavy prerequisites are named as scheduled work, never performed here.
      expect(envelope.data.scheduledWork).toContain('macos_package');
      expect(envelope.data.scheduledWork).not.toContain('preflight');

      // A path relative to where the command runs, in either flag form, reads
      // the same files: the usage once said an absolute path was required.
      const relative = spawnSync(
        process.execPath,
        [
          'scripts/release-runner.mjs',
          'preflight',
          '--intent',
          path.relative(process.cwd(), intentPath),
          `--bindings=${path.relative(process.cwd(), bindingsPath)}`
        ],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            SOTY_RELEASE_RUNNER_DIR: directory,
            SOTY_RELEASE_PROBE: '',
            SOTY_RELEASE_PROBE_DIGEST: '',
            SOTY_RELEASE_BRIDGE_CONFIG: ''
          },
          encoding: 'utf8'
        }
      );
      expect(JSON.parse(relative.stdout)).toMatchObject({
        runId: sandboxIntent.runId,
        error: { code: 'PROBE_UNAVAILABLE' }
      });
    } finally {
      await removeTemporaryDirectory(directory);
    }
  }, 30_000);
});
