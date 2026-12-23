/**
 * Navigation prototypes (dev only): the one contract the three shells and the
 * stub screens share. Mock data only — nothing here reads the product's state,
 * and nothing in the product imports from `dev/nav`.
 *
 * Address: `/design/nav` is the chooser; `/design/nav-<variant>/<place>[/<sub>]`
 * is a screen of one variant. `?space=<id>` picks the mock space, `?more=1`
 * adds the five tools of next year, `?state=<id>` shows the shell in trouble.
 *
 * Opened as a file (the stand-alone build of variant C), the same address lives
 * after `#`: a page on `file:` cannot change its path.
 */
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { MouseEvent } from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  BookOpen,
  ChartColumn,
  Clapperboard,
  FolderOpen,
  Globe,
  HardDrive,
  History,
  IdCard,
  LayoutGrid,
  Library,
  ListChecks,
  Package,
  PanelsTopLeft,
  Rocket,
  ShieldCheck,
  Tag,
  Trash2,
  Users,
  Wrench
} from 'lucide-react';

export type VariantId = 'a' | 'b' | 'c';

export const VARIANTS: ReadonlyArray<{ id: VariantId; name: string }> = [
  { id: 'a', name: 'Бокова панель' },
  { id: 'b', name: 'Одна смуга' },
  { id: 'c', name: 'Рейка і огляд простору' }
];

/* ── Places ─────────────────────────────────────────────────────────────── */

/** A place of work inside the space: it has its own objects and an address. */
export type ToolId =
  | 'explorer'
  | 'studio'
  | 'launches'
  | 'catalogs'
  | 'accounts'
  | 'tasks'
  | 'ad-library'
  | 'landings'
  | 'offers'
  | 'domains'
  | 'stats';

/** Everything a shell can show in its content area. */
export type PlaceId =
  | ToolId
  | 'members'
  | 'storage'
  | 'trash'
  | 'history'
  | 'hub'
  | 'settings'
  | 'notifications'
  | 'tools'
  | 'almanac'
  | 'spaces'
  | 'admin';

/** Tools cluster by the object they hold; a shell may draw the clusters or ignore them. */
export type ToolGroup = 'creatives' | 'ads' | 'team' | 'insight';

export const TOOL_GROUPS: ReadonlyArray<{ id: ToolGroup; label: string }> = [
  { id: 'creatives', label: 'Креативи' },
  { id: 'ads', label: 'Реклама' },
  { id: 'team', label: 'Команда' },
  { id: 'insight', label: 'Аналітика' }
];

export interface Tool {
  id: ToolId;
  label: string;
  icon: LucideIcon;
  group: ToolGroup;
  /** Rank by how often people go there on production (1 = most). */
  rank: number;
  /** Next year's tool: present only with `?more=1`. */
  future?: boolean;
  /** `G` then this letter goes there. */
  key?: string;
}

/** In the order of the clusters; `rank` gives the order by use. */
export const TOOLS: ReadonlyArray<Tool> = [
  { id: 'explorer', label: 'Провідник', icon: FolderOpen, group: 'creatives', rank: 1, key: 'E' },
  { id: 'studio', label: 'Студія', icon: Clapperboard, group: 'creatives', rank: 4, key: 'S' },
  {
    id: 'ad-library',
    label: 'Бібліотека реклами',
    icon: Library,
    group: 'creatives',
    rank: 9,
    future: true
  },
  {
    id: 'landings',
    label: 'Лендинги',
    icon: PanelsTopLeft,
    group: 'creatives',
    rank: 8,
    future: true
  },
  { id: 'launches', label: 'Запуски', icon: Rocket, group: 'ads', rank: 2, key: 'L' },
  { id: 'catalogs', label: 'Каталоги', icon: Package, group: 'ads', rank: 5, key: 'C' },
  { id: 'accounts', label: 'Акаунти', icon: IdCard, group: 'ads', rank: 6, key: 'A' },
  { id: 'offers', label: 'Офери', icon: Tag, group: 'ads', rank: 10, future: true },
  { id: 'domains', label: 'Домени', icon: Globe, group: 'ads', rank: 11, future: true },
  { id: 'tasks', label: 'Завдання', icon: ListChecks, group: 'team', rank: 3, key: 'T' },
  { id: 'stats', label: 'Статистика', icon: ChartColumn, group: 'insight', rank: 7, future: true }
];

