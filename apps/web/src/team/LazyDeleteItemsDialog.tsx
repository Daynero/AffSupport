import { Suspense } from 'react';
import { ChunkFailedWindow } from '../components/ChunkFailedWindow';
import { quietImport } from '../lib/quiet-import';
import { recoverableLazy } from '../lib/recoverable-lazy';
import type { DeleteItemsDialog } from './DeleteItemsDialog';

/*
 * The delete window as a chunk of its own: the window, the names of the catalogs that go along and
 * the reading of them stay off the space's first screen. `preloadDeleteWindow` fetches them when
 * a file's menu opens, when the pointer or the focus reaches its buttons and on the first press or
 * key in the explorer, so the window is there by the time «Видалити» is pressed.
 */
type DialogProps = Parameters<typeof DeleteItemsDialog>[0];

const windowChunk = recoverableLazy(
  // Fetched before anyone asks: a failure waits for the press, it does not reload the page.
  () => quietImport(() => import('./DeleteItemsDialog')),
  module => module.DeleteItemsDialog,
  // Nothing is deleted without the question. Only a reload: what names the catalogs is in the same
  // file, and a retry by address brings the window back without it.
  props => <ChunkFailedWindow onClose={props.onCancel} retry={null} />
);
const Loaded = windowChunk.Component;

/** Starts the chunk ahead of the press. Idempotent; a load that fails is shown by the window. */
export const preloadDeleteWindow = () => {
  void windowChunk.preload();
};

export function LazyDeleteItemsDialog(props: DialogProps) {
  return (
    <Suspense fallback={null}>
      <Loaded {...props} />
    </Suspense>
  );
}
