import { createContext, useContext, useRef } from 'react';
import { INVITATIONS, ME, NOTIFICATIONS, PEOPLE, setSpaceSource, SPACES } from '../model';
import type { MockPerson, MockSpace, PlaceId, Tone } from '../model';
import {
  ACCOUNTS,
  CATALOGS,
  HISTORY,
  LAUNCHES,
  MONTAGES,
  SPACE_TAGS,
  TASK_COLUMNS,
  TRASH,
  VIDEOS
} from '../shared/mock-content';
import { createLocalStore, useLocalStore } from '../shared/local-store';
import { count } from './text';

/**
 * Everything the clickable mock of variant C holds, in this browser: each space with its own
 * files, tasks, launches and settings. A press changes this and nothing else; the overview,
 * the counts and the marks are worked out from it, so no two places can disagree.
 */

export interface FileItem {
  id: string;
  name: string;
  mb: number;
  /** `null` is the space's own top level. */
  folder: string | null;
  runs: number;
  when: string;
  /** 0–100 while it is on its way in. */
  uploading?: number;
}

export interface TrashItem extends FileItem {
  by: string;
  removed: string;
}

export type TaskColumn = 'todo' | 'doing' | 'done';

export interface TaskItem {
  id: string;
  title: string;
  assignee: string;
  tag: string;
  column: TaskColumn;
  file?: string;
}

export interface LaunchItem {
  id: string;
  name: string;
  account: string;
  creatives: number;
  catalog: string | null;
  state: 'Працює' | 'Готово' | 'Помилка';
  when: string;
  progress?: number;
}

export interface CatalogItem {
  id: string;
  name: string;
  products: number;
  schedule: string;
  updated: string;
  state: 'Готовий' | 'Оновлюється' | 'Помилка';
  progress?: number;
}

export interface MontageItem {
  id: string;
  name: string;
  videos: number;
  progress?: number;
}

export interface AccountItem {
  id: string;
  name: string;
  state: 'Активний' | 'Прогрів' | 'Бан';
  spend: string;
  tags: ReadonlyArray<string>;
}

export interface HistoryItem {
  id: string;
  title: string;
  meta: string;
  tone?: 'neutral' | 'success' | 'warning' | 'error';
}

export interface MemberItem {
  id: string;
  role: MockPerson['role'];
  /** Invited by address and not here yet. */
  email?: string;
}

export interface RecentItem {
  place: PlaceId;
  sub: string;
  title: string;
}

export type PlanId = 'Solo' | 'Team' | 'Agency';

export const PLANS: ReadonlyArray<{ id: PlanId; gb: number; seats: number }> = [
  { id: 'Solo', gb: 25, seats: 1 },
  { id: 'Team', gb: 25, seats: 10 },
  { id: 'Agency', gb: 100, seats: 30 }
];

export interface SpaceSettings {
  taskLimit: number;
  restitchMinutes: number;
  restitchFormat: string;
  restitchQuality: string;
  restitchSound: boolean;
  catalogImages: boolean;
  catalogSchedule: string;
}

export interface SpaceData {
  folders: ReadonlyArray<string>;
  files: ReadonlyArray<FileItem>;
  trash: ReadonlyArray<TrashItem>;
  tasks: ReadonlyArray<TaskItem>;
  launches: ReadonlyArray<LaunchItem>;
  catalogs: ReadonlyArray<CatalogItem>;
  montages: ReadonlyArray<MontageItem>;
  accounts: ReadonlyArray<AccountItem>;
  history: ReadonlyArray<HistoryItem>;
  members: ReadonlyArray<MemberItem>;
  tags: Readonly<Record<string, ReadonlyArray<string>>>;
  managers: ReadonlyArray<string>;
  recent: ReadonlyArray<RecentItem>;
  plan: PlanId;
  /** Gigabytes held by what the mock does not list. */
  baseGb: number;
  settings: SpaceSettings;
}

export interface NoteItem {
  id: string;
  spaceId: string;
  title: string;
  detail: string;
  when: string;
  place: PlaceId;
  sub?: string;
  unread: boolean;
}

export type StartMode = 'hub' | 'last' | 'explorer';

export interface MeSettings {
  name: string;
  start: StartMode;
  dropTranscripts: boolean;
  links: string;
  noteTasks: boolean;
  noteCatalogs: boolean;
  noteMontages: boolean;
  noteLaunches: boolean;
  power: number;
}

