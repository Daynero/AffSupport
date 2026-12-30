import { LANDING_EDITOR_CAPABILITY, type TeamPermissions } from '@video-compressor/shared';
import {
  CalendarClock,
  Clapperboard,
  Film,
  Link2,
  PanelRight,
  PenLine,
  Replace,
  Sparkles,
  type LucideIcon
} from 'lucide-react';
import type { Language } from '../../i18n';
import type { FeatureId } from '../../lib/feature-flags';
import { studioAvailable } from '../../studio/availability';
import { formatShortcut } from '../../team/palette/keys';
import { buildTeamRoute, LANDING_TOOL } from '../../team/routes';
import type { SceneFor } from './stage';

type Words = Record<Language, string>;

/** What a space says about itself, as far as the news ask. */
export interface NewsSpace {
  id: string;
  storageBackend?: 'drive' | 'r2';
  permissions: TeamPermissions;
}

/** What decides whether a piece of news is true for this person. */
export interface NewsWorld {
  /** The feature stands behind a lock this browser has not opened. */
  locked(feature: FeatureId): boolean;
  /** False only when the app has answered and cannot do it. */
  can(capability: string): boolean;
  /** The person is known to have a bought space: a paid step is offered to nobody else. */
  paid: boolean;
  /** Whether this build carries the feature, and on a screen of this size. */
  built(feature: 'sidePanel' | 'landingEditor'): boolean;
  /** The person's spaces, the one they work in first. */
  spaces: readonly NewsSpace[];
}

export interface NewsItem {
  /** Kept in the browser once seen: a news item keeps its id for good. */
  id: string;
  title: Words;
  /** Drawn while there is no scene, or when its code did not arrive. */
  icon: LucideIcon;
  scene?: () => Promise<{ default: SceneFor }>;
  /** Where «Try it» leads. Of a feature of spaces, null is «no space yet». */
  go: (spaceId: string | null) => string;
  /** The feature lives in a space; answers whether this person has it in this one. */
  space?: (space: NewsSpace) => boolean;
  /** The feature's own switch: while it is off, so is the news. */
  when?: (world: NewsWorld) => boolean;
}

const inSpace =
  (route: Omit<Parameters<typeof buildTeamRoute>[0], 'spaceId'>) => (spaceId: string | null) =>
    spaceId ? buildTeamRoute({ ...route, spaceId }) : '/team';

/** On a narrow screen the panel covers all of it: nothing stands beside the list. */
export const besideList = () => !window.matchMedia?.('(max-width: 768px)').matches;

// The same questions the features ask before they show themselves.
const inStudio = (space: NewsSpace) => studioAvailable(space.storageBackend, space.permissions);
const changesCatalogs = ({ storageBackend, permissions }: NewsSpace) =>
  storageBackend === 'r2' && permissions.edit && permissions.process;

/**
 * The news of the release, the most important first. To add one: a line here and a file in `scenes/`. To drop one: its line.
 */
export const NEWS: readonly NewsItem[] = [
  {
    id: 'studio-inserts',
    title: { uk: 'Вставки стають на місце самі', en: 'Inserts find their own place' },
    icon: Clapperboard,
    scene: () => import('./scenes/studio'),
    go: inSpace({ section: 'studio' }),
    space: inStudio,
    when: ({ locked, paid }) => !locked('studio') && paid
  },
  {
    id: 'catalog-link',
    title: { uk: 'Нове посилання на всі товари', en: 'One new link for every product' },
    icon: Link2,
    scene: () => import('./scenes/link'),
    go: inSpace({ query: { updater: true } }),
    space: changesCatalogs
  },
  {
    id: 'landing-editor',
    title: { uk: 'Правте лендінг прямо на сторінці', en: 'Edit a landing right on the page' },
    icon: PenLine,
    scene: () => import('./scenes/landing'),
    go: inSpace({ section: 'studio', query: { studioTool: LANDING_TOOL } }),
    space: ({ permissions }) => permissions.view,
    when: ({ built, can }) => built('landingEditor') && can(LANDING_EDITOR_CAPABILITY)
  },
  {
    id: 'catalog-schedule',
    title: {
      uk: 'Каталог оновлюється сам із першого дня',
      en: 'A catalog that updates from day one'
    },
    icon: CalendarClock,
    scene: () => import('./scenes/schedule'),
    go: inSpace({ section: 'launches', query: { quick: true } }),
    space: space => changesCatalogs(space) && space.permissions.upload
  },
  {
    id: 'side-panel',
    title: {
      uk: 'Запуск, завдання і файл — поруч зі списком',
      en: 'Launches, tasks and files open beside the list'
    },
    icon: PanelRight,
    scene: () => import('./scenes/panel'),
    go: inSpace({ section: 'launches' }),
    space: ({ permissions }) => permissions.view,
    when: ({ built }) => built('sidePanel')
  },
  {
    id: 'replace-inserts',
    title: { uk: 'Нові вставки в готовому ролику', en: 'New inserts in a finished video' },
    icon: Replace,
    scene: () => import('./scenes/inserts'),
    go: inSpace({ section: 'studio', query: { studioTool: 'reinsert' } }),
    space: inStudio,
    when: ({ locked, paid }) => !locked('studio') && paid
  },
  {
    id: 'catalog-video',
    title: { uk: 'Нове відео, каталог той самий', en: 'A new video, the same catalog' },
    icon: Film,
    scene: () => import('./scenes/swap'),
    go: inSpace({ query: { updater: true } }),
    space: changesCatalogs
  },
  {
    id: 'final-video',
    title: { uk: 'Додайте відео в кінець ролика', en: 'Add a video to the end of yours' },
    icon: Sparkles,
    scene: () => import('./scenes/ending'),
    go: () => '/compressor',
    when: ({ can }) => can('compressor-end-video-v1')
  }
];

