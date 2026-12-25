// @ts-self-types="./tail-copies.d.ts"
import { isRecord } from './contract.js';

/**
 * Ready copies of Soty's shared tail videos, fitted to the shapes bodies come in (19.12).
 *
 * A video tail is the pool video encoded to the body's shape — size, frame rate, bit depth — so
 * that it joins the body by stream copy. That encode is minutes of a person's computer. Most
 * bodies come in a handful of shapes (production, 30 days to 19.12: seven shapes are 83% of the
 * bodies re-stitched), so the administrator's own agent makes those copies once and keeps them in
 * R2 beside the pool video; an agent whose body has one of those shapes downloads the copy
 * instead of encoding it.
 *
 * Measured before this was built (fleur/tail-video-premade): a copy joins a body when width,
 * height, frame rate and bit depth agree. The body's profile, level, timescale and encoder do not
 * matter — FFmpeg, VideoToolbox and AVFoundation decoded every such join frame for frame. A
 * mixed bit depth does not decode in AVFoundation, so the depth is part of the shape.
 *
 * Nobody but the administrator's agent uploads a copy. An agent that had to encode a shape no
 * copy exists for reports the demand; a shape enough people need joins the administrator's
 * queue. The base shapes are never evicted; copies made on demand share a ceiling and the least
 * recently taken go first.
 */

/** A copy holds at most this much of the video: an hour covers 90% of the tails people set. */
export const TAIL_COPY_MAX_COVER_SECONDS = 3600;

/** A shape on demand joins the queue when this many people, or this many reports, asked for it. */
export const TAIL_COPY_DEMAND = { minPeople: 2, minReports: 3 } as const;

/** The R2 bytes copies made on demand may hold together; base copies are outside it. */
export const TAIL_COPY_DEMAND_CEILING_BYTES = 20 * 1000 ** 3;

/** The most copies one candidate carries. */
export const TAIL_COPY_MAX_PER_VIDEO = 64;

export type TailCopyFitMode = 'cover' | 'contain' | 'stretch';

export interface TailCopyShape {
  width: number;
  height: number;
  /** The frame rate as a fraction: 30000/1001 is not 29.97. */
  fpsNum: number;
  fpsDen: number;
  bitDepth: 8 | 10;
  fitMode: TailCopyFitMode;
  /** The agent's TAIL_FIT_VERSION: a copy of another recipe is not this copy. */
  recipe: number;
}

/** The shapes the administrator's agent always makes, most bodies first. */
export const TAIL_COPY_BASE_SHAPES: ReadonlyArray<Omit<TailCopyShape, 'recipe'>> = [
  { width: 1080, height: 1080, fpsNum: 60, fpsDen: 1, bitDepth: 8, fitMode: 'cover' },
  { width: 1080, height: 1080, fpsNum: 30, fpsDen: 1, bitDepth: 8, fitMode: 'cover' },
  { width: 1080, height: 1080, fpsNum: 30, fpsDen: 1, bitDepth: 10, fitMode: 'cover' },
  { width: 720, height: 720, fpsNum: 30, fpsDen: 1, bitDepth: 8, fitMode: 'cover' },
  { width: 1440, height: 1440, fpsNum: 30, fpsDen: 1, bitDepth: 8, fitMode: 'cover' },
  { width: 608, height: 1080, fpsNum: 60, fpsDen: 1, bitDepth: 8, fitMode: 'cover' },
  { width: 1440, height: 1440, fpsNum: 30, fpsDen: 1, bitDepth: 10, fitMode: 'cover' }
];

export const TAIL_COPY_SHAPE_KEY_PATTERN =
  /^([1-9]\d{1,3})x([1-9]\d{1,3})@([1-9]\d{0,5})\/([1-9]\d{0,4}):(8|10):(cover|contain|stretch):r([1-9]\d{0,2})$/u;

const MAX_SIDE = 4096;
const MAX_FPS = 240;

function validShape(shape: TailCopyShape): boolean {
  return (
    Number.isSafeInteger(shape.width) &&
    Number.isSafeInteger(shape.height) &&
    shape.width >= 16 &&
    shape.height >= 16 &&
    shape.width <= MAX_SIDE &&
    shape.height <= MAX_SIDE &&
    shape.width % 2 === 0 &&
    shape.height % 2 === 0 &&
    Number.isSafeInteger(shape.fpsNum) &&
    Number.isSafeInteger(shape.fpsDen) &&
    shape.fpsNum >= 1 &&
    shape.fpsDen >= 1 &&
    shape.fpsNum / shape.fpsDen <= MAX_FPS &&
    (shape.bitDepth === 8 || shape.bitDepth === 10) &&
    (shape.fitMode === 'cover' || shape.fitMode === 'contain' || shape.fitMode === 'stretch') &&
    Number.isSafeInteger(shape.recipe) &&
    shape.recipe >= 1 &&
    shape.recipe <= 999
  );
}

