import { useEffect, useState } from 'react';

/** A window as narrow as a phone's: the bar folds into one row and the stage shows a phone. */
const NARROW = '(max-width: 640px)';

export function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => window.matchMedia?.(NARROW).matches === true);
  useEffect(() => {
    const media = window.matchMedia?.(NARROW);
    const read = () => setNarrow(media?.matches === true);
    media?.addEventListener?.('change', read);
    return () => media?.removeEventListener?.('change', read);
  }, []);
  return narrow;
}
