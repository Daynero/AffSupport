/**
 * The montage's player (087): every media element of the preview and the clock in one object.
 *
 * The old preview put each insert into one `<video>` and changed its address on the joint, so
 * every joint was a black frame until the new file loaded. Here the overlay on screen and the
 * ones after it are always loaded and parked on their first frame, hidden; the joint only
 * flips `visibility` and calls `play()`. Until a player has a frame of its own, the clip's
 * sprite picture stands under it, so nothing is ever black.
 *
 * The main video is the clock. Everything else follows it: an overlay that fell behind plays a
 * little faster until it is back (`follow`), and is sought only when it is far off or when the
 * person moves the playhead. React gives this object a place (`mount`) and what to play
 * (`load`); nothing here is React state, and nothing renders per frame.
 *
 * A streaming address works for ten minutes, and the browser asks a dead one again and again for
 * half a minute before it says so. So a player takes a better address as soon as the library has
 * one (`refresh`): at once while it stands, and while it plays only when it runs out of data. Its
 * last picture stays on the screen until the same moment is here from the new address.
 */

import { cuesAt, insertBlurShare } from '@video-compressor/shared';
import { cuesKey, drawCaptionCues, type CaptionContext } from './captionDraw';
import { overlayFrameAt } from '../montage/document';
import { studioAttempt } from '../diagnostics';
import type {
  ClipSprite,
  HeldFile,
  MediaLibrary,
  MontagePlayer,
  PreviewOverlay,
  PreviewSource
} from '../montage/types';
import { spriteBackground, spriteFrameAt } from '../media/sprites';
import { createBurnedLayer } from './burned';
import { createMirror } from './mirror';

/** Music this far off is sought; closer than this it is left to play. */
const MUSIC_DRIFT_MS = 250;
/** A playing overlay this far off starts to catch up; this close to the clock it is back. */
const LAG_MS = 80;
const CAUGHT_UP_MS = 20;
/** It catches up by playing this much faster (or slower, when it is the one ahead). */
const CATCH_UP_RATE = 1.2;
/** Further off than this it is sought. */
const LOST_MS = 1_000;
/**
 * The browser puts a player that has stood for some 15 s to sleep, and a 4K file takes half a
 * second to wake: the next overlay that has stood this long is woken this long before its joint.
 */
const STOOD_MS = 10_000;
const WAKE_AHEAD_MS = 2_000;

/** Media time wrapped into a looping track. */
export function loopedMs(ms: number, durationMs: number): number {
  if (!(durationMs > 0)) return Math.max(0, ms);
  return ((ms % durationMs) + durationMs) % durationMs;
}

/** A file up to this size is held whole by the page; a larger one is streamed. */
const CLIP_COPY_BYTES = 32 * 1024 * 1024;
const MAIN_COPY_BYTES = 160 * 1024 * 1024;
/** Overlay players: the one on screen, the next, and one more ready behind it. */
const OVERLAY_PLAYERS = 3;
/** A seek that takes longer than this shows the sprite frame instead of the old picture. */
const SEEK_GRACE_MS = 60;
/** A paused player is moved only when it is further than this from where it should be. */
const PAUSED_SLACK_MS = 20;
/** A failed address is renewed once; the second failure in a row gives the file up. */
const MAX_FAILURES = 2;
/** The last picture of a player that changes its address: good enough for the preview's size. */
const STILL_MAX_PX = 1_440;
/** It stands for the moment it was taken at, and for what is this near. */
const STILL_NEAR_MS = 250;

