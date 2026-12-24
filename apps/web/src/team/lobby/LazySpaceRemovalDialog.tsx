import { Suspense } from 'react';
import { ChunkFailedWindow } from '../../components/ChunkFailedWindow';
import { quietImport } from '../../lib/quiet-import';
import { recoverableLazy } from '../../lib/recoverable-lazy';
import type { SpaceRemovalDialog } from './SpaceRemovalDialog';

/*
 * The window that leaves or deletes a space, off the first screen: most people never open it.
 * Fetched when the menu of a space's card opens, so it is there by the time its item is pressed.
 */
type DialogProps = Parameters<typeof SpaceRemovalDialog>[0];

const windowChunk = recoverableLazy(
  // Fetched before anyone asks: a failure waits for the press, it does not reload the page.
  () => quietImport(() => import('./SpaceRemovalDialog')),
  module => module.SpaceRemovalDialog,
  (props, retry) => <ChunkFailedWindow onClose={props.onClose} retry={retry} />
);
const Loaded = windowChunk.Component;

/** Starts the chunk ahead of the press. Idempotent; a load that fails is shown by the window. */
export const preloadSpaceRemovalWindow = () => {
  void windowChunk.preload();
};

export function LazySpaceRemovalDialog(props: DialogProps) {
  return (
    <Suspense fallback={null}>
      <Loaded {...props} />
    </Suspense>
  );
}
