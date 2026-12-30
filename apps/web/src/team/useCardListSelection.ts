import { useEffect, useRef, type RefObject } from 'react';
import { windowOpen } from '../lib/layerHost';

/** What Shift takes: the run from the last ticked card to this one, or this one alone. */
export function cardSelectionRange(
  ids: readonly string[],
  anchor: string | null,
  target: string
): string[] {
  const end = ids.indexOf(target),
    start = anchor ? ids.indexOf(anchor) : -1;
  return start < 0 || end < 0
    ? [target]
    : ids.slice(Math.min(start, end), Math.max(start, end) + 1);
}

/**
 * The keys belong to a field, an open menu or a window, or to text that is selected. Not to a
 * checkbox: the one that has just ticked a card keeps the focus, and Escape is pressed next.
 */
export function cardShortcutBlocked(target: EventTarget | null): boolean {
  return Boolean(
    (target instanceof Element &&
      target.closest(
        'input:not([type="checkbox"]),textarea,select,[contenteditable="true"],[role="textbox"],[role="combobox"]'
      )) ||
    windowOpen('[role="dialog"],[role="menu"],[role="listbox"]') ||
    window.getSelection()?.toString()
  );
}

/**
 * Selecting many cards of a board (tasks, Studio projects) the way launches are selected:
 * Shift extends from the last ticked card, ⌘/Ctrl+A takes every loaded one, Escape clears,
 * Delete asks to delete the selection. Copy and paste stay with the board's own clipboard.
 */
export function useCardListSelection({
  ids,
  selected,
  setSelected,
  enabled,
  anchor,
  onDelete
}: {
  ids: readonly string[];
  selected: ReadonlySet<string>;
  setSelected: (next: ReadonlySet<string>) => void;
  /** False for a viewer and while one of them is open. */
  enabled: boolean;
  /** An element on the board: while the board is hidden the keys are not its to answer. */
  anchor?: RefObject<HTMLElement | null>;
  onDelete: () => void;
}) {
  const last = useRef<string | null>(null);
  const select = (id: string, checked: boolean, shift = false) => {
    const next = new Set(selected);
    for (const key of shift ? cardSelectionRange(ids, last.current, id) : [id]) {
      if (checked) next.add(key);
      else next.delete(key);
    }
    last.current = id;
    setSelected(next);
  };
  const latest = useRef({ ids, selected, setSelected, enabled, onDelete });
  latest.current = { ids, selected, setSelected, enabled, onDelete };
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      const h = latest.current;
      if (
        !h.enabled ||
        event.defaultPrevented ||
        event.repeat ||
        (anchor && (!anchor.current || anchor.current.closest('[hidden]'))) ||
        cardShortcutBlocked(event.target)
      )
        return;
      const command = (event.ctrlKey || event.metaKey) && !event.altKey;
      const key = event.key.toLowerCase();
      if (command && key === 'a') {
        if (!h.ids.length) return;
        event.preventDefault();
        h.setSelected(new Set(h.ids));
      } else if (key === 'escape' && h.selected.size) {
        h.setSelected(new Set());
      } else if ((key === 'delete' || key === 'backspace') && !command && h.selected.size) {
        event.preventDefault();
        h.onDelete();
      }
    };
    document.addEventListener('keydown', keydown);
    return () => document.removeEventListener('keydown', keydown);
  }, [anchor]);
  return { select };
}
