/**
 * An inserts export as a tool run in a space (owner 2026-12-12: "рендер на компі").
 *
 * The voiceover is the run's own source, read with the run's ticket. Every clip the edited
 * timeline uses (and the hook and the music) is another material of the same space, each with
 * its own `download_range` ticket, read by the agent into its content-id cache: only what the
 * export plays is downloaded, and a clip used again tomorrow is not downloaded again. The
 * result goes back into the space as the run's output.
 *
 * The caption pictures do not travel in the run: they are posted to the agent first
 * (`/api/inserts/captions`) and named here by the id it answered, so the run's own request
 * stays small.
 */

import {
  INSERTS_MAX_PLACEMENTS,
  INSERTS_SLOT_LIMIT,
  INSERT_HOOK_MAX_SECONDS,
  INSERT_HOOK_MIN_MS,
  INSERT_FRAME_SCALE_MAX,
  INSERT_FRAME_SCALE_MIN,
  INSERT_VOLUME_MAX,
  insertFrame,
  type InsertFrame,
  type InsertPlacement
} from './inserts.js';
import { INSERT_BLUR_MAX, insertBlur } from './inserts-blur.js';
import { AGENT_TOOL_CONTRACTS } from './release.js';
import { parseBurnedCaptions, type BurnedCaptions } from './reinsert/types.js';
import { parseTeamTransferGrant, type TeamTransferGrant } from './team/transport.js';

/** Revision of the `inserts` tool's run request; `AGENT_TOOL_CONTRACTS.inserts`. */
export const INSERTS_TOOL_CONTRACT_VERSION = AGENT_TOOL_CONTRACTS.inserts;

/**
 * Different clips one export may read: the 400 a montage may choose from, its hook, its music,
 * and those the person put in by hand.
 */
export const INSERTS_RUN_MAX_CLIPS = 500;
/** The run request's own size limit on the agent: a clip's permit is up to 4.3 KB, an insert 0.4. */
export const INSERTS_RUN_MAX_BODY_BYTES = 4 * 1024 * 1024;
/** The pictures of one posted caption track: packed (`packCaptionPicture`), some 15 KB each. */
export const INSERTS_CAPTIONS_MAX_BYTES = 192 * 1024 * 1024;
/** How many different pictures one caption track may have. */
export const INSERTS_CAPTIONS_MAX_PICTURES = 20_000;
/** What is said of them, as text: a karaoke line of it for every spoken word. */
export const INSERTS_CAPTIONS_MAX_TRACK_BYTES = 4 * 1024 * 1024;

/** Why an inserts export failed on the agent, as the run reports it. */
export const INSERTS_RUN_ERROR_CODES = [
  'INSERTS_OPTIONS_INVALID',
  'INSERTS_CAPTIONS_EXPIRED',
  'INSERTS_CAPTIONS_SIZE',
  'INSERTS_SOURCE_NOT_VIDEO',
  'INSERTS_CLIP_UNAVAILABLE',
  /** The clips' permits ran out while they were being read; what was read is kept. */
  'INSERTS_CLIPS_EXPIRED',
  'INSERTS_HOOK_TOO_SHORT',
  'INSERTS_PLACEMENT_PAST_END',
  'INSERTS_RENDER_FAILED',
  /** No room left on this computer's disk, wherever in the export it ran out. */
  'INSERTS_DISK_FULL'
] as const;
export type InsertsRunErrorCode = (typeof INSERTS_RUN_ERROR_CODES)[number];

export interface InsertsRunClip {
  key: string;
  transfer: { transferUrl: string; grant: TeamTransferGrant };
}

