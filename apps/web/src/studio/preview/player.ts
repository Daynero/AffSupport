/**
 * The montage's player (087): every media element of the preview and the clock in one object.
 *
 * The old preview put each insert into one `<video>` and changed its address on the joint, so
 * every joint was a black frame until the new file loaded. Here the overlay on screen and the
 * ones after it are always loaded and parked on their first frame, hidden; the joint only
 * flips `visibility` and calls `play()`. Until a player has a frame of its own, the clip's
 * sprite picture stands under it, so nothing is ever black.
 *
 * The main video is the clock. Everything else follows it and is only sought when it drifts
 * or when the person moves the playhead. React gives this object a place (`mount`) and what
 * to play (`load`); nothing here is React state, and nothing renders per frame.
 */

import { cuesAt } from '@video-compressor/shared';
import { cuesKey, drawCaptionCues, type CaptionContext } from './captionDraw';
import { overlayFrameAt } from '../montage/document';
import type {
  ClipSprite,
  MediaLibrary,
  MontagePlayer,
  PreviewOverlay,
  PreviewSource
} from '../montage/types';
import { spriteBackground, spriteFrameAt } from '../media/sprites';

/** A player is this far off and gets sought; closer than this it is left to play. */
const PREVIEW_DRIFT_MS = 250;

/** Media time wrapped into a looping track. */
export function loopedMs(ms: number, durationMs: number): number {
  if (!(durationMs > 0)) return Math.max(0, ms);
  return ((ms % durationMs) + durationMs) % durationMs;
}

/** Overlay players: the one on screen, the next, and one more ready behind it. */
const OVERLAY_PLAYERS = 3;
/** A seek that takes longer than this shows the sprite frame instead of the old picture. */
const SEEK_GRACE_MS = 60;
/** A paused player is moved only when it is further than this from where it should be. */
const PAUSED_SLACK_MS = 20;
/** A failed address is renewed once; the second failure in a row gives the file up. */
const MAX_FAILURES = 2;

/** One `<video>` with the picture of the sprite under it. */
interface Layer {
  wrap: HTMLDivElement;
  frame: HTMLElement;
  video: HTMLVideoElement;
  /** The file it holds; null before it got one. */
  key: string | null;
  /** The file's content address when it was pointed; another one means it was replaced. */
  content: string | null;
  /** Where it should be once it has metadata, or once the seek in progress ends, in seconds. */
  pending: number | null;
  seekedAt: number;
  /** The overlay it is holding (overlay layers only). */
  overlay: PreviewOverlay | null;
  shown: boolean;
  renewing: boolean;
  /** What was last written to the page, so a frame writes nothing that has not changed. */
  wrote: { wrap: string; video: string; frame: string; scale: string; volume: string };
}

