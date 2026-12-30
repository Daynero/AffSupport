/**
 * The same video a second time, without a second video: a canvas that shows every frame the
 * player's main video puts on the screen. It has no file, no decoder and no clock of its own, so
 * it cannot fall behind, and it lasts only as long as somebody looks at it.
 */
export function createMirror(video: HTMLVideoElement, canvas: HTMLCanvasElement): () => void {
  const surface = canvas.getContext('2d');
  /** Older browsers have no frame callbacks: there it looks at the video on every screen frame. */
  const hasFrameCalls = typeof video.requestVideoFrameCallback === 'function';
  let handle = 0;
  /** How wide the picture is seen, in the screen's own points; 0 until it was measured. */
  let seen = 0;

  function draw(): void {
    const { videoWidth: width, videoHeight: height } = video;
    // On its way to another moment the video has nothing to show: the last frame stays.
    if (!surface || !(width > 0) || !(height > 0) || video.readyState < 2 || video.seeking) return;
    // No more points than are seen: a 4K frame would cost its whole size every time.
    const across = Math.max(1, Math.min(width, seen || width));
    const down = Math.max(1, Math.round((across * height) / width));
    if (canvas.width !== across || canvas.height !== down) {
      canvas.width = across;
      canvas.height = down;
    }
    surface.drawImage(video, 0, 0, across, down);
  }

  const ask = (): void => {
    handle = hasFrameCalls ? video.requestVideoFrameCallback(frame) : requestAnimationFrame(frame);
  };
  function frame(): void {
    if (hasFrameCalls || !video.paused) draw();
    ask();
  }

  const sizes =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver(([entry]) => {
          const next = Math.round((entry?.contentRect.width ?? 0) * (window.devicePixelRatio || 1));
          if (next === seen) return;
          seen = next;
          draw();
        })
      : null;
  sizes?.observe(canvas);
  video.addEventListener('seeked', draw);
  video.addEventListener('loadeddata', draw);
  draw();
  ask();

  return () => {
    if (hasFrameCalls) video.cancelVideoFrameCallback(handle);
    else cancelAnimationFrame(handle);
    sizes?.disconnect();
    video.removeEventListener('seeked', draw);
    video.removeEventListener('loadeddata', draw);
  };
}
