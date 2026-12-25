import type {
  NativeActionKind,
  NativeActivityItem,
  NativeActivityStatus
} from '@video-compressor/shared';
import type { WidgetSnapshot } from './model';

/**
 * The four approved states of the activity widget as snapshots (Finder widget): the same seven files the
 * owner's mockups show (fleur/finder-transcribe/mockups/W-*). Used by the `/design` showcase
 * and by the tests, so both draw exactly what was approved.
 */

function item(
  id: string,
  name: string,
  kind: NativeActionKind,
  status: NativeActivityStatus,
  progress = 0
): NativeActivityItem {
  const terminal = status !== 'queued' && status !== 'processing';
  return {
    id,
    kind,
    name,
    inputPath: `/Users/demo/Videos/${name}`,
    outputPath: status === 'completed' ? `/Users/demo/Videos/${name}.txt` : null,
    status,
    stage: status === 'processing' ? 'work' : null,
    progress: terminal ? 100 : progress,
    etaSec: status === 'processing' ? 180 : null,
    errorCode: status === 'failed' ? 'UNSUPPORTED_FORMAT' : null,
    error: null,
    createdAt: 1_765_000_000_000 + Number(id)
  };
}

function snapshot(items: NativeActivityItem[], etaSec: number | null): WidgetSnapshot {
  const terminal = items.filter(
    entry => entry.status !== 'queued' && entry.status !== 'processing'
  );
  const running = items.filter(entry => entry.status === 'processing').length;
  return {
    items,
    summary: {
      total: items.length,
      finished: terminal.length,
      running,
      progress: Math.round(
        items.reduce((sum, entry) => sum + entry.progress, 0) / Math.max(1, items.length)
      ),
      etaSec,
      state: items.length === 0 ? 'idle' : terminal.length === items.length ? 'done' : 'running'
    }
  };
}

const LONG = 'Відгук клієнта 12 — повна версія для таргету.mp4';

/** W-list: two done, one failed, two running, two waiting. */
export const WIDGET_LIST = snapshot(
  [
    item('1', 'TR_35_uk_final.mp4', 'transcription', 'completed'),
    item('2', 'promo-ua-v3.mov', 'image-conversion', 'completed'),
    item('3', 'intro_hook_B.mp4', 'transcription', 'failed'),
    item('4', LONG, 'transcription', 'processing', 62),
    item('5', 'creo_story_1080x1920.mp4', 'compress', 'processing', 40),
    item('6', 'ugc_anna_take2_vertical.mov', 'transcription', 'queued'),
    item('7', 'Розпаковка — сет «Осінь».mp4', 'transcription', 'queued')
  ],
  360
);

/** W-finishing: «finish after this» took the waiting files back. */
export const WIDGET_FINISHING = snapshot(
  WIDGET_LIST.items.map(entry =>
    entry.status === 'queued' ? { ...entry, status: 'cancelled' as const, progress: 100 } : entry
  ),
  120
);

/** W-done: everything finished but the one that failed. */
export const WIDGET_DONE = snapshot(
  WIDGET_LIST.items.map(entry =>
    entry.status === 'failed'
      ? entry
      : {
          ...entry,
          status: 'completed' as const,
          progress: 100,
          stage: null,
          etaSec: null,
          outputPath: `${entry.inputPath}.txt`
        }
  ),
  null
);

export const WIDGET_IDLE = snapshot([], null);

/** Nothing asked for in the file manager: only the previews of a space are being made. */
export const WIDGET_PREVIEWS: WidgetSnapshot = {
  ...WIDGET_IDLE,
  previews: { done: 12, total: 290 }
};
