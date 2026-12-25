import { useSyncExternalStore } from 'react';

/**
 * Which row's name is a text field right now (090, FR-033). One at a time, as in a file
 * manager: starting another one closes the first, which is a cancel.
 *
 * It is a store rather than state in the row because the people who start a rename — the row's
 * menu, F2 — live in the row's action host, while the name they turn into a field is drawn by
 * the tile or the list row beside it.
 */
let renaming: string | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function startInlineRename(materialId: string): void {
  if (renaming === materialId) return;
  renaming = materialId;
  emit();
}

export function stopInlineRename(materialId?: string): void {
  if (renaming === null || (materialId && renaming !== materialId)) return;
  renaming = null;
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** True while this material's name is being edited on its row or tile. */
export function useIsRenaming(materialId: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => renaming === materialId,
    () => false
  );
}
