/**
 * The files of the drawn folder: what lies in it, where each file is (in the cloud, here,
 * kept, on its way), and what macOS asks before a file leaves (dev only).
 */
import { countFiles, plural } from './words';

export type Place = 'cloud' | 'loading' | 'local' | 'kept' | 'unsent' | 'error';
export type Kind = 'folder' | 'video' | 'image' | 'audio' | 'text' | 'catalog';

export interface FolderProblem {
  reason: string;
  /** The one thing that helps: room in the space, a look at the file itself, or another try. */
  fix: 'space-storage' | 'show' | 'again';
}

export interface Entry {
  id: string;
  name: string;
  kind: Kind;
  parent: string | null;
  /** Megabytes. */
  size: number;
  changed: string;
  place: Place;
  /** 0–1 while the file comes down or goes up. */
  fraction?: number;
  /** Kept for good once it has arrived; `false` gives its room back once it has gone up. */
  keep?: boolean;
  /** Kept only because the whole space is. */
  whole?: boolean;
  /** The catalogue that stands on this video. */
  heldBy?: string;
  /** The launch that takes this file. */
  launch?: string;
  /** The older file this one was meant to replace. */
  versionOf?: string;
  problem?: FolderProblem;
}

export const LAUNCHES = 'launches';
const VOICES = 'voices';

const PRODUCTS = [
  'Ваги кухонні',
  'Гірлянда',
  'Дзеркало з підсвіткою',
  'Зволожувач',
  'Килимок для йоги',
  'Лампа-місяць',
  'Ліхтарик',
  'Міні-принтер',
  'Навушники',
  'Набір свічок',
  'Органайзер для авто',
  'Плед із рукавами',
  'Пляшка з фільтром',
  'Подушка дорожня',
  'Проєктор зірок',
  'Рюкзак міський',
  'Термос',
  'Точилка для ножів',
  'Форма для льоду',
  'Щітка для одягу'
] as const;
const TAKES = 10;
/** Ten of the two hundred videos carry a catalogue. */
const WITH_CATALOG = new Set([
  'Ваги кухонні 03',
  'Гірлянда 02',
  'Дзеркало з підсвіткою 07',
  'Зволожувач 05',
  'Лампа-місяць 01',
  'Міні-принтер 09',
  'Плед із рукавами 04',
  'Проєктор зірок 06',
  'Термос 08',
  'Форма для льоду 02'
]);
/** And three of them are taken by launches. */
const IN_LAUNCH = new Map([
  ['Ваги кухонні 01', 'Ваги, тиждень 51'],
  ['Гірлянда 05', 'Гірлянда, свята'],
  ['Зволожувач 03', 'Зволожувач, тиждень 52']
]);

const file = (
  id: string,
  name: string,
  kind: Kind,
  size: number,
  rest?: Partial<Entry>
): Entry => ({
  id,
  name,
  kind,
  size,
  parent: null,
  changed: 'Сьогодні, 19:14',
  place: 'cloud',
  ...rest
});
const catalogOf = (video: Entry): Entry =>
  file(`${video.id}-catalog`, `${video.heldBy}.sotycatalog`, 'catalog', 0, {
    parent: video.parent,
    changed: video.changed,
    place: 'local'
  });

function launchFolder(): Entry[] {
  return PRODUCTS.flatMap((product, at) =>
    Array.from({ length: TAKES }, (_, take) => {
      const title = `${product} ${String(take + 1).padStart(2, '0')}`;
      const video = file(
        `take-${at}-${take}`,
        `${title}.mp4`,
        'video',
        24 + ((at * 7 + take * 13) % 60),
        {
          parent: LAUNCHES,
          changed: `${1 + ((at + take) % 21)} груд., ${10 + (take % 9)}:${20 + at}`,
          heldBy: WITH_CATALOG.has(title) ? title : undefined,
          launch: IN_LAUNCH.get(title)
        }
      );
      return video.heldBy ? [video, catalogOf(video)] : [video];
    }).flat()
  );
}

