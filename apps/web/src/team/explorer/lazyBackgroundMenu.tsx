import { lazy, Suspense, type ReactElement } from 'react';
import type { BackgroundMenuActs } from './ExplorerBackgroundMenu';

/*
 * The empty place's menu is drawn only after a right-click there, so its code is its own chunk.
 * `warmBackgroundMenu()` fetches it on the first contextmenu or hover inside the explorer; when
 * the click comes first, the menu opens at the same point as soon as the chunk arrives.
 */
const loadMenu = () => import('./ExplorerBackgroundMenu');
const Loaded = lazy(() => loadMenu().then(module => ({ default: module.ExplorerBackgroundMenu })));

let warmed = false;
export function warmBackgroundMenu(): void {
  if (warmed) return;
  warmed = true;
  void loadMenu();
}

export function LazyBackgroundMenu(props: {
  at: { x: number; y: number } | null;
  onClose: () => void;
  acts: BackgroundMenuActs;
}): ReactElement | null {
  if (props.at === null) return null;
  return (
    <Suspense fallback={null}>
      <Loaded {...props} />
    </Suspense>
  );
}
