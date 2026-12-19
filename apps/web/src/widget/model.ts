import type {
  NativeActionKind,
  NativeActivityItem,
  NativeActivitySnapshot,
  NativeActivityStatus
} from '@video-compressor/shared';
import type { HexGlyphName } from '../components/ui/HexGlyph';

/**
 * What the activity widget shows, read off one snapshot of the agent's feed (Finder widget).
 *
 * The page never keeps a state of its own about the work: every reading is derived from the
 * latest `GET /api/native-activity`, so a missed poll or a reload shows exactly what the next
 * one would have.
 */

export type WidgetState = 'idle' | 'running' | 'done';
export type WidgetMode = 'list' | 'pill';

/** The snapshot as the contract sends it; `summary.state` may be missing from an older agent. */
export type WidgetSnapshot = Omit<NativeActivitySnapshot, 'summary'> & {
  summary: Omit<NativeActivitySnapshot['summary'], 'state'> & { state?: WidgetState };
};

export interface WidgetView {
  state: WidgetState;
  items: NativeActivityItem[];
  /** Finished out of counted: what the header says. Cancelled work is not counted. */
  finished: number;
  counted: number;
  /** Completed out of counted, for the end state. */
  completed: number;
  /** 0…100 over the counted items, finished ones at 100. */
  percent: number;
  etaSec: number | null;
  /** The item the pill names: the first one running. */
  current: NativeActivityItem | null;
  /** There is still work waiting, so «finish after this» means something. */
  hasQueued: boolean;
  /** Something finished has a result to show in the file manager. */
  hasResults: boolean;
}

const TERMINAL: ReadonlySet<NativeActivityStatus> = new Set([
  'completed',
  'failed',
  'skipped',
  'cancelled'
]);

export function isTerminal(status: NativeActivityStatus): boolean {
  return TERMINAL.has(status);
}

/** The share of the background picture work done, 0…100; null while its size is unknown. */
export function previewsPercent(previews: NonNullable<WidgetSnapshot['previews']>): number | null {
  if (!previews.total) return null;
  return clamp((previews.done * 100) / previews.total);
}

export function widgetState(snapshot: WidgetSnapshot): WidgetState {
  // Trust the agent's word when it gives one; an older agent does not, and the rule is short.
  const stated = snapshot.summary.state;
  if (stated === 'idle' || stated === 'running' || stated === 'done') return stated;
  if (snapshot.items.length === 0) return 'idle';
  return snapshot.items.every(item => isTerminal(item.status)) ? 'done' : 'running';
}

export function widgetView(snapshot: WidgetSnapshot): WidgetView {
  const items = snapshot.items;
  // Work the person took back is shown struck through, and stops counting: «3 з 5», not «3 з 7».
  const counted = items.filter(item => item.status !== 'cancelled');
  const finished = counted.filter(item => isTerminal(item.status)).length;
  const completed = counted.filter(item => item.status === 'completed').length;
  const share = counted.reduce(
    (sum, item) =>
      sum +
      (isTerminal(item.status) ? 100 : item.status === 'processing' ? clamp(item.progress) : 0),
    0
  );
  return {
    state: widgetState(snapshot),
    items,
    finished,
    counted: counted.length,
    completed,
    percent: counted.length ? Math.round(share / counted.length) : 0,
    etaSec: snapshot.summary.etaSec,
    current: items.find(item => item.status === 'processing') ?? null,
    hasQueued: items.some(item => item.status === 'queued'),
    hasResults: items.some(item => item.status === 'completed')
  };
}

export function clamp(progress: number): number {
  return Math.min(100, Math.max(0, Number.isFinite(progress) ? Math.round(progress) : 0));
}

/** Whole minutes, never «0»: work that is still running has at least a minute's word. */
export function etaMinutes(etaSec: number | null): number | null {
  if (etaSec === null || !Number.isFinite(etaSec) || etaSec < 0) return null;
  return Math.max(1, Math.round(etaSec / 60));
}

export function glyphFor(kind: NativeActionKind): HexGlyphName {
  if (kind === 'transcription') return 'transcription';
  if (kind === 'image-conversion') return 'conversion';
  return 'compress';
}

export { cutHead, graphemes, splitName } from '../lib/fileName';
