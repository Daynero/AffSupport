/**
 * The world of the «Відкрити як папку» mock (dev only): the folder on this computer, the files
 * in it, and every state the address can open. Pure: the page only draws it and asks for the
 * next step.
 */
import {
  askBeforeTakeOut,
  askBeforeTrash,
  brokenEntries,
  LAUNCHES,
  leavingWith,
  moveFiles,
  setKept,
  startEntries,
  unsentOf,
  withInside,
  without,
  type Ask,
  type Entry
} from './finder-model';
import { countFiles } from './words';

export const SPACE = 'Північ';
export const FOLDER = `Soty – ${SPACE}`;
/** What this space holds when it is opened for the first time. */
export const TOTAL_FILES = 3_480;

export type Role = 'owner' | 'editor' | 'viewer';
export type Phase =
  'off' | 'connecting' | 'enable' | 'listing' | 'on' | 'leave' | 'waiting' | 'leaving';
export type Limit = 'auto' | '10' | '50' | '100' | '200';

export interface Folder {
  phase: Phase;
  /** 0–1 of a step that is only a moment long. */
  step: number;
  listed: number;
  /** Room taken by the files that are not drawn in the Finder window. */
  otherGb: number;
  otherKeptGb: number;
  spaceGb: number;
  /** Free on the disk with nothing of this space on it. */
  roomGb: number;
  limit: Limit;
  /** Gigabytes already here while the whole space is kept; null while it is not. */
  whole: number | null;
  /** Work in the background waits until the computer is plugged in. */
  power: boolean;
  refused: boolean;
}

export interface Notice {
  id: string;
  text: string;
  detail?: string;
  action?: { label: string; does: 'restore' | 'open-catalog' | 'show-version'; what?: string };
}

export interface World {
  role: Role;
  /** The space is open as a folder and the reader still has the right to it. */
  allowed: boolean;
  view: 'files' | 'catalog' | 'storage';
  catalog: string | null;
  menu: boolean;
  dialog: boolean;
  /** Drawn beside the window, in the middle of the page, or not at all. */
  finder: 'away' | 'beside' | 'alone';
  /** The folder of files that did not make it, once the space is gone from this computer. */
  leftover: boolean;
  folder: Folder;
  entries: readonly Entry[];
  inside: string | null;
  expanded: readonly string[];
  selected: readonly string[];
  /** The right-click menu of what is selected. */
  fileMenu: boolean;
  ask: Ask | null;
  /** What was deleted, last first out: one step brings one deletion back. */
  trash: ReadonlyArray<readonly Entry[]>;
  notices: readonly Notice[];
}

const FOLDER_AT_REST: Folder = {
  phase: 'on',
  step: 0,
  listed: TOTAL_FILES,
  otherGb: 18.1,
  otherKeptGb: 6.2,
  spaceGb: 84,
  roomGb: 230.4,
  limit: 'auto',
  whole: null,
  power: false,
  refused: false
};

const REST: World = {
  role: 'owner',
  allowed: true,
  view: 'files',
  catalog: null,
  menu: false,
  dialog: false,
  finder: 'away',
  leftover: false,
  folder: FOLDER_AT_REST,
  entries: startEntries(),
  inside: null,
  expanded: [],
  selected: [],
  fileMenu: false,
  ask: null,
  trash: [],
  notices: []
};

const folder = (next: Partial<Folder>): Folder => ({ ...FOLDER_AT_REST, ...next });
const phase = (name: Phase, next?: Partial<Folder>) => folder({ phase: name, ...next });
const OFF = phase('off', { listed: 0, otherGb: 0, otherKeptGb: 0 });
/** A folder opened for the first time: everything is seen, nothing has come down yet. */
const fresh = startEntries().map((entry): Entry =>
  entry.kind === 'catalog' ? entry : { ...entry, place: 'cloud' }
);

const MOONS = ['moon-1', 'moon-2', 'moon-3'];
/** Three videos on their way up, each a little further than the next. */
const sending = startEntries().map((entry): Entry => {
  const at = MOONS.indexOf(entry.id);
  return at < 0 ? entry : { ...entry, place: 'unsent', fraction: [0.55, 0.2, 0][at] };
});
const loading = startEntries().map((entry): Entry => {
  const at = MOONS.indexOf(entry.id);
  return at < 0 ? entry : { ...entry, place: 'loading', keep: true, fraction: [0.65, 0.25, 0][at] };
});
const broken = [...startEntries(), ...brokenEntries()];
const kept = setKept(startEntries(), ['moon-1', 'reviews', 'sale'], true).map((entry): Entry =>
  entry.place === 'loading' ? { ...entry, place: 'kept', keep: undefined } : entry
);
const newVersion = (entries: readonly Entry[]): Entry[] => [
  ...entries,
  {
    id: 'sale-new',
    name: 'Зимовий розпродаж (нова версія).mp4',
    kind: 'video',
    parent: null,
    size: 191,
    changed: 'Сьогодні, 19:32',
    place: 'local'
  }
];

