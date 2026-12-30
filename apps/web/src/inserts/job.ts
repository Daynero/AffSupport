/**
 * The arithmetic of one inserts job on the page, kept apart from React so it can be tested:
 * which rows of a space are clips, what the recipe is and how it is kept between montages, what
 * the local app is told to render, what the finished files are called, and the journal of clips
 * already used (memory between jobs).
 */

import {
  DEFAULT_INSERT_HOOK,
  DEFAULT_INSERT_TIMING,
  DEFAULT_INSERT_ZOOM,
  INSERT_HOOK_MAX_SECONDS,
  INSERT_HOOK_MIN_SECONDS,
  INSERTS_FOLDER_NAME_MAX_CHARS,
  parseInsertsRunOptions,
  steadyTiming,
  type InsertClipUse,
  type InsertFrame,
  type InsertHook,
  type InsertHookSettings,
  type InsertPlacement,
  type InsertsRunOptions,
  type InsertTimingSettings,
  type InsertZoom
} from '@video-compressor/shared';
import type { AgentTransfer } from './api';

type Picked = { id: string; name: string };

/** A folder with clips of its own, found under a picked one (library.ts `scanLibraryTree`). */
export interface InsertsGroup {
  id: string;
  path: string[];
  clips: number;
  description: string;
  /** Left out by the person. */
  off: boolean;
  /** Read from what the team gives, not by searching the folder. */
  from?: GivenFrom;
}

/** Whose folders these are, and which of their refreshes: another one is read again. */
export interface GivenFrom {
  /** The space they lie in. */
  teamId: string;
  /** Its name, said when it is another space of the team. */
  space: string | null;
  version: number;
}

/** A picked folder; `groups` is null while the folders under it are searched. */
export interface InsertsRoot extends Picked {
  groups: InsertsGroup[] | null;
  /** The search stopped at a limit; what it found is still used. */
  capped: boolean;
  /** Given by the team: read as it is, with nothing to pay, describe or take away. */
  team?: GivenFrom;
}

/** Every group of the picked folders once: one reached from two picks stays with the first. */
export function groupsOf(roots: readonly InsertsRoot[]): InsertsGroup[] {
  const seen = new Set<string>();
  return roots.flatMap(root =>
    (root.groups ?? []).filter(group => !seen.has(group.id) && Boolean(seen.add(group.id)))
  );
}

/**
 * A picked folder searched again: the folders found now replace the ones kept. A folder that is
 * still there keeps what the person set (left out, described); a new one comes in on, with no
 * description; one that is gone is gone. The same `folders` comes back when nothing changed.
 */
export function refreshedFolders(
  folders: readonly InsertsRoot[],
  rootId: string,
  found: { groups: readonly { id: string; path: string[]; clips: number }[]; capped: boolean }
): readonly InsertsRoot[] {
  const root = folders.find(entry => entry.id === rootId);
  const kept = root?.groups;
  if (!root || !kept) return folders;
  const before = new Map(kept.map(group => [group.id, group]));
  const groups = found.groups.map(group => {
    const old = before.get(group.id);
    return old
      ? { ...old, path: group.path, clips: group.clips }
      : { id: group.id, path: group.path, clips: group.clips, description: '', off: false };
  });
  const same =
    root.capped === found.capped &&
    groups.length === kept.length &&
    groups.every((group, index) => {
      const old = kept[index];
      return (
        old.id === group.id &&
        old.clips === group.clips &&
        old.path.join('\u0000') === group.path.join('\u0000')
      );
    });
  if (same) return folders;
  return folders.map(entry =>
    entry === root ? { ...entry, groups, capped: found.capped } : entry
  );
}

/** The groups a job reads: found, and not left out. */
export const activeGroups = (roots: readonly InsertsRoot[]) =>
  groupsOf(roots).filter(group => !group.off);

/**
 * A group's name for the AI and the timeline: its path, "Природа / Гори / Світанок". A path
 * too long loses its first folders; room is kept for `distinctFolderNames`' " (2)".
 */
