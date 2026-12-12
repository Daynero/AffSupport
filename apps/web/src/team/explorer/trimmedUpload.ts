import {
  NATIVE_DIRECTORY_READ_MAX_BYTES,
  type NativeDirectoryFileSource
} from '@video-compressor/shared';
import { PairingRequiredError, trimVideoForUpload } from '../../api/client';
import { unstitchDefaults } from './uploadVideoChoice';

/**
 * Cutting the stitching off a video before it goes up (070).
 *
 * The owner's rule: when "cut the stitching" was chosen, only the cut result goes to the space,
 * and a cut that fails is an error for that video. Two answers of the local app are not
 * failures, though, and must not cost the person a file:
 *
 * - "nothing to cut" — the video has no stitching. It goes up as it is.
 * - "busy" — the app runs at most three cuts at once (agent `team-bridge/routes.ts`) and
 *   refuses a fourth with 409 `WRONG_STATE`. A folder of twenty videos would lose seventeen.
 *   So no more than three are asked for at once from this page, and a refusal (another tab,
 *   another drop) is waited out and asked again.
 *
 * The app tells the two apart by status: busy is 409 before any work, while "nothing to cut"
 * is the cut's own refusal — 422 `WRONG_STATE`, with `reason: 'nothing-to-remove'` when the app
 * passes it on.
 */

/** The local app refuses a fourth cut at once (apps/agent/src/team-bridge/routes.ts). */
export const TRIM_CONCURRENCY = 3;
/** How often a busy refusal is asked again before it counts as a failure. */
const BUSY_RETRIES = 30;
const BUSY_WAIT_MS = 1000;
const BUSY_WAIT_MAX_MS = 5000;

let running = 0;
const waiting: Array<() => void> = [];

function acquire(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (running < TRIM_CONCURRENCY) {
    running += 1;
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const enter = () => {
      signal?.removeEventListener('abort', abort);
      // The slot is handed over by `release`: `running` already counts it.
      resolve();
    };
    const abort = () => {
      const at = waiting.indexOf(enter);
      if (at >= 0) waiting.splice(at, 1);
      reject(signal?.reason);
    };
    waiting.push(enter);
    signal?.addEventListener('abort', abort, { once: true });
  });
}

function release(): void {
  const next = waiting.shift();
  if (next) next();
  else running = Math.max(0, running - 1);
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', abort, { once: true });
  });
}

function refusal(cause: unknown): { code: string; status?: number; reason?: string } | null {
  if (!(cause instanceof Error)) return null;
  const { status, reason } = cause as Error & { status?: unknown; reason?: unknown };
  return {
    code: cause.message,
    ...(typeof status === 'number' ? { status } : {}),
    ...(typeof reason === 'string' ? { reason } : {})
  };
}

/** The video has no stitching to cut: it goes up as it is. */
export function isNothingToTrim(cause: unknown): boolean {
  const answer = refusal(cause);
  if (!answer || answer.code !== 'WRONG_STATE') return false;
  return answer.reason === 'nothing-to-remove' || answer.status === 422;
}

/** The app is cutting as many videos as it will at once: ask again in a moment. */
export function isTrimBusy(cause: unknown): boolean {
  const answer = refusal(cause);
  return answer?.code === 'WRONG_STATE' && answer.status === 409 && !answer.reason;
}

/** One cut on the local app, within the page's share of its slots; null is "nothing to cut". */
async function trimOnAgent(file: File, signal?: AbortSignal): Promise<File | null> {
  for (let attempt = 0; ; attempt += 1) {
    await acquire(signal);
    try {
      return await trimVideoForUpload(file, unstitchDefaults(), signal);
    } catch (cause) {
      if (isNothingToTrim(cause)) return null;
      if (!isTrimBusy(cause) || attempt >= BUSY_RETRIES) throw cause;
    } finally {
      release();
    }
    await wait(Math.min(BUSY_WAIT_MS * 2 ** attempt, BUSY_WAIT_MAX_MS), signal);
  }
}

/**
 * The file that goes up when the person chose to cut the stitching: the cut result, or the
 * original when there was nothing to cut. Any other failure is this video's error.
 */
export async function prepareTrimmedUpload<Source extends File | NativeDirectoryFileSource>(
  source: Source,
  signal?: AbortSignal
): Promise<File | Source> {
  try {
    if (source instanceof File) return (await trimOnAgent(source, signal)) ?? source;
    const directory = await navigator.storage.getDirectory();
    const temporaryName = crypto.randomUUID();
    const temporary = await directory.getFileHandle(temporaryName, { create: true });
    try {
      const writer = await temporary.createWritable();
      try {
        const chunkBytes = NATIVE_DIRECTORY_READ_MAX_BYTES;
        for (let start = 0; start < source.size; start += chunkBytes) {
          signal?.throwIfAborted();
          const end = Math.min(start + chunkBytes, source.size);
          const bytes = await source.readChunk(start, end, signal);
          if (bytes.size !== end - start) throw new Error('SOURCE_CHANGED');
          await writer.write(bytes);
        }
        await writer.close();
      } catch (cause) {
        await writer.abort().catch(() => undefined);
        throw cause;
      }
      const file = new File([await temporary.getFile()], source.name, { type: source.type });
      // Nothing to cut: the original source goes up, not the temporary copy removed below.
      return (await trimOnAgent(file, signal)) ?? source;
    } finally {
      await directory.removeEntry(temporaryName).catch(() => undefined);
    }
  } catch (cause) {
    // The page never reaching the app is not the video failing (owner, 2026-12-04: three
    // videos read "this file could not be processed" while the app, asked the same way, cut
    // all three). A lost pairing or a refused connection says so — the person can act on it.
    const code =
      cause instanceof Error && cause.message === 'AGENT_UPDATE_REQUIRED'
        ? 'AGENT_UPDATE_REQUIRED'
        : cause instanceof PairingRequiredError || cause instanceof TypeError
          ? 'AGENT_REQUIRED'
          : 'PROCESS_FAILED';
    throw Object.assign(new Error(code, { cause }), { code });
  }
}

/** Forgets queued cuts (tests). */
export function resetTrimSlots(): void {
  running = 0;
  waiting.length = 0;
}