const trashNotice = (count: number): Notice => ({
  id: `trash-${count}`,
  text: `${countFiles(count)} у кошику`,
  action: { label: 'Повернути', does: 'restore' }
});
const HELD: Notice = {
  id: 'held',
  text: 'Відео тримає каталог „Зимовий розпродаж“',
  action: { label: 'Відкрити', does: 'open-catalog', what: 'Зимовий розпродаж' }
};
const VERSION: Notice = {
  id: 'version',
  text: 'Нова версія лежить поруч',
  detail: 'У старої каталог „Зимовий розпродаж“',
  action: { label: 'Показати', does: 'show-version', what: 'sale-new' }
};

type Preset = Partial<World> & { asks?: [ids: string[], how?: 'take-out'] };
const inFinder = (next: Preset = {}): Preset => ({ finder: 'alone', ...next });

export const GROUPS = [
  {
    title: 'Меню',
    states: [
      { id: 'menu', label: 'Пункт меню', world: { menu: true, folder: OFF } },
      { id: 'viewer', label: 'Глядач', world: { menu: true, folder: OFF, role: 'viewer' } }
    ]
  },
  {
    title: 'Вікно',
    states: [
      { id: 'off', label: 'Не ввімкнено', world: { dialog: true, folder: OFF } },
      {
        id: 'connecting',
        label: 'Під’єднання',
        world: { dialog: true, entries: fresh, folder: { ...OFF, phase: 'connecting', step: 0.4 } }
      },
      {
        id: 'enable',
        label: 'Один клік у Finder',
        world: {
          dialog: true,
          finder: 'beside',
          entries: fresh,
          folder: { ...OFF, phase: 'enable' }
        }
      },
      {
        id: 'listing',
        label: 'Список файлів',
        world: {
          dialog: true,
          finder: 'beside',
          entries: fresh,
          folder: { ...OFF, phase: 'listing', listed: 1_240 }
        }
      },
      { id: 'saved', label: 'Усе збережено', world: { dialog: true } },
      { id: 'sending', label: 'Надсилається', world: { dialog: true, entries: sending } },
      { id: 'problems', label: 'Проблеми', world: { dialog: true, entries: broken } }
    ]
  },
  {
    title: 'Місце на комп’ютері',
    states: [
      {
        id: 'limit',
        label: 'Межа 50 ГБ',
        world: { dialog: true, folder: folder({ limit: '50', otherGb: 31.4 }) }
      },
      {
        id: 'whole',
        label: 'Весь простір',
        world: { dialog: true, folder: folder({ whole: 36 }) }
      },
      {
        id: 'refused',
        label: 'Бракує місця',
        world: {
          dialog: true,
          folder: folder({ otherGb: 0, otherKeptGb: 0, spaceGb: 120, roomGb: 40.3, refused: true })
        }
      },
      {
        id: 'power',
        label: 'Чекає живлення',
        world: { dialog: true, folder: folder({ whole: 36, power: true }) }
      }
    ]
  },
  {
    title: 'Вимкнення',
    states: [
      {
        id: 'leave',
        label: 'Є ненадіслане',
        world: { dialog: true, entries: sending, folder: phase('leave') }
      },
      {
        id: 'waiting',
        label: 'Дочекатись',
        world: { dialog: true, entries: sending, folder: phase('waiting') }
      },
      { id: 'leaving', label: 'Вимикається', world: { dialog: true, folder: phase('leaving') } },
      { id: 'revoked', label: 'Папку забрали', world: { allowed: false, folder: OFF } },
      {
        id: 'revoked-unsent',
        label: 'Забрали, є ненадіслане',
        world: { allowed: false, folder: OFF, leftover: true, entries: sending }
      }
    ]
  },
  {
    title: 'Finder',
    states: [
      { id: 'finder', label: 'Файли', world: inFinder() },
      { id: 'finder-selected', label: 'Вибрано три', world: inFinder({ selected: MOONS }) },
      {
        id: 'finder-menu',
        label: 'Меню правої кнопки',
        world: inFinder({ selected: MOONS, fileMenu: true })
      },
      {
        id: 'finder-menu-kept',
        label: 'Меню збережених',
        world: inFinder({ entries: kept, selected: ['moon-1', 'cover'], fileMenu: true })
      },
      {
        id: 'finder-loading',
        label: 'Завантажується',
        world: inFinder({ entries: loading, selected: MOONS })
      },
      { id: 'finder-kept', label: 'Зберігається', world: inFinder({ entries: kept }) },
      {
        id: 'finder-problems',
        label: 'Не надіслано',
        world: inFinder({ entries: [...sending, ...brokenEntries()] })
      },
      {
        id: 'leftover',
        label: 'Відкладені файли',
        world: inFinder({ leftover: true, folder: OFF, entries: sending })
      }
    ]
  },
  {
    title: 'Каталоги',
    states: [
      {
        id: 'delete-video',
        label: 'Видалити відео каталогу',
        world: inFinder({ selected: ['sale'], asks: [['sale']] })
      },
      {
        id: 'delete-catalog',
        label: 'Видалити каталог',
        world: inFinder({ selected: ['sale-catalog'], asks: [['sale-catalog']] })
      },
      {
        id: 'delete-folder',
        label: 'Видалити теку',
        world: inFinder({
          selected: [LAUNCHES],
          expanded: [LAUNCHES],
          asks: [[LAUNCHES]]
        })
      },
      {
        id: 'delete-launch',
        label: 'Файл із запуску',
        world: inFinder({ selected: ['thermos'], asks: [['thermos']] })
      },
      {
        id: 'take-out',
        label: 'Витягти з папки',
        world: inFinder({ selected: ['reviews'], asks: [['reviews'], 'take-out'] })
      },
      {
        id: 'editor-delete',
        label: 'Без права видаляти',
        world: inFinder({ role: 'editor', selected: ['reviews'], asks: [['reviews']] })
      },
      { id: 'held', label: 'Відео тримає каталог', world: inFinder({ notices: [HELD] }) },
      {
        id: 'version',
        label: 'Нова версія',
        world: inFinder({ entries: newVersion(startEntries()), notices: [VERSION] })
      },
      {
        id: 'catalog',
        label: 'Каталог у Soty',
        world: { view: 'catalog', catalog: 'Зимовий розпродаж' }
      }
    ]
  }
] as const satisfies ReadonlyArray<{
  title: string;
  states: ReadonlyArray<{ id: string; label: string; world: Preset }>;
}>;

