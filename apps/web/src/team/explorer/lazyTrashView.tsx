import { lazy, Suspense, type ComponentProps, type ReactElement } from 'react';
import type { TrashView } from '../catalog/TrashView';

/*
 * The trash is a place a person goes to now and then, never the first screen: its table, its
 * selection and its dialogs are a chunk of their own, fetched when the trash is opened (090).
 */
const Loaded = lazy(() =>
  import('../catalog/TrashView').then(module => ({ default: module.TrashView }))
);

export function LazyTrashView(props: ComponentProps<typeof TrashView>): ReactElement {
  return (
    <Suspense fallback={null}>
      <Loaded {...props} />
    </Suspense>
  );
}
