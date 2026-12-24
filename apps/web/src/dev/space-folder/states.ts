/** Every state the address of the «Відкрити як папку» mock can open (dev only). */
import {
  askBeforeTakeOut,
  askBeforeTrash,
  brokenEntries,
  LAUNCHES,
  newVersion,
  secondCopy,
  setKept,
  startEntries,
  type Entry
} from './finder-model';
import {
  asideFiles,
  asideNotice,
  FOLDER_AT_REST,
  fresh,
  heldNotice,
  mayDelete,
  OFF,
  putAside,
  stoppedNotice,
  swapVideo,
  trash,
  unsentNotice,
  vanish,
  versionNotice,
  type Folder,
  type Phase,
  type Role,
  type World
} from './model';

const REST: World = {
  role: 'owner',
  allowed: true,
  view: 'files',
  opened: null,
  menu: false,
  account: false,
  dialog: false,
  signing: null,
  swap: null,
  finder: 'away',
  session: true,
  permission: 'allowed',
  folder: FOLDER_AT_REST,
  entries: startEntries(),
  aside: [],
  leftover: false,
  inside: null,
  expanded: [],
  selected: [],
  fileMenu: false,
  ask: null,
  trash: [],
  notices: []
};

const folder = (next: Partial<Folder>): Folder => ({ ...FOLDER_AT_REST, ...next });
const phase = (name: Phase) => folder({ phase: name });

const MOONS = ['moon-1', 'moon-2', 'moon-3'];
const moonsAre = (next: Partial<Entry>, fractions: readonly number[]) =>
  startEntries().map((entry): Entry => {
    const at = MOONS.indexOf(entry.id);
    return at < 0 ? entry : { ...entry, ...next, fraction: fractions[at] };
  });
/** Three videos on their way up, each a little further than the next. */
const sending = moonsAre({ place: 'unsent' }, [0.55, 0.2, 0]);
const standing = moonsAre({ place: 'unsent' }, [0, 0, 0]);
const loading = moonsAre({ place: 'loading', keep: true }, [0.65, 0.25, 0]);
const broken = [...startEntries(), ...brokenEntries()];
const kept = setKept(startEntries(), ['moon-1', 'reviews', 'sale'], true).map((entry): Entry =>
  entry.place === 'loading' ? { ...entry, place: 'kept', keep: undefined } : entry
);
const VERSION = newVersion();
const VERSION_NOTICE = versionNotice(VERSION, 'Зимовий розпродаж');
const withVersion = [...startEntries(), VERSION];
const HELD = heldNotice('Зимовий розпродаж');
const LEFT = putAside({ ...REST, entries: sending });
const SWAPPED = swapVideo({ ...REST, entries: withVersion, swap: VERSION.id }).entries;
/** Forty videos no catalogue stands on, three of them taken by launches. */
const FORTY = startEntries()
  .filter(entry => entry.parent === LAUNCHES && entry.kind === 'video' && !entry.heldBy)
  .slice(0, 40)
  .map(entry => entry.id);

/** The same folder with little in it: too few files for the question about many. */
const small = startEntries().filter(
  entry =>
    entry.parent !== LAUNCHES ||
    entry.kind === 'catalog' ||
    entry.heldBy ||
    FORTY.indexOf(entry.id) % 5 === 0
);

type Preset = Partial<World> & {
  /** The question macOS asks about these files. */
  asks?: [ids: string[], how?: 'take-out'];
  /** Files already deleted when the state opens. */
  deletes?: string[];
};
/** The sign-in page beside Finder, which asks for the same. */
const DOOR: Preset = { view: 'signed-out', session: false, finder: 'beside' };
const inFinder = (next: Preset = {}): Preset => ({ finder: 'alone', ...next });
const turningOn = (next: Partial<Folder>, rest: Preset = {}): Preset => ({
  dialog: true,
  entries: fresh,
  permission: 'unasked',
  folder: { ...OFF, ...next },
  ...rest
});

