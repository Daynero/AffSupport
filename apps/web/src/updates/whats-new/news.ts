import type { TeamPermissions } from '@video-compressor/shared';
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
import { studioAvailable } from '../../studio/availability';
import { formatShortcut } from '../../team/palette/keys';
import { buildTeamRoute } from '../../team/routes';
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
  /** The person has a bought space: nobody else is told about the paid AI (owner, 2026-12-23). */
  paid: boolean;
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
    when: ({ locked, paid }) => paid && !locked('studio')
  },
  {
    id: 'replace-inserts',
    title: { uk: 'Нові вставки в готовому ролику', en: 'New inserts in a finished video' },
    icon: Replace,
    scene: () => import('./scenes/inserts'),
    go: inSpace({ section: 'studio', query: { studioTool: 'reinsert' } }),
    space: inStudio,
    when: ({ locked, paid }) => paid && !locked('studio')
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
    id: 'catalog-video',
    title: { uk: 'Нове відео, каталог той самий', en: 'A new video, the same catalog' },
    icon: Film,
    scene: () => import('./scenes/swap'),
    go: inSpace({ query: { updater: true } }),
    space: changesCatalogs
  },
  {
    id: 'task-catalog',
    title: { uk: 'Каталог прямо із завдання', en: 'A catalog right from the task' },
    icon: ListChecks,
    scene: () => import('./scenes/task'),
    go: inSpace({ section: 'tasks' }),
    space: ({ permissions }) => permissions.upload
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
    text: {
      uk: `${formatShortcut('mod+k')} знаходить файли, завдання й запуски`,
      en: `${formatShortcut('mod+k')} finds files, tasks and launches`
    }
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
