import { deferredSessionDialog } from './deferredSessionDialog';

// Kept in the launch editor's chunk, which is fetched in the background anyway: a chunk of
// its own split their shared code four ways and grew the app's first file.
const quick = deferredSessionDialog(
  module => module.QuickCatalogs,
  'quickCatalogs',
  // Closed before the form arrived: nothing was sent.
  props => props.onClose({ unsent: true })
);

/** Taken from the launch editor's chunk ahead of time, so the menu opens the dialog at once. */
export function preloadQuickCatalogs(): void {
  void quick.load().catch(() => undefined);
}

export const DeferredQuickCatalogs = quick.Deferred;
