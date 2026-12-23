import type { TranslationKey } from '../i18n';
import type { ShowWord } from './showcase-words';

/** Seconds one tool works for, waits before it, and stands finished before the repeat. */
export const WORK = 9.5;
export const LEAD = 0.5;
export const HOLD = 3.5;
/** The most rows the showcase takes: more says nothing new. */
export const MOST = 8;

export type ShowTool = 'compressor' | 'stitcher' | 'transcription' | 'landing' | 'preview';
export type RowTool = Exclude<ShowTool, 'preview'>;
export type Phase = 'ready' | 'wait' | 'run' | 'done' | 'stop';

export type Row = {
  name: string;
  /** Megabytes before and after. */
  from: number;
  to: number;
  meta: string;
  note: string;
  phase: Phase;
  /** Percent done while it runs. */
  p: number;
  /** Seconds this row takes. */
  length: number;
};

type Sample = readonly [name: string, from: number, to: number, meta: string, note?: string];

const video = (time: string) => `1080×1920 · 30 FPS · ${time}`;

/**
 * The example rows and how long each works, as shares of `WORK`. For the landing optimizer
 * `meta` and `note` are word keys, for transcription `note` is the recognised phrase.
 */
const SAMPLES: Record<RowTool, { weight: readonly number[]; rows: readonly Sample[] }> = {
  compressor: {
    weight: [1, 1.35, 0.75, 1.1],
    rows: [
      ['creo-01.mp4', 148, 42.9, video('00:00:42')],
      ['creo-02.mp4', 212, 65.7, video('00:01:01')],
      ['creo-03.mp4', 96, 32.6, video('00:00:28')],
      ['creo-04.mp4', 175, 47.3, video('00:00:50')]
    ]
  },
  stitcher: {
    weight: [0.9, 1.3, 0.8, 1.1],
    rows: [
      ['creo-01.mp4', 48, 51, video('00:00:42'), '00:46:12'],
      ['creo-02.mp4', 71, 74, video('00:01:01'), '00:43:40'],
      ['creo-03.mp4', 33, 36, video('00:00:28'), '00:48:05'],
      ['creo-04.mp4', 55, 58, video('00:00:50'), '00:41:27']
    ]
  },
  transcription: {
    weight: [0.95, 1.25, 0.85, 1],
    rows: [
      ['creo-01.mp4', 0, 0, '00:00:42', 'Merhaba, bugün size yeni ürünümüzü tanıtmak istiyorum.'],
      ['creo-02.mp4', 0, 0, '00:01:01', 'Bu fırsat sadece bu hafta geçerli, hemen deneyin.'],
      ['creo-03.mp4', 0, 0, '00:00:28', 'Binlerce kişi zaten denedi ve memnun kaldı.'],
      ['creo-04.mp4', 0, 0, '00:00:50', 'Şimdi sipariş verin, kargo bizden.']
    ]
  },
  landing: {
    weight: [1, 1.25, 0.8],
    rows: [
      ['landing-demo', 22.9, 6.74, 'landingMeta1', 'landingNote1'],
      ['landing-promo', 31.4, 9.1, 'landingMeta2', 'landingNote2'],
      ['landing-sale', 18.2, 5.3, 'landingMeta3', 'landingNote3']
    ]
  }
};

export const PAGES = [
  'promo-a',
  'promo-b',
  'sale-1',
  'sale-2',
  'quiz-1',
  'review-1',
  'story-1',
  'story-2'
] as const;

export const TOOL_WORDS: Record<
  RowTool,
  {
    verb: ShowWord | TranslationKey;
    run: ShowWord | TranslationKey;
    drop: ShowWord | TranslationKey;
    /** The formats themselves, or the key of a word. */
    formats: string;
    pauses: boolean;
  }
