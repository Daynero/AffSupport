/** The browser's way of reading a video's length and frame: a media element, metadata only. */
export function browserVideoFacts(
  url: string,
  signal?: AbortSignal,
  timeoutMs = 20_000
): Promise<{ durationMs: number; width: number; height: number } | null> {
  return new Promise(resolve => {
    const media = document.createElement('video');
    let settled = false;
    const finish = (value: { durationMs: number; width: number; height: number } | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      media.removeAttribute('src');
      media.load();
      resolve(value);
    };
    const abort = () => finish(null);
    const timer = setTimeout(() => finish(null), timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    media.preload = 'metadata';
    media.muted = true;
    media.onloadedmetadata = () =>
      finish(
        Number.isFinite(media.duration) && media.duration > 0
          ? {
              durationMs: media.duration * 1000,
              width: media.videoWidth,
              height: media.videoHeight
            }
          : null
      );
    media.onerror = () => finish(null);
    media.src = url;
  });
}

/** The length alone, as the clips are read. */
export const browserMediaDuration = (url: string, signal?: AbortSignal) =>
  browserVideoFacts(url, signal).then(facts => facts && facts.durationMs);
