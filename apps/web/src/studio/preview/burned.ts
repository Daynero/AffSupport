/**
 * The captions burned into a finished video, shown over a new insert (088).
 *
 * In "replace the inserts" the main video is a finished file: its captions are part of its
 * picture, so a new insert drawn over the old place covers them. The render puts them back with
 * `createCaptionLayerer`; this layer runs the same function in the preview, on the same strip of
 * the main video's own frame, so what is seen is what the file will get.
 *
 * It is one `<canvas>` of the player, over every insert and under the Studio's own captions.
 * It is only drawn while an insert is on screen and hidden otherwise. Nothing here touches
 * React: the player says what is wanted, and a frame writes only the canvas.
 */

import {
  createCaptionLayerer,
  type BurnedCaptions,
  type CaptionLayerer
} from '@video-compressor/shared';

/** A frame that takes longer than this (ms) to compute makes the next one wait: the preview wins. */
export const FRAME_BUDGET_MS = 12;
/** How many frames wait after a slow one. */
const SKIP_AFTER_SLOW = 1;

/** The part of a 2D canvas context this layer uses; a test hands in its own. */
type Surface = Pick<CanvasRenderingContext2D, 'drawImage' | 'getImageData' | 'putImageData'> &
  Pick<CanvasRenderingContext2D, 'createImageData'>;

export interface BurnedLayer {
  /** Goes over the inserts in the player's box. */
  readonly canvas: HTMLCanvasElement;
  /** What the main video carries: `undefined` for a plain video, `null` when nothing was found. */
  set(captions: BurnedCaptions | null | undefined): void;
  /** Called with every state of the player: is an insert on screen, and does the clock run. */
  update(wanted: boolean, playing: boolean): void;
  /** Computes taken by the frames so far, for whoever measures. */
  readonly lastCostMs: number;
  dispose(): void;
}

/** The text that says why a layer gave up; one record goes to the diagnostics. */
export type BurnedFault = (reason: string) => void;

export function createBurnedLayer(video: HTMLVideoElement, fault: BurnedFault): BurnedLayer {
  const canvas = document.createElement('canvas');
  canvas.className = 'montage-layer-burned';
  canvas.style.visibility = 'hidden';
  /** Older browsers have no frame callbacks: the player's own steps are the frames there. */
  const hasFrameCalls = typeof video.requestVideoFrameCallback === 'function';

  let captions: BurnedCaptions | null = null;
  let layerer: CaptionLayerer | null = null;
  /** The strip of the main video's frame, read back; made once per width. */
  let band: HTMLCanvasElement | null = null;
  let bandSurface: Surface | null = null;
  let surface: Surface | null = null;
  let image: ImageData | null = null;
  let width = 0;
  let wanted = false;
  let playing = false;
  let broken = false;
  let disposed = false;
  let handle = 0;
  let skip = 0;
  /** The moment of the frame last drawn; null when the canvas holds nothing current. */
  let drawnAt: number | null = null;
  let shown = false;
  let placed = '';
  let lastCost = 0;

  const hide = (): void => {
    if (!shown) return;
    shown = false;
    canvas.style.visibility = 'hidden';
  };

  function cancel(): void {
    if (handle !== 0 && hasFrameCalls) video.cancelVideoFrameCallback(handle);
    handle = 0;
  }

  /** Buffers for the video's width; made again only when it changes. */
  function prepare(): boolean {
    if (!captions) return false;
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!(w > 0) || !(h > 0)) return false;
    if (layerer && w === width) return true;
    layerer = createCaptionLayerer(w, captions);
    width = w;
    band = document.createElement('canvas');
    band.width = w;
    band.height = layerer.height;
    bandSurface = band.getContext('2d', { willReadFrequently: true }) as Surface | null;
    canvas.width = w;
    canvas.height = layerer.height;
    surface = canvas.getContext('2d') as Surface | null;
    image = surface ? surface.createImageData(w, layerer.height) : null;
    drawnAt = null;
    return bandSurface !== null && surface !== null && image !== null;
  }

  /** The strip stands where it stands in the frame, as shares of the picture. */
  function place(): void {
    if (!captions || !(video.videoHeight > 0)) return;
    const key = `${captions.top}|${captions.bottom}|${video.videoHeight}`;
    if (key === placed) return;
    placed = key;
    const full = video.videoHeight;
    canvas.style.top = `${(captions.top / full) * 100}%`;
    canvas.style.height = `${((captions.bottom - captions.top) / full) * 100}%`;
  }

  /** One frame; false when there was nothing to draw it from. */
  function draw(): boolean {
    if (!captions || broken || disposed || !prepare()) return false;
    if (video.readyState < 2 || video.seeking) return false;
    if (skip > 0) {
      skip--;
      return false;
    }
    const at = video.currentTime;
    if (shown && drawnAt === at) return true;
    const strip = layerer!;
    const start = performance.now();
    try {
      bandSurface!.drawImage(
        video,
        0,
        captions.top,
        width,
        strip.height,
        0,
        0,
        width,
        strip.height
      );
      const read = bandSurface!.getImageData(0, 0, width, strip.height);
      strip.layer(read.data, 4, image!.data);
    } catch (error) {
      // A picture from another origin cannot be read: the layer goes, the player stays.
      broken = true;
      hide();
      fault(error instanceof Error ? error.name : 'unreadable');
      return false;
    }
    surface!.putImageData(image!, 0, 0);
    lastCost = performance.now() - start;
    if (lastCost > FRAME_BUDGET_MS) skip = SKIP_AFTER_SLOW;
    drawnAt = at;
    place();
    if (!shown) {
      shown = true;
      canvas.style.visibility = 'visible';
    }
    return true;
  }

  function next(): void {
    if (handle !== 0 || !hasFrameCalls) return;
    handle = video.requestVideoFrameCallback(() => {
      handle = 0;
      if (!wanted || disposed) return;
      // A frame was put on screen: whatever was drawn for this moment before it is old.
      drawnAt = null;
      draw();
      if (playing) next();
    });
  }

  return {
    canvas,
    get lastCostMs() {
      return lastCost;
    },

    set(incoming) {
      if (disposed) return;
      const value = incoming ?? null;
      const same =
        value === captions ||
        (value && captions && JSON.stringify(value) === JSON.stringify(captions));
      if (same) return;
      captions = value;
      layerer = null;
      band = null;
      bandSurface = null;
      surface = null;
      image = null;
      width = 0;
      placed = '';
      drawnAt = null;
      broken = false;
      skip = 0;
      hide();
      canvas.width = 0;
    },

    update(want, run) {
      if (disposed) return;
      wanted = want && captions !== null && !broken;
      playing = run;
      if (!wanted) {
        cancel();
        hide();
        drawnAt = null;
        return;
      }
      if (run && hasFrameCalls) {
        // A frame at the moment it is ready; the first one now, so that the layer is not late.
        if (!shown) draw();
        next();
        return;
      }
      // Standing, or no frame callbacks: the clock's own steps are the frames.
      cancel();
      draw();
      // After a seek the video says it has arrived before the new picture is on screen, and what
      // is read then is still the old frame. The frame that follows is the one to draw.
      next();
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      wanted = false;
      cancel();
      hide();
      layerer = null;
      band = null;
      bandSurface = null;
      surface = null;
      image = null;
      canvas.width = 0;
      canvas.remove();
    }
  };
}
