/**
 * The «Process…» window as a chunk of its own (090).
 *
 * Its scope chooser, the batch window and the team compressor's window are code for the moment
 * someone asks to process something; the space's first screen needs none of it. The shell holds
 * this file in their place: nothing while the chunk arrives — it is fetched in idle time, so it
 * is there by the first press — and a plain «try again» in a window when it will not.
 */

import { Suspense } from 'react';
import { ChunkFailedWindow } from '../../components/ChunkFailedWindow';
import { recoverableLazy } from '../../lib/recoverable-lazy';
import type { ProcessScopeDialog } from './ProcessScopeDialog';

type DialogProps = Parameters<typeof ProcessScopeDialog>[0];

const processChunk = recoverableLazy(
  () => import('./ProcessScopeDialog'),
  module => module.ProcessScopeDialog,
  (props, retry) => <ChunkFailedWindow onClose={props.onClose} retry={retry} />
);
const Loaded = processChunk.Component;

/** Starts the chunk ahead of the press. Idempotent; a load that fails is shown by the window
 *  itself, when it opens. */
export const preloadProcessScopeDialog = () => {
  void processChunk.preload();
};

export function LazyProcessScopeDialog(props: DialogProps) {
  return (
    <Suspense fallback={null}>
      <Loaded {...props} />
    </Suspense>
  );
}
