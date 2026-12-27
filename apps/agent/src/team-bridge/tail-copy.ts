/**
 * Ready copies of the shared tail videos, on the taking side (19.12).
 *
 * A shared candidate carries the copies the administrator's agent made of it, one per shape. When
 * one has the body's shape it is downloaded — with the ticket the video itself is read with —
 * instead of encoding the video. When none has it and the video had to be encoded, the agent says
 * so (`/agent/tail-demand`, the same ticket), once a video, shape and hour: the administrator's
 * page shows the shapes enough people need, and its agent makes them.
 */

import {
  BUILD_ID,
  SPACE_STORAGE_CAPABILITY,
  SPACE_STORAGE_CAPABILITY_HEADER,
  type RestitchTailVideo
} from '@video-compressor/shared';
import type { TailCopySource } from '../stitcher/tail-video.js';
import type { TailVideoReader } from './tail-video-reader.js';

/** The copy of `candidate` for `shapeKey`, ready to download, or null. */
export function tailCopySourceFor(
  candidate: RestitchTailVideo,
  shapeKey: string | null,
  reader: Pick<TailVideoReader, 'download'>
): TailCopySource | null {
  if (!shapeKey || candidate.source !== 'global') return null;
  const copy = candidate.copies?.find(entry => entry.shapeKey === shapeKey);
  if (!copy) return null;
  return {
    copy,
    download: async (file, signal) => {
      await reader.download(
        {
          contentId: copy.sha256,
          sizeBytes: copy.sizeBytes,
          transfer: candidate.transfer,
          copyId: copy.id
        },
        file,
        signal
      );
    }
  };
}

/** Whether a candidate has a ready copy of this shape. */
export function hasTailCopy(candidate: RestitchTailVideo, shapeKey: string | null): boolean {
  return Boolean(
    shapeKey &&
    candidate.source === 'global' &&
    candidate.copies?.some(copy => copy.shapeKey === shapeKey)
  );
}

const HOUR_MS = 60 * 60 * 1000;

/** `/agent/tail` → `/agent/tail-demand`, or null for anything that is not the pool's route. */
export function tailDemandUrl(transferUrl: string): string | null {
  try {
    const url = new URL(transferUrl);
    if (!/\/agent\/tail$/u.test(url.pathname)) return null;
    url.pathname = url.pathname.replace(/\/agent\/tail$/u, '/agent/tail-demand');
    url.search = '';
    return url.toString();
  } catch {
    return null;
  }
}

export type TailCopyDemandReporter = (candidate: RestitchTailVideo, shapeKey: string) => void;

/**
 * Says, without waiting and without failing anything, that a shared video had to be encoded to
 * `shapeKey`. At most once an hour for a video and shape: the server keeps one report a person,
 * shape and hour anyway.
 */
export function createTailCopyDemandReporter(
  options: { fetchImpl?: typeof fetch; now?: () => number } = {}
): TailCopyDemandReporter {
  const call = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const sent = new Map<string, number>();
  return (candidate, shapeKey) => {
    if (candidate.source !== 'global') return;
    const url = tailDemandUrl(candidate.transfer.transferUrl);
    if (!url) return;
    const key = `${candidate.id}|${shapeKey}`;
    const at = now();
    const last = sent.get(key);
    if (last !== undefined && at - last < HOUR_MS) return;
    sent.set(key, at);
    if (sent.size > 500)
      for (const [entry, time] of sent) if (at - time >= HOUR_MS) sent.delete(entry);
    void call(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [SPACE_STORAGE_CAPABILITY_HEADER]: SPACE_STORAGE_CAPABILITY,
        'x-soty-client': `agent/${BUILD_ID}`
      },
      body: JSON.stringify({ ticket: candidate.transfer.grant.ticket, shapeKey }),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(15_000)
    })
      .then(response => response.body?.cancel())
      .catch(() => undefined);
  };
}
