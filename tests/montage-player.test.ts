// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMontagePlayer, loopedMs } from '../apps/web/src/studio/preview/player';
import type { BurnedCaptions } from '@video-compressor/shared';
import type {
  ClipSprite,
  MediaLibrary,
  MontagePlayer,
  PreviewOverlay,
  PreviewSource
} from '../apps/web/src/studio/montage/types';

/** What a media element knows in a browser; jsdom has none of it. */
interface Fake {
  time: number;
  paused: boolean;
  seeking: boolean;
  ready: number;
  plays: number;
  rate: number;
  /** What `crossorigin` said at the moment an address was given. */
  crossAtSrc: string | null;
}
const fakes = new WeakMap<HTMLMediaElement, Fake>();
const fake = (el: HTMLMediaElement): Fake => {
  let state = fakes.get(el);
  if (!state) {
    state = {
      time: 0,
      paused: true,
      seeking: false,
      ready: 0,
      plays: 0,
      rate: 1,
      crossAtSrc: null
    };
    fakes.set(el, state);
  }
  return state;
};
const proto = HTMLMediaElement.prototype;
const saved = Object.getOwnPropertyDescriptors(proto);

function installFakes() {
  Object.defineProperties(proto, {
    currentTime: {
      configurable: true,
      get(this: HTMLMediaElement) {
        return fake(this).time;
      },
      set(this: HTMLMediaElement, value: number) {
        const state = fake(this);
        state.time = value;
        state.seeking = true;
      }
    },
    paused: {
      configurable: true,
      get(this: HTMLMediaElement) {
        return fake(this).paused;
      }
    },
    seeking: {
      configurable: true,
      get(this: HTMLMediaElement) {
        return fake(this).seeking;
      }
    },
    playbackRate: {
      configurable: true,
      get(this: HTMLMediaElement) {
        return fake(this).rate;
      },
      set(this: HTMLMediaElement, value: number) {
        fake(this).rate = value;
      }
    },
    readyState: {
      configurable: true,
      get(this: HTMLMediaElement) {
        return fake(this).ready;
      }
    },
    play: {
      configurable: true,
      value(this: HTMLMediaElement) {
        fake(this).paused = false;
        fake(this).plays++;
        return Promise.resolve();
      }
    },
    pause: {
      configurable: true,
      value(this: HTMLMediaElement) {
        fake(this).paused = true;
      }
    },
    load: {
      configurable: true,
      value(this: HTMLMediaElement) {
        fake(this).ready = 0;
      }
    },
    // Another address: the element starts from nothing and stands still.
    src: {
      configurable: true,
      get(this: HTMLMediaElement) {
        return this.getAttribute('src') ?? '';
      },
      set(this: HTMLMediaElement, value: string) {
        fake(this).crossAtSrc = this.getAttribute('crossorigin');
        this.setAttribute('src', value);
        Object.assign(fake(this), { time: 0, ready: 0, seeking: false, paused: true });
      }
    }
  });
}