export type StateId = (typeof GROUPS)[number]['states'][number]['id'];
const ALL = GROUPS.flatMap(
  group => group.states as ReadonlyArray<{ id: StateId; label: string; world: Preset }>
);

export const isState = (id: string | null): id is StateId => ALL.some(state => state.id === id);

export const mayDelete = (role: Role) => role === 'owner';

/** Builds the state the address names; the role in the address wins over the state's own. */
export function open(id: StateId, role: Role | null): World {
  const preset: Preset = ALL.find(state => state.id === id)?.world ?? {};
  const { asks, ...rest } = preset;
  const world: World = { ...REST, ...rest };
  if (role) world.role = role;
  // A viewer has no folder at all, whichever state was asked for.
  if (world.role === 'viewer')
    return { ...world, dialog: false, finder: 'away', ask: null, notices: [] };
  if (asks) {
    const [ids, how] = asks;
    const question = how === 'take-out' ? askBeforeTakeOut : askBeforeTrash;
    world.ask = question(world.entries, ids, mayDelete(world.role));
  }
  return world;
}

/* ── Acts ────────────────────────────────────────────────────────────────────────────── */

export const withFolder = (world: World, next: Partial<Folder>): World => ({
  ...world,
  folder: { ...world.folder, ...next }
});

export const turnOn = (world: World): World => ({
  ...world,
  entries: fresh,
  trash: [],
  folder: { ...OFF, phase: 'connecting' }
});

/** The one click macOS itself asks for. */
export const enable = (world: World): World =>
  world.folder.phase === 'enable' ? withFolder(world, { phase: 'listing', listed: 0 }) : world;

export const turnOff = (world: World): World =>
  withFolder(world, {
    phase: unsentOf(world.entries).length ? 'leave' : 'leaving',
    step: 0,
    refused: false
  });

export function setLimit(world: World, limit: Limit): World {
  const { otherGb, otherKeptGb } = world.folder;
  // The files opened longest ago make room at once; what is kept stays whatever the limit is.
  const room = limit === 'auto' ? otherGb : Math.max(otherKeptGb, Number(limit) * 0.9);
  return withFolder(world, { limit, otherGb: Math.min(otherGb, room) });
}