export function createMontagePlayer(library: MediaLibrary): MontagePlayer {
  const root = document.createElement('div');
  root.className = 'montage-layers';

  const makeLayer = (): Layer => {
    const wrap = document.createElement('div');
    wrap.className = 'montage-layer';
    const frame = document.createElement('i');
    frame.className = 'montage-layer-frame';
    const video = document.createElement('video');
    video.playsInline = true;
    video.preload = 'auto';
    wrap.append(frame, video);
    root.append(wrap);
    return {
      wrap,
      frame,
      video,
      key: null,
      content: null,
      pending: null,
      seekedAt: 0,
      overlay: null,
      shown: false,
      renewing: false,
      wrote: { wrap: '', video: '', frame: '', scale: '', volume: '' }
    };
  };

  const main = makeLayer();
  const overlays: Layer[] = Array.from({ length: OVERLAY_PLAYERS }, makeLayer);
  for (const layer of overlays) layer.wrap.style.visibility = 'hidden';
  const music = document.createElement('audio');
  music.preload = 'auto';
  music.loop = true;
  const canvas = document.createElement('canvas');
  canvas.className = 'montage-layer-captions';
  root.append(canvas, music);
  const surface = (): CaptionContext | null =>
    canvas.getContext('2d') as unknown as CaptionContext | null;

  let source: PreviewSource | null = null;
  let disposed = false;
  let wantPlay = false;
  /** The last time asked for: what the clock says while nothing is playing or a seek is open. */
  let target = 0;
  /** The last time the clock reported; it never goes back by itself. */
  let lastNow = 0;
  let frameId = 0;
  let musicKey: string | null = null;
  let drawn: string | null = null;
  let drawnSize = '';
  /** Files given up on, until a `load` no longer names them. */
  const dead = new Set<string>();
  const failures = new Map<string, number>();
  const listeners = new Set<() => void>();
  const disposers: Array<() => void> = [];

  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  // ------------------------------------------------------------ seeking

  /** Moves a player; while it is still seeking (or has no metadata) only the last wish is kept. */
  function seekLayer(layer: Layer, ms: number): void {
    const seconds = Math.max(0, ms / 1000);
    const video = layer.video;
    if (video.seeking || video.readyState < 1) {
      layer.pending = seconds;
      return;
    }
    layer.pending = null;
    layer.seekedAt = performance.now();
    video.currentTime = seconds;
  }

  function flushPending(layer: Layer): void {
    const wish = layer.pending;
    if (wish === null || layer.video.seeking || layer.video.readyState < 1) return;
    layer.pending = null;
    layer.seekedAt = performance.now();
    layer.video.currentTime = wish;
  }

  /** Where a layer is, or is about to be, in ms of its own file. */
  const layerMs = (layer: Layer): number =>
    layer.pending !== null ? layer.pending * 1000 : layer.video.currentTime * 1000;

  // ------------------------------------------------------------ sources

  /** A player gets another file only when the file changed (or its address failed). */
  function point(layer: Layer, key: string | null, atMs: number): void {
    if (key === null) return;
    if (layer.key === key) return;
    const url = library.url(key);
    layer.key = key;
    layer.content = library.facts(key)?.contentId ?? null;
    layer.pending = null;
    layer.renewing = false;
    // No address yet is "not yet", not "never": `reaim` asks again when the library changes.
    if (url === null || dead.has(key)) {
      layer.video.removeAttribute('src');
      layer.video.load();
      layer.pending = Math.max(0, atMs / 1000);
      return;
    }
    layer.video.src = url;
    layer.pending = Math.max(0, atMs / 1000);
    layer.seekedAt = performance.now();
  }

  /**
   * Asks again for what could not be had: a player with a file but no address gets it now, and a
   * player whose file was replaced under the same key (another content address) is pointed anew
   * at the same moment. A renewed grant alone changes nothing here.
   */
  function reaim(layer: Layer): void {
    const key = layer.key;
    if (key === null || dead.has(key)) return;
    const content = library.facts(key)?.contentId ?? null;
    if (content !== null && layer.content !== null && content !== layer.content) {
      const at = layer === main ? (wantPlay ? lastNow : target) : layerMs(layer);
      layer.key = null;
      point(layer, key, at);
    } else if (content !== null && layer.content === null) {
      layer.content = content;
    }
    if (layer.key === null || layer.video.getAttribute('src')) return;
    const url = library.url(key);
    if (url === null) return;
    layer.video.src = url;
    layer.seekedAt = performance.now();
    if (layer === main && wantPlay) void layer.video.play().catch(() => undefined);
  }

  function park(layer: Layer): void {
    layer.key = null;
    layer.overlay = null;
    layer.shown = false;
    layer.pending = null;
    if (!layer.video.paused) layer.video.pause();
    layer.video.removeAttribute('src');
    layer.video.load();
  }

  // ------------------------------------------------------------ what is shown

  const write = (layer: Layer, name: keyof Layer['wrote'], value: string, apply: () => void) => {
    if (layer.wrote[name] === value) return;
    layer.wrote[name] = value;
    apply();
  };

  /** The frame of the sprite for a moment of a file; kept while the player has no picture. */
  function paintFrame(layer: Layer, key: string | null, atMs: number, visible: boolean): void {
    const sprite: ClipSprite | null = key && visible ? library.sprite(key) : null;
    if (!sprite) {
      write(layer, 'frame', 'none', () => {
        layer.frame.style.visibility = 'hidden';
      });
      return;
    }
    const frame = spriteFrameAt(sprite, atMs);
    const signature = `${sprite.url}#${frame}`;
    write(layer, 'frame', signature, () => {
      const style = spriteBackground(sprite, frame);
      layer.frame.style.backgroundImage = style.backgroundImage;
      layer.frame.style.backgroundSize = style.backgroundSize;
      layer.frame.style.backgroundPosition = style.backgroundPosition;
      layer.frame.style.setProperty('--montage-frame-aspect', String(sprite.aspect));
      layer.frame.style.visibility = 'visible';
    });
  }

  /** Does the player have a picture of its own at the moment? */
  function hasPicture(layer: Layer): boolean {
    const video = layer.video;
    if (video.readyState < 2) return false;
    if (video.seeking || layer.pending !== null)
      return performance.now() - layer.seekedAt <= SEEK_GRACE_MS;
    return true;
  }

  function setVolume(layer: Layer, gain: number): void {
    write(layer, 'volume', String(gain), () => {
      layer.video.muted = gain === 0;
      layer.video.volume = Math.min(1, Math.max(0, gain));
    });
  }

  function showVideo(layer: Layer, ready: boolean): void {
    write(layer, 'video', ready ? 'v' : 'h', () => {
      layer.video.style.visibility = ready ? 'visible' : 'hidden';
    });
  }

  // ------------------------------------------------------------ the overlays

  /** The overlays that should be loaded at `ms`: the one on screen, then the next two. */
  function wantedAt(list: readonly PreviewOverlay[], ms: number): PreviewOverlay[] {
    const first = list.findIndex(item => ms < item.endMs);
    return first < 0 ? [] : list.slice(first, first + OVERLAY_PLAYERS);
  }

  /** Gives each wanted overlay a player; a player whose overlay is no longer wanted is freed. */
  function assign(list: readonly PreviewOverlay[], ms: number): void {
    const wanted = wantedAt(list, ms);
    for (const layer of overlays) {
      const held = layer.overlay;
      if (!held) continue;
      const now = wanted.find(item => item.id === held.id);
      if (!now) {
        // Freed: it stays loaded with its file (an adjacent insert may use the same one) but
        // stops playing and is hidden; the next assignment re-aims it.
        layer.overlay = null;
        layer.shown = false;
        if (!layer.video.paused) layer.video.pause();
      } else if (now !== held) {
        const moved = now.offsetMs !== held.offsetMs;
        layer.overlay = now;
        if (now.key !== held.key) {
          layer.key = null;
          point(layer, now.key, now.offsetMs);
        } else if (moved && !(ms >= now.startMs)) {
          seekLayer(layer, now.offsetMs);
        }
      }
    }
    for (const item of wanted) {
      if (overlays.some(layer => layer.overlay?.id === item.id)) continue;
      // Prefer a free player that already holds this very file: no new address needed.
      const free = overlays.filter(layer => layer.overlay === null);
      const layer = free.find(candidate => candidate.key === item.key) ?? free[0];
      if (!layer) continue;
      layer.overlay = item;
      layer.shown = false;
      const at = ms >= item.startMs ? overlayFrameAt(item, ms).clipMs : item.offsetMs;
      if (layer.key === item.key) seekLayer(layer, at);
      else point(layer, item.key, at);
    }
  }

  function updateOverlays(ms: number, playing: boolean): void {
    if (!source) return;
    assign(source.overlays, ms);
    for (const layer of overlays) {
      const item = layer.overlay;
      const video = layer.video;
      const current = item !== null && ms >= item.startMs && ms < item.endMs;
      if (!item || !current) {
        write(layer, 'wrap', 'hidden', () => {
          layer.wrap.style.visibility = 'hidden';
        });
        if (layer.shown || (item && !video.paused)) {
          // It was on screen (or running) and is not any more: back to its first frame.
          layer.shown = false;
          if (!video.paused) video.pause();
          if (item) seekLayer(layer, item.offsetMs);
        }
        continue;
      }
      const { clipMs, scale } = overlayFrameAt(item, ms);
      const ready = hasPicture(layer);
      if (!layer.shown) {
        layer.shown = true;
        // Parked on its first frame already when the joint was prepared in time; a seek into
        // the middle of the overlay (scrubbing) is a seek.
        if (Math.abs(layerMs(layer) - clipMs) > (playing ? PREVIEW_DRIFT_MS : PAUSED_SLACK_MS))
          seekLayer(layer, clipMs);
      } else {
        const slack = playing ? PREVIEW_DRIFT_MS : PAUSED_SLACK_MS;
        if (Math.abs(layerMs(layer) - clipMs) > slack) seekLayer(layer, clipMs);
      }
      write(layer, 'wrap', 'visible', () => {
        layer.wrap.style.visibility = 'visible';
      });
      write(layer, 'scale', scale.toFixed(4), () => {
        layer.wrap.style.transform = scale === 1 ? '' : `scale(${scale})`;
      });
      setVolume(layer, item.volume);
      showVideo(layer, ready && !dead.has(item.key));
      paintFrame(layer, item.key, clipMs, !ready);
      if (playing && video.paused && video.readyState >= 1 && !dead.has(item.key))
        void video.play().catch(() => undefined);
      else if (!playing && !video.paused) video.pause();
    }
  }

  /** Right after a joint, and while paused: players that are only prepared stay on frame one. */
  function prepareFrames(): void {
    for (const layer of overlays) {
      const item = layer.overlay;
      if (!item || layer.shown) continue;
      if (layer.pending === null && layer.video.readyState >= 1 && !layer.video.seeking) {
        if (Math.abs(layer.video.currentTime * 1000 - item.offsetMs) > PAUSED_SLACK_MS)
          seekLayer(layer, item.offsetMs);
      }
    }
  }

  // ------------------------------------------------------------ the rest of the picture

  function updateMusic(ms: number, playing: boolean): void {
    const track = source?.music ?? null;
    if (!track) {
      if (musicKey !== null) {
        musicKey = null;
        music.pause();
        music.removeAttribute('src');
        music.load();
      }
      return;
    }
    if (musicKey !== track.key || !music.getAttribute('src')) {
      musicKey = track.key;
      const url = library.url(track.key);
      if (url) music.src = url;
      else music.removeAttribute('src');
    }
    music.muted = track.volume === 0;
    music.volume = Math.min(1, Math.max(0, track.volume));
    const at = loopedMs(ms + track.offsetMs, track.durationMs);
    if (music.readyState >= 1 && !music.seeking) {
      const gap = Math.abs(music.currentTime * 1000 - at);
      const wrapped = track.durationMs > 0 ? Math.min(gap, track.durationMs - gap) : gap;
      if (wrapped > PREVIEW_DRIFT_MS || (!playing && wrapped > PAUSED_SLACK_MS))
        music.currentTime = at / 1000;
    }
    if (playing && music.paused && music.readyState >= 1) void music.play().catch(() => undefined);
    else if (!playing && !music.paused) music.pause();
  }

  function updateCaptions(ms: number): void {
    const captions = source?.captions ?? null;
    if (!captions) {
      if (drawn !== 'none') {
        drawn = 'none';
        surface()?.clearRect(0, 0, canvas.width, canvas.height);
      }
      return;
    }
    const size = `${captions.width}x${captions.height}`;
    if (drawnSize !== size) {
      drawnSize = size;
      canvas.width = captions.width;
      canvas.height = captions.height;
      drawn = null;
    }
    const showing = cuesAt(captions.cues, ms);
    const key = `${captions.style}|${captions.layout.y}|${captions.layout.scale}|${cuesKey(showing)}`;
    if (drawn === key) return;
    drawn = key;
    const context = surface();
    if (context)
      drawCaptionCues(context, showing, {
        style: captions.style,
        layout: captions.layout,
        width: captions.width,
        height: captions.height
      });
  }

  // ------------------------------------------------------------ the clock

  const totalMs = () => source?.totalMs ?? 0;

  function now(): number {
    const video = main.video;
    if (!wantPlay || main.pending !== null || video.seeking) return target;
    // No picture yet, stalled, or reloading: the time stands where it was.
    if (video.readyState < 2) return lastNow;
    lastNow = Math.min(totalMs() || Infinity, video.currentTime * 1000);
    return lastNow;
  }

  /** Puts everything where `ms` says. */
  function apply(ms: number, playing: boolean): void {
    if (!source) return;
    setVolume(main, source.voiceVolume);
    const ready = source.main !== null && hasPicture(main) && !dead.has(source.main);
    showVideo(main, ready);
    paintFrame(main, source.main, ms, !ready);
    updateOverlays(ms, playing);
    updateMusic(ms, playing);
    updateCaptions(ms);
    if (!playing) prepareFrames();
  }

  function pauseAll(): void {
    wantPlay = false;
    if (!main.video.paused) main.video.pause();
    for (const layer of overlays) if (!layer.video.paused) layer.video.pause();
    if (!music.paused) music.pause();
  }

  function stopAtEnd(): void {
    const end = totalMs();
    pauseAll();
    target = end;
    lastNow = end;
    if (main.video.readyState >= 1 && !main.video.seeking) {
      // The file may be a little longer than the video: stand on the last moment.
      if (Math.abs(main.video.currentTime * 1000 - end) > PAUSED_SLACK_MS) seekLayer(main, end);
    }
    apply(end, false);
    notify();
  }

  /** One step of playing; the animation frame and, in a hidden tab, `timeupdate` run it. */
  function step(): boolean {
    if (!wantPlay || disposed) return false;
    const ms = now();
    if (main.video.ended || (totalMs() > 0 && ms >= totalMs())) {
      stopAtEnd();
      return false;
    }
    target = ms;
    apply(ms, true);
    notify();
    return true;
  }

  function loop(): void {
    frameId = 0;
    if (step()) frameId = requestAnimationFrame(loop);
  }

  function startLoop(): void {
    if (frameId === 0) frameId = requestAnimationFrame(loop);
  }

  // ------------------------------------------------------------ errors

  function onError(layer: Layer): void {
    const key = layer.key;
    if (key === null || layer.renewing || disposed || !layer.video.getAttribute('src')) return;
    const count = (failures.get(key) ?? 0) + 1;
    failures.set(key, count);
    if (count >= MAX_FAILURES) {
      // The sprite frame stays; the main video stops, an overlay just looks like its picture.
      dead.add(key);
      if (layer === main) {
        pauseAll();
        target = lastNow;
        notify();
      }
      if (source) apply(wantPlay ? lastNow : target, wantPlay);
      return;
    }
    layer.renewing = true;
    const resumeAt = layer === main ? (wantPlay ? lastNow : target) : layerMs(layer);
    void library
      .renew()
      .catch(() => undefined)
      .then(() => {
        layer.renewing = false;
        if (disposed || layer.key !== key) return;
        const url = library.url(key);
        if (url === null) {
          // No grant yet: the player waits, and `reaim` gives it the address when it comes.
          layer.video.removeAttribute('src');
          layer.video.load();
          layer.pending = Math.max(0, resumeAt / 1000);
          return;
        }
        layer.video.src = url;
        layer.pending = Math.max(0, resumeAt / 1000);
        layer.seekedAt = performance.now();
        if (layer === main && wantPlay) void layer.video.play().catch(() => undefined);
      });
  }

  // ------------------------------------------------------------ listeners

  const on = <T extends EventTarget>(
    element: T,
    type: string,
    handler: (event: Event) => void
  ): void => {
    element.addEventListener(type, handler);
    disposers.push(() => element.removeEventListener(type, handler));
  };

  for (const layer of [main, ...overlays]) {
    on(layer.video, 'loadedmetadata', () => flushPending(layer));
    on(layer.video, 'seeked', () => {
      flushPending(layer);
      if (!wantPlay && source) apply(target, false);
    });
    on(layer.video, 'loadeddata', () => {
      if (layer.key !== null) failures.delete(layer.key);
      // "Play" pressed before the video had anything to play waits here and then starts.
      if (layer === main && wantPlay && main.video.paused)
        void main.video.play().catch(() => undefined);
      if (!wantPlay && source) apply(target, false);
    });
    on(layer.video, 'error', () => onError(layer));
  }
  on(main.video, 'ended', () => {
    if (wantPlay) step();
  });
  // A hidden tab stops animation frames while the video plays on; its own time updates carry
  // the clock instead.
  on(main.video, 'timeupdate', () => {
    if (wantPlay && document.hidden) step();
  });
  on(music, 'error', () => {
    // Music is not worth a retry loop: it just stays silent until the next `load`.
    musicKey = null;
  });

  // The sprites arrive after the call that asked for them.
  const unsubscribe = library.subscribe(() => {
    if (disposed || !source) return;
    for (const layer of [main, ...overlays]) {
      layer.wrote.frame = '';
      reaim(layer);
    }
    apply(wantPlay ? lastNow : target, wantPlay);
  });

  // ------------------------------------------------------------ the public side

  return {
    mount(host) {
      host.append(root);
      return () => {
        if (root.parentNode === host) host.removeChild(root);
      };
    },

    load(next) {
      if (disposed) return;
      const previous = source;
      source = next;
      // Files given up on are tried again only once nothing names them.
      const named = new Set<string>(next.overlays.map(item => item.key));
      if (next.main) named.add(next.main);
      if (next.music) named.add(next.music.key);
      for (const key of [...dead]) if (!named.has(key)) dead.delete(key);
      for (const key of [...failures.keys()]) if (!named.has(key)) failures.delete(key);

      const at = wantPlay ? lastNow : target;
      if (next.main !== (previous?.main ?? null)) {
        if (next.main) {
          main.key = null;
          point(main, next.main, at);
        } else park(main);
      } else if (main.key === null && next.main) {
        point(main, next.main, at);
      }
      // Overlays whose file or place changed are re-aimed by `assign`; a player holding an
      // overlay that is gone is freed there too.
      if (target > totalMs()) target = totalMs();
      for (const layer of [main, ...overlays]) reaim(layer);
      const ms = wantPlay ? now() : target;
      apply(ms, wantPlay);
      if (wantPlay && next.main && main.video.paused && main.video.readyState >= 1)
        void main.video.play().catch(() => undefined);
      if (wantPlay) startLoop();
      notify();
    },

    now,
    playing: () => wantPlay,

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    seek(ms) {
      if (disposed) return;
      const at = Math.min(totalMs() || Infinity, Math.max(0, ms));
      target = at;
      lastNow = at;
      seekLayer(main, at);
      apply(at, wantPlay);
      notify();
    },

    play() {
      if (disposed || !source || !source.main) return;
      if (now() >= totalMs() - 1) {
        target = 0;
        lastNow = 0;
        seekLayer(main, 0);
      }
      wantPlay = true;
      if (dead.has(source.main)) {
        wantPlay = false;
        return;
      }
      void main.video.play().catch(() => undefined);
      apply(target, true);
      startLoop();
      notify();
    },

    pause() {
      if (disposed || !wantPlay) return;
      target = now();
      pauseAll();
      if (source) apply(target, false);
      notify();
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      wantPlay = false;
      if (frameId) cancelAnimationFrame(frameId);
      frameId = 0;
      unsubscribe();
      for (const off of disposers) off();
      disposers.length = 0;
      for (const layer of [main, ...overlays]) {
        layer.video.pause();
        layer.video.removeAttribute('src');
        layer.video.load();
      }
      music.pause();
      music.removeAttribute('src');
      music.load();
      root.remove();
      listeners.clear();
      source = null;
    }
  };
}
