import { randomUUID } from 'node:crypto';
import type { AgentUpdateCoordinator } from './coordinator.js';

/** How long Soty goes on working after a handoff that failed, before it is tried again. */
const HANDOFF_RETRY_MS = 60_000;

/**
 * Hands Soty over to a newer build on the disk once all current work has settled. A handoff that
 * fails (a full disk, background work that needs Soty to go on) takes back both refusals of new
 * work, the barrier's and the queue's, and is tried again by itself: whoever asked for it was
 * told "accepted" and does not ask twice.
 */
export function createUpdateHandoff({
  barrier,
  queue,
  closing,
  handOver,
  failed
}: {
  barrier: Pick<AgentUpdateCoordinator, 'accepting' | 'acquire' | 'release' | 'drainHoweverLong'>;
  queue: { requestUpdateDrain(targetBuildId: string): void; cancelUpdateDrain(): void };
  closing: () => boolean;
  handOver: () => Promise<void>;
  failed: (error: unknown) => void;
}): (targetBuildId: string) => void {
  let again: NodeJS.Timeout | null = null;
  const request = (targetBuildId: string) => {
    if (again || closing() || !barrier.accepting()) return;
    queue.requestUpdateDrain(targetBuildId);
    const attempt = randomUUID();
    const epoch = barrier.acquire(attempt);
    void barrier.drainHoweverLong(attempt, epoch).then(handOver, error => {
      failed(error);
      barrier.release(attempt, epoch);
      queue.cancelUpdateDrain();
      again = setTimeout(() => {
        again = null;
        request(targetBuildId);
      }, HANDOFF_RETRY_MS);
      again.unref();
    });
  };
  return request;
}

/**
 * The next write of a chain of writes. Its failure belongs to the caller, not to the chain: left
 * there, it would answer for every later write without making it.
 */
export function nextWrite(
  chain: Promise<void>,
  write: () => Promise<void>
): { done: Promise<void>; chain: Promise<void> } {
  const done = chain.then(write);
  return { done, chain: done.catch(() => undefined) };
}
