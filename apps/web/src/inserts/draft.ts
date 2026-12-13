import type { MovieJob, MovieOutcome } from './MovieProgress';
export type MovieRecord = MovieJob & { result: MovieOutcome };
import type { InsertsVariationPlan } from '@video-compressor/shared';
import type { InsertsSetup } from './job';
import type { EditState } from './InsertsEditor';

// Deliberately excludes Prepared (signed URLs, notes and transcript) and rendered captions.
export interface StudioDraft {
  job?: MovieJob;
  history?: MovieRecord[];
  setup: InsertsSetup;
  versions: Record<string, string>;
  plans: InsertsVariationPlan[];
  edits: Record<number, EditState>;
  variation: string;
  planKey: string;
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
      initial = stored;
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
