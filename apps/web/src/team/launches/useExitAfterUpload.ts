import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * A way out of the launch editor asked for while a creative uploads (the close button,
 * a click beside the dialog, Escape, another tab). Closing then would end the session
 * that owns the upload and drop its result, so the exit waits for the upload and is then asked for
 * again, through the ordinary save-and-leave path, with the creative in the draft.
 *
 * A reload cannot wait, so while an upload runs, or while what it brought is not in the draft
 * yet, the page asks before it unloads.
 */
export function useExitAfterUpload(
  uploading: boolean,
  requestExit: (leave: () => void) => void,
  held = false
): (leave: () => void) => void {
  const [waiting, setWaiting] = useState<(() => void) | null>(null);
  const request = useRef(requestExit);
  request.current = requestExit;
  useEffect(() => {
    if (!waiting || uploading) return;
    setWaiting(null);
    request.current(waiting);
  }, [waiting, uploading]);
  useEffect(() => {
    if (!uploading && !held) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [uploading, held]);
  return useCallback((leave: () => void) => setWaiting(() => leave), []);
}
