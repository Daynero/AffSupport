import { lazy, Suspense, type ReactElement } from 'react';
import type { SelectedMaterial } from './useSelectionActions';
import type {
  ExplorerPaneActs as ExplorerPaneActsComponent,
  ExplorerSelection as ExplorerSelectionComponent
} from './ExplorerSelection';

/*
 * The selection's bar and menu are not needed until something is checked, so they come as their
 * own chunk instead of weighing on the first screen. `warmSelection()` fetches it on the first
 * press inside the explorer, so it is usually there before the first check.
 */
const loadSelection = () => import('./ExplorerSelection');
const Loaded = lazy(() => loadSelection().then(module => ({ default: module.ExplorerSelection })));

const LoadedActs = lazy(() =>
  loadSelection().then(module => ({ default: module.ExplorerPaneActs }))
);

let warmed = false;
export function warmSelection(): void {
  if (warmed) return;
  warmed = true;
  void loadSelection();
}

/** `ExplorerSelection`, loaded on demand; an empty strip shows while the chunk arrives. */
export function LazySelection<T extends SelectedMaterial>(
  props: Parameters<typeof ExplorerSelectionComponent<T>>[0]
): ReactElement {
  // `lazy` loses the generic; the props are the component's own.
  const Selection = Loaded as unknown as typeof ExplorerSelectionComponent<T>;
  return (
    <Suspense fallback={null}>
      <Selection {...props} />
    </Suspense>
  );
}

/** `ExplorerPaneActs`, from the same chunk. */
export function LazyPaneActs<T extends SelectedMaterial>(
  props: Parameters<typeof ExplorerPaneActsComponent<T>>[0]
): ReactElement {
  const Acts = LoadedActs as unknown as typeof ExplorerPaneActsComponent<T>;
  return (
    <Suspense fallback={null}>
      <Acts {...props} />
    </Suspense>
  );
}
