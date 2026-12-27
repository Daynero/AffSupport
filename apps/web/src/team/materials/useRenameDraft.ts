import { useCallback, useState, type SyntheticEvent } from 'react';
import { useExplorerOptional } from '../explorer/ExplorerProvider';
import { catalogNameKey } from '../explorer/catalogPostcondition';

/**
 * Select the base name, leaving the extension alone.
 *
 * Renaming almost always means replacing the name and keeping `.mp4`, so the field opens with
 * exactly the part that changes already selected. Used on focus rather than on mount: whoever
 * opens the field decides who gets focus first, and a selection made before that is thrown away.
 */
export function selectBaseName(event: SyntheticEvent<HTMLInputElement>): void {
  const node = event.currentTarget;
  const dot = node.value.lastIndexOf('.');
  node.setSelectionRange(0, dot > 0 ? dot : node.value.length);
}

/**
 * The rules of renaming, shared by the dialog and by the field that opens on the row itself
 * (090, FR-033): which name is a change, which clashes with a neighbour, and what a refusal
 * from the server leaves behind. The caller supplies how a name is saved and what «done» means
 * (the dialog closes, the field turns back into the name).
 */
export function useRenameDraft({
  material,
  rename,
  onDone
}: {
  material: { name: string; kind: string; parentFolderId?: string | null };
  rename: (newName: string) => Promise<string | null | undefined>;
  onDone: () => void;
}) {
  const [value, setValue] = useState(material.name);
  const [refused, setRefused] = useState<string | null>(null);
  const explorer = useExplorerOptional();
  const wanted = value.trim();
  // A folder renamed to a name its neighbour already has says so in the field, before anything
  // is sent and again if the server is the one that finds out (FR-026).
  const clash =
    material.kind === 'folder' &&
    wanted !== material.name &&
    (refused === wanted ||
      (explorer
        ?.childrenOf(material.parentFolderId ?? null)
        .some(
          node =>
            node.name !== material.name && catalogNameKey(node.name) === catalogNameKey(wanted)
        ) ??
        false));

  const reset = useCallback((name: string) => {
    setValue(name);
    setRefused(null);
  }, []);

  /** Resolves true when the rename is over: saved, or not a change at all. */
  const submit = async (): Promise<boolean> => {
    // The same name is not a change: nothing to ask the storage, nothing to leave open.
    if (wanted === material.name || wanted === '') {
      onDone();
      return true;
    }
    if (clash) return false;
    const code = await rename(value);
    if (!code) {
      onDone();
      return true;
    }
    if (code === 'NAME_CONFLICT') setRefused(wanted);
    return false;
  };

  return { value, setValue, clash, submit, reset };
}
