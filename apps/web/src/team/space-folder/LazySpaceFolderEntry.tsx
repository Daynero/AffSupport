import { Suspense } from 'react';
import { recoverableLazy } from '../../lib/recoverable-lazy';
import type { SpaceFolderEntryProps } from './SpaceFolderEntry';
import { useFolderMac } from './useFolderMac';

/**
 * Asking the server and answering the address: after the first screen, and only on a Mac. Until it
 * has come, and if it does not come at all, nothing is known of the folder, so nothing is said.
 */
const entry = recoverableLazy(
  () => import('./SpaceFolderEntry'),
  module => module.SpaceFolderEntry,
  () => null
);

export function LazySpaceFolderEntry(props: SpaceFolderEntryProps) {
  const mac = useFolderMac();
  const Entry = entry.Component;
  // An address that names the window is answered on any computer: elsewhere it is taken away.
  return mac || props.open ? (
    <Suspense fallback={null}>
      <Entry {...props} />
    </Suspense>
  ) : null;
}
