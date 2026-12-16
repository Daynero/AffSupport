// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMontagePlayer, loopedMs } from '../apps/web/src/studio/preview/player';
import type {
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
}
const fakes = new WeakMap<HTMLMediaElement, Fake>();
const fake = (el: HTMLMediaElement): Fake => {
  let state = fakes.get(el);
  if (!state) {
    state = { time: 0, paused: true, seeking: false, ready: 0, plays: 0 };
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
  const state = { grant: 1, ready: true, renews: 0 };
  const library: MediaLibrary = {
    facts: () => null,
    url: key => (state.ready ? `/v/${key}.mp4?g=${state.grant}` : null),
    tile: () => null,
    sprite: () => null,
    peaks: async () => null,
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
  const videos = () => [...host.querySelectorAll('video')];
  const main = () => videos()[0]!;
  const holding = (key: string) =>
    videos().find(el => el.getAttribute('src')?.includes(`/${key}.`));

  beforeEach(() => {
    installFakes();
    vi.stubGlobal('requestAnimationFrame', () => 1);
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
    expect(second.parentElement!.style.visibility).toBe('visible');
    expect(videos().map(el => el.getAttribute('src'))).toEqual(before);
  });

  it('keeps every src when only the read grant is renewed', () => {
    start([overlay(0, 4000, 8000), overlay(1, 8000, 12000)]);
    const before = videos().map(el => el.getAttribute('src'));
    setup.state.grant++;
    setup.emit();
    expect(videos().map(el => el.getAttribute('src'))).toEqual(before);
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
});

it('wraps the music around its own length', () => {
  expect(loopedMs(5_500, 2_000)).toBe(1_500);
  expect(loopedMs(-500, 2_000)).toBe(1_500);
  expect(loopedMs(700, 0)).toBe(700);
});
