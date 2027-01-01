import { recoverableLazy } from '../../lib/recoverable-lazy';

/* Few ever own a closed space: what may be done with its files comes with its own chunk. */
export const LazyClosedSpaceExit = recoverableLazy(
  () => import('./ClosedSpaceExit'),
  module => module.ClosedSpaceExit
).Component;