export interface InsertsRunOptions {
  placements: InsertPlacement[];
  clips: InsertsRunClip[];
  /** Laid over the first `durationMs` of the voiceover, from `offsetMs` into its clip. */
  hook: {
    clipKey: string;
    durationMs: number;
    offsetMs: number;
    volume?: number;
    frame?: InsertFrame;
    blur?: number;
  } | null;
  music: { clipKey: string; offsetMs: number } | null;
  voiceVolume: number;
  musicVolume: number;
  crf: number;
  /** What `/api/inserts/captions` answered; null when there is nothing to lay over. */
  captionsId: string | null;
  /**
   * 088: the inserts of a finished video are replaced. The render then runs on the finished
   * video's own frame grid (`fps`, not rounded), keeps its sound as it is, and carries the
   * captions burned into the old inserts over the new ones (`captions`; null: none were found).
   */
  reinsert?: { fps: number; captions: BurnedCaptions | null };
  /**
   * Whose video this is, for a run in the space: the app keeps the finished file of a run whose
   * upload failed, and gives it to the same variation asked for again. Absent, nothing is kept.
   */
  montage?: InsertsRunMontage;
}

export interface InsertsRunMontage {
  /** The project. */
  id: string;
  /** Which of its variations, from 0. */
  variation: number;
}

/** A montage as sent, or null: without a good one nothing is kept, and the run goes on. */
export function parseInsertsRunMontage(value: unknown): InsertsRunMontage | null {
  const row = record(value);
  return row &&
    typeof row.id === 'string' &&
    /^[A-Za-z0-9-]{1,64}$/u.test(row.id) &&
    typeof row.variation === 'number' &&
    Number.isInteger(row.variation) &&
    row.variation >= 0 &&
    row.variation < 1000
    ? { id: row.id, variation: row.variation }
    : null;
}

/** The frame rates a replaced video may have. */
const REINSERT_MIN_FPS = 1;
const REINSERT_MAX_FPS = 240;

const KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u;
const CAPTIONS_ID = /^[a-f0-9]{32}$/u;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function ms(value: unknown, max = 6 * 3_600_000): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max
    ? value
    : null;
}

function placementOf(value: unknown): InsertPlacement | null {
  const row = record(value);
  if (!row) return null;
  const slotIndex = row.slotIndex;
  const startMs = ms(row.startMs);
  const endMs = ms(row.endMs);
  const clipOffsetMs = ms(row.clipOffsetMs);
  if (
    typeof slotIndex !== 'number' ||
    !Number.isInteger(slotIndex) ||
    slotIndex < 0 ||
    slotIndex >= INSERTS_SLOT_LIMIT ||
    startMs === null ||
    endMs === null ||
    endMs <= startMs ||
    clipOffsetMs === null ||
    typeof row.folder !== 'string' ||
    row.folder.length > 200 ||
    (row.kind !== 'theme' && row.kind !== 'wish' && row.kind !== 'fill') ||
    typeof row.clipKey !== 'string' ||
    !KEY.test(row.clipKey) ||
    typeof row.loop !== 'boolean' ||
    typeof row.reused !== 'boolean' ||
    (row.zoom !== 'in' && row.zoom !== 'out' && row.zoom !== 'combo' && row.zoom !== 'none')
  )
    return null;
  const gain = row.volume === undefined ? undefined : volume(row.volume);
  if (gain === null) return null;
  const frame = frameOf(row.frame);
  if (frame === false) return null;
  const blur = blurOf(row.blur);
  if (blur === false) return null;
  return {
    slotIndex,
    startMs,
    endMs,
    folder: row.folder,
    kind: row.kind,
    clipKey: row.clipKey,
    clipOffsetMs,
    loop: row.loop,
    reused: row.reused,
    zoom: row.zoom,
    ...(gain === undefined ? {} : { volume: gain }),
    ...(frame ? { frame } : {}),
    ...(blur ? { blur } : {})
  };
}

function clipOf(value: unknown): InsertsRunClip | null {
  const row = record(value);
  const transfer = record(row?.transfer);
  if (!row || !transfer || typeof row.key !== 'string' || !KEY.test(row.key)) return null;
  const grant = parseTeamTransferGrant(transfer.grant);
  if (
    !grant ||
    grant.purpose !== 'download_range' ||
    typeof transfer.transferUrl !== 'string' ||
    transfer.transferUrl.length > 2_000
  )
    return null;
  return { key: row.key, transfer: { transferUrl: transfer.transferUrl, grant } };
}

