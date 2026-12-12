/**
 * The arithmetic of one inserts job on the page, kept apart from React so it can be tested:
 * which rows of a space are clips, what a variation's hook and run options are, what the
 * finished files are called, and the journal of clips already used (memory between jobs).
 */

import {
  INSERT_HOOK_MAX_SECONDS,
  parseInsertsRunOptions,
  type InsertClip,
  type InsertClipUse,
  type InsertHookSettings,
  type InsertPlacement,
  type InsertsRunOptions,
  type InsertsVariationPlan
} from '@video-compressor/shared';
import type { AgentTransfer } from './api';

/** How many clips one folder may bring to a job; a library past this is sampled from its start. */
export const INSERTS_FOLDER_CLIP_LIMIT = 120;
/** How many clips the whole job may read (durations and notes are one request each). */
export const INSERTS_JOB_CLIP_LIMIT = 400;
/** The newest uses the journal keeps; older ones stop mattering for "do not repeat". */
export const INSERTS_JOURNAL_LIMIT = 3000;
/** The render's default quality; the compressor's own default. */
export const INSERTS_EXPORT_CRF = 23;

/** x264 wants even sides; the captions are drawn at the size the render will have. */
export function evenSide(value: number): number {
  return Math.max(2, Math.floor(value / 2) * 2);
}

/** A row the inserts can use as a picture: any video file. */
export function isClipRow(row: { kind?: string | null; category?: string | null }): boolean {
  return row.kind === 'video' || row.category === 'video';
}

/** A row the music track can be drawn from: a sound file, or a video whose sound is used. */
export function isMusicRow(row: {
  kind?: string | null;
  category?: string | null;
  mimeType?: string | null;
}): boolean {
  return isClipRow(row) || Boolean(row.mimeType?.toLowerCase().startsWith('audio/'));
}

/**
 * The names the AI answers with must tell the folders apart; two picked folders called
 * "жінки" in different places become "жінки" and "жінки (2)".
 */
export function distinctFolderNames(names: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return names.map(raw => {
    const name = raw.trim() || '—';
    const key = name.toLocaleLowerCase();
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return count === 1 ? name : `${name} (${count})`;
  });
}

/** A fresh key for one paid plan; the same key answers again for free (a retry, a reload). */
export function newJobKey(random: () => string = () => crypto.randomUUID()): string {
  return `ins_${random().replace(/[^A-Za-z0-9]/gu, '')}`.slice(0, 100);
}

/** The hook of one variation, as the render and the preview both need it. */
export interface VariationHook {
  clipKey: string;
  mode: InsertHookSettings['mode'];
  durationMs: number;
  offsetMs: number;
}

const MIN_HOOK_MS = 500;

/**
 * How long a variation's hook is on screen: what was asked for, but never more than the clip
 * has after its note's start, and never more than the voiceover when it only covers it.
 * Null when there is no hook or what is left is too short to be one.
 */
export function variationHook(
  plan: Pick<InsertsVariationPlan, 'hook'>,
  settings: Pick<InsertHookSettings, 'source' | 'mode' | 'durationSeconds'>,
  clips: ReadonlyMap<string, InsertClip>,
  voiceoverMs: number
): VariationHook | null {
  if (settings.source === 'none' || !plan.hook) return null;
  const clip = clips.get(plan.hook.clipKey);
  if (!clip) return null;
  const wanted = Math.min(INSERT_HOOK_MAX_SECONDS, Math.max(0.5, settings.durationSeconds)) * 1000;
  const left = clip.durationMs - plan.hook.offsetMs;
  const durationMs = Math.round(
    Math.min(wanted, left, settings.mode === 'cover' ? voiceoverMs : Infinity)
  );
  if (!Number.isFinite(durationMs) || durationMs < MIN_HOOK_MS) return null;
  return {
    clipKey: clip.key,
    mode: settings.mode,
    durationMs,
    offsetMs: Math.max(0, Math.round(plan.hook.offsetMs))
  };
}

/** Every clip one export reads: its inserts, its hook and its music, each once. */
export function clipsOfExport(input: {
  placements: readonly InsertPlacement[];
  hook: VariationHook | null;
  music: { clipKey: string } | null;
}): string[] {
  const keys = new Set(input.placements.map(placement => placement.clipKey));
  if (input.hook) keys.add(input.hook.clipKey);
  if (input.music) keys.add(input.music.clipKey);
  return [...keys];
}

