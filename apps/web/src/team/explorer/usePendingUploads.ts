import { useCallback, useRef, useState } from 'react';
import type { PendingUpload } from './pendingUploadState';
import { SETTLE_MS } from './uploadBatch';
import { useWaits } from './useWaits';

/**
 * What is on its way into a folder, as placeholders (090, FR-024). They stand from the moment
 * the files are chosen or dropped, and a finished one waits a moment for its real row, so the
 * list does not jump when the server catches up.
 */
export function usePendingUploads() {
  const [pending, setPending] = useState<PendingUpload[]>([]);
  const pendingSeq = useRef(0);
  const addPending = useCallback(
    (entries: Array<Pick<PendingUpload, 'name' | 'kind' | 'folderId'> & { grouped?: boolean }>) => {
      const made = entries.map(entry => ({
        ...entry,
        id: `pending-${++pendingSeq.current}`,
        state: 'queued' as const
      }));
      setPending(current => [...current, ...made]);
      return made.map(item => item.id);
    },
    []
  );
  const patchPending = useCallback((id: string, patch: Partial<PendingUpload>) => {
    setPending(current => current.map(item => (item.id === id ? { ...item, ...patch } : item)));
  }, []);
  const removePending = useCallback((ids: readonly string[]) => {
    setPending(current => current.filter(item => !ids.includes(item.id)));
  }, []);
  const after = useWaits();
  const settlePending = useCallback(
    (ids: readonly string[]) => {
      setPending(current =>
        current.map(item => (ids.includes(item.id) ? { ...item, state: 'done' as const } : item))
      );
      after(() => removePending(ids), SETTLE_MS);
    },
    [after, removePending]
  );

  return { pending, addPending, patchPending, removePending, settlePending };
}
