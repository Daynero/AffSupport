import { Clapperboard, Replace, type LucideIcon } from 'lucide-react';
import type { ComponentType } from 'react';
import type { TranslationKey } from '../i18n';
import { recoverableLazy } from '../lib/recoverable-lazy';
import type { SpaceMedia } from './montage/types';
import type { ProjectStore, StudioProject } from './project/types';

/**
 * The studio's tools: a space's tab for making creatives, which grows by one entry here per
 * tool. A tool works on the space it is opened in, and is loaded only when it is opened; its id
 * is its address (`/team/<space>/studio/<id>`). `kind` says what it makes: video for now, images
 * and text later.
 */
export interface StudioToolProps {
  teamId: string;
  projectId: string;
  /** False while the project is not on screen: nothing plays, no key is listened to. */
  shown: boolean;
  store: ProjectStore;
  media: SpaceMedia;
  /** Opens another project of this tool: the address `/studio/<tool>/<projectId>`. */
  open(projectId: string): void;
  close(): void;
  /** The project does not exist: the studio leaves it and says so. */
  gone(): void;
}

export type StudioToolKind = 'video' | 'image' | 'text';

export interface StudioTool {
  id: string;
  kind: StudioToolKind;
  title: TranslationKey;
  icon: LucideIcon;
  Component: ComponentType<StudioToolProps>;
  preload: () => Promise<unknown> | void;
  /** A project's data as a copy starts with: what the original made and is making stays its own. */
  copy?: (data: unknown) => Promise<unknown>;
  /** One project out of two that were the same at `was`, for the store (project/sync.ts). */
  merge?: (
    was: unknown,
    ours: unknown,
    theirs: unknown
  ) => Promise<{ side: 'ours' | 'theirs'; data: unknown } | null>;
  /**
   * A new project that starts on a video chosen outside the studio (studio/seed.ts), not yet
   * saved; absent for a tool that cannot start from one. `scope` is the space's, for the recipe
   * the tool last left its form in.
   */
  fromVideo?: (
    scope: string,
    video: { id: string; name: string }
  ) => Promise<Omit<StudioProject, 'updatedAt'>>;
  /** Work saved before projects existed is moved into them, once. */
  adopt?: (store: ProjectStore, scope: string) => Promise<void>;
}

const inserts = recoverableLazy<StudioToolProps>(() =>
  import('../inserts/InsertsPage').then(module => module.default)
);

const reinsert = recoverableLazy<StudioToolProps>(() =>
  import('../inserts/ReinsertPage').then(module => module.default)
);

export const STUDIO_TOOLS: readonly StudioTool[] = [
  {
    id: 'inserts',
    kind: 'video',
    title: 'insertsPageTitle',
    icon: Clapperboard,
    Component: inserts.Component,
    preload: inserts.preload,
    // The Explorer's «Auto inserts» on a video: a montage that starts with it as its voice.
    fromVideo: (scope, video) =>
      import('../inserts/project').then(m =>
        m.projectWithVideo(m.newProjectData(scope).recipe, video)
      ),
    copy: data => import('../inserts/project').then(m => m.copyProjectData(data)),
    merge: (was, ours, theirs) =>
      import('../inserts/project').then(m => m.mergeProjectData(was, ours, theirs)),
    adopt: (store, scope) => import('../inserts/adopt').then(m => m.adoptOldDraft(store, scope))
  },
  {
    // The same project, merge and copy as auto inserts: only the mode of the page differs.
    id: 'reinsert',
    kind: 'video',
    title: 'reinsertPageTitle',
    icon: Replace,
    Component: reinsert.Component,
    preload: reinsert.preload,
    fromVideo: (scope, video) =>
      import('../inserts/project').then(m =>
        m.projectWithVideo(m.newProjectData(scope, m.REINSERT_TOOL).recipe, video, m.REINSERT_TOOL)
      ),
    copy: data => import('../inserts/project').then(m => m.copyProjectData(data)),
    merge: (was, ours, theirs) =>
      import('../inserts/project').then(m => m.mergeProjectData(was, ours, theirs))
  }
];

/** The tool an address names; null for none, or for one the studio does not have. */
export function studioToolById(id: string | null | undefined): StudioTool | null {
  return STUDIO_TOOLS.find(tool => tool.id === id) ?? null;
}