/** Places that belong to the space but are not places of work. */
export const SPACE_UTILITIES: ReadonlyArray<{ id: PlaceId; label: string; icon: LucideIcon }> = [
  { id: 'members', label: 'Учасники', icon: Users },
  { id: 'storage', label: 'Сховище', icon: HardDrive },
  { id: 'trash', label: 'Кошик', icon: Trash2 },
  { id: 'history', label: 'Історія', icon: History }
];

/** Places outside any space. */
export const GLOBAL_PLACES: ReadonlyArray<{ id: PlaceId; label: string; icon: LucideIcon }> = [
  { id: 'tools', label: 'Інструменти', icon: Wrench },
  { id: 'almanac', label: 'Атлас', icon: BookOpen },
  { id: 'spaces', label: 'Усі простори', icon: LayoutGrid },
  { id: 'admin', label: 'Адмін-панель', icon: ShieldCheck }
];

export function visibleTools(more: boolean): Tool[] {
  return TOOLS.filter(tool => more || !tool.future);
}

export function toolsByRank(more: boolean): Tool[] {
  return visibleTools(more).sort((left, right) => left.rank - right.rank);
}

export function placeLabel(place: PlaceId): string {
  const known =
    TOOLS.find(tool => tool.id === place) ??
    SPACE_UTILITIES.find(item => item.id === place) ??
    GLOBAL_PLACES.find(item => item.id === place);
  if (known) return known.label;
  if (place === 'settings') return 'Налаштування';
  if (place === 'notifications') return 'Сповіщення';
  return 'Огляд';
}

/* ── Settings: one tree, three owners ───────────────────────────────────── */

export type SettingsOwner = 'space' | 'me' | 'computer';

export type SettingsPageId =
  | 'space-general'
  | 'space-members'
  | 'space-tags'
  | 'space-restitch'
  | 'space-catalogs'
  | 'space-connections'
  | 'space-storage'
  | 'space-history'
  | 'me-profile'
  | 'me-appearance'
  | 'me-habits'
  | 'me-notifications'
  | 'me-session'
  | 'computer-app'
  | 'computer-power';

export interface SettingsPage {
  id: SettingsPageId;
  owner: SettingsOwner;
  label: string;
}

export const SETTINGS_PAGES: ReadonlyArray<SettingsPage> = [
  { id: 'space-general', owner: 'space', label: 'Основне' },
  { id: 'space-members', owner: 'space', label: 'Учасники' },
  { id: 'space-tags', owner: 'space', label: 'Теги' },
  { id: 'space-restitch', owner: 'space', label: 'Перезашивка' },
  { id: 'space-catalogs', owner: 'space', label: 'Каталоги' },
  { id: 'space-connections', owner: 'space', label: 'Підключення' },
  { id: 'space-storage', owner: 'space', label: 'Сховище і тариф' },
  { id: 'space-history', owner: 'space', label: 'Історія' },
  { id: 'me-profile', owner: 'me', label: 'Профіль' },
  { id: 'me-appearance', owner: 'me', label: 'Вигляд і мова' },
  { id: 'me-habits', owner: 'me', label: 'Мої звички' },
  { id: 'me-notifications', owner: 'me', label: 'Сповіщення' },
  { id: 'me-session', owner: 'me', label: 'Сесія' },
  { id: 'computer-app', owner: 'computer', label: 'Програма Soty' },
  { id: 'computer-power', owner: 'computer', label: 'Потужність' }
];

/** The two doors, named so that neither can be read as the other. */
export const SPACE_SETTINGS_LABEL = 'Налаштування простору';
export const MY_SETTINGS_LABEL = 'Мої налаштування';
export const COMPUTER_LABEL = 'Цей комп’ютер';

export function settingsPages(owner: SettingsOwner): SettingsPage[] {
  return SETTINGS_PAGES.filter(page => page.owner === owner);
}

export function isSettingsPage(value: string | null): value is SettingsPageId {
  return SETTINGS_PAGES.some(page => page.id === value);
}

/* ── Mock data ──────────────────────────────────────────────────────────── */

export type Tone = 'secondary' | 'primary' | 'success' | 'info' | 'warning';

export interface MockSpace {
  id: string;
  name: string;
  /** One or two letters on the square tile. */
  mark: string;
  tone: Tone;
  role: 'Власник' | 'Адміністратор' | 'Учасник';
  members: number;
  usedGb: number;
  limitGb: number;
  /** A space that is not open can still need attention. */
  attention?: boolean;
  /** What needs it, in the space's own overview. */
  trouble?: ReadonlyArray<{
    id: string;
    text: string;
    action: string;
    place: PlaceId;
    sub?: string;
  }>;
  /** A space nobody has put anything in yet. */
  fresh?: boolean;
}