> = {
  compressor: {
    verb: 'compressOne',
    run: 'statusProcessing',
    drop: 'dropTitle',
    formats: 'MP4, MOV, M4V, MKV, WebM, AVI, MPEG, MTS',
    pauses: true
  },
  stitcher: {
    verb: 'stitcherOpRestitch',
    run: 'stitcherProcessing',
    drop: 'stitcherDropTitle',
    formats: 'stitcherDropFormats',
    pauses: false
  },
  transcription: {
    verb: 'transcriptionStart',
    run: 'transcriptionProcessing',
    drop: 'transcriptionDropTitle',
    formats: 'MP4, MOV, MKV, WebM, MP3, M4A, WAV, FLAC, OGG',
    pauses: true
  },
  landing: {
    verb: 'landingVerb',
    run: 'landingStatusProcessing',
    drop: 'landingDrop',
    formats: 'landingFormats',
    pauses: true
  }
};

export type Story = {
  rows: Row[];
  picked: ReadonlySet<string>;
  paused: boolean;
  /** A person changed something: their picture stays while they are near. */
  touched: boolean;
  lead: number;
  hold: number;
  /** The overall percentage on screen; it follows the real one smoothly. */
  shown: number;
  added: number;
  /** The previews only: the folder is closed, and what is looked at and how. */
  empty: boolean;
  current: number;
  grid: boolean;
  phone: boolean;
  zoom: number;
  query: string;
};

const row = ([name, from, to, meta, note = '']: Sample, length: number): Row => ({
  name,
  from,
  to,
  meta,
  note,
  phase: 'wait',
  p: 0,
  length
});

export const pages = (): Row[] => PAGES.map(name => row([name, 0, 0, ''], WORK / PAGES.length));

export const isBusy = ({ phase }: Row) => phase === 'run' || phase === 'wait';

export function newStory(tool: ShowTool): Story {
  let rows: Row[];
  if (tool === 'preview') rows = pages();
  else {
    const { weight, rows: samples } = SAMPLES[tool];
    const sum = weight.reduce((a, b) => a + b, 0);
    rows = samples.map((sample, index) => row(sample, (WORK * (weight[index] ?? 1)) / sum));
  }
  return {
    rows,
    picked: new Set(),
    paused: false,
    touched: false,
    lead: LEAD,
    hold: 0,
    shown: 0,
    added: 0,
    empty: false,
    current: 0,
    grid: true,
    phone: false,
    zoom: 75,
    query: ''
  };
}

/** One more example at the top of the list; false when there is no room left. */
export function addExample(tool: RowTool, story: Story): boolean {
  if (story.rows.length >= MOST) return false;
  const samples = SAMPLES[tool].rows;
  const sample = samples[story.added % samples.length];
  if (!sample) return false;
  story.added += 1;
  const name =
    tool === 'landing'
      ? `landing-new-${story.added}`
      : `creo-${String(samples.length + story.added).padStart(2, '0')}.mp4`;
  const [, ...rest] = sample;
  story.rows = [row([name, ...rest], WORK / 4), ...story.rows];
  story.lead = 0;
  return true;
}

/** The overall percentage: a finished row counts whole, a working one by what it has done. */
export function overall({ rows }: Story): number {
  if (!rows.length) return 0;
  const sum = rows.reduce(
    (all, { phase, p }) =>
      all + (phase === 'done' ? 100 : phase === 'run' || phase === 'stop' ? p : 0),
    0
  );
  return sum / rows.length;
}

/** Everything still to do is done at once: what a person who asked for less motion sees. */
export function finish(story: Story) {
  for (const item of story.rows) if (isBusy(item)) Object.assign(item, { phase: 'done', p: 0 });
  story.shown = overall(story);
}

/** The queue works for `seconds`: one row at a time, the next starts as the last one ends. */
export function advance(rows: Row[], seconds: number) {
  let left = seconds;
  let item = rows.find(x => x.phase === 'run') ?? rows.find(x => x.phase === 'wait');
  while (item && left > 0) {
    item.phase = 'run';
    const need = ((100 - item.p) / 100) * item.length;
    if (left < need) {
      item.p += (left / item.length) * 100;
      return;
    }
    left -= need;
    Object.assign(item, { phase: 'done', p: 0 });
    item = rows.find(x => x.phase === 'wait');
    if (item) item.phase = 'run';
  }
}