function volume(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= INSERT_VOLUME_MAX
    ? value
    : null;
}

/**
 * A frame as sent: absent or the whole picture gives null, a good one itself, and false when it
 * is out of shape or out of range (the request is refused, as for a bad volume).
 */
function frameOf(value: unknown): InsertFrame | null | false {
  if (value === undefined) return null;
  const row = record(value);
  if (
    !row ||
    typeof row.scale !== 'number' ||
    typeof row.x !== 'number' ||
    typeof row.y !== 'number' ||
    !(row.scale >= INSERT_FRAME_SCALE_MIN && row.scale <= INSERT_FRAME_SCALE_MAX) ||
    !(Math.abs(row.x) <= 0.5 && Math.abs(row.y) <= 0.5)
  )
    return false;
  return insertFrame(row);
}

/**
 * A blur as sent: absent or 0 gives undefined, and false when it is no percent. A clip that was
 * to be hidden is never rendered plain because its blur could not be read.
 */
function blurOf(value: unknown): number | undefined | false {
  if (value === undefined) return undefined;
  return typeof value === 'number' && value >= 0 && value <= INSERT_BLUR_MAX
    ? insertBlur(value)
    : false;
}

/** Whether a run, or a montage about to be one, blurs anything (see `insertBlurSupported`). */
export function runBlurs({
  placements,
  hook
}: {
  placements: readonly { blur?: number }[];
  hook: { blur?: number } | null;
}): boolean {
  return Boolean(hook?.blur) || placements.some(item => Boolean(item.blur));
}

/**
 * The run's options, checked whole; null when anything is out of shape. Every clip a
 * placement, the hook or the music names must be among `clips`, and no clip may be sent that
 * nothing names: the agent reads exactly what the export plays.
 */