export function startEntries(): Entry[] {
  const sale = file('sale', 'Зимовий розпродаж.mp4', 'video', 184, {
    place: 'local',
    changed: 'Учора, 16:40',
    heldBy: 'Зимовий розпродаж'
  });
  return [
    file('reviews', 'Відгуки.mp4', 'video', 96, { place: 'local', changed: 'Учора, 11:05' }),
    file(LAUNCHES, 'Запуски, грудень', 'folder', 0),
    sale,
    catalogOf(sale),
    file('moon-1', 'Лампа-місяць, дубль 1.mp4', 'video', 212),
    file('moon-2', 'Лампа-місяць, дубль 2.mp4', 'video', 198),
    file('moon-3', 'Лампа-місяць, дубль 3.mp4', 'video', 240),
    file('cover', 'Обкладинка.png', 'image', 3, { place: 'kept', changed: '18 груд., 13:52' }),
    file(VOICES, 'Озвучення', 'folder', 0, { changed: '20 груд., 9:31' }),
    file('script', 'Текст.txt', 'text', 0.01, {
      place: 'local',
      changed: '20 груд., 9:28'
    }),
    file('thermos', 'Термос у дорозі.mp4', 'video', 131, {
      changed: '21 груд., 15:17',
      launch: 'Термос, тиждень 52'
    }),
    file('voice-1', 'Лампа, спокійний голос.wav', 'audio', 18, { parent: VOICES }),
    file('voice-2', 'Лампа, швидкий голос.wav', 'audio', 14, { parent: VOICES }),
    file('voice-3', 'Термос, голос 1.wav', 'audio', 21, { parent: VOICES }),
    ...launchFolder()
  ];
}

/** Three files that cannot go up, each for its own reason; one of them lies in a folder. */
export function brokenEntries(): Entry[] {
  return [
    file('raw', 'Без стиснення.mov', 'video', 6_800, {
      place: 'error',
      changed: 'Сьогодні, 19:20',
      problem: { reason: 'У просторі бракує 3,2\u00a0ГБ', fix: 'space-storage' }
    }),
    file('huge', 'Усі дублі за грудень.mov', 'video', 118 * 1024, {
      place: 'error',
      changed: 'Сьогодні, 19:21',
      problem: { reason: 'Понад 100\u00a0ГБ', fix: 'show' }
    }),
    file('voice-4', 'Термос, голос 2.wav', 'audio', 19, {
      parent: VOICES,
      place: 'error',
      changed: 'Сьогодні, 19:22',
      problem: { reason: 'Не вдалося надіслати', fix: 'again' }
    })
  ];
}

/**
 * Any copy that lands beside its file is named one way: who changed it, and when. The time takes
 * a dot, as in the names of the Mac's own screenshots: Finder shows a colon in a name as a slash.
 */
const COPY = '(Оля, 23 груд. 15.04)';
/** A video a catalogue stands on was replaced: the new one lies beside it. */
export const newVersion = (): Entry =>
  file('sale-new', `Зимовий розпродаж ${COPY}.mp4`, 'video', 191, {
    place: 'local',
    changed: 'Сьогодні, 15:04',
    versionOf: 'sale'
  });
/** Two people changed one text at the same time: both texts stay. */
export const secondCopy = (): Entry =>
  file('script-copy', `Текст ${COPY}.txt`, 'text', 0.01, {
    place: 'local',
    changed: 'Сьогодні, 15:04'
  });

/* ── Reading ─────────────────────────────────────────────────────────────────────────── */

const order = new Intl.Collator('uk', { numeric: true, sensitivity: 'base' });
const byName = (left: Entry, right: Entry) =>
  // The catalogue lies right under its own video.
  order.compare(stem(left), stem(right)) ||
  Number(left.kind === 'catalog') - Number(right.kind === 'catalog');