/** The browser finished loading what the element points at. */
function loaded(el: HTMLMediaElement) {
  fake(el).ready = 4;
  el.dispatchEvent(new Event('loadedmetadata'));
  el.dispatchEvent(new Event('loadeddata'));
}
function seeked(el: HTMLMediaElement) {
  fake(el).seeking = false;
  el.dispatchEvent(new Event('seeked'));
}
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function makeLibrary() {
  const listeners = new Set<() => void>();
  const state = {
    grant: 1,
    ready: true,
    renews: 0,
    copies: new Set<string>(),
    sprites: new Map<string, ClipSprite>(),
    asked: [] as string[]
  };
  const library: MediaLibrary = {
    facts: () => null,
    url: key =>
      state.copies.has(key) ? `blob:${key}` : state.ready ? `/v/${key}.mp4?g=${state.grant}` : null,
    tile: () => null,
    sprite: key => state.sprites.get(key) ?? null,
    peaks: async () => null,
    hold: files => {
      state.asked = files.map(file => (file.later ? `${file.key} later` : file.key));
    },
    renew: async () => {
      state.renews++;
      state.grant++;
    },
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
  return { library, state, emit: () => listeners.forEach(listener => listener()) };
}

const spriteOf = (key: string): ClipSprite => ({
  url: `/s/${key}.jpg`,
  columns: 5,
  rows: 2,
  frames: 10,
  aspect: 1,
  durationMs: 10_000
});
const overlay = (id: number, startMs: number, endMs: number): PreviewOverlay => ({
  id: String(id),
  key: `clip${id}`,
  startMs,
  endMs,
  offsetMs: 500,
  zoom: 'none',
  volume: 1
});
const sourceOf = (overlays: PreviewOverlay[]): PreviewSource => ({
  totalMs: 60000,
  main: 'main',
  overlays,
  music: null,
  voiceVolume: 1,
  captions: null
});

describe('montage player', () => {
  let player: MontagePlayer;
  let host: HTMLElement;
  let setup: ReturnType<typeof makeLibrary>;
  let frame: FrameRequestCallback | null;
  const videos = () => [...host.querySelectorAll('video')];
  const main = () => videos()[0]!;
  const holding = (key: string) =>
    videos().find(el => el.getAttribute('src')?.includes(`/${key}.`));

  beforeEach(() => {
    installFakes();
    frame = null;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frame = callback;
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    setup = makeLibrary();
    player = createMontagePlayer(setup.library);
    host = document.createElement('div');
    document.body.append(host);
    player.mount(host);
  });
  afterEach(() => {
    player.dispose();
    host.remove();
    for (const name of Object.keys(saved)) {
      const descriptor = saved[name as keyof typeof saved];
      if (descriptor) Object.defineProperty(proto, name, descriptor);
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const start = (overlays: PreviewOverlay[]) => {
    player.load(sourceOf(overlays));
    loaded(main());
    seeked(main());
    for (const el of videos().slice(1))
      if (el.getAttribute('src')) {
        loaded(el);
        seeked(el);
      }
  };

  it('has the next overlays loaded and parked on their first frame before the joint', () => {
    start([overlay(0, 4000, 8000), overlay(1, 8000, 12000), overlay(2, 12000, 16000)]);
    for (const key of ['clip0', 'clip1', 'clip2']) {
      const el = holding(key);
      expect(el, key).toBeTruthy();
      expect(fake(el!).time).toBeCloseTo(0.5);
    }
  });

  it('does not change any src at a joint', () => {
    start([overlay(0, 4000, 8000), overlay(1, 8000, 12000), overlay(2, 12000, 16000)]);
    const before = videos().map(el => el.getAttribute('src'));
    player.seek(4100);
    seeked(main());
    player.seek(8100);
    seeked(main());
    const second = holding('clip1')!;
    expect(second.closest<HTMLElement>('.montage-layer')!.style.visibility).toBe('visible');
    expect(videos().map(el => el.getAttribute('src'))).toEqual(before);
  });

  it('keeps the still of a clip under its video, before the joint and after it', () => {
    const still = (key: string) => holding(key)!.parentElement!.querySelector('i')!.style;
    for (const key of ['clip0', 'clip1']) setup.state.sprites.set(key, spriteOf(key));
    start([overlay(0, 4000, 8000), overlay(1, 8000, 12000), overlay(2, 12000, 16000)]);
    // The browser may draw a video that says it is ready a moment later: the still is there.
    expect(still('clip1').backgroundImage).toContain('clip1');
    expect(still('clip1').visibility).toBe('inherit');
    player.seek(8100);
    expect(still('clip1').visibility).toBe('inherit');
    // A clip without one shows none: not the still of the clip its player had before.
    expect(still('clip2').visibility).toBe('hidden');
  });

  it('takes a clip off the picture when its time has passed, and keeps the next one out of sight', () => {
    const seen = () =>
      videos()
        .filter(el => getComputedStyle(el).visibility !== 'hidden')
        .map(el => el.getAttribute('src')!.replace(/^.*\/(\w+)\.mp4.*$/u, '$1'));
    start([overlay(0, 4000, 8000), overlay(1, 12000, 16000)]);
    player.seek(5000);
    seeked(main());
    seeked(holding('clip0')!);
    expect(seen()).toEqual(['main', 'clip0']);
    player.seek(9800);
    seeked(main());
    expect(seen()).toEqual(['main']);
    player.seek(13_000);
    seeked(main());
    seeked(holding('clip1')!);
    expect(seen()).toEqual(['main', 'clip1']);
  });

  /** The main video has played to `seconds`: one animation frame of the player at that moment. */
  const playedTo = (seconds: number) => {
    fake(main()).time = seconds;
    frame?.(0);
  };

  it('has the blur on a clip before it is shown, and lets it glide only on the screen', () => {
    const blurred = (blur?: number) => [
      overlay(1, 1000, 4000),
      { ...overlay(2, 4000, 7000), ...(blur ? { blur } : {}) }
    ];
    start(blurred(50));
    const layer = holding('clip2')!.closest<HTMLElement>('.montage-layer')!;
    const amount = () => Number(layer.style.getPropertyValue('--montage-blur'));
    expect(layer.style.visibility).toBe('hidden');
    expect(layer.dataset).toMatchObject({ blur: 'true' });
    // The filter itself waits for the clip to be seen.
    expect(layer.dataset.shown).toBeUndefined();
    expect(layer.dataset.glide).toBeUndefined();
    const half = amount();
    expect(half).toBeGreaterThan(1);

    player.seek(5000);
    expect(layer.style.visibility).toBe('visible');
    expect(layer.dataset.shown).toBe('true');
    expect(layer.dataset.glide).toBeUndefined();
    player.load(sourceOf(blurred(100)));
    expect(layer.dataset.glide).toBe('true');
    expect(amount()).toBeGreaterThan(half);

    // Another clip in the same place has its blur at once: it is never seen on the way to it.
    player.load(
      sourceOf([overlay(1, 1000, 4000), { ...overlay(2, 4000, 7000), key: 'x', blur: 50 }])
    );
    expect(layer.dataset.glide).toBeUndefined();
    player.load(sourceOf(blurred(100)));

    // Taken off, the filter leaves only when the blur has run out.
    player.load(sourceOf(blurred()));
    expect(amount()).toBe(0);
    expect(layer.dataset.blur).toBe('true');
    layer.dispatchEvent(new Event('transitionend'));
    expect(layer.dataset.blur).toBeUndefined();
  });

  it('plays off a lag of an insert, and seeks only one that is far behind', () => {
    start([overlay(0, 4000, 12000)]);
    const clip = holding('clip0')!;
    player.play();
    playedTo(4);
    expect(fake(clip).paused).toBe(false);
    playedTo(4.4);
    expect(fake(clip).rate).toBeGreaterThan(1);
    expect(fake(clip).seeking).toBe(false);
    fake(clip).time = 1;
    playedTo(4.5);
    expect(fake(clip).rate).toBe(1);
    playedTo(6.5);
    expect(fake(clip).time).toBeGreaterThanOrEqual(3);
    expect(fake(clip).seeking).toBe(true);
  });

  it('wakes the next insert before its joint when it has stood for long', () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    start([overlay(0, 20000, 24000)]);
    const clip = holding('clip0')!;
    player.play();
    clock.mockReturnValue(17_000);
    playedTo(17);
    expect(fake(clip).seeking).toBe(false);
    clock.mockReturnValue(18_500);
    playedTo(18.5);
    expect(fake(clip).seeking).toBe(true);
    expect(fake(clip).time).toBeCloseTo(0.5);
    expect(fake(clip).paused).toBe(true);
  });

  it('puts an insert moved while it plays where it stands now', () => {
    start([overlay(0, 4000, 12000)]);
    const clip = holding('clip0')!;
    player.play();
    playedTo(5);
    seeked(clip);
    player.load(sourceOf([{ ...overlay(0, 4000, 12000), offsetMs: 900 }]));
    expect(fake(clip).time).toBeCloseTo(1.9);
  });

  const addresses = () => videos().map(el => el.getAttribute('src'));

  it('takes a copy that has come at once, but not under a picture that plays', () => {
    start([overlay(0, 4000, 8000), overlay(1, 8000, 12000), overlay(2, 12000, 16000)]);
    player.seek(5000);
    for (const el of videos()) seeked(el);
    player.play();
    setup.state.copies = new Set(['main', 'clip0', 'clip1', 'clip2']);
    setup.emit();
    expect(addresses()).toEqual([
      '/v/main.mp4?g=1',
      '/v/clip0.mp4?g=1',
      'blob:clip1',
      'blob:clip2'
    ]);
    player.pause();
    expect(addresses()).toEqual(['blob:main', 'blob:clip0', 'blob:clip1', 'blob:clip2']);
    for (const el of videos()) loaded(el);
    expect(videos().map(el => fake(el).time)).toEqual([5, 1.5, 0.5, 0.5]);
  });

  it('takes the address of a renewed grant while it stands, and plays from it', () => {
    start([overlay(0, 4000, 8000)]);
    player.seek(5000);
    for (const el of videos()) seeked(el);
    setup.state.grant++;
    setup.emit();
    expect(addresses().slice(0, 2)).toEqual(['/v/main.mp4?g=2', '/v/clip0.mp4?g=2']);
    player.play();
    for (const el of videos().slice(0, 2)) loaded(el);
    expect(fake(main())).toMatchObject({ time: 5, paused: false });
  });

  it('in a hidden tab it waits with a new address until somebody is back', () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    start([]);
    setup.state.grant++;
    setup.emit();
    expect(addresses()[0]).toBe('/v/main.mp4?g=1');
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(addresses()[0]).toBe('/v/main.mp4?g=2');
  });

  it('changes a dead address when the video that plays waits, and goes on from the same moment', () => {
    start([]);
    player.play();
    fake(main()).time = 17;
    frame!(0);
    setup.state.grant++;
    setup.emit();
    expect(addresses()[0]).toBe('/v/main.mp4?g=1');
    fake(main()).ready = 2;
    main().dispatchEvent(new Event('waiting'));
    expect(addresses()[0]).toBe('/v/main.mp4?g=2');
    expect(player.now()).toBe(17_000);
    loaded(main());
    expect(fake(main())).toMatchObject({ time: 17, paused: false });
  });

  it('keeps the last picture while the same moment comes from another address', () => {
    const drawImage = vi.fn();
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({
      drawImage,
      clearRect: () => undefined
    } as unknown as CanvasRenderingContext2D);
    start([]);
    player.seek(5000);
    seeked(main());
    const still = host.querySelector<HTMLCanvasElement>('.montage-layer-still')!;
    expect(still.style.visibility).toBe('hidden');
    Object.defineProperties(main(), { videoWidth: { value: 2160 }, videoHeight: { value: 3840 } });
    setup.state.copies.add('main');
    setup.emit();
    expect(drawImage).toHaveBeenCalledOnce();
    expect([still.width, still.height]).toEqual([810, 1440]);
    expect(still.style.visibility).toBe('inherit');
    // Elsewhere it would show another moment.
    player.seek(9000);
    expect(still.style.visibility).toBe('hidden');
  });

  it('asks for the files from the moment on, and round; while playing only for the next clips', () => {
    const four = [0, 1, 2, 3].map(id => overlay(id, 4000 * (id + 1), 4000 * (id + 2)));
    start(four);
    player.seek(13_000);
    expect(setup.state.asked).toEqual(['clip2', 'clip3', 'clip0', 'main', 'clip1']);
    seeked(main());
    player.seek(0);
    seeked(main());
    player.play();
    expect(setup.state.asked).toEqual(['clip0', 'clip1', 'clip2', 'main later', 'clip3 later']);
  });

  it('holds the music too, and plays it from its copy', () => {
    const music = { key: 'song', durationMs: 90_000, offsetMs: 0, volume: 1 };
    player.load({ ...sourceOf([]), music });
    expect(setup.state.asked).toEqual(['main', 'song']);
    const song = host.querySelector('audio')!;
    expect(song.getAttribute('src')).toBe('/v/song.mp4?g=1');
    loaded(main());
    setup.state.copies.add('song');
    setup.emit();
    player.play();
    expect(song.getAttribute('src')).toBe('blob:song');
  });

  it('renews on an error and goes on from the same moment', async () => {
    start([]);
    player.seek(5000);
    seeked(main());
    main().dispatchEvent(new Event('error'));
    await flush();
    expect(setup.state.renews).toBe(1);
    expect(main().getAttribute('src')).toContain('g=2');
    loaded(main());
    expect(fake(main()).time).toBeCloseTo(5);
  });

  it('seeks only to the last wish while a seek is open', () => {
    start([]);
    player.seek(1000);
    expect(fake(main()).time).toBeCloseTo(1);
    player.seek(2000);
    player.seek(3000);
    expect(fake(main()).time).toBeCloseTo(1);
    seeked(main());
    expect(fake(main()).time).toBeCloseTo(3);
    expect(player.now()).toBe(3000);
  });

  it('starts over when play is pressed at the end', () => {
    start([]);
    player.seek(60000);
    seeked(main());
    player.play();
    expect(player.now()).toBe(0);
    expect(fake(main()).plays).toBeGreaterThan(0);
  });

  it('waits for the address and keeps the asked moment', () => {
    setup.state.ready = false;
    player.load(sourceOf([]));
    player.seek(7000);
    expect(main().getAttribute('src')).toBeNull();
    setup.state.ready = true;
    setup.emit();
    expect(main().getAttribute('src')).toContain('/main.');
    loaded(main());
    expect(fake(main()).time).toBeCloseTo(7);
  });

  it('plays when play was pressed before the video had anything', () => {
    setup.state.ready = false;
    player.load(sourceOf([]));
    player.play();
    setup.state.ready = true;
    setup.emit();
    loaded(main());
    expect(fake(main()).paused).toBe(false);
  });

  describe('the given video against the montage', () => {
    const laid = (): PreviewSource => ({
      ...sourceOf([overlay(0, 4000, 8000), overlay(1, 12_000, 16_000)]),
      voiceVolume: 0.4,
      music: { key: 'song', durationMs: 90_000, offsetMs: 0, volume: 0.5 }
    });
    const audio = () => host.querySelector('audio')!;

    it('is the main video alone, with its own sound, and back again', () => {
      start([]);
      player.load(laid());
      player.seek(5000);
      seeked(main());
      const insert = holding('clip0')!;
      expect(main().volume).toBeCloseTo(0.4);
      expect(insert.muted).toBe(false);

      player.showOriginal(true);
      const layers = host.querySelector('.montage-layers')!;
      expect(layers.hasAttribute('data-original')).toBe(true);
      expect(insert.muted).toBe(true);
      expect(audio().muted).toBe(true);
      expect(main().volume).toBe(1);

      player.showOriginal(false);
      expect(layers.hasAttribute('data-original')).toBe(false);
      expect(insert.muted).toBe(false);
      expect(audio().muted).toBe(false);
      expect(main().volume).toBeCloseTo(0.4);
    });

    it('stays at the moment, goes on playing and loads nothing again', () => {
      start([]);
      player.load(laid());
      player.play();
      playedTo(5);
      const addresses = videos().map(el => el.getAttribute('src'));
      for (const on of [true, false, true]) {
        player.showOriginal(on);
        expect(player.playing()).toBe(true);
        expect(player.now()).toBe(5000);
        expect(fake(main()).paused).toBe(false);
        expect(videos().map(el => el.getAttribute('src'))).toEqual(addresses);
      }
      // A clip that comes on the picture meanwhile is as silent as the one before it.
      playedTo(13);
      expect(holding('clip1')!.muted).toBe(true);
      player.showOriginal(false);
      expect(holding('clip1')!.muted).toBe(false);
    });

    it('draws the main video a second time, and stops when nobody looks', () => {
      const drawImage = vi.fn();
      vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({
        drawImage,
        clearRect: vi.fn()
      } as unknown as CanvasRenderingContext2D);
      const calls = new Map<number, () => void>();
      let last = 0;
      Object.assign(main(), {
        requestVideoFrameCallback: (call: () => void) => {
          calls.set(++last, call);
          return last;
        },
        cancelVideoFrameCallback: (id: number) => calls.delete(id)
      });
      Object.defineProperties(main(), {
        videoWidth: { value: 1080 },
        videoHeight: { value: 1920 }
      });
      start([]);
      const canvas = document.createElement('canvas');
      const count = host.querySelectorAll('video').length;
      const stop = player.mirror(canvas);
      expect(drawImage).toHaveBeenCalledTimes(1);
      expect(drawImage.mock.calls[0]![0]).toBe(main());
      expect(host.querySelectorAll('video')).toHaveLength(count);
      expect([canvas.width, canvas.height]).toEqual([1080, 1920]);

      const [call] = [...calls.values()];
      calls.clear();
      call!();
      expect(drawImage).toHaveBeenCalledTimes(2);
      expect(calls.size).toBe(1);
      // On its way to another moment the last frame stays; the new one is drawn when it is there.
      player.seek(9000);
      expect(drawImage).toHaveBeenCalledTimes(2);
      seeked(main());
      expect(drawImage).toHaveBeenCalledTimes(3);

      stop();
      expect(calls.size).toBe(0);
      seeked(main());
      expect(drawImage).toHaveBeenCalledTimes(3);
    });
  });
});

/** The old captions over an insert (088): a layer over every insert, read from the main video. */
describe('burned captions', () => {
  const strip: BurnedCaptions = {
    top: 1_700,
    bottom: 1_800,
    lineTop: 1_720,
    lineBottom: 1_780,
    kind: 'bar',
    inks: [[255, 255, 255]],
    boxes: [],
    shadow: [],
    ringLuma: 40
  };
  const WIDTH = 1_080;
  const HEIGHT = 1_920;
  let player: MontagePlayer;
  let host: HTMLElement;
  let setup: ReturnType<typeof makeLibrary>;
  const videos = () => [...host.querySelectorAll('video')];
  const main = () => videos()[0]!;
  const layer = () => host.querySelector<HTMLCanvasElement>('.montage-layer-burned')!;
  let reads: number;
  let fault: 'none' | 'secure';

  beforeEach(() => {
    installFakes();
    reads = 0;
    fault = 'none';
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    const band = strip.bottom - strip.top;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      clearRect: () => undefined,
      drawImage: () => undefined,
      putImageData: () => undefined,
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      getImageData: () => {
        if (fault === 'secure') throw new DOMException('tainted', 'SecurityError');
        reads++;
        return { data: new Uint8ClampedArray(WIDTH * band * 4) };
      }
    } as unknown as CanvasRenderingContext2D);
    setup = makeLibrary();
    player = createMontagePlayer(setup.library);
    host = document.createElement('div');
    document.body.append(host);
    player.mount(host);
  });
  afterEach(() => {
    player.dispose();
    host.remove();
    for (const name of Object.keys(saved)) {
      const descriptor = saved[name as keyof typeof saved];
      if (descriptor) Object.defineProperty(proto, name, descriptor);
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const loadWith = (burned?: BurnedCaptions | null) => {
    Object.defineProperty(main(), 'videoWidth', { configurable: true, value: WIDTH });
    Object.defineProperty(main(), 'videoHeight', { configurable: true, value: HEIGHT });
    player.load({
      ...sourceOf([overlay(0, 4000, 8000)]),
      ...(burned !== undefined ? { burned } : {})
    });
    loaded(main());
    seeked(main());
  };

  it('stands over every insert and under the Studio’s captions, not inside an insert’s box', () => {
    loadWith(strip);
    const root = host.querySelector('.montage-layers')!;
    const order = [...root.children];
    const burned = order.indexOf(layer());
    expect(burned).toBeGreaterThan(
      order.map(el => el.classList.contains('montage-layer')).lastIndexOf(true)
    );
    expect(burned).toBeLessThan(
      order.findIndex(el => el.classList.contains('montage-layer-captions'))
    );
    expect(layer().closest('.montage-layer')).toBeNull();
  });

  it('asks for the picture to be readable before the first address, and keeps asking for new ones', () => {
    loadWith(strip);
    expect(main().getAttribute('crossorigin')).toBe('anonymous');
    expect(fake(main()).crossAtSrc).toBe('anonymous');
    setup.state.grant++;
    player.seek(1000);
    seeked(main());
    setup.emit();
    player.seek(2000);
    expect(main().getAttribute('src')).toContain('g=2');
    expect(fake(main()).crossAtSrc).toBe('anonymous');
  });

  it('leaves an ordinary montage as it was: no permission asked, nothing drawn', () => {
    loadWith();
    player.seek(4100);
    seeked(main());
    expect(main().hasAttribute('crossorigin')).toBe(false);
    expect(fake(main()).crossAtSrc).toBeNull();
    expect(layer().style.visibility).toBe('hidden');
    expect(reads).toBe(0);
  });

  it('shows the layer over an insert on screen, placed by the strip, and hides it without one', () => {
    loadWith(strip);
    expect(layer().style.visibility).toBe('hidden');
    player.seek(4100);
    seeked(main());
    expect(layer().style.visibility).toBe('visible');
    expect(layer().width).toBe(WIDTH);
    expect(layer().height).toBe(100);
    expect(parseFloat(layer().style.top)).toBeCloseTo((1_700 / HEIGHT) * 100);
    expect(parseFloat(layer().style.height)).toBeCloseTo((100 / HEIGHT) * 100);
    expect(reads).toBeGreaterThan(0);
    player.seek(9000);
    seeked(main());
    expect(layer().style.visibility).toBe('hidden');
  });

  it('draws nothing for a video with no captions found', () => {
    loadWith(null);
    player.seek(4100);
    seeked(main());
    expect(main().getAttribute('crossorigin')).toBe('anonymous');
    expect(layer().style.visibility).toBe('hidden');
    expect(reads).toBe(0);
  });

  it('hides the layer and goes on when the picture cannot be read', () => {
    loadWith(strip);
    fault = 'secure';
    expect(() => {
      player.seek(4100);
      seeked(main());
    }).not.toThrow();
    expect(layer().style.visibility).toBe('hidden');
    player.seek(4200);
    seeked(main());
    expect(player.now()).toBe(4200);
  });

  it('gives the main video its address again when the burned captions appear or go', () => {
    loadWith();
    const before = main().getAttribute('src');
    player.load({ ...sourceOf([overlay(0, 4000, 8000)]), burned: strip });
    expect(main().getAttribute('crossorigin')).toBe('anonymous');
    expect(fake(main()).crossAtSrc).toBe('anonymous');
    expect(main().getAttribute('src')).toBe(before);
    player.load(sourceOf([overlay(0, 4000, 8000)]));
    expect(main().hasAttribute('crossorigin')).toBe(false);
  });

  it('is gone with the player', () => {
    loadWith(strip);
    const element = layer();
    player.dispose();
    expect(element.isConnected).toBe(false);
  });
});

it('wraps the music around its own length', () => {
  expect(loopedMs(5_500, 2_000)).toBe(1_500);
  expect(loopedMs(-500, 2_000)).toBe(1_500);
  expect(loopedMs(700, 0)).toBe(700);
});
