/**
 * The captions of a whole video as the export needs them: hundreds of pictures, drawn, read back
 * and packed. It is done in a worker, since on the page's own thread the editor stood still for
 * as long as it took. Where a worker does not run (an old browser, or its file is gone after a
 * release) the page does it itself.
 */

import { packCaptionTrack, type CaptionTrackRequest, type PackedCaptionTrack } from './captionDraw';

/** On the page, after it has shown what it is busy with. */
async function drawHere(
  request: CaptionTrackRequest,
  signal: AbortSignal
): Promise<PackedCaptionTrack> {
  await new Promise(done => setTimeout(done, 100));
  signal.throwIfAborted();
  return packCaptionTrack(request);
}

export function drawCaptionTrack(
  request: CaptionTrackRequest,
  signal: AbortSignal
): Promise<PackedCaptionTrack> {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined')
    return drawHere(request, signal);
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./captionTrack.worker.ts', import.meta.url), {
      type: 'module'
    });
    const over = () => {
      worker.terminate();
      signal.removeEventListener('abort', stop);
    };
    const stop = () => {
      over();
      reject(signal.reason as Error);
    };
    const here = () => {
      over();
      drawHere(request, signal).then(resolve, reject);
    };
    worker.onerror = here;
    // No track: it could not draw.
    worker.onmessage = ({ data }: MessageEvent<PackedCaptionTrack | null>) => {
      if (!data) return here();
      over();
      resolve(data);
    };
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    worker.postMessage(request);
  });
}