export function stem(entry: Pick<Entry, 'name' | 'kind'>): string {
  const dot = entry.name.lastIndexOf('.');
  return entry.kind === 'folder' || dot <= 0 ? entry.name : entry.name.slice(0, dot);
}

/** The name as Finder and Soty show it: a catalogue goes without its extension. */
export const shownName = (entry: Pick<Entry, 'name' | 'kind'>) =>
  entry.kind === 'catalog' ? stem(entry) : entry.name;

export interface Row {
  entry: Entry;
  depth: number;
}

export function rowsOf(
  entries: readonly Entry[],
  inside: string | null,
  expanded: readonly string[],
  depth = 0
): Row[] {
  return entries
    .filter(entry => entry.parent === inside)
    .sort(byName)
    .flatMap(entry => [
      { entry, depth },
      ...(entry.kind === 'folder' && expanded.includes(entry.id)
        ? rowsOf(entries, entry.id, expanded, depth + 1)
        : [])
    ]);
}

/** The chosen things and everything inside the chosen folders. */
export function withInside(entries: readonly Entry[], ids: readonly string[]): Entry[] {
  const chosen = new Set(ids);
  return entries.filter(
    entry => chosen.has(entry.id) || (entry.parent !== null && chosen.has(entry.parent))
  );
}

/** What can be kept: files, never the folders around them nor a catalogue's little link. */
const filesIn = (entries: readonly Entry[], ids: readonly string[]) =>
  withInside(entries, ids).filter(entry => entry.kind !== 'folder' && entry.kind !== 'catalog');

const isKept = (entry: Entry) => entry.place === 'kept' || entry.keep === true;

/** Room this file holds and could give back; one kept with the whole space gives none. */
const holdsRoom = (entry: Entry) =>
  !entry.whole &&
  (isKept(entry) || entry.place === 'local' || (entry.place === 'unsent' && entry.keep !== false));

/** Which of the two menu items the chosen files can use: a file that is merely here can use both. */
export function keepChoice(entries: readonly Entry[], ids: readonly string[]) {
  const chosen = filesIn(entries, ids).filter(entry => entry.place !== 'error');
  return {
    keep: chosen.some(entry => !isKept(entry)),
    release: chosen.some(holdsRoom)
  };
}

/** A folder's own mark is the sum of its files'. */
export function placeOf(
  entries: readonly Entry[],
  entry: Entry
): { place: Place; fraction?: number } {
  if (entry.kind !== 'folder') return { place: entry.place, fraction: entry.fraction };
  const inner = entries.filter(item => item.parent === entry.id && item.kind !== 'catalog');
  // What stopped inside is seen without opening the folder.
  if (inner.some(item => item.place === 'error')) return { place: 'error' };
  const moving = inner.filter(item => item.place === 'loading');
  if (moving.length) {
    const wanted = inner.filter(isKept);
    const done = wanted.reduce(
      (sum, item) => sum + (item.place === 'kept' ? 1 : (item.fraction ?? 0)),
      0
    );
    return { place: 'loading', fraction: done / Math.max(1, wanted.length) };
  }
  if (inner.length && inner.every(isKept)) return { place: 'kept' };
  if (inner.some(item => item.place === 'unsent')) return { place: 'unsent' };
  return { place: inner.some(item => item.place === 'cloud') ? 'cloud' : 'local' };
}

export const unsentOf = (entries: readonly Entry[]) =>
  entries.filter(entry => entry.place === 'unsent' || entry.place === 'error');

/* ── Changing ────────────────────────────────────────────────────────────────────────── */