/** `1080x1080@60/1:8:cover:r4`: the name a copy and a demand report share. */
export function tailCopyShapeKey(shape: TailCopyShape): string {
  if (!validShape(shape)) throw new TypeError('Invalid tail copy shape');
  return `${shape.width}x${shape.height}@${shape.fpsNum}/${shape.fpsDen}:${shape.bitDepth}:${shape.fitMode}:r${shape.recipe}`;
}

export function parseTailCopyShapeKey(key: unknown): TailCopyShape | null {
  if (typeof key !== 'string') return null;
  const match = TAIL_COPY_SHAPE_KEY_PATTERN.exec(key);
  if (!match) return null;
  const shape: TailCopyShape = {
    width: Number(match[1]),
    height: Number(match[2]),
    fpsNum: Number(match[3]),
    fpsDen: Number(match[4]),
    bitDepth: match[5] === '10' ? 10 : 8,
    fitMode: match[6] as TailCopyFitMode,
    recipe: Number(match[7])
  };
  return validShape(shape) ? shape : null;
}

/** The frame rate as the fraction FFmpeg's `fps` filter takes: 29.97 is 30000/1001. */
export function tailCopyFrameRate(rate: number): { num: number; den: number } | null {
  if (!(rate > 0) || !Number.isFinite(rate)) return null;
  if (Math.abs(rate - Math.round(rate)) < 0.002) return { num: Math.round(rate), den: 1 };
  // 29.97 is 30000/1001: a whole rate slowed by a thousandth.
  const ntsc = (rate * 1001) / 1000;
  if (Math.abs(ntsc - Math.round(ntsc)) < 0.002) return { num: Math.round(ntsc) * 1000, den: 1001 };
  return null;
}

/** A copy's own track timescale: whole ticks per frame (30 → 15360, 25 → 12800, 30000/1001 → 30000). */
export function tailCopyTimescale(shape: Pick<TailCopyShape, 'fpsNum' | 'fpsDen'>): number {
  return shape.fpsDen === 1 ? shape.fpsNum * 512 : shape.fpsNum;
}

/** The seconds of a `durationSeconds` video a copy holds. */
export function tailCopyCoverSeconds(durationSeconds: number): number {
  return Math.min(durationSeconds, TAIL_COPY_MAX_COVER_SECONDS);
}

export const TAIL_COPY_KEY_PATTERN =
  /^tail\/c1\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/** Where a copy lives: beside the pool, outside every space's `t/<team>/`. */
export function tailCopyKey(videoId: string, copyId: string): string {
  if (!UUID.test(videoId) || !UUID.test(copyId)) throw new TypeError('Invalid tail copy id');
  return `tail/c1/${videoId}/${copyId}`;
}

/** One ready copy, as a candidate carries it. */
export interface RestitchTailCopy {
  id: string;
  shapeKey: string;
  /** Whole milliseconds of the video it holds. */
  coverMs: number;
  frames: number;
  sizeBytes: number;
  /** The bytes, as the administrator's agent hashed them; the downloading agent checks them. */
  sha256: string;
}

const SHA256 = /^[0-9a-f]{64}$/u;
const positiveInt = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;

/** Lenient per entry, as the candidates themselves: an unreadable copy is left out. */
export function parseRestitchTailCopies(value: unknown): RestitchTailCopy[] {
  if (!Array.isArray(value)) return [];
  const copies: RestitchTailCopy[] = [];
  for (const entry of value) {
    if (copies.length >= TAIL_COPY_MAX_PER_VIDEO) break;
    if (!isRecord(entry)) continue;
    const coverMs = positiveInt(entry.coverMs);
    const frames = positiveInt(entry.frames);
    const sizeBytes = positiveInt(entry.sizeBytes);
    if (
      typeof entry.id !== 'string' ||
      !UUID.test(entry.id) ||
      !parseTailCopyShapeKey(entry.shapeKey) ||
      coverMs === null ||
      frames === null ||
      sizeBytes === null ||
      typeof entry.sha256 !== 'string' ||
      !SHA256.test(entry.sha256)
    )
      continue;
    copies.push({
      id: entry.id,
      shapeKey: entry.shapeKey as string,
      coverMs,
      frames,
      sizeBytes,
      sha256: entry.sha256
    });
  }
  return copies;
}

/** A shape someone needs, as the administrator's page and agent see it. */
export interface TailCopyDemand {
  shapeKey: string;
  people: number;
  reports: number;
  lastAt: string;
}

export function tailCopyDemandQualifies(demand: Pick<TailCopyDemand, 'people' | 'reports'>) {
  return (
    demand.people >= TAIL_COPY_DEMAND.minPeople || demand.reports >= TAIL_COPY_DEMAND.minReports
  );
}