export function parseInsertsRunOptions(value: unknown): InsertsRunOptions | null {
  const row = record(value);
  if (!row || !Array.isArray(row.placements) || !Array.isArray(row.clips)) return null;
  if (row.placements.length > INSERTS_MAX_PLACEMENTS || row.clips.length > INSERTS_RUN_MAX_CLIPS)
    return null;
  const placements: InsertPlacement[] = [];
  for (const item of row.placements) {
    const placement = placementOf(item);
    if (!placement) return null;
    placements.push(placement);
  }
  const ordered = [...placements].sort((a, b) => a.startMs - b.startMs);
  for (let i = 1; i < ordered.length; i += 1)
    if (ordered[i]!.startMs < ordered[i - 1]!.endMs) return null;
  if (new Set(placements.map(p => p.slotIndex)).size !== placements.length) return null;

  const clips: InsertsRunClip[] = [];
  const sent = new Set<string>();
  for (const item of row.clips) {
    const clip = clipOf(item);
    if (!clip || sent.has(clip.key)) return null;
    sent.add(clip.key);
    clips.push(clip);
  }

  let hook: InsertsRunOptions['hook'] = null;
  if (row.hook !== null && row.hook !== undefined) {
    const h = record(row.hook);
    const durationMs = ms(h?.durationMs, INSERT_HOOK_MAX_SECONDS * 1000);
    const offsetMs = ms(h?.offsetMs);
    if (
      !h ||
      typeof h.clipKey !== 'string' ||
      durationMs === null ||
      durationMs < INSERT_HOOK_MIN_MS ||
      offsetMs === null
    )
      return null;
    const hookGain = h.volume === undefined ? undefined : volume(h.volume);
    if (hookGain === null) return null;
    const hookFrame = frameOf(h.frame);
    if (hookFrame === false) return null;
    const hookBlur = blurOf(h.blur);
    if (hookBlur === false) return null;
    hook = {
      clipKey: h.clipKey,
      durationMs,
      offsetMs,
      ...(hookGain === undefined ? {} : { volume: hookGain }),
      ...(hookFrame ? { frame: hookFrame } : {}),
      ...(hookBlur ? { blur: hookBlur } : {})
    };
  }
  let music: InsertsRunOptions['music'] = null;
  if (row.music !== null && row.music !== undefined) {
    const m = record(row.music);
    const offsetMs = ms(m?.offsetMs);
    if (!m || typeof m.clipKey !== 'string' || offsetMs === null) return null;
    music = { clipKey: m.clipKey, offsetMs };
  }

  const named = new Set([
    ...placements.map(p => p.clipKey),
    ...(hook ? [hook.clipKey] : []),
    ...(music ? [music.clipKey] : [])
  ]);
  if (named.size !== sent.size || [...named].some(key => !sent.has(key))) return null;

  const voiceVolume = volume(row.voiceVolume);
  const musicVolume = volume(row.musicVolume);
  const crf = row.crf;
  if (
    voiceVolume === null ||
    musicVolume === null ||
    typeof crf !== 'number' ||
    !Number.isInteger(crf) ||
    crf < 14 ||
    crf > 40
  )
    return null;
  const captionsId = row.captionsId ?? null;
  if (captionsId !== null && (typeof captionsId !== 'string' || !CAPTIONS_ID.test(captionsId)))
    return null;
  let reinsert: InsertsRunOptions['reinsert'];
  if (row.reinsert !== undefined) {
    const r = record(row.reinsert);
    const fps = r?.fps;
    if (
      !r ||
      typeof fps !== 'number' ||
      !Number.isFinite(fps) ||
      fps < REINSERT_MIN_FPS ||
      fps > REINSERT_MAX_FPS
    )
      return null;
    // A style that does not parse is no style: the whole request is refused, not run without it.
    const captions = r.captions === null ? null : parseBurnedCaptions(r.captions);
    if (r.captions !== null && !captions) return null;
    reinsert = { fps, captions };
  }
  const montage = parseInsertsRunMontage(row.montage);
  return {
    placements,
    clips,
    hook,
    music,
    voiceVolume,
    musicVolume,
    crf,
    captionsId,
    ...(reinsert ? { reinsert } : {}),
    ...(montage ? { montage } : {})
  };
}

/**
 * What is said of a posted caption track: the field `track` of the form whose file holds the QOI
 * pictures one after another.
 */
export interface InsertsCaptionsUpload {
  width: number;
  height: number;
  /** How many bytes of the file each picture is, in their order. */
  sizes: number[];
  /** The pictures are packed (`packCaptionPicture`); absent, they are plain QOI. */
  packed?: true;
  segments: { startMs: number; endMs: number; frame: number | null }[];
}

export function parseInsertsCaptionsUpload(value: unknown): InsertsCaptionsUpload | null {
  const row = record(value);
  if (!row || !Array.isArray(row.sizes) || !Array.isArray(row.segments)) return null;
  const width = row.width;
  const height = row.height;
  if (
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 2 ||
    height < 2 ||
    width > 4096 ||
    height > 4096
  )
    return null;
  if (row.packed !== undefined && row.packed !== true) return null;
  const sizes = row.sizes as unknown[];
  if (!sizes.every(size => Number.isInteger(size) && (size as number) > 0)) return null;
  const segments: InsertsCaptionsUpload['segments'] = [];
  for (const item of row.segments) {
    const s = record(item);
    const startMs = ms(s?.startMs);
    const endMs = ms(s?.endMs);
    const frame = s?.frame;
    if (
      startMs === null ||
      endMs === null ||
      endMs < startMs ||
      !(
        frame === null ||
        (typeof frame === 'number' && Number.isInteger(frame) && frame >= 0 && frame < sizes.length)
      )
    )
      return null;
    segments.push({ startMs, endMs, frame: frame as number | null });
  }
  return {
    width,
    height,
    sizes: sizes as number[],
    ...(row.packed ? { packed: true as const } : {}),
    segments
  };
}