export interface MockData {
  spaces: ReadonlyArray<MockSpace>;
  content: Readonly<Record<string, SpaceData>>;
  invitations: ReadonlyArray<{ id: string; space: string; from: string }>;
  notes: ReadonlyArray<NoteItem>;
  me: MeSettings;
  signedOut: boolean;
}

/* ── What each space starts with ────────────────────────────────────────── */

const SETTINGS: SpaceSettings = {
  taskLimit: 12,
  restitchMinutes: 8,
  restitchFormat: '9:16',
  restitchQuality: 'high',
  restitchSound: true,
  catalogImages: true,
  catalogSchedule: 'щодня 09:00'
};

const TAGS: SpaceData['tags'] = Object.fromEntries(SPACE_TAGS.map(group => [group.id, group.tags]));

const FOLDER_FILES: Readonly<Record<string, ReadonlyArray<readonly [string, number]>>> = {
  Вставки: [
    ['insert_product_01.mp4', 14],
    ['insert_hands_02.mp4', 18],
    ['insert_pack_tr.mp4', 11],
    ['insert_doctor.mp4', 26]
  ],
  'Хуки TR': [
    ['hook_tr_03.mp4', 44],
    ['hook_tr_04.mp4', 47],
    ['hook_tr_05_ayse.mp4', 51],
    ['hook_tr_06.mp4', 39],
    ['hook_tr_07_fast.mp4', 33],
    ['hook_tr_08.mp4', 48]
  ],
  Готові: [
    ['offer_a_tr_9x16.mp4', 118],
    ['offer_a_tr_1x1.mp4', 96],
    ['offer_b_tr_9x16.mp4', 104],
    ['nutra_mx_final.mp4', 88],
    ['ugc_tr_final_02.mp4', 91]
  ],
  Музика: [
    ['beat_soft_90bpm.mp3', 6],
    ['oud_loop.mp3', 4],
    ['drums_fast.mp3', 5]
  ],
  Чернетки: [
    ['draft_hook_new.mp4', 42],
    ['draft_voice_es.mp4', 37]
  ]
};

function filesOf(names: ReadonlyArray<string>): FileItem[] {
  return names.flatMap(folder =>
    (FOLDER_FILES[folder] ?? []).map(([name, mb], index) => ({
      id: `${folder}-${index}`,
      name,
      mb,
      folder,
      runs: index % 4,
      when: index === 0 ? 'сьогодні' : 'вчора'
    }))
  );
}

const TOP_FILES: ReadonlyArray<FileItem> = VIDEOS.map(video => ({
  id: video.id,
  name: video.name,
  mb: Number.parseInt(video.size, 10),
  folder: null,
  runs: video.runs,
  when: 'сьогодні'
}));

const TASKS: ReadonlyArray<TaskItem> = TASK_COLUMNS.flatMap(column =>
  column.tasks.map(task => ({
    id: task.id,
    title: task.title,
    assignee: task.assignee,
    tag: task.tag,
    column: column.id as TaskColumn
  }))
);

const RUNS: ReadonlyArray<LaunchItem> = LAUNCHES.map(item => ({
  ...item,
  catalog: item.id === 'l1' || item.id === 'l2' ? 'TR 84' : null,
  ...(item.state === 'Працює' ? { progress: 40 } : {})
}));

const EMPTY: SpaceData = {
  folders: [],
  files: [],
  trash: [],
  tasks: [],
  launches: [],
  catalogs: [],
  montages: [],
  accounts: [],
  history: [],
  members: [{ id: ME.id, role: 'Власник' }],
  tags: { tasks: [], accounts: [], materials: [] },
  managers: [],
  recent: [],
  plan: 'Solo',
  baseGb: 0,
  settings: SETTINGS
};

