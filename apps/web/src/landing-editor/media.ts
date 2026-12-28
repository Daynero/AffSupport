import { useEffect, useState } from 'react';
import {
  freeAddedId,
  isAddedId,
  LANDING_MAX_ADDED,
  restoreMedia,
  type LandingEditState,
  type LandingMedia,
  type LandingMediaChange,
  type LandingMediaFile,
  type LandingRect
} from '@video-compressor/shared';

/** Where a picture stands on the stage, in the screen's own pixels. */
export interface ScreenRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Smaller than this, buttons would cover the picture: they stand beside it, once it is chosen. */
const ROOMY_WIDTH = 240;
const ROOMY_HEIGHT = 120;
/** Narrower than this, the buttons are icons alone. */
export const WORDS_WIDTH = 540;

/** Smaller than this, a sign on each picture would hide a page full of icons. */
const SIGN_SIDE = 48;

/** Whether a picture without its buttons shows at least the sign that brings them. */
export const bearsSign = (rect: ScreenRect) => Math.min(rect.width, rect.height) >= SIGN_SIDE;

export const isRoomy = (rect: ScreenRect) =>
  rect.width >= ROOMY_WIDTH && rect.height >= ROOMY_HEIGHT;

/** The most buttons a picture has in a row. */
const ROW_WIDTH = 380;
/** Roomy, but at the edge of the stage: a row in the middle of it would go past that edge. */
const isCramped = (rect: ScreenRect, stage: { width: number }) => {
  const middle = rect.left + rect.width / 2;
  return rect.width < ROW_WIDTH && (middle < ROW_WIDTH / 2 || middle > stage.width - ROW_WIDTH / 2);
};

/** As high as a row a finger can press. */
const ROW_HEIGHT = 56;
/** Room for the buttons that stand beside a small picture. */
export const BESIDE_WIDTH = 460;

/** The buttons of this picture would cover it, or go past the edge; `always`: as on a phone. */
export const standsOut = (rect: ScreenRect, stage: { width: number }, always: boolean) =>
  !isRoomy(rect) || always || isCramped(rect, stage);

/** Where they stand then: under it, or above when there is no room. */
export const outsideRow = (
  rect: ScreenRect,
  stage: { width: number; height: number }
): ScreenRect => {
  const below = rect.top + rect.height;
  return {
    left: Math.max(
      0,
      Math.min(rect.left + rect.width / 2 - BESIDE_WIDTH / 2, stage.width - BESIDE_WIDTH)
    ),
    top:
      below + ROW_HEIGHT <= stage.height
        ? below
        : isRoomy(rect)
          ? stage.height - ROW_HEIGHT
          : Math.max(0, rect.top - ROW_HEIGHT),
    width: Math.min(BESIDE_WIDTH, stage.width),
    height: ROW_HEIGHT
  };
};

/** The part of the stage the buttons of a picture take, on it or beside it. */
export const rowOf = (
  rect: ScreenRect,
  stage: { width: number; height: number },
  always: boolean
): ScreenRect =>
  standsOut(rect, stage, always)
    ? outsideRow(rect, stage)
    : { ...rect, top: rect.top + rect.height - ROW_HEIGHT, height: ROW_HEIGHT };

const overlaps = (one: ScreenRect, other: ScreenRect) =>
  one.left < other.left + other.width &&
  other.left < one.left + one.width &&
  one.top < other.top + other.height &&
  other.top < one.top + one.height;

/** Where the buttons of a link stand: by its words, and never over the buttons of a picture. */
export function linkTop(
  link: ScreenRect,
  size: { left: number; width: number; height: number },
  stage: { width: number; height: number },
  rows: readonly ScreenRect[]
): number {
  const near = rows.filter(row => overlaps({ ...row, top: 0, height: 1 }, { ...size, top: 0 }));
  const below = link.top + link.height;
  const above = link.top - size.height;
  const away = (top: number) => Math.max(top - below, above - top);
  const free = [
    below,
    above,
    ...near.flatMap(row => [row.top + row.height, row.top - size.height])
  ].filter(
    top =>
      top >= 0 &&
      top + size.height <= stage.height &&
      ![link, ...near].some(one => overlaps({ ...size, top }, one))
  );
  // Under it rather than over it, when both are as near.
  return free.sort((one, other) => away(one) - away(other))[0] ?? Math.max(0, above);
}

