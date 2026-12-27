/**
 * The Studio's draft from before projects (087): one per space, in the browser's local storage.
 * Nothing writes it any more. It is read once, to become the space's first project (adopt.ts).
 */

import type {
  InsertCaptionLayout,
  InsertCaptionStyle,
  InsertPlacement
} from '@video-compressor/shared';
import type { MovieJob, MovieRecord } from '../studio/export/types';
import type { MontageHook, MontageMusic, MontageTracks } from '../studio/montage/types';
import { ZOOM_SCHEMA, type InsertsSetup } from './job';

/** One variation as it was planned; how long its hook is was said by the recipe alone. */
export interface DraftPlan {
  placements: InsertPlacement[];
  hook: Pick<MontageHook, 'clipKey' | 'offsetMs'> | null;
  music: MontageMusic | null;
}

/** One variation as it was edited. */
export interface EditState {
  captions: InsertCaptionStyle;
  captionLayout: InsertCaptionLayout;
  voiceVolume: number;
  musicVolume: number;
  tracks?: MontageTracks;
  cut: {
    placements: InsertPlacement[];
    hook: MontageHook | null;
    voiceVolume: number;
    musicVolume: number;
  };
  zoom?: number;
  playhead: number;
}

// Deliberately excludes Prepared (signed URLs, notes and transcript) and rendered captions.
export interface StudioDraft {
  job?: MovieJob;
  history?: MovieRecord[];
  previousResults?: MovieRecord[];
  setup: InsertsSetup;
  versions: Record<string, string>;
  plans: DraftPlan[];
  edits: Record<number, EditState>;
  variation: string;
  planKey: string;
}
// Keep only result receipts from previous projects, never their source grants or edit state.
export function resultHistory(draft: StudioDraft | null): MovieRecord[] {
  if (!draft) return [];
  const current = (draft.history ?? []).map(record => ({
    ...record,
    sourceName: record.sourceName ?? draft.setup.voice?.name
  }));
  const ids = new Set<string>();
  return [...current, ...(draft.previousResults ?? [])]
    .filter(record => {
      if (ids.has(record.id)) return false;
      ids.add(record.id);
      return true;
    })
    .slice(0, 50);
}

/**
 * An edit saved under the old default zoom, «alternate» (see `withComboZoomDefault`): its setup
 * and every insert of its plans and of the cuts made from them move to combo zoom, so the
 * restored edit moves like a new one. A zoom chosen since (the setup carries the schema) and
 * inserts with no motion are left as they are.
 */
export function withComboZoomRestored(draft: StudioDraft): StudioDraft {
  if (draft.setup.zoomSchema === ZOOM_SCHEMA) return draft;
  const legacy = draft.setup.zoom === 'alternate';
  const upgrade = <T extends { placements: InsertPlacement[] }>(value: T): T =>
    legacy
      ? {
          ...value,
          placements: value.placements.map(entry =>
            entry.zoom === 'in' || entry.zoom === 'out' ? { ...entry, zoom: 'combo' } : entry
          )
        }
      : value;
  return {
    ...draft,
    setup: {
      ...draft.setup,
      zoomSchema: ZOOM_SCHEMA,
      ...(legacy ? { zoom: 'combo' as const } : {})
    },
    plans: draft.plans.map(upgrade),
    edits: Object.fromEntries(
      Object.entries(draft.edits).map(([index, edit]) => [
        index,
        edit?.cut?.placements ? { ...edit, cut: upgrade(edit.cut) } : edit
      ])
    )
  };
}

export type SaveState = 'saved' | 'failed' | 'stale';
export function openDraft(scope: string) {
  const key = 'soty.studio.v1.' + scope;
  let revision: string | null = null;
  let initial: StudioDraft | null = null;
  try {
    revision = localStorage.getItem(key);
    const stored = JSON.parse(revision ?? 'null') as StudioDraft | null;
    if (
      stored?.setup?.voice?.id &&
      Array.isArray(stored.setup.folders) &&
      stored.versions &&
      stored.edits &&
      Array.isArray(stored.plans) &&
      stored.plans.length &&
      stored.plans.every(plan => Array.isArray(plan.placements)) &&
      stored.plans[Number(stored.variation)]
    )
      initial = withComboZoomRestored(stored);
  } catch {
    /* Unavailable private storage or a damaged previous value. */
  }
  return {
    initial,
    save(value: StudioDraft): SaveState {
      try {
        if (localStorage.getItem(key) !== revision) return 'stale';
        const next = JSON.stringify(value);
        if (revision !== next) localStorage.setItem(key, next);
        revision = next;
        return 'saved';
      } catch {
        return 'failed';
      }
    }
  };
}