export const SPACES: ReadonlyArray<MockSpace> = [
  {
    id: 'kreo',
    name: 'Креативи TR',
    mark: 'КТ',
    tone: 'secondary',
    role: 'Власник',
    members: 7,
    usedGb: 14.2,
    limitGb: 25
  },
  {
    id: 'nutra',
    name: 'Нутра LATAM',
    mark: 'НЛ',
    tone: 'success',
    role: 'Адміністратор',
    members: 4,
    usedGb: 21.8,
    limitGb: 25,
    attention: true,
    trouble: [
      {
        id: 'catalog',
        text: 'Каталог «LATAM 12» не оновився о 09:00',
        action: 'Відкрити каталог',
        place: 'catalogs'
      },
      {
        id: 'storage',
        text: 'Сховище заповнене на 87%',
        action: 'Звільнити місце',
        place: 'settings',
        sub: 'space-storage'
      }
    ]
  },
  {
    id: 'solo',
    name: 'Мій простір',
    mark: 'М',
    tone: 'info',
    role: 'Власник',
    members: 1,
    usedGb: 0,
    limitGb: 25,
    fresh: true
  },
  {
    id: 'guest',
    name: 'Арбітраж PL',
    mark: 'АП',
    tone: 'warning',
    role: 'Учасник',
    members: 12,
    usedGb: 9.4,
    limitGb: 100
  }
];

/** The clickable mock of variant C makes and renames spaces: it says here which there are. */
let spaceSource: () => ReadonlyArray<MockSpace> = () => SPACES;

export function setSpaceSource(read: () => ReadonlyArray<MockSpace>): void {
  spaceSource = read;
}

/** Who may change the space's settings; the rest read them. */
export function canManage(space: MockSpace): boolean {
  return space.role !== 'Учасник';
}

export const INVITATIONS: ReadonlyArray<{ id: string; space: string; from: string }> = [
  { id: 'inv-1', space: 'Гемблінг UA', from: 'Марта Коваль' }
];

export interface MockPerson {
  id: string;
  name: string;
  email: string;
  initials: string;
  role: 'Власник' | 'Адміністратор' | 'Учасник';
  online?: boolean;
}

export const ME: MockPerson = {
  id: 'me',
  name: 'Олег Дорош',
  email: 'oleh@example.com',
  initials: 'ОД',
  role: 'Власник',
  online: true
};

export const PEOPLE: ReadonlyArray<MockPerson> = [
  ME,
  {
    id: 'p2',
    name: 'Марта Коваль',
    email: 'marta@example.com',
    initials: 'МК',
    role: 'Адміністратор',
    online: true
  },
  {
    id: 'p3',
    name: 'Андрій Лис',
    email: 'andrii@example.com',
    initials: 'АЛ',
    role: 'Учасник',
    online: true
  },
  { id: 'p4', name: 'Ірина Савчук', email: 'iryna@example.com', initials: 'ІС', role: 'Учасник' },
  { id: 'p5', name: 'Тарас Гук', email: 'taras@example.com', initials: 'ТГ', role: 'Учасник' },
  { id: 'p6', name: 'Юлія Бойко', email: 'yuliia@example.com', initials: 'ЮБ', role: 'Учасник' },
  { id: 'p7', name: 'Назар Кравець', email: 'nazar@example.com', initials: 'НК', role: 'Учасник' }
];

/** What a tool shows beside its name: my open tasks, a montage rendering. */
export const TOOL_STATE: Partial<Record<ToolId, { count?: number; progress?: number }>> = {
  tasks: { count: 3 },
  studio: { progress: 0.62 }
};

export interface MockNotification {
  id: string;
  title: string;
  detail: string;
  when: string;
  place: PlaceId;
  unread?: boolean;
}

export const NOTIFICATIONS: ReadonlyArray<MockNotification> = [
  {
    id: 'n1',
    title: 'Марта призначила вам завдання',
    detail: 'Адаптувати 6 креативів під TR',
    when: '5 хв',
    place: 'tasks',
    unread: true
  },
  {
    id: 'n2',
    title: 'Каталог «TR 84» оновлено',
    detail: '412 товарів · без помилок',
    when: '32 хв',
    place: 'catalogs',
    unread: true
  },
  {
    id: 'n3',
    title: 'Монтаж «Хук 3 сек» готовий',
    detail: '12 відео в папці «Вставки»',
    when: '1 год',
    place: 'studio'
  },
  {
    id: 'n4',
    title: 'Запуск «Offer A · РК 12» завершено',
    detail: '24 оголошення створено',
    when: 'учора',
    place: 'launches'
  },
  {
    id: 'n5',
    title: 'Сховище заповнене на 57%',
    detail: '14,2 з 25 ГБ',
    when: 'учора',
    place: 'storage'
  }
];