/** The seen part of each picture; a background repeated on several nodes keeps its largest one. */
export function screenRects(
  rects: readonly LandingRect[],
  scale: number,
  stage: { width: number; height: number }
): Map<string, ScreenRect> {
  const result = new Map<string, ScreenRect>();
  for (const rect of rects) {
    if (!rect.visible) continue;
    const left = Math.max(0, rect.x * scale);
    const top = Math.max(0, rect.y * scale);
    const width = Math.min(stage.width, (rect.x + rect.w) * scale) - left;
    const height = Math.min(stage.height, (rect.y + rect.h) * scale) - top;
    if (width <= 0 || height <= 0) continue;
    const before = result.get(rect.id);
    if (before && before.width * before.height >= width * height) continue;
    result.set(rect.id, { left, top, width, height });
  }
  return result;
}

/** The picture under the pointer; of several, the smallest, since a background lies beneath. */
export function mediaAt(
  rects: ReadonlyMap<string, ScreenRect>,
  media: readonly LandingMedia[],
  x: number,
  y: number
): LandingMedia | null {
  let found: LandingMedia | null = null;
  let area = Infinity;
  for (const item of media) {
    const rect = item.sprite ? undefined : rects.get(item.id);
    if (!rect) continue;
    const inside =
      x >= rect.left && x <= rect.left + rect.width && y >= rect.top && y <= rect.top + rect.height;
    if (!inside || rect.width * rect.height >= area) continue;
    found = item;
    area = rect.width * rect.height;
  }
  return found;
}

const MOVING = /\.(?:mp4|m4v|mov|webm|mkv|avi)$/iu;
const STILL = /\.(?:jpe?g|png|webp|gif|avif|svg|heic|heif|bmp|tiff?)$/iu;

const isMoving = (file: File) => file.type.startsWith('video/') || MOVING.test(file.name);
const isStill = (file: File) => file.type.startsWith('image/') || STILL.test(file.name);

/** What stands there now: a video may have come in the place of a picture, or the other way. */
export function kindNow(
  media: LandingMedia,
  change: LandingMediaChange | undefined,
  files: Readonly<Record<string, LandingMediaFile>>
): LandingMedia['kind'] {
  if (media.kind === 'background' || !change?.file) return media.kind;
  return files[change.file]?.kind ?? (media.kind === 'embed' ? 'video' : media.kind);
}

/** Only a picture can be a background; anywhere else goes whatever a person has. */
export const acceptedTypes = (media: LandingMedia) =>
  media.kind === 'background' ? ['image/*'] : ['image/*', 'video/*'];

export const fits = (media: LandingMedia, file: File) =>
  !media.sprite && (isStill(file) || (media.kind !== 'background' && isMoving(file)));

/** Of the kind that stood there: an older Soty takes in no other. */
export const isSameKind = (media: LandingMedia, file: File) =>
  media.kind === 'video' || media.kind === 'embed' ? isMoving(file) : isStill(file);

/** The length of a video, read beside the frame, which cannot tell it. */
export function useVideoDuration(url: string | null): number | null {
  const [known, setKnown] = useState<{ url: string; seconds: number } | null>(null);
  useEffect(() => {
    if (!url) return;
    const video = document.createElement('video');
    const read = () => {
      if (Number.isFinite(video.duration)) setKnown({ url, seconds: video.duration });
    };
    video.preload = 'metadata';
    video.muted = true;
    video.addEventListener('loadedmetadata', read);
    video.src = url;
    return () => {
      video.removeEventListener('loadedmetadata', read);
      video.removeAttribute('src');
    };
  }, [url]);
  return known && known.url === url ? known.seconds : null;
}

/** The one removed is put back as it was, whatever was done to the rest of the landing since. */
export function putBackMedia(
  state: LandingEditState,
  before: LandingEditState,
  id: string
): LandingEditState {
  if (!isAddedId(id)) return restoreMedia(state, id);
  const { added, places, media } = before;
  if (!added[id] || Object.keys(state.added).length >= LANDING_MAX_ADDED) return state;
  // Its number may have gone to another one meanwhile.
  const now = state.added[id] ? freeAddedId(state) : id;
  return {
    ...state,
    added: { ...state.added, [now]: added[id] },
    ...(places[id] ? { places: { ...state.places, [now]: places[id] } } : {}),
    ...(media[id] ? { media: { ...state.media, [now]: media[id] } } : {})
  };
}
