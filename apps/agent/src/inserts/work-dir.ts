import { rm } from 'node:fs/promises';

/**
 * Removes a render's temp folder, tolerating one that is still settling.
 *
 * FFmpeg may still be closing its files when the run is cancelled; a plain recursive `rm`
 * then fails with ENOTEMPTY on a folder that was empty a moment earlier. Node's retry loop
 * re-walks it instead of giving up.
 */
export async function removeWorkDirectory(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 40 }).catch(() => {});
}