export function keepWhole(world: World, on: boolean): World {
  const state = world.folder;
  const { used, free } = usage(world);
  if (!on) {
    const entries = world.entries.map((entry): Entry =>
      entry.whole ? { ...entry, place: 'local', whole: undefined } : entry
    );
    // What has come down stays until its room is needed; only the promise is gone.
    const off = withFolder({ ...world, entries }, { whole: null, refused: false, power: false });
    const drawn = usage(withFolder(off, { otherGb: 0 })).used;
    return withFolder(off, { otherGb: Math.max(state.otherGb, used - drawn) });
  }
  // Said before the first byte, never halfway through.
  if (free < state.spaceGb - used) return withFolder(world, { refused: true });
  return withFolder(world, { whole: used, refused: false });
}

/** While the whole space comes down, the drawn files arrive in step with it. */
function arrive(entries: readonly Entry[], share: number): readonly Entry[] {
  const waiting = entries.filter(entry => entry.kind !== 'folder' && entry.kind !== 'catalog');
  const here = new Set(waiting.slice(0, Math.floor(share * waiting.length)).map(entry => entry.id));
  return entries.map((entry): Entry =>
    here.has(entry.id) && (entry.place === 'cloud' || entry.place === 'local')
      ? { ...entry, place: 'kept', whole: true }
      : entry
  );
}

/** Deletes what may go and offers one step back. */
export function trash(world: World, ids: readonly string[]): World {
  const gone = leavingWith(world.entries, ids);
  if (!gone.length) return { ...world, ask: null };
  const count = gone.filter(entry => entry.kind !== 'folder').length;
  // The step back is offered where the deletion was large; a single file has ⌘Z.
  const told = withInside(world.entries, ids).length > 1;
  return {
    ...world,
    ask: null,
    entries: without(world.entries, gone),
    selected: [],
    trash: [...world.trash, gone],
    notices: told ? [...world.notices, trashNotice(count)] : world.notices
  };
}

export function restore(world: World): World {
  const last = world.trash.at(-1);
  if (!last) return world;
  return {
    ...world,
    entries: [...world.entries, ...last],
    trash: world.trash.slice(0, -1),
    notices: world.notices.filter(notice => notice.action?.does !== 'restore')
  };
}

export function rename(world: World, id: string, name: string): World {
  return {
    ...world,
    entries: world.entries.map((entry): Entry =>
      entry.id === id ? { ...entry, name, problem: undefined, place: 'unsent', fraction: 0 } : entry
    )
  };
}

/** Room taken here, how much of it is kept for good, and what the disk has left. */
export function usage({ folder: state, entries }: World) {
  if (state.whole !== null)
    return { used: state.whole, kept: state.whole, free: state.roomGb - state.whole };
  let used = state.otherGb;
  let keptGb = state.otherKeptGb;
  for (const entry of entries) {
    if (entry.place !== 'local' && entry.place !== 'kept') continue;
    used += entry.size / 1024;
    if (entry.place === 'kept') keptGb += entry.size / 1024;
  }
  return { used, kept: keptGb, free: state.roomGb - used };
}

/** One moment of the work that goes on by itself. */
export function tick(world: World, wide: boolean): World {
  const state = world.folder;
  switch (state.phase) {
    case 'connecting': {
      const step = Math.min(1, state.step + 0.18);
      if (step < 1) return withFolder(world, { step });
      // Finder comes forward by itself, where there is room for it beside the window.
      const next = withFolder(world, { step: 0, phase: 'enable' });
      return wide ? { ...next, finder: 'beside' } : next;
    }
    case 'listing': {
      const listed = Math.min(TOTAL_FILES, state.listed + 290);
      return withFolder(
        world,
        listed < TOTAL_FILES ? { listed } : { listed, phase: 'on', otherGb: 0, otherKeptGb: 0 }
      );
    }
    case 'leaving': {
      const step = state.step + 0.2;
      if (step < 1) return withFolder(world, { step });
      return { ...world, finder: 'away', folder: { ...OFF } };
    }
    case 'on':
    case 'leave':
    case 'waiting': {
      const whole =
        state.whole === null || state.power
          ? state.whole
          : Math.min(state.spaceGb, state.whole + 0.8);
      const moved = moveFiles(world.entries);
      const entries =
        whole !== null && whole !== state.whole ? arrive(moved, whole / state.spaceGb) : moved;
      if (state.phase === 'waiting' && !entries.some(entry => entry.place === 'unsent')) {
        // A file that cannot go up at all is not waited for: it is asked about again.
        const next: Phase = unsentOf(entries).length ? 'leave' : 'leaving';
        return { ...withFolder(world, { phase: next, step: 0 }), entries };
      }
      if (entries === world.entries && whole === state.whole) return world;
      return { ...withFolder(world, { whole }), entries };
    }
    default:
      return world;
  }
}