/** Said in a line at the end. */
export const ALSO: readonly { text: Words; when?: (world: NewsWorld) => boolean }[] = [
  {
    text: { uk: 'Каталоги видно прямо в завданні', en: 'Catalogs show right in the task' },
    when: ({ spaces }) => spaces.some(({ permissions }) => permissions.upload)
  },
  {
    text: { uk: 'Один блюр на кілька вставок', en: 'One blur for several inserts' },
    when: ({ locked, spaces }) => !locked('studio') && spaces.some(inStudio)
  },
  {
    text: {
      uk: 'Відео можна кинути будь-де на сторінці інструмента',
      en: 'Drop a video anywhere on a tool’s page'
    }
  },
  {
    text: {
      uk: 'На монтаж відео кидають просто з комп’ютера',
      en: 'Drop a video on the timeline right from the computer'
    },
    when: ({ locked, spaces }) => !locked('studio') && spaces.some(inStudio)
  },
  {
    text: {
      uk: 'Історія запуску показує, що зміниться, і береже чернетку',
      en: 'A launch’s history shows what will change and keeps the draft'
    },
    when: ({ spaces }) => spaces.some(({ permissions }) => permissions.edit)
  },
  {
    text: {
      uk: 'Пам’ять простору видно всім учасникам',
      en: 'Every member sees the space’s storage'
    },
    when: ({ spaces }) => spaces.some(({ storageBackend }) => storageBackend === 'r2')
  },
  {
    text: {
      uk: 'Видалене одразу звільняє місце й лежить у кошику 1 день',
      en: 'What you delete frees its space at once and stays in the trash for 1 day'
    },
    when: ({ spaces }) => spaces.some(changesCatalogs)
  },
  {
    text: {
      uk: 'Картинки в лендінгах перетягуються й на справжніх сторінках',
      en: 'Pictures in landings can be dragged on real pages too'
    },
    when: ({ built, can, spaces }) =>
      built('landingEditor') &&
      can(LANDING_EDITOR_CAPABILITY) &&
      spaces.some(({ permissions }) => permissions.view)
  },
  {
    text: {
      uk: 'У Студії готове відео можна одразу зшити',
      en: 'Stitch a finished video right in the Studio'
    },
    when: ({ locked, spaces }) => !locked('studio') && spaces.some(inStudio)
  },
  {
    text: {
      uk: 'Отримане відео й монтаж можна порівняти',
      en: 'Compare the video you were given with your montage'
    },
    when: ({ locked, spaces }) => !locked('studio') && spaces.some(inStudio)
  },
  {
    text: {
      uk: 'Кілька монтажів можна вибрати й скопіювати або видалити разом',
      en: 'Pick several montages and copy or delete them together'
    },
    when: ({ locked, spaces }) => !locked('studio') && spaces.some(inStudio)
  },
  {
    text: {
      uk: 'Частки вставок задаються словами в побажанні',
      en: 'Say in your wish how much of each insert you want'
    },
    when: ({ locked, paid, spaces }) => !locked('studio') && paid && spaces.some(inStudio)
  },
  {
    text: {
      uk: 'ШІ-агент може працювати в Soty: доступ на сторінці акаунта',
      en: 'Let your AI agent work in Soty: its access is on the account page'
    }
  },
  {
    text: {
      uk: `${formatShortcut('mod+k')} знаходить і запуски`,
      en: `${formatShortcut('mod+k')} finds launches too`
    },
    when: ({ spaces }) => spaces.length > 0
  },
  {
    text: { uk: 'Soty відкривається разом із комп’ютером', en: 'Soty starts with the computer' },
    when: ({ can }) => can('login-item-v1')
  }
];

/** The space an item is about: the first of the person's that has the feature. */
export const spaceFor = (item: NewsItem, spaces: readonly NewsSpace[]) =>
  spaces.find(space => item.space?.(space))?.id ?? null;

/**
 * The news this person can use, as they read it. Without a space, what needs one comes last;
 * with spaces of which none has the feature, it is no news to them.
 */
export function newsFor(world: NewsWorld, news: readonly NewsItem[] = NEWS): NewsItem[] {
  const { spaces } = world;
  const shown = news.filter(item => item.when?.(world) ?? true);
  return spaces.length > 0
    ? shown.filter(item => !item.space || spaceFor(item, spaces) !== null)
    : [...shown.filter(item => !item.space), ...shown.filter(item => item.space)];
}

export const alsoFor = (world: NewsWorld): Words[] =>
  ALSO.filter(line => line.when?.(world) ?? true).map(line => line.text);
