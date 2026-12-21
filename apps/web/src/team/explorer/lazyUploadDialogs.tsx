import { lazy, Suspense, type ComponentProps, type ReactElement } from 'react';
import type { UploadConflictDialog as ConflictDialog } from './UploadConflictDialog';
import type { UploadVideoQuestion as VideoQuestion } from './UploadVideoQuestion';

/*
 * The "original or trimmed?" question and the "name already taken" dialog are drawn only after
 * files were chosen, so each is its own chunk and stays off the first screen. `warmUploadDialogs()`
 * fetches both when the person starts choosing files — the upload button or command, or files
 * dragged over the window — so the chunks are there by the time the choice is made.
 */
const loadQuestion = () => import('./UploadVideoQuestion');
const loadConflict = () => import('./UploadConflictDialog');
const LoadedQuestion = lazy(() =>
  loadQuestion().then(module => ({ default: module.UploadVideoQuestion }))
);
const LoadedConflict = lazy(() =>
  loadConflict().then(module => ({ default: module.UploadConflictDialog }))
);

let warmed = false;
export function warmUploadDialogs(): void {
  if (warmed) return;
  warmed = true;
  void loadQuestion();
  void loadConflict();
}

export function LazyUploadVideoQuestion(props: ComponentProps<typeof VideoQuestion>): ReactElement {
  return (
    <Suspense fallback={null}>
      <LoadedQuestion {...props} />
    </Suspense>
  );
}

export function LazyUploadConflictDialog(
  props: ComponentProps<typeof ConflictDialog>
): ReactElement {
  return (
    <Suspense fallback={null}>
      <LoadedConflict {...props} />
    </Suspense>
  );
}