const KREO: SpaceData = {
  ...EMPTY,
  folders: Object.keys(FOLDER_FILES),
  files: [...TOP_FILES, ...filesOf(Object.keys(FOLDER_FILES))],
  trash: TRASH.map((item, index) => ({
    id: item.id,
    name: item.name,
    mb: 20 + index * 11,
    folder: index === 1 ? 'Чернетки' : null,
    runs: 0,
    when: item.when,
    by: item.by,
    removed: item.when
  })),
  tasks: TASKS,
  launches: RUNS.filter(item => !item.name.startsWith('Нутра')),
  catalogs: CATALOGS.filter(item => item.name.startsWith('TR')).map(item => ({ ...item })),
  montages: MONTAGES.filter(item => item.name !== 'Нутра · вступ'),
  accounts: ACCOUNTS.filter(item => !item.name.startsWith('LA')),
  history: HISTORY.filter(item => !item.title.includes('Нутра')),
  members: PEOPLE.map(item => ({ id: item.id, role: item.role })),
  tags: TAGS,
  managers: ['TR Team · 1284'],
  recent: [
    { place: 'explorer', sub: 'Вставки', title: 'Вставки' },
    { place: 'launches', sub: 'l1', title: 'Offer A · РК 12' },
    { place: 'tasks', sub: 't1', title: 'Адаптувати 6 креативів під TR' },
    { place: 'studio', sub: 'm1', title: 'Хук 3 сек' }
  ],
  plan: 'Team',
  baseGb: 12.4
};

const NUTRA: SpaceData = {
  ...EMPTY,
  folders: ['Готові', 'Музика'],
  files: [
    ...TOP_FILES.filter(file => /nutra|es_01|latam|before/.test(file.name)),
    ...filesOf(['Готові', 'Музика'])
  ],
  trash: [
    {
      id: 'nx1',
      name: 'нутра_вихідні_4k.mp4',
      mb: 1240,
      folder: null,
      runs: 0,
      when: 'вчора',
      by: 'p3',
      removed: 'вчора'
    }
  ],
  tasks: [
    {
      id: 'nt1',
      title: 'Перевірити товари в «LATAM 13»',
      assignee: 'me',
      tag: 'Каталоги',
      column: 'todo'
    },
    { id: 'nt2', title: 'Озвучка ES, 3 варіанти', assignee: 'p3', tag: 'Креативи', column: 'doing' }
  ],
  launches: RUNS.filter(item => item.name.startsWith('Нутра')),
  catalogs: CATALOGS.filter(item => !item.name.startsWith('TR')).map(item =>
    item.state === 'Оновлюється' ? { ...item, state: 'Готовий', updated: 'сьогодні 14:00' } : item
  ),
  montages: MONTAGES.filter(item => item.name === 'Нутра · вступ'),
  accounts: ACCOUNTS.filter(item => item.name.startsWith('LA')),
  history: HISTORY.filter(item => item.title.includes('Нутра')),
  members: [
    { id: 'p2', role: 'Власник' },
    { id: 'me', role: 'Адміністратор' },
    { id: 'p3', role: 'Учасник' },
    { id: 'p5', role: 'Учасник' }
  ],
  tags: { tasks: ['Каталоги', 'Креативи'], accounts: ['LATAM', 'Нутра'], materials: ['Нутра'] },
  managers: ['LATAM · 7730'],
  recent: [
    { place: 'catalogs', sub: 'c4', title: 'LATAM 13' },
    { place: 'launches', sub: 'l4', title: 'Нутра · РК 2' }
  ],
  plan: 'Team',
  baseGb: 20
};

const GUEST: SpaceData = {
  ...EMPTY,
  folders: ['Готові'],
  files: [...TOP_FILES.slice(2, 5), ...filesOf(['Готові'])],
  tasks: [
    { id: 'gt1', title: 'Зняти 2 хуки PL', assignee: 'me', tag: 'Креативи', column: 'todo' },
    { id: 'gt2', title: 'Тексти для РК 5', assignee: 'p6', tag: 'Запуски', column: 'doing' }
  ],
  launches: RUNS.slice(2, 3).map(item => ({ ...item, name: 'PL · РК 5' })),
  catalogs: [
    {
      id: 'gc1',
      name: 'PL 3',
      products: 148,
      schedule: 'щотижня',
      updated: 'вчора',
      state: 'Готовий'
    }
  ],
  montages: MONTAGES.slice(2, 3),
  accounts: ACCOUNTS.filter(item => item.name === 'EU-01').map(item => ({
    ...item,
    state: 'Активний' as const
  })),
  history: HISTORY.slice(6, 7),
  members: [
    { id: 'p2', role: 'Власник' },
    { id: 'p7', role: 'Адміністратор' },
    { id: 'me', role: 'Учасник' },
    { id: 'p4', role: 'Учасник' },
    { id: 'p6', role: 'Учасник' }
  ],
  recent: [{ place: 'tasks', sub: 'gt1', title: 'Зняти 2 хуки PL' }],
  plan: 'Agency',
  baseGb: 8.6
};

