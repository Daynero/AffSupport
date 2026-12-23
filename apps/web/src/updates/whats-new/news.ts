import {
  Clapperboard,
  Film,
  Link2,
  ListChecks,
  Replace,
  Sparkles,
  type LucideIcon
} from 'lucide-react';
import type { Language } from '../../i18n';
import type { FeatureId } from '../../lib/feature-flags';
import { buildTeamRoute } from '../../team/routes';
import type { SceneFor } from './stage';

type Words = Record<Language, string>;

/** What decides whether a piece of news is true for this person. */
export interface NewsWorld {
  /** The feature stands behind a lock this browser has not opened. */
  locked(feature: FeatureId): boolean;
  /** False only when the app has answered and cannot do it. */
  can(capability: string): boolean;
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
  /** The feature lives in a space. */
  space?: boolean;
  /** The feature's own switch: while it is off, so is the news. */
  when?: (world: NewsWorld) => boolean;
}

const inSpace =
  (route: Omit<Parameters<typeof buildTeamRoute>[0], 'spaceId'>) => (spaceId: string | null) =>
    spaceId ? buildTeamRoute({ ...route, spaceId }) : '/team';

/**
 * The news of the release, the most important first; its number is the build's own
 * (`PRODUCT_VERSION`). To add one: a line here and a file in `scenes/`. To drop one: its line.
 */
export const NEWS: readonly NewsItem[] = [
  {
    id: 'studio-inserts',
    title: { uk: 'Вставки стають на місце самі', en: 'Inserts find their own place' },
    icon: Clapperboard,
    scene: () => import('./scenes/studio'),
    go: inSpace({ section: 'studio' }),
    space: true,
    when: ({ locked }) => !locked('studio')
  },
  {
    id: 'replace-inserts',
    title: { uk: 'Нові вставки в готовому ролику', en: 'New inserts in a finished video' },
    icon: Replace,
    scene: () => import('./scenes/inserts'),
    go: inSpace({ section: 'studio', query: { studioTool: 'reinsert' } }),
    space: true,
    when: ({ locked }) => !locked('studio')
  },
  {
    id: 'catalog-link',
    title: { uk: 'Нове посилання на всі товари', en: 'One new link for every product' },
    icon: Link2,
    scene: () => import('./scenes/link'),
    go: inSpace({ query: { updater: true } }),
    space: true
  },
  {
    id: 'catalog-video',
    title: { uk: 'Нове відео, каталог той самий', en: 'A new video, the same catalog' },
    icon: Film,
    scene: () => import('./scenes/swap'),
    go: inSpace({ query: { updater: true } }),
    space: true
  },
  {
    id: 'task-catalog',
    title: { uk: 'Каталог прямо із завдання', en: 'A catalog right from the task' },
    icon: ListChecks,
    scene: () => import('./scenes/task'),
    go: inSpace({ section: 'tasks' }),
    space: true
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
export const ALSO: readonly Words[] = [
  { uk: '⌘K знаходить файли, завдання й запуски', en: '⌘K finds files, tasks and launches' },
  { uk: 'Soty відкривається разом із комп’ютером', en: 'Soty starts with the computer' }
];

/** The news this person can use, as they read it: without a space, what needs one comes last. */
export function newsFor(
  world: NewsWorld,
  hasSpace: boolean,
  news: readonly NewsItem[] = NEWS
): NewsItem[] {
  const shown = news.filter(item => item.when?.(world) ?? true);
  return hasSpace
    ? shown
    : [...shown.filter(item => !item.space), ...shown.filter(item => item.space)];
}
