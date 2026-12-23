import { lazy, Suspense } from 'react';
import { NARROW_SM_QUERY, useMediaQuery } from '../lib/useMediaQuery';
import { useUpdateCenter } from './UpdateCenter';

// The engine's own chunk: by the time there is a state to draw, it is already here.
const UpdateButtonView = lazy(() =>
  import('./UpdateEngine').then(module => ({ default: module.UpdateButtonView }))
);

/** The update button for a bar: knows its own state, asks nothing of the bar around it (098). */
export function UpdateButton() {
  const center = useUpdateCenter();
  const narrow = useMediaQuery(NARROW_SM_QUERY);
  if (!center?.state) return null;
  return (
    <Suspense fallback={null}>
      <UpdateButtonView state={center.state} narrow={narrow} onPress={center.press} />
    </Suspense>
  );
}

/** The button says «Soty is not running»: the connection badge beside it does not say it again. */
export function useUpdateSpeaksForLink(): boolean {
  return useUpdateCenter()?.state?.kind === 'offline';
}
