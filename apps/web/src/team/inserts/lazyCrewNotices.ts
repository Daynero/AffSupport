import { recoverableLazy } from '../../lib/recoverable-lazy';

/* A line that may never be there: it comes with its own chunk, and one that will not load says nothing. */
const load = () => import('./CrewNotices');

export const LazyCrewAskList = recoverableLazy(
  load,
  module => module.CrewAskList,
  () => null
).Component;
export const LazyCrewNotices = recoverableLazy(
  load,
  module => module.CrewNotices,
  () => null
).Component;
