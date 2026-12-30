/**
 * The stitching cut off videos from the computer before they are laid (090, FR-024): the same cut
 * by the local app as in the folder. A video that could not be cut is handed back as failed and
 * never goes in as it was (owner's rule): the person asked for the cut one.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { askBeforeUnload } from '../../team/tasks/askBeforeUnload';
import { studioAttempt } from '../diagnostics';

export interface CutFiles {
  /** In the order they came. */
  ready: File[];
  failed: { file: File; cause: unknown }[];
}

export function useCutting(flow: string, isVideo: (file: File) => boolean) {
  /** How many of the videos asked for are done; null while none is being cut. */
  const [cutting, setCutting] = useState<{ done: number; total: number } | null>(null);
  const alive = useRef(true);
  const [stop] = useState(() => new AbortController());
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      // Not at once: a development render takes the screen away and puts it back.
      setTimeout(() => alive.current || stop.abort(), 0);
    };
  }, [stop]);

  const cut = useCallback(
    async (files: readonly File[]): Promise<CutFiles | null> => {
      const total = files.filter(isVideo).length;
      if (!total) return { ready: [...files], failed: [] };
      const log = studioAttempt('edit', flow);
      log('processing');
      setCutting(now => ({ done: now?.done ?? 0, total: (now?.total ?? 0) + total }));
      const one = async (file: File): Promise<File | { file: File; cause: unknown }> => {
        if (!isVideo(file)) return file;
        try {
          const { prepareTrimmedUpload } = await import('../../team/explorer/trimmedUpload');
          const made = await prepareTrimmedUpload(file, stop.signal);
          // The day of its original: the same video taken again is known for the same.
          return made === file
            ? file
            : new File([made], made.name, { type: made.type, lastModified: file.lastModified });
        } catch (cause) {
          return { file, cause };
        } finally {
          setCutting(now => {
            if (!now) return now;
            const done = now.done + 1;
            return done < now.total ? { ...now, done } : null;
          });
        }
      };
      const made = await askBeforeUnload(Promise.all(files.map(one)));
      if (stop.signal.aborted) {
        log('cancelled', 'cancelled');
        return null;
      }
      const failed = made.flatMap(entry => (entry instanceof File ? [] : [entry]));
      if (failed.length) log('failed', 'failed');
      else log('applied', 'success');
      return { ready: made.flatMap(entry => (entry instanceof File ? [entry] : [])), failed };
    },
    [flow, isVideo, stop]
  );
  return { cutting, cut };
}