export const GROUPS = [
  {
    title: 'Меню',
    states: [
      { id: 'menu', label: 'Пункт меню', world: turningOn({}, { menu: true, dialog: false }) },
      { id: 'menu-on', label: 'Папку ввімкнено', world: { menu: true } },
      { id: 'menu-problems', label: 'Є ненадіслане', world: { menu: true, entries: broken } },
      { id: 'viewer', label: 'Глядач', world: { menu: true, folder: OFF, role: 'viewer' } }
    ]
  },
  {
    title: 'Увімкнення',
    states: [
      {
        id: 'connecting',
        label: 'Під’єднання',
        world: turningOn({ phase: 'connecting', step: 0.4 })
      },
      {
        id: 'enable',
        label: 'Один клік у Finder',
        world: turningOn({ phase: 'enable' }, { finder: 'beside' })
      },
      {
        id: 'notify',
        label: 'Дозвіл на сповіщення',
        world: turningOn(
          { phase: 'listing', listed: 580 },
          { finder: 'beside', permission: 'asking' }
        )
      },
      {
        id: 'listing',
        label: 'Список файлів',
        world: turningOn(
          { phase: 'listing', listed: 1_740 },
          { finder: 'beside', permission: 'allowed' }
        )
      }
    ]
  },
  {
    title: 'Вікно',
    states: [
      { id: 'sent', label: 'Усе надіслано', world: { dialog: true } },
      { id: 'sending', label: 'Надсилається', world: { dialog: true, entries: sending } },
      {
        id: 'offline',
        label: 'Немає мережі',
        world: { dialog: true, entries: standing, folder: folder({ stopped: 'offline' }) }
      },
      {
        id: 'plan',
        label: 'Тариф скінчився',
        world: { dialog: true, entries: standing, folder: folder({ stopped: 'plan' }) }
      },
      { id: 'problems', label: 'Не надіслано', world: { dialog: true, entries: broken } },
      {
        id: 'events',
        label: 'Події',
        world: {
          dialog: true,
          entries: withVersion,
          notices: [
            { ...heldNotice('Ваги кухонні 03'), quiet: true },
            { ...VERSION_NOTICE, quiet: true }
          ]
        }
      }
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
    title: 'Вимкнення й вихід',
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
      {
        id: 'leave-offline',
        label: 'Вимкнути без мережі',
        world: {
          dialog: true,
          entries: standing,
          folder: folder({ phase: 'leave', stopped: 'offline' })
        }
      },
      { id: 'leaving', label: 'Вимикається', world: { dialog: true, folder: phase('leaving') } },
      { id: 'off', label: 'Вимкнено', world: { dialog: true, folder: OFF } },
      { id: 'sign-out', label: 'Вийти із Soty', world: { signing: 'ask', entries: sending } },
      {
        id: 'sign-out-offline',
        label: 'Вийти без мережі',
        world: { signing: 'ask', entries: standing, folder: folder({ stopped: 'offline' }) }
      },
      {
        id: 'sign-out-plan',
        label: 'Вийти, тариф скінчився',
        world: { signing: 'ask', entries: standing, folder: folder({ stopped: 'plan' }) }
      },
      { id: 'revoked', label: 'Папку забрали', world: { allowed: false, folder: OFF } },
      {
        id: 'revoked-unsent',
        label: 'Забрали, є ненадіслане',
        world: {
          ...LEFT,
          finder: 'away',
          leftover: false,
          inside: null,
          allowed: false,
          notices: [asideNotice(asideFiles(LEFT).length)]
        }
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
        label: 'Меню файла',
        world: inFinder({ selected: ['reviews'], fileMenu: true })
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
        id: 'copy',
        label: 'Двоє правили',
        world: inFinder({ entries: [...startEntries(), secondCopy()], selected: ['script-copy'] })
      },
      {
        id: 'session',
        label: 'Сесія зникла',
        world: DOOR
      },
      {
        id: 'session-unsent',
        label: 'Сесія зникла, є ненадіслане',
        world: { ...DOOR, entries: standing }
      },
      { id: 'leftover', label: 'Відкладені файли', world: LEFT }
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
          entries: small,
          selected: [LAUNCHES],
          expanded: [LAUNCHES],
          asks: [[LAUNCHES]]
        })
      },
      {
        id: 'delete-bulk',
        label: 'Зникло понад 50 файлів',
        world: vanish({ ...REST, finder: 'alone', expanded: [LAUNCHES] }, [LAUNCHES])
      },
      {
        id: 'delete-many',
        label: 'Видалити кілька',
        world: inFinder({
          selected: ['reviews', 'sale', 'sale-catalog', ...MOONS],
          asks: [['reviews', 'sale', 'sale-catalog', ...MOONS]]
        })
      },
      {
        id: 'take-out',
        label: 'Витягти з папки',
        world: inFinder({ selected: ['reviews'], asks: [['reviews'], 'take-out'] })
      },
      {
        id: 'take-out-many',
        label: 'Витягти кілька',
        world: inFinder({ selected: MOONS, asks: [MOONS, 'take-out'] })
      },
      {
        id: 'editor-delete',
        label: 'Без права видаляти',
        world: inFinder({ role: 'editor', selected: ['reviews'], asks: [['reviews']] })
      },
      {
        id: 'swap',
        label: 'Підмінити відео',
        world: {
          entries: withVersion,
          swap: VERSION.id,
          notices: [{ ...VERSION_NOTICE, quiet: true }]
        }
      },
      {
        id: 'swapped',
        label: 'Відео підмінено',
        world: inFinder({ entries: SWAPPED, selected: [VERSION.id] })
      },
      {
        id: 'catalog',
        label: 'Каталог у Soty',
        world: {
          view: 'catalog',
          opened: { name: 'Зимовий розпродаж.sotycatalog', kind: 'catalog' }
        }
      }
    ]
  },
  {
    title: 'Сповіщення',
    states: [
      {
        id: 'unsent-notice',
        label: 'Не надіслано',
        world: { entries: broken, notices: [unsentNotice(brokenEntries().length)] }
      },
      {
        id: 'plan-notice',
        label: 'Тариф скінчився',
        world: {
          entries: standing,
          folder: folder({ stopped: 'plan' }),
          notices: [stoppedNotice('plan', MOONS.length)]
        }
      },
      {
        id: 'offline-notice',
        label: 'Понад годину без мережі',
        world: {
          entries: standing,
          folder: folder({ stopped: 'offline', waited: true }),
          notices: [stoppedNotice('offline', MOONS.length)]
        }
      },
      {
        id: 'delete-mixed',
        label: '40 файлів, 3 із запусків',
        world: inFinder({ expanded: [LAUNCHES], deletes: FORTY })
      },
      { id: 'delete-launch', label: 'Файл із запуску', world: inFinder({ deletes: ['thermos'] }) },
      { id: 'held', label: 'Відео потрібне', world: inFinder({ notices: [HELD] }) },
      {
        id: 'version',
        label: 'Нова версія',
        world: inFinder({ entries: withVersion, notices: [VERSION_NOTICE] })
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

/** Builds the state the address names; the role in the address wins over the state's own. */
export function open(id: StateId, role: Role | null): World {
  const preset: Preset = ALL.find(state => state.id === id)?.world ?? {};
  const { asks, deletes, ...rest } = preset;
  let world: World = { ...REST, ...rest };
  if (role) world.role = role;
  // A viewer has no folder at all, whichever state was asked for.
  if (world.role === 'viewer')
    return {
      ...world,
      dialog: false,
      signing: null,
      swap: null,
      finder: 'away',
      ask: null,
      notices: []
    };
  if (deletes) world = trash(world, deletes);
  if (asks) {
    const [ids, how] = asks;
    const question = how === 'take-out' ? askBeforeTakeOut : askBeforeTrash;
    world.ask = question(world.entries, ids, mayDelete(world.role));
  }
  return world;
}
