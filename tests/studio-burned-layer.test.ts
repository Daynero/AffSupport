// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BurnedCaptions } from '@video-compressor/shared';
import { createBurnedLayer } from '../apps/web/src/studio/preview/burned';

const strip: BurnedCaptions = {
  top: 700,
  bottom: 800,
  lineTop: 720,
  lineBottom: 780,
  kind: 'bar',
  inks: [[255, 255, 255]],
  boxes: [],
  shadow: [],
  ringLuma: 40
};
const WIDTH = 1_080;

/** A video that hands out frame callbacks, as browsers do, and shows a frame when told to. */
function fakeVideo() {
  let waiting: (() => void) | null = null;
  const video = {
    videoWidth: WIDTH,
    videoHeight: 1_080,
    readyState: 4,
    seeking: false,
    currentTime: 0,
    requestVideoFrameCallback: (callback: () => void) => {
      waiting = callback;
      return 1;
    },
    cancelVideoFrameCallback: () => {
      waiting = null;
    }
  };
  return {
    video,
    /** A new picture is on screen. */
    present: () => {
      const callback = waiting;
      waiting = null;
      callback?.();
    },
    asked: () => waiting !== null
  };
}

describe('the layer of burned captions', () => {
  let reads: number;

  beforeEach(() => {
    reads = 0;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: () => undefined,
      putImageData: () => undefined,
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      getImageData: () => {
        reads++;
        return { data: new Uint8ClampedArray(WIDTH * (strip.bottom - strip.top) * 4) };
      }
    } as unknown as CanvasRenderingContext2D);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('draws again from the frame that follows a seek, while the video stands', () => {
    const { video, present } = fakeVideo();
    const layer = createBurnedLayer(video as unknown as HTMLVideoElement, () => undefined);
    layer.set(strip);
    layer.update(true, false);
    expect(reads).toBe(1);
    // The video says it arrived; the picture read at this moment is still the old one.
    video.currentTime = 23;
    layer.update(true, false);
    expect(reads).toBe(2);
    present();
    expect(reads).toBe(3);
    expect(layer.canvas.style.visibility).toBe('visible');
    layer.dispose();
  });

  it('does not read the same standing frame twice', () => {
    const { video } = fakeVideo();
    const layer = createBurnedLayer(video as unknown as HTMLVideoElement, () => undefined);
    layer.set(strip);
    layer.update(true, false);
    layer.update(true, false);
    layer.update(true, false);
    expect(reads).toBe(1);
    layer.dispose();
  });

  it('asks for no more frames once no insert is on screen', () => {
    const { video, present, asked } = fakeVideo();
    const layer = createBurnedLayer(video as unknown as HTMLVideoElement, () => undefined);
    layer.set(strip);
    layer.update(true, true);
    expect(asked()).toBe(true);
    layer.update(false, true);
    expect(asked()).toBe(false);
    present();
    expect(layer.canvas.style.visibility).toBe('hidden');
    layer.dispose();
  });
});
