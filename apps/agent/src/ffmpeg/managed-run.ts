import type { ChildProcess } from 'node:child_process';
import { spawnManaged, type ManagedSpawnGovernor } from '../power/spawn.js';
import type { ToolResult } from '../stitcher/run.js';

/**
 * A tool runner for the stitcher's modules that starts every child through the compressor's
 * governor.
 *
 * The tail video engine is written for the stitcher and starts its own processes with
 * `runTool`; the compressor must see them too — its power limit throttles them and its stop
 * button ends them — so it hands the engine this instead.
 */
const STDERR_TAIL_BYTES = 4_000;
const STDOUT_LIMIT_BYTES = 1024 * 1024;

export function managedToolRunner(governor: ManagedSpawnGovernor | null) {
  return (
    command: string,
    args: readonly string[],
    options: { signal?: AbortSignal; onChild?: (child: ChildProcess) => void } = {}
  ): Promise<ToolResult> =>
    new Promise(resolve => {
      let stdout = '';
      let stderr = '';
      let spawnErrorCode: string | null = null;
      let stopped = false;
      const child = spawnManaged(governor, command, args, { toolId: 'compressor' });
      const stop = () => {
        stopped = true;
        child.kill('SIGTERM');
      };
      child.stdout.on('data', chunk => {
        if (stdout.length < STDOUT_LIMIT_BYTES) stdout += chunk;
      });
      // Always read: an unread stderr pipe fills and leaves the tool waiting forever.
      child.stderr.on('data', chunk => {
        stderr = (stderr + chunk).slice(-STDERR_TAIL_BYTES);
      });
      child.once('error', (error: NodeJS.ErrnoException) => {
        spawnErrorCode ??= error.code ?? 'SPAWN_FAILED';
        stderr += error.message;
        if (typeof child.pid !== 'number') {
          resolve({ code: null, stdout, stderr, spawnErrorCode, cancelled: false });
        }
      });
      child.once('close', code => {
        options.signal?.removeEventListener('abort', stop);
        // A child that ended on a signal was stopped, by the person or by the queue's own
        // escalation; either way it is not a failure to route around.
        resolve({
          code,
          stdout,
          stderr,
          spawnErrorCode,
          cancelled: stopped || (code === null && !spawnErrorCode)
        });
      });
      try {
        options.onChild?.(child);
      } catch {
        /* The caller's observer cannot abandon the child. */
      }
      if (options.signal?.aborted) stop();
      else options.signal?.addEventListener('abort', stop, { once: true });
    });
}