/** One `<video>` with the picture of the sprite under it. */
interface Layer {
  /** The clip's box: it is placed and sized by the overlay's frame, and cuts what passes it. */
  wrap: HTMLDivElement;
  /** Inside the box, where the zoom works: it cannot leave the box, as in the render. */
  inside: HTMLDivElement;
  frame: HTMLElement;
  /** Its last picture, while it takes the same file from another address. */
  still: HTMLCanvasElement;
  /** The moment of the file that picture shows; null when there is none. */
  stillMs: number | null;
  video: HTMLVideoElement;
  /** The file it holds; null before it got one. */
  key: string | null;
  /** The file's content address when it was pointed; another one means it was replaced. */
  content: string | null;
  /** Where it should be once it has metadata, or once the seek in progress ends, in seconds. */
  pending: number | null;
  seekedAt: number;
  /** What its last seek took: where to aim the next one while the clock is running. */
  seekCost: number;
  /** The overlay it is holding (overlay layers only). */
  overlay: PreviewOverlay | null;
  shown: boolean;
  renewing: boolean;
  /** What was last written to the page, so a frame writes nothing that has not changed. */
  wrote: {
    wrap: string;
    video: string;
    frame: string;
    still: string;
    scale: string;
    place: string;
    blur: string;
    volume: string;
  };
}

/** A picture this close to where it should be is not sought again. */
const SAME_PLACE_MS = 120;

/**
 * The second half of a clip's blur. The browser fades a blurred picture out at its edges, for
 * beyond them there is nothing; this divides it by what is left there, so the edges are whole.
 * It goes a hair beyond the box, and the style cuts it there: cut at the box itself, a box that
 * ends inside a pixel would leave that pixel to the video under it. The export does the same
 * (`blurFilter` of the agent).
 */
function makeEdges(id: string): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'montage-layer-edges');
  svg.setAttribute('aria-hidden', 'true');
  const filter = document.createElementNS(NS, 'filter');
  const region = { x: '-0.01', y: '-0.01', width: '1.02', height: '1.02' };
  for (const [name, value] of Object.entries({
    id,
    ...region,
    'color-interpolation-filters': 'sRGB'
  }))
    filter.setAttribute(name, value);
  const transfer = document.createElementNS(NS, 'feComponentTransfer');
  const alpha = document.createElementNS(NS, 'feFuncA');
  alpha.setAttribute('type', 'linear');
  alpha.setAttribute('slope', '255');
  transfer.append(alpha);
  filter.append(transfer);
  svg.append(filter);
  return svg;
}
let players = 0;