export function groupName(path: readonly string[]): string {
  const max = INSERTS_FOLDER_NAME_MAX_CHARS - 6;
  const parts = path.map(part => part.replace(/\s+/gu, ' ').trim() || '—');
  let name = parts.join(' / ');
  while (name.length > max && parts.length > 1) {
    parts.shift();
    name = `… / ${parts.join(' / ')}`;
  }
  return name.slice(0, max);
}

/**
 * How many clips each group may bring when they share `total`: a small group brings all of
 * its own, the large ones split what is left evenly, none past `cap`.
 */
export function clipBudgets(counts: readonly number[], total: number, cap: number): number[] {
  const budgets = counts.map(() => 0);
  const room = (index: number) => Math.min(counts[index], cap) - budgets[index];
  let left = total;
  let open = counts.map((_, index) => index).filter(index => room(index) > 0);
  while (left > 0 && open.length) {
    const share = Math.max(1, Math.floor(left / open.length));
    for (const index of open) {
      const give = Math.min(share, room(index), left);
      budgets[index] += give;
      left -= give;
    }
    open = open.filter(index => room(index) > 0);
  }
  return budgets;
}

/** Whose inserts a montage takes: the team's, the person's own folders, or both. */
export const INSERT_SOURCES = ['team', 'mine', 'both'] as const;
export type InsertSource = (typeof INSERT_SOURCES)[number];

/** The page's settings: what is read, how the plan is made, where the result goes. */
export interface InsertsSetup {
  voice: Picked | null;
  /** Listen to the voiceover again though its transcript in the space could stand in. */
  fresh: boolean;
  folders: InsertsRoot[];
  /** Whose folders the montage takes; absent until it is known that there is a choice. */
  source?: InsertSource;
  /** The team's folders as they were last seen, with those the person left out. */
  given?: InsertsRoot[];
  timing: InsertTimingSettings;
  zoom: InsertZoom;
  /**
   * Which default the saved `zoom` was made under. A setup saved before combo zoom became the
   * default (127527ad) carries «alternate», the old default, that the person never chose: see
   * `withComboZoomDefault`.
   */
  zoomSchema?: number;
  wish: string;
  variations: number;
  rememberAcrossJobs: boolean;
  hook: InsertHookSettings & { folder: Picked | null };
  music: Picked | null;
  destination: Picked | null;
}

/** The zoom default a setup is saved under: 2 = combo zoom (1 and unmarked = «alternate»). */
export const ZOOM_SCHEMA = 2;

/**
 * A setup saved under the old default zoom, «alternate» (a 12% push in or pull out, hardly
 * seen, in turn), is brought to the current one, combo zoom. «alternate» chosen since is kept:
 * it carries the current schema.
 */
export function withComboZoomDefault<T extends { zoom?: InsertZoom; zoomSchema?: number }>(
  setup: T
): T {
  if (setup.zoomSchema === ZOOM_SCHEMA) return setup;
  return {
    ...setup,
    zoomSchema: ZOOM_SCHEMA,
    ...(setup.zoom === 'alternate' ? { zoom: 'combo' as const } : {})
  };
}

export const INITIAL_SETUP: InsertsSetup = {
  voice: null,
  fresh: false,
  folders: [],
  timing: DEFAULT_INSERT_TIMING,
  zoom: DEFAULT_INSERT_ZOOM,
  zoomSchema: ZOOM_SCHEMA,
  wish: '',
  variations: 2,
  rememberAcrossJobs: true,
  hook: { ...DEFAULT_INSERT_HOOK, folder: null },
  music: null,
  destination: null
};

/** How many clips one folder may bring to a job; a library past this is sampled from its start. */
export const INSERTS_FOLDER_CLIP_LIMIT = 1000;
/** How many clips the whole job may read (durations and notes are one request each). */
export const INSERTS_JOB_CLIP_LIMIT = 1000;
/** The newest uses the journal keeps; older ones stop mattering for "do not repeat". */
export const INSERTS_JOURNAL_LIMIT = 3000;
/** The render's default quality; the compressor's own default. */
export const INSERTS_EXPORT_CRF = 23;
/**
 * A replaced video is already a finished file: it is made again at a quality that does not
 * show a second pass of compression.
 */