export const UNREAD_COUNT = NOTIFICATIONS.filter(item => item.unread).length;

/** Work the local program is doing now; quiet when empty. */
export const BACKGROUND_WORK: ReadonlyArray<{ id: string; label: string; progress: number }> = [
  { id: 'w1', label: 'Монтаж «Хук 3 сек» · 8 з 12', progress: 0.62 },
  { id: 'w2', label: 'Стискання · 3 відео', progress: 0.3 }
];

export const COMPUTER = {
  connected: true,
  version: '1.8.5',
  latest: true,
  powerLimit: 80
};

export const CELLS = 53;

/** The shell in trouble, for the prototype's own switch (`?state=`). */
export type ProtoState = 'ok' | 'loading' | 'offline' | 'agent-off' | 'gone';

export const PROTO_STATES: ReadonlyArray<{ id: ProtoState; label: string }> = [
  { id: 'ok', label: 'Усе гаразд' },
  { id: 'loading', label: 'Завантаження' },
  { id: 'offline', label: 'Немає зв’язку' },
  { id: 'agent-off', label: 'Програму не підключено' },
  { id: 'gone', label: 'Простору більше немає' }
];

/* ── Address ────────────────────────────────────────────────────────────── */

export interface ProtoRoute {
  /** `null` on the chooser. */
  variant: VariantId | null;
  place: PlaceId;
  sub: string | null;
  spaceId: string;
  more: boolean;
  state: ProtoState;
}

const ROUTE_EVENT = 'soty:nav-prototype-route';
const PLACE_IDS: ReadonlyArray<PlaceId> = [
  ...TOOLS.map(tool => tool.id),
  'members',
  'storage',
  'trash',
  'history',
  'hub',
  'settings',
  'notifications',
  'tools',
  'almanac',
  'spaces',
  'admin'
];

/** The stand-alone build: one variant, opened as a file, its address after `#`. */
export const STANDALONE: VariantId | null =
  typeof document !== 'undefined'
    ? (VARIANTS.find(item => item.id === document.documentElement.dataset.navStandalone)?.id ??
      null)
    : null;

function readRoute(): string {
  if (STANDALONE) {
    const hash = window.location.hash.slice(1);
    return hash.startsWith('/') ? hash : `/design/nav-${STANDALONE}/hub`;
  }
  return `${window.location.pathname}${window.location.search}`;
}

/** What goes into an `href` for a route: the route itself, or the route after `#`. */
export function routeHref(path: string): string {
  return STANDALONE ? `#${path}` : path;
}

function subscribe(listener: () => void): () => void {
  window.addEventListener('popstate', listener);
  window.addEventListener('hashchange', listener);
  window.addEventListener(ROUTE_EVENT, listener);
  return () => {
    window.removeEventListener('popstate', listener);
    window.removeEventListener('hashchange', listener);
    window.removeEventListener(ROUTE_EVENT, listener);
  };
}

export function parseRoute(route: string): ProtoRoute {
  // Any base will do: only the path and the query are read, and a file has no origin to give.
  const url = new URL(route, 'http://soty.invalid');
  const [, , head, placePart, subPart] = url.pathname.split('/');
  const letter = head?.startsWith('nav-') ? head.slice(4) : null;
  const variant = VARIANTS.find(item => item.id === letter)?.id ?? null;
  const place = PLACE_IDS.find(id => id === placePart) ?? 'explorer';
  const spaceParam = url.searchParams.get('space');
  const stateParam = url.searchParams.get('state');
  return {
    variant,
    place,
    sub: subPart ? decodeURIComponent(subPart) : null,
    spaceId: spaceSource().find(space => space.id === spaceParam)?.id ?? SPACES[0]!.id,
    more: url.searchParams.get('more') === '1',
    state: PROTO_STATES.find(item => item.id === stateParam)?.id ?? 'ok'
  };
}

export function buildRoute(route: ProtoRoute): string {
  if (!route.variant) return '/design/nav';
  const query = new URLSearchParams();
  if (route.spaceId !== SPACES[0]!.id) query.set('space', route.spaceId);
  if (route.more) query.set('more', '1');
  if (route.state !== 'ok') query.set('state', route.state);
  const tail = route.sub ? `/${encodeURIComponent(route.sub)}` : '';
  const search = query.toString();
  return `/design/nav-${route.variant}/${route.place}${tail}${search ? `?${search}` : ''}`;
}