export function createMontagePlayer(library: MediaLibrary): MontagePlayer {
  const root = document.createElement('div');
  root.className = 'montage-layers';
  players += 1;
  const edges = `montage-edges-${players}`;
  root.style.setProperty('--montage-edges', `url("#${edges}")`);
  root.append(makeEdges(edges));

  const makeLayer = (): Layer => {
    const wrap = document.createElement('div');
    wrap.className = 'montage-layer';
    const frame = document.createElement('i');
    frame.className = 'montage-layer-frame';
    const still = document.createElement('canvas');
    still.className = 'montage-layer-still';
    const video = document.createElement('video');
    video.playsInline = true;
    video.preload = 'auto';
    const inside = document.createElement('div');
    inside.className = 'montage-layer-inside';
    inside.append(frame, still, video);
    wrap.append(inside);
    root.append(wrap);
    return {
      wrap,
      inside,
      frame,
      still,
      stillMs: null,
      video,
      key: null,
      content: null,
      pending: null,
      seekedAt: 0,
      seekCost: 0,
      overlay: null,
      shown: false,
      renewing: false,
      wrote: {
        wrap: '',
        video: '',
        frame: '',
        still: '',
        scale: '',
        place: '',
        blur: '',
        volume: ''
      }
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
  // Over every insert and under the Studio's own captions: the order of these three is the order
  // of the picture, and a box of an insert must never cut or scale the burned captions.
  const burned = createBurnedLayer(main.video, () => {
    studioAttempt('edit', 'burned-captions')('failed', 'failed');
  });
  root.append(burned.canvas, canvas, music);
  const surface = (): CaptionContext | null =>
    canvas.getContext('2d') as unknown as CaptionContext | null;

  let source: PreviewSource | null = null;
  let disposed = false;
  let wantPlay = false;
  /** Only the main video is seen and heard. */
  let original = false;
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

  // ------------------------------------------------------------ reading the main picture

  /**
   * The picture of a video can be read back only when it came with permission, and the element
   * must say so before it is given an address. Only the main video of a montage over a finished
   * video (`burned` is set, even to null) does; every other player is left exactly as it was.
   * Returns true when the setting changed.
   */
  function allowReading(layer: Layer): boolean {
    if (layer !== main) return false;
    const want = source?.burned !== undefined ? 'anonymous' : null;
    if (main.video.getAttribute('crossorigin') === want) return false;
    if (want === null) main.video.removeAttribute('crossorigin');
    else main.video.crossOrigin = want;
    return true;
  }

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

  const setRate = (layer: Layer, rate: number): void => {
    if (layer.video.playbackRate !== rate) layer.video.playbackRate = rate;
  };

  /**
   * Keeps a playing overlay with the clock. A seek would not bring it back: into a 4K file it
   * takes longer than the lag it is meant to cure, so every next moment would ask for another
   * one, and the insert would play as a row of stills. So a lag is played off, and only an
   * overlay that is far away is sought, to where the clock will be when the seek ends.
   */
  function follow(layer: Layer, clipMs: number): void {
    const video = layer.video;
    if (video.readyState < 1) {
      // Not open yet: it starts from where the clock is by then.
      layer.pending = Math.max(0, clipMs / 1000);
      return;
    }
    if (video.seeking || layer.pending !== null) return;
    const lag = clipMs - video.currentTime * 1000;
    const off = Math.abs(lag);
    if (off > LOST_MS) {
      setRate(layer, 1);
      seekLayer(layer, clipMs + layer.seekCost);
    } else if (off > LAG_MS) setRate(layer, lag > 0 ? CATCH_UP_RATE : 1 / CATCH_UP_RATE);
    else if (off < CAUGHT_UP_MS) setRate(layer, 1);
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
    if (url !== null && !dead.has(key) && url === layer.video.getAttribute('src')) {
      // The same bytes under another key (a file from this computer was uploaded): nothing is
      // loaded again, and the picture stays.
      layer.key = key;
      layer.content = library.facts(key)?.contentId ?? null;
      if (Math.abs(layerMs(layer) - atMs) > SAME_PLACE_MS) seekLayer(layer, atMs);
      return;
    }
    layer.key = key;
    layer.content = library.facts(key)?.contentId ?? null;
    layer.pending = null;
    layer.stillMs = null;
    layer.renewing = false;
    // No address yet is "not yet", not "never": `reaim` asks again when the library changes.
    if (url === null || dead.has(key)) {
      layer.video.removeAttribute('src');
      layer.video.load();
      layer.pending = Math.max(0, atMs / 1000);
      return;
    }
    allowReading(layer);
    layer.video.src = url;
    layer.pending = Math.max(0, atMs / 1000);
    layer.seekedAt = performance.now();
  }

  /** Where a player has to be now, in ms of its own file. */
  const placeOf = (layer: Layer): number =>
    layer === main ? (wantPlay ? lastNow : target) : layerMs(layer);

  /** It waits: for what comes next while it plays, for one picture while it stands. */
  const waits = (layer: Layer): boolean =>
    layer.video.seeking || layer.video.readyState < (wantPlay ? 3 : 2);

  /** Keeps what a player shows at `ms` on the screen, until it can show it from another address. */
  function keepPicture(layer: Layer, ms: number): void {
    const { still, video } = layer;
    if (layer !== main && !layer.shown) return;
    if (!hasPicture(layer) || !(video.videoWidth > 0)) return;
    if (Math.abs(video.currentTime * 1000 - ms) > STILL_NEAR_MS) return;
    const scale = Math.min(1, STILL_MAX_PX / Math.max(video.videoWidth, video.videoHeight));
    still.width = Math.round(video.videoWidth * scale);
    still.height = Math.round(video.videoHeight * scale);
    still.getContext('2d')?.drawImage(video, 0, 0, still.width, still.height);
    layer.stillMs = ms;
  }

  /** The same file from another address, from the moment `ms` on. */
  function change(layer: Layer, url: string, ms: number): void {
    keepPicture(layer, ms);
    allowReading(layer);
    layer.video.src = url;
    layer.pending = Math.max(0, ms / 1000);
    layer.seekedAt = performance.now();
    if (layer === main && wantPlay) void layer.video.play().catch(() => undefined);
  }

  /** Takes the file from where the library has it now: its own copy, or a newer grant's address. */
  function refresh(layer: Layer): void {
    const { key } = layer;
    const held = layer.video.getAttribute('src');
    if (key === null || !held || layer.renewing || dead.has(key)) return;
    const url = library.url(key);
    if (url !== null && url !== held) change(layer, url, placeOf(layer));
  }

  /**
   * Asks again for what could not be had: a player with a file but no address gets it now, and a
   * player whose file was replaced under the same key (another content address) is pointed anew
   * at the same moment. A better address is taken by every player but one that plays before
   * somebody's eyes; in a hidden tab nobody needs it yet.
   */
  function reaim(layer: Layer): void {
    const key = layer.key;
    if (key === null || dead.has(key)) return;
    const content = library.facts(key)?.contentId ?? null;
    if (content !== null && layer.content !== null && content !== layer.content) {
      const at = placeOf(layer);
      layer.key = null;
      point(layer, key, at);
    } else if (content !== null && layer.content === null) {
      layer.content = content;
    }
    if (layer.key === null) return;
    const url = library.url(key);
    if (url === null) return;
    const held = layer.video.getAttribute('src');
    if (held) {
      // A free player is asked again when it gets an overlay (`assign`).
      if (layer !== main && !layer.overlay) return;
      const unseen = !wantPlay || (layer !== main && !layer.shown);
      if ((unseen && !document.hidden) || waits(layer)) refresh(layer);
      return;
    }
    allowReading(layer);
    layer.video.src = url;
    layer.seekedAt = performance.now();
    if (layer === main && wantPlay) void layer.video.play().catch(() => undefined);
  }

  function park(layer: Layer): void {
    layer.key = null;
    layer.overlay = null;
    layer.shown = false;
    layer.pending = null;
    layer.stillMs = null;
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

  /**
   * The frame of the sprite for a moment of a file, under the video: what is seen while the
   * player has no picture. Once it has one (`ready`) the frame stays as it was: the browser may
   * draw that picture a moment later, and whatever is under the layer would show through.
   */
  function paintFrame(layer: Layer, key: string | null, atMs: number, ready: boolean): void {
    const sprite: ClipSprite | null = key ? library.sprite(key) : null;
    if (!sprite) {
      write(layer, 'frame', 'none', () => {
        layer.frame.style.visibility = 'hidden';
      });
      return;
    }
    if (ready && layer.wrote.frame.startsWith(`${sprite.url}#`)) return;
    const frame = spriteFrameAt(sprite, atMs);
    const signature = `${sprite.url}#${frame}`;
    write(layer, 'frame', signature, () => {
      const style = spriteBackground(sprite, frame);
      layer.frame.style.backgroundImage = style.backgroundImage;
      layer.frame.style.backgroundSize = style.backgroundSize;
      layer.frame.style.backgroundPosition = style.backgroundPosition;
      layer.frame.style.setProperty('--montage-frame-aspect', String(sprite.aspect));
      layer.frame.style.visibility = 'inherit';
    });
  }

  /** The kept picture is seen at its own moment only; further on there is the sprite or the video. */
  function paintStill(layer: Layer, atMs: number): void {
    if (layer.stillMs !== null && Math.abs(atMs - layer.stillMs) > STILL_NEAR_MS)
      layer.stillMs = null;
    const kept = layer.stillMs !== null;
    write(layer, 'still', kept ? 'v' : 'h', () => {
      layer.still.style.visibility = kept ? 'inherit' : 'hidden';
      if (!kept) layer.still.width = 0;
    });
  }

  /** The player is where it was sent, with the picture of that moment. */
  const stands = (layer: Layer): boolean =>
    layer.video.readyState >= 2 && !layer.video.seeking && layer.pending === null;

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

  /**
   * `inherit`, never `visible`: a part that says `visible` is seen inside a hidden layer too, and
   * a clip whose time has passed would stay over the video.
   */
  function showVideo(layer: Layer, ready: boolean): void {
    write(layer, 'video', ready ? 'v' : 'h', () => {
      layer.video.style.visibility = ready ? 'inherit' : 'hidden';
    });
  }

  /**
   * A clip's blur, a share of the picture's short side: its box is the picture's until the frame
   * scales it, and the blur is scaled with it. `glide`: this very clip is on the screen already,
   * and goes over to the new blur; any other has it at once, before anybody sees the clip.
   */
  function setBlur(layer: Layer, item: PreviewOverlay, glide: boolean): void {
    const share = insertBlurShare(item.blur);
    write(layer, 'blur', `${item.id}|${item.key}|${share}`, () => {
      const { style, dataset } = layer.wrap;
      if (glide) dataset.glide = 'true';
      else delete dataset.glide;
      // On its way to none the filter stays: it is taken off when there is nothing left of it.
      if (share > 0) dataset.blur = 'true';
      else if (!glide) delete dataset.blur;
      style.setProperty('--montage-blur', (share * 100).toFixed(4));
    });
  }

  // ------------------------------------------------------------ the overlays

  /** The overlays that should be loaded at `ms`: the one on screen, then the next two. */
  function wantedAt(list: readonly PreviewOverlay[], ms: number): PreviewOverlay[] {
    const first = list.findIndex(item => ms < item.endMs);
    return first < 0 ? [] : list.slice(first, first + OVERLAY_PLAYERS);
  }

  /** What `hold` was last asked for: nothing to ask again until one of these changes. */
  let ahead: { source: PreviewSource | null; first: number; playing: boolean } | null = null;

  /**
   * Has the files at hand before they are needed: the clips from the one on screen on, and
   * round, and the main video and the music after the first of them. While it plays only the next
   * clips are read, so that it keeps the line for itself.
   */
  function holdAhead(list: readonly PreviewOverlay[], ms: number, playing: boolean): void {
    const first = Math.max(
      0,
      list.findIndex(item => ms < item.endMs)
    );
    if (ahead && ahead.source === source && ahead.first === first && ahead.playing === playing)
      return;
    ahead = { source, first, playing };
    const files: HeldFile[] = [...list.slice(first), ...list.slice(0, first)].map((item, at) => ({
      key: item.key,
      maxBytes: CLIP_COPY_BYTES,
      later: playing && at >= OVERLAY_PLAYERS
    }));
    const under: HeldFile[] = [];
    if (source?.main) under.push({ key: source.main, maxBytes: MAIN_COPY_BYTES, later: playing });
    if (source?.music)
      under.push({ key: source.music.key, maxBytes: CLIP_COPY_BYTES, later: playing });
    files.splice(OVERLAY_PLAYERS, 0, ...under);
    library.hold(files);
  }

  /** Where in its file an overlay stands at `ms`: on its first frame until its turn comes. */
  const placeAt = (item: PreviewOverlay, ms: number): number =>
    ms >= item.startMs ? overlayFrameAt(item, ms).clipMs : item.offsetMs;

  /**
   * Gives each wanted overlay a player; a player whose overlay is no longer wanted is freed, and
   * one whose overlay was moved or trimmed is put where it stands now.
   */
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
        layer.overlay = now;
        const at = placeAt(now, ms);
        if (now.key !== held.key) {
          layer.key = null;
          point(layer, now.key, at);
        } else if (at !== placeAt(held, ms)) seekLayer(layer, at);
      }
    }
    for (const item of wanted) {
      let layer = overlays.find(candidate => candidate.overlay?.id === item.id);
      if (!layer) {
        // Prefer a free player that already holds this very file: no new address needed.
        const free = overlays.filter(candidate => candidate.overlay === null);
        layer = free.find(candidate => candidate.key === item.key) ?? free[0];
        if (!layer) continue;
        layer.overlay = item;
        layer.shown = false;
        const at = placeAt(item, ms);
        if (layer.key === item.key) {
          refresh(layer);
          seekLayer(layer, at);
        } else point(layer, item.key, at);
      }
      // One decoder serves them all, so the overlay on screen gets its picture first; the ones
      // after it are asked for when it has (its own events, or the next frame, come back here).
      if (ms >= item.startMs && !dead.has(item.key) && !stands(layer)) return;
    }
  }

  /** `jumped`: the person moved the playhead, so what is shown is sought there at once. */
  function updateOverlays(ms: number, playing: boolean, jumped: boolean): void {
    if (!source) return;
    holdAhead(source.overlays, ms, playing);
    assign(source.overlays, ms);
    for (const layer of overlays) {
      const item = layer.overlay;
      const video = layer.video;
      const current = item !== null && ms >= item.startMs && ms < item.endMs;
      if (!item || !current) {
        write(layer, 'wrap', 'hidden', () => {
          layer.wrap.style.visibility = 'hidden';
          delete layer.wrap.dataset.shown;
        });
        if (layer.shown || (item && !video.paused)) {
          // It was on screen (or running) and is not any more: back to its first frame.
          layer.shown = false;
          if (!video.paused) video.pause();
          setRate(layer, 1);
          if (item) seekLayer(layer, item.offsetMs);
        } else if (
          playing &&
          item &&
          item.startMs > ms &&
          item.startMs - ms < WAKE_AHEAD_MS &&
          performance.now() - layer.seekedAt > STOOD_MS
        ) {
          refresh(layer);
          seekLayer(layer, item.offsetMs);
        }
        if (item) {
          setBlur(layer, item, false);
          paintFrame(layer, item.key, item.offsetMs, false);
        }
        continue;
      }
      const { clipMs, scale } = overlayFrameAt(item, ms);
      if (jumped) refresh(layer);
      setBlur(layer, item, layer.shown && layer.wrote.blur.startsWith(`${item.id}|${item.key}|`));
      const ready = hasPicture(layer);
      layer.shown = true;
      if (playing && !jumped) follow(layer, clipMs);
      else {
        setRate(layer, 1);
        if (Math.abs(layerMs(layer) - clipMs) > PAUSED_SLACK_MS) seekLayer(layer, clipMs);
      }
      write(layer, 'wrap', 'visible', () => {
        layer.wrap.style.visibility = 'visible';
        layer.wrap.dataset.shown = 'true';
      });
      write(layer, 'scale', scale.toFixed(4), () => {
        layer.inside.style.transform = scale === 1 ? '' : `scale(${scale})`;
      });
      const { frame } = item;
      write(layer, 'place', frame ? `${frame.x}|${frame.y}|${frame.scale}` : '', () => {
        // The box moves by its own size, so the offsets are shares of the picture, as in the render.
        layer.wrap.style.transform = frame
          ? `translate(${frame.x * 100}%, ${frame.y * 100}%) scale(${frame.scale})`
          : '';
      });
      setVolume(layer, original ? 0 : item.volume);
      showVideo(layer, ready && !dead.has(item.key));
      paintStill(layer, clipMs);
      paintFrame(layer, item.key, clipMs, ready);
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

  /** As `refresh`, for a player nobody sees: `updateMusic` puts it at its place again. */
  function refreshMusic(): void {
    const held = music.getAttribute('src');
    const url = held && musicKey !== null ? library.url(musicKey) : null;
    if (url !== null && url !== held) music.src = url;
  }

  function updateMusic(ms: number, playing: boolean, jumped: boolean): void {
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
    } else if (jumped) refreshMusic();
    music.muted = original || track.volume === 0;
    music.volume = Math.min(1, Math.max(0, track.volume));
    const at = loopedMs(ms + track.offsetMs, track.durationMs);
    if (music.readyState >= 1 && !music.seeking) {
      const gap = Math.abs(music.currentTime * 1000 - at);
      const wrapped = track.durationMs > 0 ? Math.min(gap, track.durationMs - gap) : gap;
      if (wrapped > MUSIC_DRIFT_MS || (!playing && wrapped > PAUSED_SLACK_MS))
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

  /** The old captions stand over an insert that is on screen, and nowhere else. */
  function updateBurned(playing: boolean): void {
    burned.set(source?.burned);
    burned.update(
      !original &&
        source?.burned != null &&
        overlays.some(layer => layer.shown && layer.overlay !== null),
      playing
    );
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
  function apply(ms: number, playing: boolean, jumped = false): void {
    if (!source) return;
    setVolume(main, original ? 1 : source.voiceVolume);
    const ready = source.main !== null && hasPicture(main) && !dead.has(source.main);
    showVideo(main, ready);
    paintStill(main, ms);
    paintFrame(main, source.main, ms, ready);
    updateOverlays(ms, playing, jumped);
    updateMusic(ms, playing, jumped);
    updateCaptions(ms);
    updateBurned(playing);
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
    const resumeAt = placeOf(layer);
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
        change(layer, url, resumeAt);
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

  for (const layer of overlays)
    on(layer.wrap, 'transitionend', () => {
      if (layer.wrote.blur.endsWith('|0')) delete layer.wrap.dataset.blur;
    });
  for (const layer of [main, ...overlays]) {
    on(layer.video, 'waiting', () => refresh(layer));
    on(layer.video, 'loadedmetadata', () => flushPending(layer));
    on(layer.video, 'seeked', () => {
      layer.seekCost = Math.min(LOST_MS, performance.now() - layer.seekedAt);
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
  on(document, 'visibilitychange', () => {
    if (!document.hidden) for (const layer of [main, ...overlays]) reaim(layer);
  });
  on(main.video, 'ended', () => {
    if (wantPlay) step();
  });
  // A hidden tab stops animation frames while the video plays on; its own time updates carry
  // the clock instead.
  on(main.video, 'timeupdate', () => {
    if (wantPlay && document.hidden) step();
  });
  on(music, 'waiting', refreshMusic);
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
      const heldBefore = main.video.getAttribute('src');
      const toggled = allowReading(main);
      if (next.main !== (previous?.main ?? null)) {
        if (next.main) {
          main.key = null;
          point(main, next.main, at);
        } else park(main);
      } else if (main.key === null && next.main) {
        point(main, next.main, at);
      }
      // The video was loaded the other way: it is given its address again, from where it stands.
      if (toggled && heldBefore && main.video.getAttribute('src') === heldBefore)
        change(main, heldBefore, at);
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

    showOriginal(on) {
      if (disposed || original === on) return;
      original = on;
      root.toggleAttribute('data-original', on);
      if (source) apply(wantPlay ? now() : target, wantPlay);
    },

    mirror: canvas => createMirror(main.video, canvas),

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
      if (main.key === null) point(main, source?.main ?? null, at);
      else {
        refresh(main);
        seekLayer(main, at);
      }
      apply(at, wantPlay, true);
      notify();
    },

    play() {
      if (disposed || !source || !source.main) return;
      if (now() >= totalMs() - 1) {
        target = 0;
        lastNow = 0;
        seekLayer(main, 0);
      }
      if (dead.has(source.main)) return;
      // It may have stood here longer than its address lives.
      refresh(main);
      wantPlay = true;
      void main.video.play().catch(() => undefined);
      apply(target, true, true);
      startLoop();
      notify();
    },

    pause() {
      if (disposed || !wantPlay) return;
      target = now();
      pauseAll();
      // A copy that has come while it played.
      for (const layer of [main, ...overlays]) reaim(layer);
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
      burned.dispose();
      root.remove();
      listeners.clear();
      source = null;
    }
  };
}
