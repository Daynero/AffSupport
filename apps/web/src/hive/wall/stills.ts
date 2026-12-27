import type { HiveCap, HiveCapId } from '../caps';

/** Frames of video ads, our own renders: one set for the whole page, no brands and no faces. */
export const STILL_NAMES = [
  'dune',
  'serum',
  'ocean',
  'phones',
  'cream',
  'watch',
  'coffee',
  'citrus',
  'silk',
  'aurora',
  'voice',
  'city'
] as const;

export type StillName = (typeof STILL_NAMES)[number];

/** Side of every still, in pixels. */
export const STILL_SIZE = 448;

/** The frames each picture draws; tests/hive-wall.test.ts holds this to what the scenes really use. */
export const STILLS_OF: Readonly<Partial<Record<HiveCapId, readonly StillName[]>>> = {
  compress: ['dune'],
  cover: ['coffee', 'citrus'],
  embed: ['coffee', 'serum', 'citrus'],
  ending: ['ocean', 'coffee', 'citrus', 'watch'],
  transcribe: ['voice'],
  landopt: ['serum', 'ocean', 'phones'],
  landview: ['phones', 'cream', 'watch', 'coffee', 'citrus', 'silk', 'aurora'],
  finder: ['phones'],
  widget: ['aurora'],
  strip: ['ocean'],
  queue: ['serum', 'watch', 'aurora'],
  inserts: ['voice', 'serum', 'aurora', 'coffee'],
  landedit: ['cream', 'watch', 'coffee'],
  storage: STILL_NAMES,
  launches: ['coffee', 'aurora', 'cream', 'watch', 'citrus', 'silk', 'serum', 'dune', 'ocean'],
  catalog: STILL_NAMES,
  quick: ['serum', 'watch', 'phones', 'coffee'],
  reinsert: ['voice', 'dune', 'citrus', 'cream'],
  montage: ['city'],
  restitch: ['cream', 'phones', 'aurora', 'silk'],
  vswap: ['silk', 'phones'],
  bulk: ['ocean', 'watch', 'silk'],
  tasks: ['coffee', 'citrus', 'silk'],
  multi: ['aurora', 'cream', 'watch', 'citrus'],
  accounts: ['silk', 'cream', 'coffee'],
  share: ['silk'],
  tags: ['cream'],
  search: ['citrus', 'ocean', 'dune'],
  trash: ['silk'],
  meta: ['cream', 'watch', 'citrus', 'phones']
};

interface Still {
  readonly image: HTMLImageElement;
  state: 'loading' | 'ready' | 'failed';
}

const stills = new Map<StillName, Still>();

/** A picture that neither comes nor fails must not hold the wall dark for longer than this. */
const PATIENCE = 4_000;

export const stillUrl = (name: StillName): string => `/home/stills/${name}.webp`;

function load(name: StillName): void {
  if (stills.has(name)) return;
  const still: Still = { image: new Image(), state: 'loading' };
  stills.set(name, still);
  still.image.src = stillUrl(name);
  const timer = setTimeout(() => {
    still.state = 'failed';
  }, PATIENCE);
  // A picture that comes after all is painted into its cells then: see `stillsReady`.
  const settle = (state: 'ready' | 'failed') => {
    clearTimeout(timer);
    still.state = state;
  };
  still.image.decode().then(
    () => settle('ready'),
    () => settle('failed')
  );
}

/** Asks for the frames of these features and of nothing else. */
export function loadStills(caps: readonly HiveCap[]): void {
  for (const { id } of caps) STILLS_OF[id]?.forEach(load);
}

/** Whether a picture can be drawn. A frame that failed does not hold the wall back. */
export function stillsSettled(id: HiveCapId): boolean {
  return (STILLS_OF[id] ?? []).every(name => (stills.get(name)?.state ?? 'loading') !== 'loading');
}

/** How many of a feature's frames can be drawn now; a late one raises it after `stillsSettled`. */
export function stillsReady(id: HiveCapId): number {
  let ready = 0;
  for (const name of STILLS_OF[id] ?? []) if (stills.get(name)?.state === 'ready') ready++;
  return ready;
}

/** The frame itself, or nothing if it did not load: its place then stays dark. */
export function stillImage(name: StillName): HTMLImageElement | null {
  const still = stills.get(name);
  return still?.state === 'ready' ? still.image : null;
}