/** How the address on screen was reached; a screen's entrance and its scroll follow it. */
export type RouteMove = 'push' | 'replace' | 'back' | 'forward';

interface HistoryMark {
  /** The entry's place in this tab's trail. */
  navIndex: number;
  /** The route it was opened from. */
  navFrom: string | null;
}

let lastMove: RouteMove = 'replace';
let trailIndex = 0;

function readMark(): HistoryMark | null {
  const state: unknown = typeof window === 'undefined' ? null : window.history.state;
  return state && typeof state === 'object' && 'navIndex' in state ? (state as HistoryMark) : null;
}

if (typeof window !== 'undefined') {
  trailIndex = readMark()?.navIndex ?? 0;
  // Registered before any screen subscribes, so the move is known when the route is read.
  window.addEventListener('popstate', () => {
    const index = readMark()?.navIndex ?? 0;
    lastMove = index < trailIndex ? 'back' : 'forward';
    trailIndex = index;
  });
}

export function routeMove(): RouteMove {
  return lastMove;
}

/** The route the open entry was pushed from; `null` where the tab began. */
export function cameFrom(): ProtoRoute | null {
  const from = readMark()?.navFrom;
  return from ? parseRoute(from) : null;
}

function commit(path: string, replace: boolean) {
  const from = readRoute();
  if (from === path) return;
  const target = routeHref(path);
  lastMove = replace ? 'replace' : 'push';
  try {
    if (replace) {
      window.history.replaceState(window.history.state, '', target);
    } else {
      const mark: HistoryMark = { navIndex: trailIndex + 1, navFrom: from };
      window.history.pushState(mark, '', target);
      trailIndex += 1;
    }
  } catch {
    // A browser that will not rewrite a file's address still follows its `#`.
    window.location.hash = path;
  }
  window.dispatchEvent(new Event(ROUTE_EVENT));
}

export interface ProtoNav extends ProtoRoute {
  space: MockSpace;
  /** Address of a place in this variant, for a real `href`. */
  href: (place: PlaceId, sub?: string | null) => string;
  go: (place: PlaceId, sub?: string | null) => void;
  /** Same place, another sub-page, without a new history entry. */
  swap: (sub: string | null) => void;
  /** Another space, at the place given or at the Explorer. */
  setSpace: (spaceId: string, place?: PlaceId) => void;
  setMore: (more: boolean) => void;
  setState: (state: ProtoState) => void;
  toVariant: (variant: VariantId | null) => void;
  /** Several parts of the address at once, as one step. */
  to: (patch: Partial<ProtoRoute>, replace?: boolean) => void;
  back: () => void;
}

/** The prototypes' own router: the product's navigation layer is not involved. */
export function useProtoNav(): ProtoNav {
  const raw = useSyncExternalStore(subscribe, readRoute);
  const route = useMemo(() => parseRoute(raw), [raw]);

  const href = useCallback(
    (place: PlaceId, sub: string | null = null) => routeHref(buildRoute({ ...route, place, sub })),
    [route]
  );
  const go = useCallback(
    (place: PlaceId, sub: string | null = null) =>
      commit(buildRoute({ ...route, place, sub }), false),
    [route]
  );
  const swap = useCallback(
    (sub: string | null) => commit(buildRoute({ ...route, sub }), true),
    [route]
  );
  const setSpace = useCallback(
    (spaceId: string, place: PlaceId = 'explorer') =>
      commit(buildRoute({ ...route, spaceId, place, sub: null }), false),
    [route]
  );
  const setMore = useCallback(
    (more: boolean) => commit(buildRoute({ ...route, more }), true),
    [route]
  );
  const setState = useCallback(
    (state: ProtoState) => commit(buildRoute({ ...route, state }), true),
    [route]
  );
  const toVariant = useCallback(
    (variant: VariantId | null) =>
      commit(buildRoute({ ...route, variant, place: 'explorer', sub: null }), false),
    [route]
  );
  const to = useCallback(
    (patch: Partial<ProtoRoute>, replace = false) =>
      commit(buildRoute({ ...route, sub: null, ...patch }), replace),
    [route]
  );
  const back = useCallback(() => window.history.back(), []);

  const space = spaceSource().find(item => item.id === route.spaceId) ?? SPACES[0]!;
  return {
    ...route,
    space,
    href,
    go,
    swap,
    setSpace,
    setMore,
    setState,
    toVariant,
    to,
    back
  };
}

/** A plain click stays in the prototype; a modified one is the browser's. */
export function followInApp(event: MouseEvent<HTMLAnchorElement>, follow: () => void) {
  if (event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  follow();
}