export const REINSERT_EXPORT_CRF = 18;

/**
 * x264 wants even sides; the captions are drawn at the size the render will have, which rounds
 * the same way (`even` in the app's render): drawn otherwise, an odd-sized video is refused.
 */
export function evenSide(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2);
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

/** A hook's length inside what the recipe lets one ask for, also one saved before the rule. */
export const steadyHookSeconds = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(INSERT_HOOK_MAX_SECONDS, Math.max(INSERT_HOOK_MIN_SECONDS, value))
    : DEFAULT_INSERT_HOOK.durationSeconds;

const SETUP_KEY = 'soty.inserts.setup.';

/** The form as it was left in this space; anything unreadable is the empty form. */
export function loadSetup(teamId: string | null | undefined): InsertsSetup {
  if (!teamId) return INITIAL_SETUP;
  try {
    const raw = JSON.parse(localStorage.getItem(SETUP_KEY + teamId) ?? 'null') as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return INITIAL_SETUP;
    const saved = { ...INITIAL_SETUP, ...withComboZoomDefault(raw as Partial<InsertsSetup>) };
    const hook = { ...INITIAL_SETUP.hook, ...saved.hook };
    return {
      ...saved,
      // An older version kept the wish here too.
      wish: '',
      timing: steadyTiming(saved.timing),
      hook: { ...hook, durationSeconds: steadyHookSeconds(hook.durationSeconds) }
    };
  } catch {
    return INITIAL_SETUP;
  }
}

export function saveSetup(teamId: string | null | undefined, setup: InsertsSetup): void {
  if (!teamId) return;
  try {
    // The wish is about one video: the next montage starts with none.
    localStorage.setItem(SETUP_KEY + teamId, JSON.stringify({ ...setup, wish: '' }));
  } catch {
    // Storage full or blocked: the form simply is not kept.
  }
}

/** A hook as it is rendered. */
export interface RenderedHook extends InsertHook {
  /** The hook clip's own sound as plain gain; 1 when absent. */
  volume?: number;
  /** Where the hook stands in the picture; absent, it fills the frame. */
  frame?: InsertFrame;
  /** How blurred it is, percent; absent, it is not. */
  blur?: number;
}

/** Every clip one export reads: its inserts, its hook and its music, each once. */
export function clipsOfExport(input: {
  placements: readonly InsertPlacement[];
  hook: RenderedHook | null;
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
  hook: RenderedHook | null;
  music: { clipKey: string; offsetMs: number } | null;
  voiceVolume: number;
  musicVolume: number;
  captionsId: string | null;
  transfers: ReadonlyMap<string, AgentTransfer>;
  crf?: number;
  /** Replace-inserts mode (088): the finished video's frame rate and burned captions. */
  reinsert?: NonNullable<InsertsRunOptions['reinsert']>;
  montage?: InsertsRunOptions['montage'];
}): InsertsRunOptions {
  const keys = clipsOfExport(input);
  const clips = keys.map(key => {
    const transfer = input.transfers.get(key);
    if (!transfer) throw new Error('INSERTS_CLIP_UNAVAILABLE');
    return { key, transfer: { transferUrl: transfer.transferUrl, grant: transfer.grant } };
  });
  const candidate = {
    // Whose hand put it there is the editor's own business.
    placements: input.placements.map(({ byHand: _, ...placement }) => placement),
    clips,
    hook: input.hook,
    music: input.music ? { clipKey: input.music.clipKey, offsetMs: input.music.offsetMs } : null,
    voiceVolume: input.voiceVolume,
    musicVolume: input.musicVolume,
    crf: input.crf ?? INSERTS_EXPORT_CRF,
    captionsId: input.captionsId,
    ...(input.reinsert ? { reinsert: input.reinsert } : {}),
    ...(input.montage ? { montage: input.montage } : {})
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
  const end = ` — ${count > 1 ? `${label} ${variation + 1}` : label}.mp4`;
  return base.slice(0, 200 - end.length).trimEnd() + end;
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
  hook: RenderedHook | null;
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