const NOTE_TARGET: Readonly<Record<string, string>> = { n1: 't1', n2: 'c1', n3: 'm3', n4: 'l2' };

const INITIAL: MockData = {
  spaces: SPACES.map(({ trouble: _trouble, attention: _attention, ...space }) => space),
  content: { kreo: KREO, nutra: NUTRA, solo: EMPTY, guest: GUEST },
  invitations: INVITATIONS,
  notes: NOTIFICATIONS.filter(item => item.place !== 'storage').map(item => ({
    id: item.id,
    spaceId: 'kreo',
    title: item.id === 'n3' ? 'Монтаж «UGC · відгуки» готовий' : item.title,
    detail: item.id === 'n3' ? '15 відео' : item.id === 'n4' ? '18 креативів' : item.detail,
    when: item.when,
    place: item.place,
    sub: NOTE_TARGET[item.id],
    unread: Boolean(item.unread)
  })),
  me: {
    name: ME.name,
    start: 'hub',
    dropTranscripts: true,
    links: 'members',
    noteTasks: true,
    noteCatalogs: true,
    noteMontages: true,
    noteLaunches: true,
    power: 80
  },
  signedOut: false
};

/** What an older or a broken file left in the browser is dropped whole. */
function isMockData(value: unknown): value is MockData {
  if (!value || typeof value !== 'object') return false;
  const { spaces, notes, invitations, me, content } = value as Partial<MockData>;
  return (
    Array.isArray(spaces) &&
    spaces.length > 0 &&
    Array.isArray(notes) &&
    Array.isArray(invitations) &&
    Boolean(me && content) &&
    spaces.every(space => Boolean(content?.[(space as MockSpace).id]))
  );
}

const store = createLocalStore<MockData>(
  'soty.nav-proto.c.data.v1',
  value => (isMockData(value) ? value : null),
  INITIAL
);

setSpaceSource(() => store.read().spaces);

/* ── Reading ────────────────────────────────────────────────────────────── */

/** True inside a screen that is on its way out. */
export const Leaving = createContext(false);

/** What the mock holds now; a screen that is leaving keeps what it last showed. */
export function useMock(): MockData {
  const now = useLocalStore(store);
  const leaving = useContext(Leaving);
  const kept = useRef(now);
  if (!leaving) kept.current = now;
  return kept.current;
}

export function readMock(): MockData {
  return store.read();
}

export function spaceData(data: MockData, spaceId: string): SpaceData {
  return data.content[spaceId] ?? EMPTY;
}

export function useSpaceData(spaceId: string): SpaceData {
  return spaceData(useMock(), spaceId);
}

export function memberPerson(member: MemberItem): MockPerson {
  const known = PEOPLE.find(item => item.id === member.id);
  if (known) {
    const name = known.id === ME.id ? store.read().me.name : known.name;
    return { ...known, name, role: member.role };
  }
  const email = member.email ?? '';
  return {
    id: member.id,
    name: email,
    email: 'Запрошення надіслано',
    initials: email.slice(0, 2).toUpperCase(),
    role: member.role
  };
}

export function usedGb(data: SpaceData): number {
  const listed = [...data.files, ...data.trash].reduce((sum, file) => sum + file.mb, 0);
  return data.baseGb + listed / 1000;
}

export function planOf(data: SpaceData) {
  return PLANS.find(plan => plan.id === data.plan) ?? PLANS[0]!;
}

export function usedShare(data: SpaceData): number {
  return Math.min(100, Math.round((usedGb(data) / planOf(data).gb) * 100));
}

export function isEmptySpace(data: SpaceData): boolean {
  return (
    data.files.length +
      data.folders.length +
      data.tasks.length +
      data.launches.length +
      data.catalogs.length +
      data.montages.length +
      data.accounts.length ===
    0
  );
}

/** What was opened lately and is still there. */
export function recentOf(data: SpaceData): RecentItem[] {
  return data.recent.filter(({ place, sub }) => {
    const here = (list: ReadonlyArray<{ id: string }>) => list.some(item => item.id === sub);
    switch (place) {
      case 'explorer': {
        const at = sub.lastIndexOf(':');
        return at < 0
          ? data.folders.includes(sub)
          : data.files.some(file => file.id === sub.slice(at + 1));
      }
      case 'tasks':
        return here(data.tasks);
      case 'launches':
        return here(data.launches);
      case 'catalogs':
        return here(data.catalogs);
      case 'studio':
        return here(data.montages);
      case 'accounts':
        return here(data.accounts);
      default:
        return true;
    }
  });
}

