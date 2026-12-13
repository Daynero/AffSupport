import { Clapperboard, type LucideIcon } from 'lucide-react';
import type { ComponentType } from 'react';
import type { TranslationKey } from '../i18n';
import { recoverableLazy } from '../lib/recoverable-lazy';

/**
 * The video studio's tools: a space's tab for making and editing video, which grows by one
 * entry here per tool. A tool works on the space it is opened in, and is loaded only when it is
 * opened; its id is its address (`/team/<space>/studio/<id>`).
 */
export interface StudioToolProps {
  teamId: string;
}

export interface StudioTool {
  id: string;
  title: TranslationKey;
  description: TranslationKey;
  icon: LucideIcon;
  Component: ComponentType<StudioToolProps>;
  preload: () => Promise<unknown> | void;
}

const inserts = recoverableLazy<StudioToolProps>(() =>
  import('../inserts/InsertsPage').then(module => module.default)
);

export const STUDIO_TOOLS: readonly StudioTool[] = [
  {
    id: 'inserts',
    title: 'insertsPageTitle',
    description: 'insertsPageLead',
    icon: Clapperboard,
    Component: inserts.Component,
    preload: inserts.preload
  }
];

/** The tool an address names; null for none, or for one the studio does not have. */
export function studioToolById(id: string | null | undefined): StudioTool | null {
  return STUDIO_TOOLS.find(tool => tool.id === id) ?? null;
}