export function setKept(entries: readonly Entry[], ids: readonly string[], on: boolean): Entry[] {
  const chosen = new Set(filesIn(entries, ids).map(entry => entry.id));
  return entries.map((entry): Entry => {
    if (!chosen.has(entry.id) || entry.place === 'error') return entry;
    if (on) {
      if (entry.place === 'cloud') return { ...entry, place: 'loading', fraction: 0, keep: true };
      if (entry.place === 'local') return { ...entry, place: 'kept' };
      return entry.place === 'kept' ? entry : { ...entry, keep: true };
    }
    // A file on its way up reaches the space first, and only then gives its room back.
    if (entry.place === 'unsent') return { ...entry, keep: false };
    return { ...entry, place: 'cloud', fraction: undefined, keep: undefined };
  });
}

/** Everything not kept gives its room back; a file still on its way up stays. */
export const freeUp = (entries: readonly Entry[]): Entry[] =>
  entries.map((entry): Entry =>
    entry.place === 'local' && entry.kind !== 'catalog' && entry.kind !== 'folder'
      ? { ...entry, place: 'cloud' }
      : entry
  );

/** One step of the work: two files at a time, more when a whole folder is on its way. */
export function moveFiles(
  entries: readonly Entry[],
  { up, down }: { up: boolean; down: boolean }
): readonly Entry[] {
  const waiting = entries.filter(entry => entry.place === 'loading').length;
  const lanes = { loading: down ? Math.max(2, Math.ceil(waiting / 12)) : 0, unsent: up ? 2 : 0 };
  let moved = false;
  const next = entries.map((entry): Entry => {
    if (entry.place !== 'loading' && entry.place !== 'unsent') return entry;
    if (lanes[entry.place] === 0) return entry;
    lanes[entry.place] -= 1;
    moved = true;
    const pace = entry.place === 'loading' ? 0.17 : 0.09;
    const fraction = Math.min(1, (entry.fraction ?? 0) + pace);
    if (fraction < 1) return { ...entry, fraction };
    const place: Place = entry.keep ? 'kept' : entry.keep === false ? 'cloud' : 'local';
    return { ...entry, place, fraction: undefined, keep: undefined };
  });
  return moved ? next : entries;
}

/** What leaves with these ids: the catalogues, their videos and the folders around them stay. */
export function leavingWith(entries: readonly Entry[], ids: readonly string[]): Entry[] {
  const inside = withInside(entries, ids);
  const staying = new Set(
    inside
      .filter(entry => entry.kind === 'catalog' || entry.heldBy)
      .flatMap(entry => [entry.id, entry.parent])
  );
  return inside.filter(entry => !staying.has(entry.id));
}

export function without(entries: readonly Entry[], gone: readonly Entry[]): Entry[] {
  const ids = new Set(gone.map(entry => entry.id));
  return entries.filter(entry => !ids.has(entry.id));
}

/* ── What macOS asks first ───────────────────────────────────────────────────────────── */

export type Answer = 'cancel' | 'trash' | 'take-out';
/** The system draws one button, or a way on and a way out; there is never a third. */
export interface Ask {
  text: string;
  /** The safe way out comes last and is the one in blue. */
  answers: ReadonlyArray<{ id: Answer; label: string; quiet?: boolean }>;
  ids: readonly string[];
  /** What the question adds under itself. */
  more?: readonly string[];
  /** The files have left the folder already: the safe answer brings them back. */
  gone?: boolean;
}

const quoted = (name: string) => `„${name}“`;
/** The system lets a number and two names into the text, no more. */
function named(names: readonly string[]): string {
  const [first = '', second = ''] = names;
  if (names.length === 1) return quoted(first);
  if (names.length === 2) return `${quoted(first)} і ${quoted(second)}`;
  return `${quoted(first)}, ${quoted(second)} і ще\u00a0${names.length - 2}`;
}

const CANCEL = { id: 'cancel', label: 'Скасувати' } as const;
const FINE = [{ id: 'cancel', label: 'Гаразд' }] as const;
const REST = [{ id: 'trash', label: 'Видалити решту', quiet: true }, CANCEL] as const;