export interface Trouble {
  id: string;
  text: string;
  action: string;
  place: PlaceId;
  sub: string | null;
}

/** What in the space waits for a person who can do something about it. */
export function troubles(data: SpaceData): Trouble[] {
  const list: Trouble[] = data.catalogs
    .filter(item => item.state === 'Помилка')
    .map(item => ({
      id: item.id,
      text: `Каталог «${item.name}» не оновився`,
      action: 'Відкрити каталог',
      place: 'catalogs' as const,
      sub: item.id
    }));
  const share = usedShare(data);
  if (share >= 85) {
    list.push({
      id: 'storage',
      text: `Сховище заповнене на ${share}%`,
      action: 'Звільнити місце',
      place: 'trash',
      sub: null
    });
  }
  return list;
}

export interface WorkItem {
  id: string;
  label: string;
  progress: number;
  place: PlaceId;
  sub: string | null;
}

export function workOf(data: SpaceData): WorkItem[] {
  const uploading = data.files.filter(file => file.uploading !== undefined);
  return [
    ...data.montages
      .filter(item => item.progress !== undefined)
      .map(item => ({
        id: item.id,
        label: `Монтаж «${item.name}»`,
        progress: item.progress ?? 0,
        place: 'studio' as const,
        sub: item.id
      })),
    ...data.launches
      .filter(item => item.progress !== undefined)
      .map(item => ({
        id: item.id,
        label: `Запуск «${item.name}»`,
        progress: item.progress ?? 0,
        place: 'launches' as const,
        sub: item.id
      })),
    ...data.catalogs
      .filter(item => item.progress !== undefined)
      .map(item => ({
        id: item.id,
        label: `Каталог «${item.name}»`,
        progress: item.progress ?? 0,
        place: 'catalogs' as const,
        sub: item.id
      })),
    ...(uploading.length > 0
      ? [
          {
            id: 'upload',
            label: `Завантаження · ${uploading.length}`,
            progress:
              uploading.reduce((sum, file) => sum + (file.uploading ?? 0), 0) / uploading.length,
            place: 'explorer' as const,
            sub: uploading[0]?.folder ?? null
          }
        ]
      : [])
  ];
}

export function myOpenTasks(data: SpaceData): number {
  return data.tasks.filter(task => task.assignee === ME.id && task.column !== 'done').length;
}

/* ── Changing ───────────────────────────────────────────────────────────── */

let serial = 0;
export function newId(prefix: string): string {
  serial += 1;
  return `${prefix}-${Date.now().toString(36)}${serial}`;
}

export function change(patch: (data: MockData) => MockData): void {
  store.write(patch(store.read()));
}

export function changeSpace(spaceId: string, patch: (data: SpaceData) => SpaceData): void {
  change(data => ({
    ...data,
    content: { ...data.content, [spaceId]: patch(spaceData(data, spaceId)) }
  }));
}

export function changeMe(patch: Partial<MeSettings>): void {
  change(data => ({ ...data, me: { ...data.me, ...patch } }));
}

export function changeSettings(spaceId: string, patch: Partial<SpaceSettings>): void {
  changeSpace(spaceId, data => ({ ...data, settings: { ...data.settings, ...patch } }));
}

export function record(
  data: SpaceData,
  title: string,
  tone?: HistoryItem['tone']
): Pick<SpaceData, 'history'> {
  return { history: [{ id: newId('h'), title, meta: 'щойно', tone }, ...data.history] };
}

export function rememberRecent(spaceId: string, item: RecentItem): void {
  const now = spaceData(store.read(), spaceId).recent;
  if (now[0]?.place === item.place && now[0].sub === item.sub && now[0].title === item.title)
    return;
  changeSpace(spaceId, data => ({
    ...data,
    recent: [
      item,
      ...data.recent.filter(old => old.place !== item.place || old.sub !== item.sub)
    ].slice(0, 4)
  }));
}

const TONES: ReadonlyArray<Tone> = ['primary', 'info', 'success', 'secondary'];

