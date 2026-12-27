import { Suspense } from 'react';
import { ChunkFailedWindow } from '../../components/ChunkFailedWindow';
import { recoverableLazy } from '../../lib/recoverable-lazy';
import type { SpaceFolderLayerProps } from './useSpaceFolderEntry';

/** The window and the talk with the program: a chunk of its own, fetched only where there is a
 *  program that serves folders. One that does not arrive says so only to a person who asked. */
const layer = recoverableLazy(
  () => import('./SpaceFolderLayer'),
  module => module.SpaceFolderLayer,
  ({ open, allowed, request, onTaken, onOpenChange }, retry) =>
    allowed && (open || request > 0) ? (
      <ChunkFailedWindow
        onClose={() => {
          onTaken();
          onOpenChange(false);
        }}
        retry={retry}
      />
    ) : null
);

export function LazySpaceFolderLayer(props: SpaceFolderLayerProps) {
  const Layer = layer.Component;
  return (
    <Suspense fallback={null}>
      <Layer {...props} />
    </Suspense>
  );
}