function askForCatalogs(entries: readonly Entry[], ids: readonly string[]): Ask | null {
  const inside = withInside(entries, ids);
  const names = [
    ...new Set(
      inside.flatMap(entry => (entry.kind === 'catalog' ? stem(entry) : (entry.heldBy ?? [])))
    )
  ].sort(order.compare);
  if (!names.length) return null;
  const answers = leavingWith(entries, ids).length ? REST : FINE;
  // Of several chosen things the system says only that there are several: no number, no names.
  if (ids.length > 1) return { text: 'Каталоги та їхні відео лишаться', answers, ids };
  const only = inside.find(entry => entry.id === ids[0]);
  if (only?.kind === 'catalog')
    return { text: 'Каталог лишиться. Видаляють його в Soty', answers: FINE, ids };
  if (only?.heldBy)
    return {
      text: `Відео потрібне каталогу ${quoted(only.heldBy)}. Каталог видаляють у Soty`,
      answers: FINE,
      ids
    };
  const count = names.length;
  const text =
    count === 1
      ? `У теці каталог ${named(names)}. Він і його відео лишаться`
      : `У теці ${count} ${plural(count, 'каталог', 'каталоги', 'каталогів')}: ${named(names)}. Вони та їхні відео лишаться`;
  return { text, answers, ids };
}

/** More than fifty files at once, or a third of the space, but never fewer than ten. */
export function tooMany(entries: readonly Entry[], ids: readonly string[]): boolean {
  const files = (some: readonly Entry[]) =>
    some.filter(entry => entry.kind !== 'folder' && entry.kind !== 'catalog').length;
  const count = files(leavingWith(entries, ids));
  return count > 50 || (count >= 10 && count * 3 >= files(entries));
}

/** Soty asks this itself, once the files are out of the folder and before the space loses them. */
export function askAfterMany(
  entries: readonly Entry[],
  ids: readonly string[],
  space: string
): Ask {
  const count = leavingWith(entries, ids).filter(entry => entry.kind !== 'folder').length;
  const held = withInside(entries, ids).filter(entry => entry.kind === 'catalog').length;
  const stay =
    held === 1
      ? '1 каталог і його відео лишаться, посилання працює'
      : `${held} ${plural(held, 'каталог', 'каталоги', 'каталогів')} і їхні відео лишаться, посилання працюють`;
  return {
    text: `З папки ${quoted(space)} зникло ${countFiles(count)}. Видалити їх із простору для всіх?`,
    more: ['Їх можна повернути з\u00a0кошика Soty до 31 грудня', ...(held ? [stay] : [])],
    answers: [
      { id: 'trash', label: 'Видалити', quiet: true },
      { id: 'cancel', label: 'Повернути' }
    ],
    ids,
    gone: true
  };
}

/** Null when the files simply go: an ordinary file asks nothing, nor does one from a launch. */
export function askBeforeTrash(
  entries: readonly Entry[],
  ids: readonly string[],
  mayDelete: boolean
): Ask | null {
  return mayDelete
    ? askForCatalogs(entries, ids)
    : { text: 'Видаляти в цьому просторі може власник або адміністратор', answers: FINE, ids };
}

/**
 * What is dragged out of the folder leaves the space with it. No number in the text: the system
 * counts what was chosen, not what lies inside.
 */
export function askBeforeTakeOut(
  entries: readonly Entry[],
  ids: readonly string[],
  mayDelete: boolean
): Ask {
  const only = ids.length === 1 ? entries.find(entry => entry.id === ids[0]) : undefined;
  const what = !only ? 'Вибране' : only.kind === 'folder' ? 'Тека' : 'Файл';
  return (
    askBeforeTrash(entries, ids, mayDelete) ?? {
      text: `${what} зникне з простору. Для всіх, не лише на цьому Mac`,
      answers: [{ id: 'take-out', label: 'Витягти', quiet: true }, CANCEL],
      ids
    }
  );
}