/** Makes a space and says its id. */
export function createSpace(name: string, role: MockSpace['role'] = 'Власник'): string {
  const id = newId('s');
  change(data => ({
    ...data,
    spaces: [
      ...data.spaces,
      {
        id,
        name,
        mark: name
          .split(/\s+/)
          .slice(0, 2)
          .map(word => word.charAt(0).toUpperCase())
          .join(''),
        tone: TONES[data.spaces.length % TONES.length] ?? 'info',
        role,
        members: 1,
        usedGb: 0,
        limitGb: 25
      }
    ],
    content: {
      ...data.content,
      [id]:
        role === 'Власник'
          ? EMPTY
          : {
              ...GUEST,
              tasks: [],
              recent: [],
              members: [
                { id: 'p2', role: 'Власник' },
                { id: ME.id, role }
              ]
            }
    }
  }));
  return id;
}

export function markNotes(ids: ReadonlyArray<string> | 'all'): void {
  change(data => ({
    ...data,
    notes: data.notes.map(note =>
      ids === 'all' || ids.includes(note.id) ? { ...note, unread: false } : note
    )
  }));
}

export function resetMock(): void {
  store.write(INITIAL);
}

/* ── Work that runs by itself ───────────────────────────────────────────── */

const STEP = { file: 14, catalog: 7, launch: 5, montage: 0.4 };

function hasWork(data: MockData): boolean {
  return Object.values(data.content).some(space => workOf(space).length > 0);
}

function advance(
  space: MockSpace,
  data: SpaceData,
  me: MeSettings
): { data: SpaceData; notes: NoteItem[] } {
  if (workOf(data).length === 0) return { data, notes: [] };
  const notes: NoteItem[] = [];
  let history = data.history;
  const finish = (title: string, detail: string, place: PlaceId, sub: string) => {
    history = [{ id: newId('h'), title, meta: 'щойно', tone: 'success' }, ...history];
    const wanted =
      place === 'studio'
        ? me.noteMontages
        : place === 'catalogs'
          ? me.noteCatalogs
          : me.noteLaunches;
    if (!wanted) return;
    notes.push({
      id: newId('n'),
      spaceId: space.id,
      title,
      detail,
      when: 'щойно',
      place,
      sub,
      unread: true
    });
  };
  const step = (now: number | undefined, by: number) =>
    now === undefined ? undefined : now + by >= 100 ? null : now + by;
  const files = data.files.map(file => {
    const next = step(file.uploading, STEP.file);
    if (next === undefined) return file;
    if (next !== null) return { ...file, uploading: next };
    const { uploading: _done, ...ready } = file;
    return ready;
  });
  const catalogs = data.catalogs.map(item => {
    const next = step(item.progress, STEP.catalog);
    if (next === undefined) return item;
    if (next !== null) return { ...item, progress: next };
    const { progress: _done, ...ready } = item;
    finish(
      `Каталог «${item.name}» оновлено`,
      count(item.products, 'товар', 'товари', 'товарів'),
      'catalogs',
      item.id
    );
    return { ...ready, state: 'Готовий' as const, updated: 'щойно' };
  });
  const launches = data.launches.map(item => {
    const next = step(item.progress, STEP.launch);
    if (next === undefined) return item;
    if (next !== null) return { ...item, progress: next };
    const { progress: _done, ...ready } = item;
    finish(
      `Запуск «${item.name}» завершено`,
      count(item.creatives, 'креатив', 'креативи', 'креативів'),
      'launches',
      item.id
    );
    return { ...ready, state: 'Готово' as const, when: 'щойно' };
  });
  const montages = data.montages.map(item => {
    const next = step(item.progress, item.videos > 10 ? STEP.montage : STEP.catalog);
    if (next === undefined) return item;
    if (next !== null) return { ...item, progress: next };
    const { progress: _done, ...ready } = item;
    finish(`Монтаж «${item.name}» готовий`, `${item.videos} відео`, 'studio', item.id);
    return ready;
  });
  return { data: { ...data, files, catalogs, launches, montages, history }, notes };
}

/** One tick of everything that is under way; quiet when nothing is. */
export function tick(): void {
  const now = store.read();
  if (now.signedOut || !hasWork(now)) return;
  change(data => {
    const content: Record<string, SpaceData> = { ...data.content };
    let notes = data.notes;
    for (const space of data.spaces) {
      const moved = advance(space, spaceData(data, space.id), data.me);
      content[space.id] = moved.data;
      notes = [...moved.notes, ...notes];
    }
    return { ...data, content, notes };
  });
}