/**
 * What the local app is told to render, checked by the same parser the app uses, so a
 * mistake shows here instead of as a failed run. Throws `INSERTS_OPTIONS_INVALID`.
 */
export function exportRunOptions(input: {
  placements: readonly InsertPlacement[];
  hook: VariationHook | null;
  music: { clipKey: string; offsetMs: number } | null;
  voiceVolume: number;
  musicVolume: number;
  captionsId: string | null;
  transfers: ReadonlyMap<string, AgentTransfer>;
  crf?: number;
}): InsertsRunOptions {
  const keys = clipsOfExport(input);
  const clips = keys.map(key => {
    const transfer = input.transfers.get(key);
    if (!transfer) throw new Error('INSERTS_CLIP_UNAVAILABLE');
    return { key, transfer: { transferUrl: transfer.transferUrl, grant: transfer.grant } };
  });
  const candidate = {
    placements: input.placements.map(placement => ({ ...placement })),
    clips,
    hook: input.hook,
    music: input.music ? { clipKey: input.music.clipKey, offsetMs: input.music.offsetMs } : null,
    voiceVolume: input.voiceVolume,
    musicVolume: input.musicVolume,
    crf: input.crf ?? INSERTS_EXPORT_CRF,
    captionsId: input.captionsId
  };
  const parsed = parseInsertsRunOptions(candidate);
  if (!parsed) throw new Error('INSERTS_OPTIONS_INVALID');
  return parsed;
}

/** "Озвучка 3.mp4" → "Озвучка 3 — вставки 2.mp4"; one variation keeps no number. */
export function exportOutputName(
  voiceName: string,
  variation: number,
  count: number,
  label: string
): string {
  const base = voiceName.replace(/\.[A-Za-z0-9]{1,5}$/u, '').trim() || 'video';
  const suffix = count > 1 ? `${label} ${variation + 1}` : label;
  return `${base} — ${suffix}.mp4`.slice(0, 200);
}

// ---------------------------------------------------------------- the journal

const JOURNAL_PREFIX = 'soty.inserts.journal.';

function isUse(value: unknown): value is InsertClipUse {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.key === 'string' &&
    row.key.length > 0 &&
    row.key.length <= 200 &&
    [row.startMs, row.endMs, row.usedAt].every(
      entry => typeof entry === 'number' && Number.isFinite(entry)
    )
  );
}

/** The clips this browser already used in this space; empty when storage says nothing. */
export function readJournal(teamId: string, storage: Pick<Storage, 'getItem'> = localStorage) {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(JOURNAL_PREFIX + teamId) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(isUse) : [];
  } catch {
    return [];
  }
}

/** Adds one export's uses; the oldest fall off past `INSERTS_JOURNAL_LIMIT`. */
export function appendJournal(
  teamId: string,
  uses: readonly InsertClipUse[],
  storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage
): InsertClipUse[] {
  const next = [...readJournal(teamId, storage), ...uses.filter(isUse)]
    .sort((a, b) => a.usedAt - b.usedAt)
    .slice(-INSERTS_JOURNAL_LIMIT);
  try {
    storage.setItem(JOURNAL_PREFIX + teamId, JSON.stringify(next));
  } catch {
    // Storage full or blocked: this export is simply not remembered.
  }
  return next;
}

/** The uses an export leaves behind: what was actually rendered, after the buyer's edits. */
export function exportUses(input: {
  placements: readonly InsertPlacement[];
  hook: VariationHook | null;
  music: { clipKey: string } | null;
  now: number;
}): InsertClipUse[] {
  const uses: InsertClipUse[] = input.placements.map(placement => ({
    key: placement.clipKey,
    startMs: placement.clipOffsetMs,
    endMs: placement.clipOffsetMs + (placement.endMs - placement.startMs),
    usedAt: input.now
  }));
  if (input.hook)
    uses.push({
      key: input.hook.clipKey,
      startMs: input.hook.offsetMs,
      endMs: input.hook.offsetMs + input.hook.durationMs,
      usedAt: input.now
    });
  if (input.music) uses.push({ key: input.music.clipKey, startMs: 0, endMs: 1, usedAt: input.now });
  return uses;
}

// ---------------------------------------------------------------- small helpers

/** Runs `work` over `items`, at most `limit` at a time, keeping the order of the answers. */
export async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await work(items[index], index);
    }
  });
  await Promise.all(lanes);
  return results;
}
